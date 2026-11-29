/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  neonGetSession,
  neonSendPasswordReset,
  neonSignIn,
  neonSignInWithProvider,
  neonSignOut,
  neonSignUp,
  neonUpdatePassword,
} from "./neonAuthClient";
import { describeAuthError } from "./authErrors";

const AuthContext = createContext(null);

// Don't hammer the auth server when iOS fires focus + visibilitychange + pageshow together.
const RESUME_RECHECK_MS = 15_000;
const OFFLINE_USER_KEY = "brain-drain-offline-user";
function offlineUser() {
  try {
    return JSON.parse(sessionStorage.getItem(OFFLINE_USER_KEY));
  } catch {
    return null;
  }
}

function rememberOfflineUser(user) {
  try {
    if (user) sessionStorage.setItem(OFFLINE_USER_KEY, JSON.stringify(user));
    else sessionStorage.removeItem(OFFLINE_USER_KEY);
  } catch {
    // Offline reload requires browser session storage.
  }
}

const VERIFIER_PARAM = "neon_auth_session_verifier";

function hasOAuthVerifierInUrl() {
  return new URLSearchParams(window.location.search).has(VERIFIER_PARAM);
}

// A verifier is single-use. If completing sign-in with it failed, drop it from
// the address bar so a reload doesn't retry the same dead verifier. This only
// cleans our URL; Neon still requires its own challenge cookie for any sign-in.
function removeOAuthVerifierFromUrl() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(VERIFIER_PARAM)) return;
  url.searchParams.delete(VERIFIER_PARAM);
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
}

function userFromSession(session) {
  const user = session?.user;
  if (!user?.id) return null;
  return { id: user.id, email: user.email ?? "", name: user.name ?? "", image: user.image ?? null };
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const [offlineSession, setOfflineSession] = useState(null);
  const [isReady, setIsReady] = useState(false);
  // Why the last automatic sign-in attempt failed, for the login screen to show.
  const [authError, setAuthError] = useState(null);
  const lastCheckRef = useRef(0);
  const [providerAvailability] = useState({
    google: null,
    github: null,
  });

  const user = useMemo(() => userFromSession(session) ?? offlineSession, [session, offlineSession]);

  // Single source of truth: Neon's get-session. It returns the short-lived JWT
  // (session.token, via the set-auth-jwt header) and consumes the
  // ?neon_auth_session_verifier= param after a Google/GitHub redirect.
  //
  // Returns the session, null when signed out, or undefined when the auth
  // server couldn't be reached (state is left alone so a flaky connection
  // doesn't sign anyone out).
  const refreshSession = useCallback(async () => {
    lastCheckRef.current = Date.now();
    const completingOAuth = hasOAuthVerifierInUrl();
    try {
      const fetched = await neonGetSession();
      const next = fetched?.user?.id ? fetched : null;
      setOfflineSession(null);
      rememberOfflineUser(next?.access_token ? userFromSession(next) : null);
      setSession(next);
      if (completingOAuth) {
        removeOAuthVerifierFromUrl();
        if (!next) setAuthError(describeAuthError({ code: "OAUTH_NO_SESSION" }));
      }
      return next;
    } catch (error) {
      if (completingOAuth) {
        removeOAuthVerifierFromUrl();
        setAuthError(describeAuthError(error, { duringOAuth: true }));
      }
      if (error?.isNetworkError || (error?.status ?? 0) >= 500) {
        if (navigator.onLine === false && !completingOAuth) setOfflineSession(offlineUser());
        return undefined;
      }
      // A 4xx from get-session means there's no valid session.
      rememberOfflineUser(null);
      setOfflineSession(null);
      setSession(null);
      return null;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    refreshSession().then((result) => {
      if (cancelled) return;
      if (result === undefined) setAuthError(describeAuthError({ code: "NETWORK" }));
      setIsReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [refreshSession]);

  const clearAuthError = useCallback(() => setAuthError(null), []);

  // iOS Safari freezes background tabs and restores pages from bfcache; the
  // session may have expired or been revoked meanwhile.
  useEffect(() => {
    function onResume(event) {
      if (document.visibilityState === "hidden") return;
      if (!event?.persisted && Date.now() - lastCheckRef.current < RESUME_RECHECK_MS) return;
      refreshSession();
    }
    document.addEventListener("visibilitychange", onResume);
    window.addEventListener("focus", onResume);
    window.addEventListener("pageshow", onResume);
    window.addEventListener("online", refreshSession);
    return () => {
      document.removeEventListener("visibilitychange", onResume);
      window.removeEventListener("focus", onResume);
      window.removeEventListener("pageshow", onResume);
      window.removeEventListener("online", refreshSession);
    };
  }, [refreshSession]);

  // For API calls. The SDK caches the session until shortly before the JWT
  // expires, so this is cheap and always returns a usable token (or null).
  const getAccessToken = useCallback(async (expectedUserId) => {
    const current = await refreshSession();
    if (current === undefined) throw new Error("Can't reach the sign-in service.");
    if (expectedUserId && current?.user?.id !== expectedUserId) return null;
    return current?.access_token ?? null;
  }, [refreshSession]);

  const signIn = useCallback(
    async ({ email, password }) => {
      setAuthError(null);
      await neonSignIn(email, password);
      // The sign-in response carries an opaque session token, not the JWT the
      // API needs, so read the real session back.
      const next = await refreshSession();
      if (!next) {
        // Credentials were accepted but the browser didn't keep Neon's session
        // cookie (typically Safari blocking cross-site cookies).
        throw new Error(describeAuthError({ code: "SESSION_NOT_PERSISTED" }).message);
      }
      return next;
    },
    [refreshSession]
  );

  const signUp = useCallback(
    async ({ email, password }) => {
      const result = await neonSignUp(email, password);
      const next = await refreshSession();
      return next ?? result;
    },
    [refreshSession]
  );

  const signOut = useCallback(async () => {
    try {
      await neonSignOut();
    } catch {
      // Ignore network/auth errors and clear local session either way.
    } finally {
      rememberOfflineUser(null);
      setOfflineSession(null);
      setSession(null);
    }
  }, []);

  const sendPasswordReset = useCallback(async (email) => {
    const redirectTo = `${window.location.origin}/reset-password`;
    await neonSendPasswordReset(email, redirectTo);
  }, []);

  const signInWithProvider = useCallback(
    async (provider) => {
      const normalized = String(provider || "").toLowerCase();
      if (normalized !== "google" && normalized !== "github") {
        throw new Error("Unsupported OAuth provider.");
      }

      const availability = providerAvailability[normalized];
      if (availability === false) {
        throw new Error(`${normalized[0].toUpperCase()}${normalized.slice(1)} sign-in is not configured yet.`);
      }

      setAuthError(null);
      const origin = window.location.origin;
      await neonSignInWithProvider(normalized, `${origin}/`, `${origin}/login`);
    },
    [providerAvailability]
  );

  const resetPassword = useCallback(async (newPassword, token) => {
    if (!token) throw new Error("This reset link is missing its token. Request a new one.");
    await neonUpdatePassword(newPassword, token);
  }, []);

  const value = useMemo(
    () => ({
      session,
      user,
      isReady,
      authError,
      clearAuthError,
      canOpenOffline: Boolean(offlineSession),
      isAuthenticated: Boolean(session?.access_token && user?.id),
      signIn,
      signUp,
      signOut,
      sendPasswordReset,
      signInWithProvider,
      resetPassword,
      refreshSession,
      getAccessToken,
      providerAvailability,
    }),
    [
      session,
      user,
      isReady,
      authError,
      clearAuthError,
      signIn,
      signUp,
      signOut,
      sendPasswordReset,
      signInWithProvider,
      resetPassword,
      refreshSession,
      getAccessToken,
      providerAvailability,
      offlineSession,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider.");
  }
  return ctx;
}
