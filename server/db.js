import { readFile } from "node:fs/promises";
import pg from "pg";

const { Pool } = pg;

export function createPool(connectionString) {
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set. Add your Neon connection string to .env (see SETUP.md).");
  }
  const needsSsl = /sslmode=(require|verify-full|verify-ca)/.test(connectionString) || /\.neon\.tech/.test(connectionString);
  return new Pool({
    connectionString,
    ssl: needsSsl ? { rejectUnauthorized: true } : undefined,
    max: 5,
    idleTimeoutMillis: 30_000,
  });
}

// Applies server/schema.sql. The file only contains CREATE ... IF NOT EXISTS
// statements, so this never drops or rewrites existing data.
export async function migrate(pool) {
  const sql = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
  await pool.query(sql);
}
