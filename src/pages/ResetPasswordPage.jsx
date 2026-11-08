import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import AuthShell from "./AuthShell";
import { useAuth } from "../auth/AuthContext";
import { describeAuthError } from "../auth/authErrors";

// Neon Auth's reset email links to its own /reset-password/:token endpoint,
// which redirects here as /reset-password?token=<token> (valid) or
// /reset-password?error=INVALID_TOKEN (expired/used).
function readResetParams(search) {
  const params = new URLSearchParams(search);
  return { token: params.get("token") ?? "", error: params.get("error") ?? "" };
}

export default function ResetPasswordPage() {
  const { resetPassword, isAuthenticated } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  // Captured once; the token is then removed from the address bar.
  const [{ token, error: linkError }] = useState(() => readResetParams(location.search));
  const linkProblem = linkError
    ? describeAuthError(linkError).message
    : !token
      ? "This page needs the link from your password reset email. Request a new one if it expired."
      : "";
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (location.search) navigate({ pathname: location.pathname, search: "" }, { replace: true });
  }, [location.pathname, location.search, navigate]);

  async function handleSubmit(event) {
    event.preventDefault();
    setError("");
    setSuccess("");

    if (!token) {
      setError(linkProblem);
      return;
    }

    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setLoading(true);
    try {
      await resetPassword(password, token);
      setSuccess("Password updated. Redirecting to login...");
      setTimeout(() => navigate("/login", { replace: true }), 1100);
    } catch (err) {
      setError(err?.code ? describeAuthError(err).message : err instanceof Error ? err.message : "Unable to reset password.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthShell
      title="Reset password"
      subtitle="Set a new password for your account."
      footer={
        <>
          {linkProblem ? <Link to="/forgot-password">Send a new link</Link> : null}
          {isAuthenticated ? <Link to="/">Back to app</Link> : <Link to="/login">Back to login</Link>}
        </>
      }
    >
      {linkProblem ? <p className="auth-error">{linkProblem}</p> : null}
      <form className="auth-form" onSubmit={handleSubmit}>
        <label htmlFor="password">New password</label>
        <input
          id="password"
          type="password"
          autoComplete="new-password"
          minLength={8}
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />

        <label htmlFor="confirmPassword">Confirm new password</label>
        <input
          id="confirmPassword"
          type="password"
          autoComplete="new-password"
          minLength={8}
          required
          value={confirmPassword}
          onChange={(event) => setConfirmPassword(event.target.value)}
        />

        {error ? <p className="auth-error">{error}</p> : null}
        {success ? <p className="auth-info">{success}</p> : null}
        <button className="auth-submit" type="submit" disabled={loading || Boolean(linkProblem) || Boolean(success)}>
          {loading ? "Updating..." : "Update password"}
        </button>
      </form>
    </AuthShell>
  );
}

