// Runs the real @neondatabase/neon-js auth client against a local stand-in for
// Neon Auth that replays the response shapes observed from the live service.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { SignJWT, generateKeyPair } from "jose";
import { createAuthMiddleware } from "../../server/auth.js";
import { describeAuthError } from "./authErrors.js";

const USER = { id: "user-123", email: "a@example.com", name: "A" };
const OPAQUE = "opaqueSessionToken0123456789";
let server, client, keys, jwt;
let signedIn = false;
let getSessionMode = "normal"; // "normal" | "challenge-missing"
let lastResetBody = null;

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

before(async () => {
  keys = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  jwt = await new SignJWT({ email: USER.email }).setProtectedHeader({ alg: "EdDSA" }).setSubject(USER.id)
    .setIssuedAt().setExpirationTime("15m").sign(keys.privateKey);

  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const path = url.pathname.replace("/neondb/auth", "");
    if (path === "/get-session") {
      if (getSessionMode === "challenge-missing") {
        return send(res, 400, { error: "Session challenge cookie not found", code: "SESSION_CHALLENGE_COOKIE_NOT_FOUND" });
      }
      if (!signedIn) return send(res, 200, null);
      // Live shape: { session, user } with the JWT in a response header.
      return send(res, 200, { session: { id: "s1", token: OPAQUE, userId: USER.id, expiresAt: new Date(Date.now() + 864e5).toISOString() }, user: USER }, { "set-auth-jwt": jwt });
    }
    if (path === "/sign-in/email") {
      const body = await readBody(req);
      if (body.password !== "right-password") {
        return send(res, 401, { message: "Invalid email or password", code: "INVALID_EMAIL_OR_PASSWORD" });
      }
      signedIn = true;
      // Live shape: no `session` key, opaque token only.
      return send(res, 200, { redirect: false, token: OPAQUE, user: USER });
    }
    if (path === "/sign-out") {
      signedIn = false;
      return send(res, 200, { success: true });
    }
    if (path === "/reset-password") {
      lastResetBody = await readBody(req);
      if (lastResetBody.token !== "good-token") return send(res, 400, { message: "Invalid token", code: "INVALID_TOKEN" });
      return send(res, 200, { status: true });
    }
    send(res, 404, { message: "not found" });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.VITE_NEON_AUTH_URL = `http://127.0.0.1:${server.address().port}/neondb/auth`;
  client = await import("./neonAuthClient.js");
});

after(() => new Promise((resolve) => server.close(resolve)));

// Calls the API's real auth middleware with a bearer token.
async function serverAccepts(token) {
  const authenticate = createAuthMiddleware(keys.publicKey);
  let status = 200;
  let userId = null;
  const req = { get: (h) => (h.toLowerCase() === "authorization" ? `Bearer ${token}` : undefined) };
  const res = { status(code) { status = code; return this; }, json() { return this; } };
  await authenticate(req, res, () => { userId = req.userId; });
  return { ok: status === 200 && userId != null, userId };
}

describe("neon auth client (real SDK, Neon response shapes)", () => {
  test("signed out: get-session returns null", async () => {
    assert.equal(await client.neonGetSession(), null);
  });

  test("OAuth return without the challenge cookie surfaces a 400 with its code", async () => {
    getSessionMode = "challenge-missing";
    try {
      await assert.rejects(client.neonGetSession(), (err) => {
        assert.ok(err instanceof client.NeonAuthError);
        assert.equal(err.status, 400);
        assert.equal(err.isNetworkError, false);
        const described = describeAuthError(err, { duringOAuth: true });
        assert.match(described.message, /Google sign-in couldn't be finished/);
        return true;
      });
    } finally {
      getSessionMode = "normal";
    }
  });

  test("wrong password keeps Neon's status and code", async () => {
    await assert.rejects(client.neonSignIn(USER.email, "nope"), (err) => {
      assert.equal(err.status, 401);
      assert.equal(err.message, "Invalid email or password");
      assert.match(describeAuthError(err).message, /don't match/);
      return true;
    });
  });

  test("sign-in response only has an opaque token, which the API rejects", async () => {
    const fromSignIn = await client.neonSignIn(USER.email, "right-password");
    assert.equal(fromSignIn.access_token, OPAQUE);
    assert.equal(client.looksLikeJwt(fromSignIn.access_token), false);
    assert.equal((await serverAccepts(fromSignIn.access_token)).ok, false);
  });

  test("get-session after sign-in yields the JWT, which the API accepts", async () => {
    const session = await client.neonGetSession();
    assert.equal(session.user.id, USER.id);
    assert.equal(session.access_token, jwt);
    assert.ok(client.looksLikeJwt(session.access_token));
    assert.deepEqual(await serverAccepts(session.access_token), { ok: true, userId: USER.id });
  });

  test("sign-out clears the session", async () => {
    await client.neonSignOut();
    assert.equal(await client.neonGetSession(), null);
  });

  test("reset password sends { newPassword, token } and maps INVALID_TOKEN", async () => {
    await client.neonUpdatePassword("new-password-1", "good-token");
    assert.deepEqual(lastResetBody, { newPassword: "new-password-1", token: "good-token" });
    await assert.rejects(client.neonUpdatePassword("new-password-1", "stale"), (err) => {
      assert.equal(err.code, "INVALID_TOKEN");
      assert.match(describeAuthError(err).message, /invalid or has expired/);
      return true;
    });
  });

  test("network failure is distinguishable from a server answer", async () => {
    const { NeonAuthError } = client;
    const err = new NeonAuthError("fetch failed");
    assert.equal(err.isNetworkError, true);
    assert.equal(describeAuthError(err).code, "NETWORK");
  });
});

describe("describeAuthError", () => {
  test("maps OAuth callback codes and falls back safely", () => {
    assert.match(describeAuthError("access_denied").message, /cancelled/);
    assert.match(describeAuthError("VERIFICATION_NOT_FOUND").message, /expired or was already used/);
    assert.match(describeAuthError("INVALID_CALLBACKURL").message, /trusted domains/);
    assert.match(describeAuthError("something_new").message, /something_new/);
  });
});
