import { Navigate } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";

export default function ProtectedRoute({ children }) {
  const { isReady, isAuthenticated, canOpenOffline } = useAuth();

  if (!isReady) {
    return null;
  }

  if (!isAuthenticated && !canOpenOffline) {
    return <Navigate to="/login" replace />;
  }

  return children;
}

