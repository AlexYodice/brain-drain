import "dotenv/config";
import { spawn } from "node:child_process";
import { open, unlink } from "node:fs/promises";
import { createPool } from "./db.js";

const TABLES = ["backpacks", "notes", "user_settings"];
const [action, filename] = process.argv.slice(2);
const connectionString = action === "restore" ? process.env.RESTORE_DATABASE_URL : process.env.DATABASE_URL;

async function inspect(pool) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const { rows: [schema] } = await client.query("SELECT to_regnamespace('brain_drain') IS NOT NULL AS exists");
    for (const table of TABLES) {
      const { rows: [relation] } = await client.query("SELECT to_regclass($1) IS NOT NULL AS exists", [`brain_drain.${table}`]);
      const count = relation.exists ? (await client.query(`SELECT count(*) AS count FROM brain_drain.${table}`)).rows[0].count : "absent";
      console.log(`${table}: ${count}`);
    }
    await client.query("COMMIT");
    return schema.exists;
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
  }
}

function run(program, args, stdio, connection) {
  const url = new URL(connection);
  const env = {
    ...process.env,
    PGHOST: url.hostname,
    PGPORT: url.port || "5432",
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    ...(url.hostname.endsWith(".neon.tech") ? { PGSSLROOTCERT: "system", PGCHANNELBINDING: "require" } : {}),
    PGSSLMODE: url.hostname.endsWith(".neon.tech") ? "verify-full" : url.searchParams.get("sslmode") ?? "prefer",
  };
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { env, stdio });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`${program} failed (${code})`)));
  });
}

async function main() {
  if (!["inspect", "backup", "restore"].includes(action) || (action !== "inspect" && !filename)) {
    throw new Error("Usage: node server/database-ops.js inspect | backup FILE | restore FILE");
  }
  if (!connectionString) throw new Error(action === "restore" ? "RESTORE_DATABASE_URL is required." : "DATABASE_URL is required.");
  const connection = new URL(connectionString);
  if (action !== "inspect" && connection.hostname.includes("-pooler.")) throw new Error("Use a direct PostgreSQL connection for backup or restore.");
  const pool = createPool(connectionString);
  try {
    const exists = await inspect(pool);
    if (action === "backup") {
      if (!exists) throw new Error("The Brain Drain schema does not exist.");
      const output = await open(filename, "wx", 0o600);
      let complete = false;
      try {
        await run("pg_dump", ["--format=custom", "--schema=brain_drain", "--no-owner", "--no-privileges"], ["ignore", output.fd, "inherit"], connectionString);
        complete = true;
      } finally {
        await output.close();
        if (!complete) await unlink(filename);
      }
    }
    if (action === "restore") {
      if (exists) throw new Error("Restore requires a destination without a Brain Drain schema.");
      // The dump is already schema-scoped. A restore schema filter would omit CREATE SCHEMA.
      await run("pg_restore", ["--single-transaction", "--exit-on-error", "--no-owner", "--no-privileges", "--dbname", decodeURIComponent(connection.pathname.slice(1)), "--", filename], "inherit", connectionString);
      await inspect(pool);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[database]", err.code ?? err.message);
  process.exitCode = 1;
});
