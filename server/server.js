import "dotenv/config";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { createNeonAuthMiddleware } from "./auth.js";
import { createPool, migrate } from "./db.js";
import { createOpenAITranscriber } from "./transcribe.js";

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
  // Server-only secret. Never prefix it with VITE_ (that would ship it to the browser).
  transcribe: createOpenAITranscriber((process.env.OPENAI_API_KEY ?? "").trim()),
});

if (!process.env.OPENAI_API_KEY) console.warn("[transcribe] OPENAI_API_KEY is not set; audio upload is disabled.");

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
