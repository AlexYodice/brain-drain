import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../auth/AuthContext";
import { seedState, storageKeyForUser } from "./storage";

const EMPTY = { notebooks: [], entries: [], homeIds: [], activeNotebookId: null };
const COLLECTIONS = { notebooks: "backpacks", entries: "notes" };

function readCache(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return { state: EMPTY, pending: [] };
    const cache = JSON.parse(raw);
    if (![cache?.state?.notebooks, cache?.state?.entries, cache?.state?.homeIds, cache?.pending].every(Array.isArray)) {
      throw new Error("Invalid recovery data");
    }
    return cache;
  } catch {
    return { state: EMPTY, pending: [], unreadable: true };
  }
}

function afterVersion(base) {
  return new Date(Math.max(Date.now(), base ? Date.parse(base) + 1 : 0)).toISOString();
}

function changesBetween(before, after) {
  const changes = [];

  for (const [field, route] of Object.entries(COLLECTIONS)) {
    const existing = new Map(before[field].map((item) => [item.id, item]));
    for (const item of after[field]) {
      const previous = existing.get(item.id);
      if (item !== previous) {
        const base = previous?.updatedAt ?? null;
        const at = afterVersion(base);
        changes.push({ field, route, id: item.id, base, value: { ...item, updatedAt: at } });
      }
      existing.delete(item.id);
    }
    for (const [id, item] of existing) {
      if (field === "entries" && changes.some((change) => change.field === "notebooks" && change.at && change.id === item.notebookId)) continue;
      const base = item.updatedAt ?? null;
      const at = afterVersion(base);
      const notes = field === "notebooks" ? before.entries.filter((note) => note.notebookId === id)
        .map(({ id, updatedAt }) => ({ id, updatedAt })) : undefined;
      changes.push({ field, route, id, base, at, notes });
    }
  }
  if (after.homeIds !== before.homeIds) {
    const base = before.settingsVersion ?? null;
    changes.push({ field: "homeIds", route: "settings", value: after.homeIds, base, version: afterVersion(base) });
  }
  return changes;
}

function overlay(state, pending) {
  return pending.reduce((current, change) => {
    const { field, id, value } = change;
    if (field === "homeIds") return { ...current, homeIds: value, settingsVersion: change.version };
    const collection = current[field].filter((item) => item.id !== id);
    if (value) collection.unshift(value);
    if (!value && field === "notebooks") {
      return { ...current, notebooks: collection, entries: current.entries.filter((note) => note.notebookId !== id) };
    }
    return { ...current, [field]: collection };
  }, state);
}

function remoteState({ backpacks, notes, homeIds, settingsVersion }, activeNotebookId) {
  return {
    notebooks: backpacks,
    entries: notes,
    homeIds: homeIds ?? backpacks.slice(0, 3).map((backpack) => backpack.id),
    activeNotebookId,
    settingsVersion,
  };
}

export function usePersistence(user) {
  const key = `${storageKeyForUser(user)}_sync_v1`;
  const { getAccessToken } = useAuth();
  const [cache, setCache] = useState(() => readCache(key));
  const current = useRef(cache);
  const [status, setStatus] = useState("Connecting…");
  const [storageError, setStorageError] = useState(false);
  const wake = useRef(null);

  const commit = useCallback((next) => {
    current.current = next;
    setCache(next);
    if (next.unreadable) return false;
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setStorageError(false);
      return true;
    } catch {
      setStorageError(true);
      return false;
    }
  }, [key]);

  const update = useCallback((transform) => {
    const prior = current.current;
    if (prior.unreadable) return;
    const state = transform(prior.state);
    if (state === prior.state) return true;
    const pending = [...prior.pending];
    const changes = changesBetween(prior.state, state);
    for (const change of changes) {
      const last = pending.at(-1);
      if (last?.field === change.field && last?.id === change.id && last.value && change.value && !last.sent) {
        pending[pending.length - 1] = { ...change, base: last.base };
      } else {
        pending.push(change);
      }
    }
    const saved = commit({ ...prior, state: overlay(state, changes), pending });
    if (!prior.conflict) setStatus("Saving…");
    wake.current?.(650);
    return saved;
  }, [commit]);

  useEffect(() => {
    const controller = new AbortController();
    let running = false;
    let timer;

    function schedule(delay = 0) {
      clearTimeout(timer);
      if (!controller.signal.aborted) timer = setTimeout(sync, delay);
    }

    async function sync() {
      if (running || current.current.unreadable) return;
      running = true;
      let nextDelay = 12_000;
      try {
        const token = await getAccessToken(user.id);
        if (!token) throw new Error("Session unavailable");
        async function request(route, method = "GET", body, version) {
          const response = await fetch(`/api/${route}`, {
            method,
            cache: "no-store",
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
              ...(version === undefined ? {} : { "x-brain-drain-base": version ?? "new" }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
          });
          if (method !== "GET" && [400, 413, 422].includes(response.status)) return { applied: false };
          if (!response.ok) throw new Error(`Sync request failed (${response.status})`);
          return response.json();
        }
        while (current.current.pending.length && !controller.signal.aborted) {
          const [change, ...rest] = current.current.pending;
          if (current.current.conflict) {
            setStatus("Sync conflict. This device still has your edits.");
            return;
          }
          if (!change.sent) commit({ ...current.current, pending: [{ ...change, sent: true }, ...rest] });
          const route = change.id ? `${change.route}/${encodeURIComponent(change.id)}` : change.route;
          const result = change.at
            ? await request(`${route}?at=${encodeURIComponent(change.at)}`, "DELETE", change.notes ? { notes: change.notes } : undefined, change.base)
            : await request(route, "PUT", change.id ? change.value : { homeIds: change.value, updatedAt: change.version }, change.base);
          if (controller.signal.aborted) return;
          if (result.applied === false) {
            commit({ ...current.current, conflict: true });
            setStatus("Sync conflict. This device still has your edits.");
            return;
          }
          const { state, pending, recovery } = current.current;
          commit({ state, pending: pending.slice(1), recovery });
        }
        let remote = await request("state");
        if (controller.signal.aborted) return;
        if (!remote.backpacks.length && !remote.notes.length && remote.homeIds == null) {
          const starter = seedState();
          const result = await request("import", "POST", { backpacks: starter.notebooks, homeIds: starter.homeIds });
          if (!result.state) throw new Error("Could not initialize the account");
          remote = result.state;
        }
        if (controller.signal.aborted) return;
        const { pending, state, recovery } = current.current;
        commit({ state: overlay(remoteState(remote, state.activeNotebookId), pending), pending, recovery });
        setStatus(pending.length ? "Saving…" : "Synced");
        if (pending.length) nextDelay = 0;
      } catch {
        if (!controller.signal.aborted) {
          setStatus(current.current.pending.length ? "Changes saved on this device. Waiting to sync." : "Sync unavailable.");
        }
      } finally {
        running = false;
        schedule(nextDelay);
      }
    }

    const resume = () => schedule();
    wake.current = schedule;
    schedule();
    window.addEventListener("online", resume);
    window.addEventListener("focus", resume);
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener("online", resume);
      window.removeEventListener("focus", resume);
    };
  }, [commit, getAccessToken, user.id]);

  const downloadRecovery = useCallback(() => {
    const { state, pending, recovery } = current.current;
    const url = URL.createObjectURL(new Blob([JSON.stringify({ state, pending, recovery }, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "brain-drain-recovery.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }, []);

  const resumeFromServer = useCallback(() => {
    const { state, pending, conflict, recovery = [] } = current.current;
    if (!conflict) return;
    const next = { state, pending: [], recovering: true, recovery: [...recovery, { state, pending }] };
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      setStorageError(true);
      return;
    }
    commit(next);
    setStatus("Loading server copy…");
    wake.current?.();
  }, [commit, key]);

  return {
    downloadRecovery,
    resumeFromServer,
    conflict: Boolean(cache.conflict),
    hasRecovery: Boolean(cache.recovery),
    loading: Boolean(cache.recovering) || (status === "Connecting…" && !cache.state.notebooks.length && !cache.unreadable),
    state: { ...cache.state, unreadable: cache.unreadable },
    update,
    status: cache.unreadable ? "Local recovery data could not be read." : storageError ? "Device storage is unavailable. Keep this page open to sync." : status,
  };
}
