import { createAuthClient } from "@neondatabase/neon-js/auth";

// import.meta.env is Vite-only; the process.env fallback lets Node tests load this module.
const RAW_NEON_AUTH_URL = (import.meta.env?.VITE_NEON_AUTH_URL ?? globalThis.process?.env?.VITE_NEON_AUTH_URL ?? "").trim();
const AUTH_ENDPOINT_PREFIX = "api/auth";

function getAuthUrl() {
  if (!RAW_NEON_AUTH_URL) {
    throw new Error("Missing VITE_NEON_AUTH_URL.");
  }
  return RAW_NEON_AUTH_URL;
}

let authClient = null;
let hasLoggedBaseUrl = false;

function getEndpointBaseUrl() {
  const authUrl = getAuthUrl();
  const parsed = new URL(authUrl);
  const pathname = parsed.pathname.replace(/\/+$/, "");
  const basePath = pathname.endsWith(`/${AUTH_ENDPOINT_PREFIX}`) ? pathname : `${pathname}/${AUTH_ENDPOINT_PREFIX}`;
  return new URL(`${basePath.replace(/^\/+/, "")}/`, parsed.origin).toString();
}

function createRequestUrl(pathname) {
  return new URL(pathname.replace(/^\/+/, ""), getEndpointBaseUrl()).toString();
}

const DEBUG_AUTH = Boolean(import.meta.env?.DEV);

function logAuthBaseUrl() {
  if (!DEBUG_AUTH || hasLoggedBaseUrl) return;
  hasLoggedBaseUrl = true;
  console.info("[neon-auth] base URL:", getAuthUrl());
}

function logAuthRequest(label, pathname, details = null) {
  if (!DEBUG_AUTH) return;
  const url = createRequestUrl(pathname);
  if (details) {
    console.info(`[neon-auth] ${label}:`, { url, ...details });
    return;
  }
  console.info(`[neon-auth] ${label}:`, url);
}

function getAuthClient() {
  if (!authClient) {
    logAuthBaseUrl();
    authClient = createAuthClient(getAuthUrl());
  }
  return authClient;
}

function getErrorDetailLines(value, seen = new Set()) {
  if (value == null) return [];
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }
  if (typeof value !== "object") {
    return [String(value)];
  }
  if (seen.has(value)) return [];
  seen.add(value);

  const directKeys = [
    "message",
    "error",
    "error_description",
    "statusText",
    "body",
    "bodyText",
    "details",
    "code",
    "status",
  ];
  const nestedKeys = ["response", "cause", "data"];
  const lines = [];

  for (const key of directKeys) {
    if (key in value) {
      lines.push(...getErrorDetailLines(value[key], seen));
    }
  }

  for (const key of nestedKeys) {
    if (key in value) {
      lines.push(...getErrorDetailLines(value[key], seen));
    }
  }

  if (lines.length === 0) {
    try {
      return [JSON.stringify(value)];
    } catch {
      return [];
    }
  }

  return lines;
}

function getErrorMessage(error, fallback) {
  const details = [...new Set(getErrorDetailLines(error))].filter(Boolean);
  return details[0] || fallback;
}

// Errors keep the HTTP status and Neon error code so callers can tell
// "the server said no" (4xx) apart from "couldn't reach the server".
export class NeonAuthError extends Error {
  constructor(message, { status = null, code = null } = {}) {
    super(message);
    this.name = "NeonAuthError";
    this.status = typeof status === "number" ? status : null;
    this.code = typeof code === "string" ? code : null;
  }

  get isNetworkError() {
    return this.status == null;
  }
}

// The SDK throws Error(body.message) with only .status, dropping Neon's
// `code`. Recover it from Neon's messages (as returned by the live service).
const CODE_BY_MESSAGE = {
  "invalid email or password": "INVALID_EMAIL_OR_PASSWORD",
  "invalid token": "INVALID_TOKEN",
  "invalid origin": "INVALID_ORIGIN",
  "invalid callbackurl": "INVALID_CALLBACKURL",
  "session challenge cookie not found": "SESSION_CHALLENGE_COOKIE_NOT_FOUND",
  "verification not found": "VERIFICATION_NOT_FOUND",
};

function toNeonAuthError(source, fallbackMessage) {
  if (source instanceof NeonAuthError) return source;
  const message = getErrorMessage(source, fallbackMessage);
  return new NeonAuthError(message, {
    status: source?.status ?? source?.response?.status,
    code: source?.code ?? source?.error?.code ?? CODE_BY_MESSAGE[message.trim().toLowerCase()],
  });
}

async function unwrap(resultPromise, fallbackMessage) {
  let result;
  try {
    result = await resultPromise;
  } catch (error) {
    if (DEBUG_AUTH) console.error("[neon-auth] request threw:", error);
    throw toNeonAuthError(error, fallbackMessage);
  }
  if (result?.error) {
    if (DEBUG_AUTH) console.error("[neon-auth] request failed:", result.error);
    throw toNeonAuthError(result.error, fallbackMessage);
  }
  return result?.data ?? null;
}

export function looksLikeJwt(token) {
  return typeof token === "string" && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(token);
}

function normalizeSession(data) {
  const session = data?.session ?? data ?? null;
  const user = data?.user ?? session?.user ?? null;
  const accessToken = session?.token ?? session?.access_token ?? data?.token ?? null;
  const refreshToken = session?.refreshToken ?? session?.refresh_token ?? data?.refresh_token ?? null;

  if (!accessToken) return null;
  return {
    ...session,
    access_token: accessToken,
    refresh_token: refreshToken,
    user,
  };
}

// The only source of an API-usable token: get-session responds with
// { session, user } and a `set-auth-jwt` header, which the SDK copies into
// session.token. Responds with null when signed out.
export async function neonGetSession() {
  logAuthRequest("get-session", "get-session");
  const data = await unwrap(getAuthClient().getSession(), "Failed to load auth session.");
  if (!data?.session || !data?.user) return null;
  const session = normalizeSession(data);
  if (session && !looksLikeJwt(session.access_token) && DEBUG_AUTH) {
    console.warn("[neon-auth] get-session returned no JWT; API calls will be rejected. Is the JWT plugin enabled for Neon Auth?");
  }
  return session;
}

export async function neonSignUp(email, password, name = "") {
  logAuthRequest("sign-up/email", "sign-up/email", {
    payloadKeys: ["email", "password", "name"],
  });
  const data = await unwrap(
    getAuthClient().signUp.email({
      email,
      password,
      name: name || email?.split("@")?.[0] || "User",
    }),
    "Sign up failed."
  );
  return normalizeSession(data) ?? data;
}

export async function neonSignIn(email, password) {
  logAuthRequest("sign-in/email", "sign-in/email", {
    payloadKeys: ["email", "password"],
  });
  const data = await unwrap(getAuthClient().signIn.email({ email, password }), "Sign in failed.");
  const session = normalizeSession(data);
  if (!session) {
    throw new Error("Sign in succeeded but no session was returned.");
  }
  return session;
}

export async function neonSignInWithProvider(provider, callbackURL, errorCallbackURL) {
  logAuthRequest("sign-in/social", "sign-in/social", {
    provider,
    callbackURL,
    errorCallbackURL,
  });
  // On success the browser is redirected to the provider, then back to
  // callbackURL with ?neon_auth_session_verifier=..., which getSession() consumes.
  return unwrap(
    getAuthClient().signIn.social({
      provider,
      callbackURL,
      errorCallbackURL,
    }),
    "OAuth sign-in failed."
  );
}

export async function neonSignOut() {
  await unwrap(getAuthClient().signOut(), "Sign out failed.");
}

export async function neonSendPasswordReset(email, redirectTo) {
  await unwrap(
    getAuthClient().requestPasswordReset({
      email,
      redirectTo,
    }),
    "Password reset request failed."
  );
}

// `token` comes from the ?token= query param Neon Auth appends to the reset link.
export async function neonUpdatePassword(newPassword, token) {
  await unwrap(
    getAuthClient().resetPassword({
      newPassword,
      token,
    }),
    "Password update failed."
  );
}
