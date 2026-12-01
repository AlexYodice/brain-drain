import "dotenv/config";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { createNeonAuthMiddleware } from "./auth.js";
import { createPool } from "./db.js";
import { createOpenAITranscriber } from "./transcribe.js";

const PORT = Number(process.env.PORT ?? 3001);
const HOST = process.env.HOST?.trim() || "127.0.0.1";
const authUrl = (process.env.NEON_AUTH_URL ?? process.env.VITE_NEON_AUTH_URL ?? "").trim();

const pool = createPool(process.env.DATABASE_URL);

pool.on("error", (error) => console.error("[db] idle connection failed:", error.code ?? error.name));

const app = createApp({
  pool,
  authenticate: createNeonAuthMiddleware(authUrl),
  corsOrigins: (process.env.CORS_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  staticDir: fileURLToPath(new URL("../dist", import.meta.url)),
  // Server-only secret. Never prefix it with VITE_ (that would ship it to the browser).
  transcribe: createOpenAITranscriber((process.env.OPENAI_API_KEY ?? "").trim()),
});

if (!process.env.OPENAI_API_KEY) console.warn("[transcribe] OPENAI_API_KEY is not set; audio upload is disabled.");

app.listen(PORT, HOST, () => {
  console.log(`Server listening on ${HOST}:${PORT}`);
});
