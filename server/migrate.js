// `npm run db:migrate` — applies server/schema.sql (additive, idempotent).
import "dotenv/config";
import process from "node:process";
import { createPool, migrate } from "./db.js";

const pool = createPool(process.env.DATABASE_URL);
try {
  await migrate(pool);
  console.log("[db] schema is up to date (nothing was dropped or reset).");
} catch (err) {
  console.error("[db] migration failed:", err.code ?? err.name);
  process.exitCode = 1;
} finally {
  await pool.end();
}
