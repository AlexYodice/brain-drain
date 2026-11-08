// Integration tests: real Express app + real Postgres wire protocol (PGlite),
// with JWTs signed by a local Ed25519 key standing in for Neon Auth's JWKS.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { SignJWT, generateKeyPair } from "jose";
import pg from "pg";
import { createApp } from "./app.js";
import { createAuthMiddleware } from "./auth.js";
import { migrate } from "./db.js";

let db, socketServer, pool, httpServer, baseUrl, privateKey, otherKey;

async function tokenFor(sub, key = privateKey, exp = "5m") {
  return new SignJWT({ email: `${sub}@example.com` })
    .setProtectedHeader({ alg: "EdDSA" })
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime(exp)
    .sign(key);
}

async function call(method, path, { user = "alice", body, token } = {}) {
  const auth = token === undefined ? `Bearer ${await tokenFor(user)}` : token;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

before(async () => {
  db = await PGlite.create();
  socketServer = new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1" });
  await socketServer.start();
  const port = socketServer.server?.address()?.port ?? socketServer.port;
  pool = new pg.Pool({ host: "127.0.0.1", port, user: "postgres", database: "postgres", max: 1 });
  await migrate(pool);
  await migrate(pool); // idempotent: second run must not fail or wipe anything

  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  privateKey = pair.privateKey;
  otherKey = (await generateKeyPair("EdDSA", { crv: "Ed25519" })).privateKey;

  const app = createApp({ pool, authenticate: createAuthMiddleware(pair.publicKey), logger: { error() {} } });
  await new Promise((resolve) => {
    httpServer = app.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
});

after(async () => {
  await new Promise((resolve) => httpServer?.close(resolve));
  await pool?.end();
  await socketServer?.stop();
  await db?.close();
});

describe("auth", () => {
  test("rejects missing, malformed, foreign-signed and expired tokens", async () => {
    assert.equal((await call("GET", "/api/state", { token: null })).status, 401);
    assert.equal((await call("GET", "/api/state", { token: "Bearer nope" })).status, 401);
    assert.equal((await call("GET", "/api/state", { token: `Bearer ${await tokenFor("alice", otherKey)}` })).status, 401);
    const expired = await new SignJWT({}).setProtectedHeader({ alg: "EdDSA" }).setSubject("alice")
      .setIssuedAt(Math.floor(Date.now() / 1000) - 3600).setExpirationTime(Math.floor(Date.now() / 1000) - 600).sign(privateKey);
    assert.equal((await call("GET", "/api/state", { token: `Bearer ${expired}` })).status, 401);
  });

  test("health is public", async () => {
    const res = await call("GET", "/health", { token: null });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
  });
});

describe("backpacks and notes", () => {
  test("new account starts empty", async () => {
    const { status, json } = await call("GET", "/api/state", { user: "fresh" });
    assert.equal(status, 200);
    assert.deepEqual(json, { backpacks: [], notes: [], homeIds: null, importedAt: null });
  });

  test("create, update, read back, redaction flag persists", async () => {
    const t0 = "2026-11-01T10:00:00.000Z";
    await call("PUT", "/api/backpacks/bp1", {
      body: { name: "Diary", icon: "book", color: "#b9b9b9", description: "Days", createdAt: t0, updatedAt: t0 },
    });
    await call("PUT", "/api/notes/n1", {
      body: { notebookId: "bp1", title: "Hello", text: "First page", redaction: true, createdAt: t0, updatedAt: t0 },
    });
    await call("PUT", "/api/notes/n1", {
      body: { notebookId: "bp1", title: "Hello", text: "First page, edited", redaction: true, pinned: true, createdAt: t0, updatedAt: "2026-11-01T10:05:00.000Z" },
    });
    const { json } = await call("GET", "/api/state");
    assert.equal(json.backpacks.length, 1);
    assert.equal(json.backpacks[0].name, "Diary");
    assert.equal(json.notes.length, 1);
    assert.equal(json.notes[0].text, "First page, edited");
    assert.equal(json.notes[0].redaction, true);
    assert.equal(json.notes[0].pinned, true);
    assert.equal(json.notes[0].notebookId, "bp1");
    assert.equal(json.notes[0].createdAt, t0);
  });

  test("stale writes do not overwrite newer data", async () => {
    const res = await call("PUT", "/api/notes/n1", {
      body: { notebookId: "bp1", title: "Hello", text: "STALE", updatedAt: "2026-10-01T00:00:00.000Z" },
    });
    assert.equal(res.json.applied, false);
    const { json } = await call("GET", "/api/state");
    assert.equal(json.notes[0].text, "First page, edited");
  });

  test("users cannot see each other's data", async () => {
    const { json } = await call("GET", "/api/state", { user: "mallory" });
    assert.equal(json.backpacks.length, 0);
    assert.equal(json.notes.length, 0);
    // Writing the same id as another user creates a separate row, never touches theirs.
    await call("PUT", "/api/notes/n1", { user: "mallory", body: { notebookId: "bp1", text: "mine" } });
    const alice = await call("GET", "/api/state");
    assert.equal(alice.json.notes[0].text, "First page, edited");
  });

  test("deleting a backpack soft-deletes it and its notes", async () => {
    await call("PUT", "/api/backpacks/bp2", { body: { name: "Temp", updatedAt: "2026-11-02T00:00:00.000Z" } });
    await call("PUT", "/api/notes/n2", { body: { notebookId: "bp2", text: "temp note", updatedAt: "2026-11-02T00:00:00.000Z" } });
    await call("DELETE", "/api/backpacks/bp2?at=2026-11-03T00:00:00.000Z");
    const { json } = await call("GET", "/api/state");
    assert.ok(!json.backpacks.some((b) => b.id === "bp2"));
    assert.ok(!json.notes.some((n) => n.id === "n2"));
    // Rows are tombstoned, not removed.
    const raw = await pool.query("SELECT deleted_at FROM brain_drain.notes WHERE user_id = 'alice' AND id = 'n2'");
    assert.ok(raw.rows[0].deleted_at);
  });

  test("delete note", async () => {
    await call("PUT", "/api/notes/n3", { body: { notebookId: "bp1", text: "bye", updatedAt: "2026-11-02T00:00:00.000Z" } });
    await call("DELETE", "/api/notes/n3?at=2026-11-04T00:00:00.000Z");
    const { json } = await call("GET", "/api/state");
    assert.ok(!json.notes.some((n) => n.id === "n3"));
  });

  test("home ids persist", async () => {
    await call("PUT", "/api/settings", { body: { homeIds: ["bp1"] } });
    const { json } = await call("GET", "/api/state");
    assert.deepEqual(json.homeIds, ["bp1"]);
  });

  test("validation errors are 400s", async () => {
    assert.equal((await call("PUT", "/api/notes/x", { body: { text: "no backpack" } })).status, 400);
    assert.equal((await call("PUT", "/api/notes/x", { body: { notebookId: "bp1", text: 42 } })).status, 400);
    assert.equal((await call("PUT", "/api/settings", { body: { homeIds: "nope" } })).status, 400);
    assert.equal((await call("PUT", "/api/notes/x", { body: { notebookId: "bp1", updatedAt: "not a date" } })).status, 400);
  });
});

describe("import from localStorage", () => {
  const legacy = {
    backpacks: [
      { id: "L1", name: "Notebook 1", createdAt: "2025-01-01T00:00:00.000Z", isLocked: true, passwordHash: "abc", legacyField: "keep me" },
    ],
    notes: [
      { id: "E1", notebookId: "L1", title: "Old", text: "old text", createdAt: "2025-01-02T00:00:00.000Z", updatedAt: "2025-01-03T00:00:00.000Z", mood: "happy" },
      { id: "E2", notebookId: "gone", title: "Orphan", text: "still kept", createdAt: "2025-01-02T00:00:00.000Z" },
    ],
    homeIds: ["L1"],
  };

  test("imports everything, keeps unknown fields and orphans", async () => {
    const { status, json } = await call("POST", "/api/import", { user: "legacy", body: legacy });
    assert.equal(status, 200);
    assert.equal(json.insertedBackpacks, 1);
    assert.equal(json.insertedNotes, 2);
    assert.equal(json.state.backpacks[0].legacyField, "keep me");
    assert.equal(json.state.backpacks[0].isLocked, true);
    assert.equal(json.state.notes.find((n) => n.id === "E1").mood, "happy");
    assert.ok(json.state.notes.some((n) => n.id === "E2"));
    assert.deepEqual(json.state.homeIds, ["L1"]);
    assert.ok(json.state.importedAt);
  });

  test("re-import is a no-op and never overwrites server edits", async () => {
    await call("PUT", "/api/notes/E1", {
      user: "legacy",
      body: { notebookId: "L1", title: "Old", text: "edited on server", updatedAt: "2026-01-01T00:00:00.000Z" },
    });
    await call("PUT", "/api/settings", { user: "legacy", body: { homeIds: [] } });
    await call("PUT", "/api/settings", { user: "legacy", body: { homeIds: ["X"] } });
    const { json } = await call("POST", "/api/import", { user: "legacy", body: legacy });
    assert.equal(json.insertedBackpacks, 0);
    assert.equal(json.insertedNotes, 0);
    assert.equal(json.state.notes.find((n) => n.id === "E1").text, "edited on server");
    assert.deepEqual(json.state.homeIds, ["X"]);
  });
});
