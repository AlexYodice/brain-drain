import { createRemoteJWKSet, jwtVerify } from "jose";

// Neon Auth issues short-lived JWTs (EdDSA) signed by keys published at
// <auth url>/.well-known/jwks.json. The browser SDK puts that JWT in
// session.token; the client sends it as `Authorization: Bearer <jwt>`.
export function neonJwksUrl(authUrl) {
  if (!authUrl) throw new Error("NEON_AUTH_URL (or VITE_NEON_AUTH_URL) is not set.");
  return new URL(`${authUrl.replace(/\/+$/, "")}/.well-known/jwks.json`);
}

// `keySource` is anything jose's jwtVerify accepts: a remote JWKS in
// production, a local public key in tests.
export function createAuthMiddleware(keySource) {
  return async function authenticate(req, res, next) {
    const header = req.get("authorization") ?? "";
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match) {
      res.status(401).json({ error: "Missing bearer token." });
      return;
    }
    try {
      const { payload } = await jwtVerify(match[1], keySource, { clockTolerance: 10 });
      if (!payload.sub) throw new Error("Token has no subject.");
      req.userId = String(payload.sub);
      next();
    } catch {
      res.status(401).json({ error: "Invalid or expired session." });
    }
  };
}

export function createNeonAuthMiddleware(authUrl) {
  return createAuthMiddleware(createRemoteJWKSet(neonJwksUrl(authUrl)));
}
