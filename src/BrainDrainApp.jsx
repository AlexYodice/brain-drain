import { useEffect, useState } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { BackpackProvider, useBackpacks } from "./backpacks/BackpackContext";
import BackpackFormScreen from "./backpacks/screens/BackpackFormScreen";
import BackpackScreen from "./backpacks/screens/BackpackScreen";
import ChooseBackpackScreen from "./backpacks/screens/ChooseBackpackScreen";
import HomeScreen from "./backpacks/screens/HomeScreen";
import ManageHomeScreen from "./backpacks/screens/ManageHomeScreen";
import NoteScreen from "./backpacks/screens/NoteScreen";
import "./backpacks/backpacks.css";

function SyncStatus() {
  const { status, conflict, hasRecovery, downloadRecovery, resumeFromServer } = useBackpacks();
  return (
    <div className="bp-sync-status" hidden={status === "Synced" && !hasRecovery}>
      {status === "Synced" ? null : <div role="status">{status}</div>}
      {conflict || hasRecovery ? <button className="bp-link" onClick={downloadRecovery}>Download recovery copy</button> : null}
      {conflict ? <button className="bp-link" onClick={resumeFromServer}>Use server copy and keep local recovery</button> : null}
    </div>
  );
}
function ReadyRoutes({ children }) {
  const { loading } = useBackpacks();
  return loading ? null : children;
}

export default function BrainDrainApp({ user, onLogout }) {
  const [hasWriter, setHasWriter] = useState(() => !navigator.locks);
  useEffect(() => {
    if (!navigator.locks) return;
    const controller = new AbortController();
    let release;
    navigator.locks.request(`brain-drain-writer-${user.id}`, { signal: controller.signal }, () => {
      setHasWriter(true);
      return new Promise((resolve) => { release = resolve; });
    }).catch((error) => {
      if (error.name !== "AbortError") console.error("Could not open device storage.");
    });
    return () => {
      controller.abort();
      release?.();
    };
  }, [user.id]);

  if (!hasWriter) return <p className="bp-sync-status" role="status">Waiting for the editor. Close any other Brain Drain tabs.</p>;
  return (
    <BackpackProvider key={user.id} user={user} onLogout={onLogout}>
      <div className="bp-app">
        <SyncStatus />
        <ReadyRoutes>
          <Routes>
            <Route index element={<HomeScreen />} />
            <Route path="backpacks" element={<ChooseBackpackScreen />} />
            <Route path="backpacks/new" element={<BackpackFormScreen />} />
            <Route path="home/manage" element={<ManageHomeScreen />} />
            <Route path="b/:id" element={<BackpackScreen />} />
            <Route path="b/:id/edit" element={<BackpackFormScreen />} />
            <Route path="note/new" element={<NoteScreen key="new" />} />
            <Route path="note/:id" element={<NoteScreen />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </ReadyRoutes>
      </div>
    </BackpackProvider>
  );
}
