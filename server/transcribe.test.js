// Audio transcription: route security checks plus unit tests. A fake
// transcriber stands in for OpenAI, so no network calls and no cost.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { SignJWT, generateKeyPair } from "jose";
import { createApp } from "./app.js";
import { createAuthMiddleware } from "./auth.js";
import {
  MAX_AUDIO_BYTES,
  TranscriptionError,
  buildPrompt,
  createOpenAITranscriber,
  createRateLimiter,
  engineLanguage,
  formatForContentType,
  sniffAudioFormat,
} from "./transcribe.js";

const pad = (head, size = 64) => Buffer.concat([Buffer.from(head, "latin1"), Buffer.alloc(size)]);
const FIXTURES = {
  mp3: pad("ID3\x04\x00"),
  mp3Frame: Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(64)]),
  m4a: pad("\x00\x00\x00\x20ftypM4A "),
  wav: pad("RIFF\x24\x00\x00\x00WAVEfmt "),
  text: pad("hello, this is not audio"),
};

let httpServer, baseUrl, privateKey, calls, fakeResult, errors;
const limiterHits = { allowed: true };

async function tokenFor(sub) {
  return new SignJWT({}).setProtectedHeader({ alg: "EdDSA" }).setSubject(sub).setIssuedAt().setExpirationTime("5m").sign(privateKey);
}

async function upload(body, { type = "audio/mpeg", query = "", token, user = "alice" } = {}) {
  const auth = token === undefined ? `Bearer ${await tokenFor(user)}` : token;
  const res = await fetch(`${baseUrl}/api/transcribe${query}`, {
    method: "POST",
    headers: { "content-type": type, ...(auth ? { authorization: auth } : {}) },
    body,
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

before(async () => {
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  privateKey = pair.privateKey;
  const app = createApp({
    pool: { query: async () => ({ rows: [] }) }, // route never touches the DB
    authenticate: createAuthMiddleware(pair.publicKey),
    logger: { error: (...args) => errors.push(args.join(" ")) },
    transcribe: async (args) => {
      calls.push(args);
      if (fakeResult instanceof Error) throw fakeResult;
      return fakeResult;
    },
    transcribeLimiter: () => limiterHits.allowed,
  });
  await new Promise((resolve) => {
    httpServer = app.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
});

after(async () => {
  await new Promise((resolve) => httpServer?.close(resolve));
});

beforeEach(() => {
  calls = [];
  errors = [];
  fakeResult = "  hola, how are you  ";
  limiterHits.allowed = true;
});

describe("POST /api/transcribe", () => {
  test("requires a valid session", async () => {
    assert.equal((await upload(FIXTURES.mp3, { token: null })).status, 401);
    assert.equal((await upload(FIXTURES.mp3, { token: "Bearer junk" })).status, 401);
    assert.equal(calls.length, 0);
  });

  test("accepts MP3, M4A and WAV and returns trimmed text", async () => {
    for (const [fixture, type, format] of [
      ["mp3", "audio/mpeg", "mp3"],
      ["mp3Frame", "audio/mpeg", "mp3"],
      ["m4a", "audio/x-m4a", "m4a"],
      ["m4a", "audio/mp4", "m4a"],
      ["wav", "audio/wav", "wav"],
      ["wav", "audio/x-wav", "wav"],
    ]) {
      const res = await upload(FIXTURES[fixture], { type });
      assert.equal(res.status, 200, `${fixture} as ${type}`);
      assert.deepEqual(res.json, { text: "hola, how are you" });
      assert.equal(calls.at(-1).format, format);
      assert.ok(Buffer.isBuffer(calls.at(-1).audio));
    }
  });

  test("rejects other content types before reading the body", async () => {
    for (const type of ["text/plain", "video/mp4", "application/octet-stream", "audio/ogg"]) {
      assert.equal((await upload(FIXTURES.mp3, { type })).status, 415, type);
    }
    assert.equal(calls.length, 0);
  });

  test("rejects files whose bytes don't match the declared type", async () => {
    assert.equal((await upload(FIXTURES.text, { type: "audio/mpeg" })).status, 415);
    assert.equal((await upload(FIXTURES.mp3, { type: "audio/wav" })).status, 415);
    assert.equal((await upload(FIXTURES.wav, { type: "audio/mp4" })).status, 415);
    assert.equal(calls.length, 0);
  });

  test("rejects empty and oversized files", async () => {
    assert.equal((await upload(Buffer.alloc(0))).status, 400);
    const big = Buffer.concat([FIXTURES.mp3, Buffer.alloc(MAX_AUDIO_BYTES)]);
    assert.equal((await upload(big)).status, 413);
    assert.equal(calls.length, 0);
  });

  test("passes language and lyrics settings to the engine", async () => {
    await upload(FIXTURES.mp3, { query: "?language=es-PR" });
    assert.equal(calls.at(-1).language, "es");
    await upload(FIXTURES.mp3, { query: "?language=en-US&lyrics=1" });
    assert.equal(calls.at(-1).language, "en");
    assert.match(calls.at(-1).prompt, /song/);
    await upload(FIXTURES.mp3, { query: "?language=spanglish" });
    assert.equal(calls.at(-1).language, undefined);
    assert.match(calls.at(-1).prompt, /Spanglish/);
    assert.doesNotMatch(calls.at(-1).prompt, /song/);
  });

  test("rejects unknown language values", async () => {
    assert.equal((await upload(FIXTURES.mp3, { query: "?language=../../etc" })).status, 400);
    assert.equal(calls.length, 0);
  });

  test("engine failures become a generic 502 without leaking details", async () => {
    fakeResult = new TranscriptionError("upstream status 401");
    const res = await upload(FIXTURES.mp3);
    assert.equal(res.status, 502);
    assert.doesNotMatch(JSON.stringify(res.json), /401|upstream/);
    assert.ok(errors.some((e) => e.includes("upstream status 401")));
  });

  test("rate limited users get 429", async () => {
    limiterHits.allowed = false;
    assert.equal((await upload(FIXTURES.mp3)).status, 429);
    assert.equal(calls.length, 0);
  });

  test("returns 503 when no API key is configured", async () => {
    const pair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
    const app = createApp({ pool: {}, authenticate: createAuthMiddleware(pair.publicKey), logger: { error() {} } });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const token = await new SignJWT({}).setProtectedHeader({ alg: "EdDSA" }).setSubject("a").setExpirationTime("5m").sign(pair.privateKey);
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/transcribe`, {
      method: "POST",
      headers: { "content-type": "audio/mpeg", authorization: `Bearer ${token}` },
      body: FIXTURES.mp3,
    });
    assert.equal(res.status, 503);
    await new Promise((resolve) => server.close(resolve));
  });
});

describe("helpers", () => {
  test("sniffAudioFormat", () => {
    assert.equal(sniffAudioFormat(FIXTURES.mp3), "mp3");
    assert.equal(sniffAudioFormat(FIXTURES.mp3Frame), "mp3");
    assert.equal(sniffAudioFormat(FIXTURES.m4a), "m4a");
    assert.equal(sniffAudioFormat(FIXTURES.wav), "wav");
    assert.equal(sniffAudioFormat(FIXTURES.text), null);
    assert.equal(sniffAudioFormat(Buffer.from("ID3")), null);
  });

  test("formatForContentType ignores parameters and case", () => {
    assert.equal(formatForContentType("Audio/MPEG; charset=binary"), "mp3");
    assert.equal(formatForContentType(undefined), null);
  });

  test("engineLanguage maps Spanish, English and Spanglish", () => {
    assert.equal(engineLanguage("es-US"), "es");
    assert.equal(engineLanguage("es-ES"), "es");
    assert.equal(engineLanguage("en-GB"), "en");
    assert.equal(engineLanguage("spanglish"), undefined);
    assert.equal(engineLanguage("auto"), undefined);
    assert.equal(engineLanguage(""), undefined);
    assert.equal(engineLanguage("not a language"), null);
  });

  test("buildPrompt never asks for translation", () => {
    assert.match(buildPrompt({ selection: "spanglish", lyrics: true }), /Do not translate/);
  });

  test("OpenAI transcriber sends the right request and maps failures", async () => {
    assert.equal(createOpenAITranscriber(""), null);
    let seen;
    const ok = createOpenAITranscriber("sk-test", {
      fetchImpl: async (url, init) => {
        seen = { url, init };
        return new Response(JSON.stringify({ text: "hello" }), { status: 200 });
      },
    });
    const text = await ok({ audio: FIXTURES.m4a, format: "m4a", language: "es", prompt: "p" });
    assert.equal(text, "hello");
    assert.equal(seen.url, "https://api.openai.com/v1/audio/transcriptions");
    assert.equal(seen.init.headers.authorization, "Bearer sk-test");
    assert.equal(seen.init.body.get("model"), "gpt-4o-transcribe");
    assert.equal(seen.init.body.get("language"), "es");
    assert.equal(seen.init.body.get("file").name, "audio.m4a");

    const noLang = createOpenAITranscriber("k", {
      fetchImpl: async (_u, init) => {
        seen = init;
        return new Response(JSON.stringify({ text: "x" }));
      },
    });
    await noLang({ audio: FIXTURES.mp3, format: "mp3" });
    assert.equal(seen.body.get("language"), null);

    const bad = createOpenAITranscriber("k", { fetchImpl: async () => new Response("nope", { status: 500 }) });
    await assert.rejects(bad({ audio: FIXTURES.mp3, format: "mp3" }), TranscriptionError);
    const down = createOpenAITranscriber("k", { fetchImpl: async () => { throw new Error("ECONNREFUSED"); } });
    await assert.rejects(down({ audio: FIXTURES.mp3, format: "mp3" }), TranscriptionError);
  });

  test("rate limiter allows max per window per user", () => {
    let t = 0;
    const allow = createRateLimiter({ max: 2, windowMs: 1000, now: () => t });
    assert.equal(allow("a"), true);
    assert.equal(allow("a"), true);
    assert.equal(allow("a"), false);
    assert.equal(allow("b"), true);
    t = 1001;
    assert.equal(allow("a"), true);
  });
});
