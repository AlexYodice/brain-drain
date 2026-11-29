-- Brain Drain schema. Additive and idempotent: run explicitly via npm run db:migrate.
-- Never add DROP / TRUNCATE / destructive ALTERs here. New columns go in as
-- `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`.
--
-- Everything lives in its own schema so it can't collide with Neon Auth's
-- `neon_auth` schema or anything else in `public`.

CREATE SCHEMA IF NOT EXISTS brain_drain;

-- Backpacks (formerly "notebooks"). Ids are generated on the client so the
-- app can work offline and replay writes later.
CREATE TABLE IF NOT EXISTS brain_drain.backpacks (
  user_id       text        NOT NULL,
  id            text        NOT NULL,
  name          text        NOT NULL,
  icon          text        NOT NULL DEFAULT 'backpack',
  color         text        NOT NULL DEFAULT '#a9a5c6',
  description   text        NOT NULL DEFAULT '',
  is_locked     boolean     NOT NULL DEFAULT false,
  password_hash text,
  -- Unknown fields from older local data, kept verbatim so nothing is lost.
  extra         jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  -- Soft delete: rows are tombstoned, never removed.
  deleted_at    timestamptz,
  PRIMARY KEY (user_id, id)
);

-- Notes / pages (formerly "entries"). No FK to backpacks on purpose: older
-- local data can contain notes whose notebook is gone, and those must still
-- import rather than be rejected.
CREATE TABLE IF NOT EXISTS brain_drain.notes (
  user_id     text        NOT NULL,
  id          text        NOT NULL,
  backpack_id text        NOT NULL,
  title       text        NOT NULL DEFAULT 'Untitled',
  body        text        NOT NULL DEFAULT '',
  pinned      boolean     NOT NULL DEFAULT false,
  redaction   boolean     NOT NULL DEFAULT false,
  extra       jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  PRIMARY KEY (user_id, id)
);

CREATE INDEX IF NOT EXISTS notes_user_backpack_idx ON brain_drain.notes (user_id, backpack_id);

CREATE TABLE IF NOT EXISTS brain_drain.user_settings (
  user_id     text        PRIMARY KEY,
  home_ids    jsonb       NOT NULL DEFAULT '[]'::jsonb,
  imported_at timestamptz,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
