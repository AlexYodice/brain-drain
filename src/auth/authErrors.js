// Turns Neon Auth error codes into messages a person can act on.
// Codes verified against the live Neon Auth service (Nov 2026):
//   get-session?neon_auth_session_verifier=… without the challenge cookie
//     -> 400 SESSION_CHALLENGE_COOKIE_NOT_FOUND
//   … with the cookie but a used/expired verifier -> 400 VERIFICATION_NOT_FOUND
//   bad email/password -> 401 INVALID_EMAIL_OR_PASSWORD
//   reset link / reset-password with a bad token -> INVALID_TOKEN
// OAuth failures come back to errorCallbackURL as ?error=<code>.

const OAUTH_RETRY =
  "Please try again. If it keeps happening on iPhone, make sure Safari isn't blocking cross-site cookies (Settings › Safari › Prevent Cross-Site Tracking), and open the app at the same address you started from.";

const MESSAGES = {
  SESSION_CHALLENGE_COOKIE_NOT_FOUND: `Google sign-in couldn't be finished because your browser didn't keep the sign-in cookie. This happens when sign-in takes longer than 10 minutes, is started on a different address (for example 127.0.0.1 instead of localhost), or cross-site cookies are blocked. ${OAUTH_RETRY}`,
  VERIFICATION_NOT_FOUND: "That sign-in link has expired or was already used. Please sign in again.",
  OAUTH_FAILED: `Sign-in with Google couldn't be completed. ${OAUTH_RETRY}`,
  OAUTH_NO_SESSION: `Google accepted the sign-in, but no session was created. ${OAUTH_RETRY}`,
  SESSION_NOT_PERSISTED:
    "Your password was accepted, but the browser didn't keep the session. On iPhone, check that Safari isn't blocking cross-site cookies, then try again.",
  NETWORK: "Can't reach the sign-in service right now. Check your connection and try again.",
  INVALID_EMAIL_OR_PASSWORD: "That email and password don't match. Try again or reset your password.",
  INVALID_TOKEN: "This password reset link is invalid or has expired. Request a new one.",
  INVALID_ORIGIN: "This web address isn't allowed to sign in yet. Add it to Neon Auth's trusted domains.",
  INVALID_CALLBACKURL: "This web address isn't allowed to sign in yet. Add it to Neon Auth's trusted domains.",
  // Standard OAuth / better-auth callback codes.
  access_denied: "Google sign-in was cancelled.",
  state_mismatch: `Sign-in expired before it finished. ${OAUTH_RETRY}`,
  please_restart_the_process: `Sign-in expired before it finished. ${OAUTH_RETRY}`,
  invalid_code: `Google sign-in couldn't be verified. ${OAUTH_RETRY}`,
  unable_to_get_user_info: "Google didn't share your account details. Please try again.",
  email_not_found: "Your Google account didn't share an email address, which is required to sign in.",
  account_not_linked: "An account with this email already exists. Sign in with your email and password instead.",
  signup_disabled: "New sign-ups are turned off for this app.",
  internal_server_error: "The sign-in service had a problem. Please try again in a moment.",
};

// Accepts a NeonAuthError, an object with { code, status, message }, or a bare code string.
export function describeAuthError(error, { duringOAuth = false } = {}) {
  const code = typeof error === "string" ? error : error?.code ?? null;
  if (code && MESSAGES[code]) return { code, message: MESSAGES[code] };
  if (code && MESSAGES[code.toLowerCase?.()]) return { code, message: MESSAGES[code.toLowerCase()] };

  // The SDK drops the code for some responses but keeps the HTTP status.
  if (error?.isNetworkError) return { code: "NETWORK", message: MESSAGES.NETWORK };
  if (duringOAuth) {
    const status = error?.status;
    if (status === 400) {
      return {
        code: "OAUTH_VERIFIER_REJECTED",
        message: `Google sign-in couldn't be finished: the sign-in link expired, was already used, or your browser blocked the sign-in cookie. ${OAUTH_RETRY}`,
      };
    }
    return { code: code ?? "OAUTH_FAILED", message: MESSAGES.OAUTH_FAILED };
  }

  if (code) return { code, message: `Sign-in failed (${code}). Please try again.` };
  return { code: "UNKNOWN", message: error?.message || "Something went wrong signing in. Please try again." };
}
