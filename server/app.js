import { existsSync } from "node:fs";
import express from "express";
import cors from "cors";
import {
  MAX_AUDIO_BYTES,
  TranscriptionError,
  buildPrompt,
  createRateLimiter,
  engineLanguage,
  formatForContentType,
  sniffAudioFormat,
} from "./transcribe.js";

const LIMITS = { id: 128, name: 200, icon: 40, color: 40, description: 1000, title: 500, text: 1_000_000, hash: 256 };

class BadRequest extends Error {}

function str(value, max, field, { required = false, fallback = "" } = {}) {
  if (value == null || value === "") {
    if (required) throw new BadRequest(`${field} is required.`);
    return fallback;
  }
  if (typeof value !== "string") throw new BadRequest(`${field} must be a string.`);
  if (value.length > max) throw new BadRequest(`${field} is too long.`);
  return value;
}

function bool(value) {
  return value === true;
}

// Accepts an ISO string; returns a Date or null. Rejects garbage.
function time(value, field) {
  if (value == null || value === "") return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new BadRequest(`${field} is not a valid date.`);
  return d;
}

const BACKPACK_FIELDS = new Set(["id", "name", "icon", "color", "description", "isLocked", "passwordHash", "createdAt", "updatedAt"]);
const NOTE_FIELDS = new Set(["id", "notebookId", "backpackId", "title", "text", "pinned", "redaction", "createdAt", "updatedAt"]);

// Anything the client sent that we don't have a column for is kept in `extra`.
function extraOf(obj, known) {
  const extra = {};
  for (const [k, v] of Object.entries(obj ?? {})) if (!known.has(k)) extra[k] = v;
  const json = JSON.stringify(extra);
  if (json.length > 50_000) throw new BadRequest("Too much extra data.");
  return json;
}

export function parseBackpack(id, body) {
  return {
    id: str(id, LIMITS.id, "id", { required: true }),
    name: str(body?.name, LIMITS.name, "name", { fallback: "Untitled" }).trim() || "Untitled",
    icon: str(body?.icon, LIMITS.icon, "icon", { fallback: "backpack" }),
    color: str(body?.color, LIMITS.color, "color", { fallback: "#a9a5c6" }),
    description: str(body?.description, LIMITS.description, "description"),
    isLocked: bool(body?.isLocked),
    passwordHash: str(body?.passwordHash, LIMITS.hash, "passwordHash") || null,
    createdAt: time(body?.createdAt, "createdAt"),
    updatedAt: time(body?.updatedAt, "updatedAt"),
    extra: extraOf(body, BACKPACK_FIELDS),
  };
}

export function parseNote(id, body) {
  return {
    id: str(id, LIMITS.id, "id", { required: true }),
    backpackId: str(body?.notebookId ?? body?.backpackId, LIMITS.id, "notebookId", { required: true }),
    title: str(body?.title, LIMITS.title, "title", { fallback: "Untitled" }),
    text: str(body?.text, LIMITS.text, "text"),
    pinned: bool(body?.pinned),
    redaction: bool(body?.redaction),
    createdAt: time(body?.createdAt, "createdAt"),
    updatedAt: time(body?.updatedAt, "updatedAt"),
    extra: extraOf(body, NOTE_FIELDS),
  };
}

function iso(d) {
  return d instanceof Date ? d.toISOString() : d ? new Date(d).toISOString() : null;
}

function backpackRow(r) {
  return {
    ...r.extra,
    id: r.id,
    name: r.name,
    icon: r.icon,
    color: r.color,
    description: r.description,
    isLocked: r.is_locked,
    passwordHash: r.password_hash,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

function noteRow(r) {
  return {
    ...r.extra,
    id: r.id,
    notebookId: r.backpack_id,
    title: r.title,
    text: r.body,
    pinned: r.pinned,
    redaction: r.redaction,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

// Last write wins on the client's updatedAt, so a stale write replayed from an
// offline device can't clobber newer data (and can't resurrect a newer delete).
const UPSERT_BACKPACK = `
  INSERT INTO brain_drain.backpacks
    (user_id, id, name, icon, color, description, is_locked, password_hash, extra, created_at, updated_at, deleted_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, COALESCE($10, now()), COALESCE($11, now()), NULL)
  ON CONFLICT (user_id, id) DO UPDATE SET
    name = EXCLUDED.name, icon = EXCLUDED.icon, color = EXCLUDED.color, description = EXCLUDED.description,
    is_locked = EXCLUDED.is_locked, password_hash = EXCLUDED.password_hash, extra = EXCLUDED.extra,
    updated_at = EXCLUDED.updated_at, deleted_at = NULL
  WHERE brain_drain.backpacks.updated_at <= EXCLUDED.updated_at
  RETURNING *`;

const UPSERT_NOTE = `
  INSERT INTO brain_drain.notes
    (user_id, id, backpack_id, title, body, pinned, redaction, extra, created_at, updated_at, deleted_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, COALESCE($9, now()), COALESCE($10, now()), NULL)
  ON CONFLICT (user_id, id) DO UPDATE SET
    backpack_id = EXCLUDED.backpack_id, title = EXCLUDED.title, body = EXCLUDED.body, pinned = EXCLUDED.pinned,
    redaction = EXCLUDED.redaction, extra = EXCLUDED.extra, updated_at = EXCLUDED.updated_at, deleted_at = NULL
  WHERE brain_drain.notes.updated_at <= EXCLUDED.updated_at
  RETURNING *`;

const backpackParams = (userId, b) => [
  userId, b.id, b.name, b.icon, b.color, b.description, b.isLocked, b.passwordHash, b.extra, b.createdAt, b.updatedAt,
];
const noteParams = (userId, n) => [
  userId, n.id, n.backpackId, n.title, n.text, n.pinned, n.redaction, n.extra, n.createdAt, n.updatedAt,
];

async function loadState(db, userId) {
  const [backpacks, notes, settings] = await Promise.all([
    db.query(
      "SELECT * FROM brain_drain.backpacks WHERE user_id = $1 AND deleted_at IS NULL ORDER BY created_at, id",
      [userId]
    ),
    db.query(
      "SELECT * FROM brain_drain.notes WHERE user_id = $1 AND deleted_at IS NULL ORDER BY updated_at DESC, id",
      [userId]
    ),
    db.query("SELECT home_ids, imported_at FROM brain_drain.user_settings WHERE user_id = $1", [userId]),
  ]);
  return {
    backpacks: backpacks.rows.map(backpackRow),
    notes: notes.rows.map(noteRow),
    homeIds: settings.rows[0]?.home_ids ?? null,
    importedAt: iso(settings.rows[0]?.imported_at),
  };
}

function parseHomeIds(value) {
  if (!Array.isArray(value) || value.length > 20) throw new BadRequest("homeIds must be a short array.");
  return value.map((v) => str(v, LIMITS.id, "homeIds[]", { required: true }));
}

async function inTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export function createApp({
  pool,
  authenticate,
  corsOrigins,
  staticDir,
  logger = console,
  transcribe = null,
  transcribeLimiter = createRateLimiter(),
}) {
  const app = express();
  app.disable("x-powered-by");
  app.use(cors({ origin: corsOrigins?.length ? corsOrigins : true }));
  app.use(express.json({ limit: "10mb" }));

  const health = async (_req, res) => {
    try {
      await pool.query("SELECT 1");
      res.json({ ok: true, db: "connected" });
    } catch {
      res.status(503).json({ ok: false, db: "unavailable" });
    }
  };
  app.get("/health", health);
  app.get("/api/health", health);

  const api = express.Router();
  api.use(authenticate);

  api.get("/state", async (req, res) => {
    res.json(await loadState(pool, req.userId));
  });

  api.put("/backpacks/:id", async (req, res) => {
    const b = parseBackpack(req.params.id, req.body);
    const { rows } = await pool.query(UPSERT_BACKPACK, backpackParams(req.userId, b));
    // No row back means our copy is older than what's stored: report the stored one.
    res.json({ applied: rows.length > 0 });
  });

  api.delete("/backpacks/:id", async (req, res) => {
    const id = str(req.params.id, LIMITS.id, "id", { required: true });
    const at = time(req.query.at, "at") ?? new Date();
    await inTransaction(pool, async (db) => {
      await db.query(
        `UPDATE brain_drain.backpacks SET deleted_at = $3, updated_at = $3
         WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL AND updated_at <= $3`,
        [req.userId, id, at]
      );
      await db.query(
        `UPDATE brain_drain.notes SET deleted_at = $3, updated_at = $3
         WHERE user_id = $1 AND backpack_id = $2 AND deleted_at IS NULL AND updated_at <= $3`,
        [req.userId, id, at]
      );
    });
    res.json({ ok: true });
  });

  api.put("/notes/:id", async (req, res) => {
    const n = parseNote(req.params.id, req.body);
    const { rows } = await pool.query(UPSERT_NOTE, noteParams(req.userId, n));
    res.json({ applied: rows.length > 0 });
  });

  api.delete("/notes/:id", async (req, res) => {
    const id = str(req.params.id, LIMITS.id, "id", { required: true });
    const at = time(req.query.at, "at") ?? new Date();
    await pool.query(
      `UPDATE brain_drain.notes SET deleted_at = $3, updated_at = $3
       WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL AND updated_at <= $3`,
      [req.userId, id, at]
    );
    res.json({ ok: true });
  });

  api.put("/settings", async (req, res) => {
    const homeIds = parseHomeIds(req.body?.homeIds);
    await pool.query(
      `INSERT INTO brain_drain.user_settings (user_id, home_ids, updated_at) VALUES ($1, $2::jsonb, now())
       ON CONFLICT (user_id) DO UPDATE SET home_ids = EXCLUDED.home_ids, updated_at = now()`,
      [req.userId, JSON.stringify(homeIds)]
    );
    res.json({ ok: true });
  });

  // One-time (per device) upload of data that used to live only in localStorage.
  // Purely additive: existing rows win, nothing is overwritten or deleted.
  api.post("/import", async (req, res) => {
    const backpacks = Array.isArray(req.body?.backpacks) ? req.body.backpacks : [];
    const notes = Array.isArray(req.body?.notes) ? req.body.notes : [];
    if (backpacks.length > 2000 || notes.length > 20000) throw new BadRequest("Import is too large.");
    const parsedBackpacks = backpacks.map((b) => parseBackpack(b?.id, b));
    const parsedNotes = notes.map((n) => parseNote(n?.id, n));
    const homeIds = req.body?.homeIds == null ? null : parseHomeIds(req.body.homeIds);

    const result = await inTransaction(pool, async (db) => {
      let insertedBackpacks = 0;
      let insertedNotes = 0;
      for (const b of parsedBackpacks) {
        const r = await db.query(
          `INSERT INTO brain_drain.backpacks
             (user_id, id, name, icon, color, description, is_locked, password_hash, extra, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, COALESCE($10, now()), COALESCE($11, $10, now()))
           ON CONFLICT (user_id, id) DO NOTHING`,
          backpackParams(req.userId, b)
        );
        insertedBackpacks += r.rowCount;
      }
      for (const n of parsedNotes) {
        const r = await db.query(
          `INSERT INTO brain_drain.notes
             (user_id, id, backpack_id, title, body, pinned, redaction, extra, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, COALESCE($9, now()), COALESCE($10, $9, now()))
           ON CONFLICT (user_id, id) DO NOTHING`,
          noteParams(req.userId, n)
        );
        insertedNotes += r.rowCount;
      }
      // Home selection only fills in if the account doesn't have one yet.
      await db.query(
        `INSERT INTO brain_drain.user_settings (user_id, home_ids, imported_at) VALUES ($1, COALESCE($2::jsonb, '[]'::jsonb), now())
         ON CONFLICT (user_id) DO UPDATE SET
           imported_at = COALESCE(brain_drain.user_settings.imported_at, now()),
           home_ids = CASE WHEN brain_drain.user_settings.home_ids = '[]'::jsonb AND $2::jsonb IS NOT NULL
                           THEN $2::jsonb ELSE brain_drain.user_settings.home_ids END`,
        [req.userId, homeIds ? JSON.stringify(homeIds) : null]
      );
      return { insertedBackpacks, insertedNotes };
    });
    res.json({ ...result, state: await loadState(pool, req.userId) });
  });

  // Audio upload -> transcript text. Nothing is stored; the client shows the
  // text as an editable preview and only inserts it into a note on request.
  // Order matters: auth and cheap checks run before any audio is buffered.
  api.post(
    "/transcribe",
    (req, res, next) => {
      if (!transcribe) {
        res.status(503).json({ error: "Transcription isn't set up on this server yet." });
        return;
      }
      if (!transcribeLimiter(req.userId)) {
        res.status(429).json({ error: "Too many uploads. Wait a minute and try again." });
        return;
      }
      req.audioFormat = formatForContentType(req.get("content-type"));
      if (!req.audioFormat) {
        res.status(415).json({ error: "Upload an MP3, M4A, or WAV file." });
        return;
      }
      next();
    },
    express.raw({ type: () => true, limit: MAX_AUDIO_BYTES }),
    async (req, res) => {
      const audio = req.body;
      if (!Buffer.isBuffer(audio) || audio.length === 0) throw new BadRequest("The audio file is empty.");
      if (sniffAudioFormat(audio) !== req.audioFormat) {
        res.status(415).json({ error: "That file doesn't look like a valid MP3, M4A, or WAV." });
        return;
      }
      const selection = typeof req.query.language === "string" ? req.query.language : "";
      const language = engineLanguage(selection);
      if (language === null) throw new BadRequest("Unknown language.");
      const lyrics = req.query.lyrics === "1";

      let text;
      try {
        text = await transcribe({ audio, format: req.audioFormat, language, prompt: buildPrompt({ selection, lyrics }) });
      } catch (err) {
        // Log the reason only, never the audio or transcript.
        logger.error("[transcribe] failed:", err instanceof TranscriptionError ? err.message : "unexpected error");
        res.status(502).json({ error: "Transcription failed. Try again in a moment." });
        return;
      }
      res.json({ text: text.trim() });
    }
  );

  app.use("/api", api);

  // Production: serve the built SPA from the same origin as the API.
  if (staticDir && existsSync(staticDir)) {
    app.use(express.static(staticDir, { index: false, maxAge: "1h" }));
    app.get("/{*splat}", (_req, res) => res.sendFile("index.html", { root: staticDir }));
  }

  // Express 5 forwards rejected promises from async handlers here.
  app.use((err, _req, res, _next) => {
    if (err instanceof BadRequest) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err?.type === "entity.too.large") {
      res.status(413).json({ error: "Request is too large." });
      return;
    }
    logger.error("[api] unexpected error:", err?.message ?? err);
    res.status(500).json({ error: "Something went wrong on the server." });
  });

  return app;
}
