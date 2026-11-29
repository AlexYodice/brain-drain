import { readFile } from "node:fs/promises";
import pg from "pg";

const { Pool } = pg;

export function createPool(connectionString) {
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set. See README.md for Neon setup.");
  }
  const url = new URL(connectionString);
  const neon = url.hostname.endsWith(".neon.tech");
  const sslMode = url.searchParams.get("sslmode");
  if (neon && sslMode === "disable") throw new Error("Neon requires TLS.");
  if (neon) url.searchParams.delete("sslmode");
  return new Pool({
    connectionString: url.toString(),
    ssl: neon ? { rejectUnauthorized: true } : undefined,
    enableChannelBinding: true,
    connectionTimeoutMillis: 10_000,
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
