import "dotenv/config";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { createNeonAuthMiddleware } from "./auth.js";
import { createPool, migrate } from "./db.js";

const PORT = Number(process.env.PORT ?? 3001);
const authUrl = (process.env.NEON_AUTH_URL ?? process.env.VITE_NEON_AUTH_URL ?? "").trim();

const pool = createPool(process.env.DATABASE_URL);

try {
  await migrate(pool);
  console.log("[db] schema ready");
} catch (err) {
  // Keep serving so /health can report the problem; API calls will fail with 500.
  console.error("[db] could not apply schema:", err.message);
}

const app = createApp({
  pool,
  authenticate: createNeonAuthMiddleware(authUrl),
  corsOrigins: (process.env.CORS_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  staticDir: fileURLToPath(new URL("../dist", import.meta.url)),
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
