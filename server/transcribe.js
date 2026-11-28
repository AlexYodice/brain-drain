// Audio -> text for the Note Editor's "Upload audio" option.
// Audio is held in memory for one request only: never written to disk, the
// database, or logs. The OpenAI key stays on the server.

export const MAX_AUDIO_BYTES = 25 * 1024 * 1024; // OpenAI's per-file limit
export const TRANSCRIBE_MODEL = "gpt-4o-transcribe";
const OPENAI_URL = "https://api.openai.com/v1/audio/transcriptions";
const UPSTREAM_TIMEOUT_MS = 120_000;

// Declared Content-Type -> format. Browsers disagree on M4A/WAV names.
const CONTENT_TYPES = {
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/mp4": "m4a",
  "audio/m4a": "m4a",
  "audio/x-m4a": "m4a",
  "audio/wav": "wav",
  "audio/wave": "wav",
  "audio/x-wav": "wav",
  "audio/vnd.wave": "wav",
};

const MIME_FOR = { mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav" };

export class TranscriptionError extends Error {}

export function formatForContentType(header) {
  const type = String(header ?? "").split(";")[0].trim().toLowerCase();
  return CONTENT_TYPES[type] ?? null;
}

// Identify the file from its first bytes, so a renamed file can't pass as audio.
export function sniffAudioFormat(buf) {
  if (!buf || buf.length < 12) return null;
  const ascii = (start, end) => buf.toString("latin1", start, end);
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return "wav";
  if (ascii(4, 8) === "ftyp") return "m4a";
  if (ascii(0, 3) === "ID3") return "mp3";
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return "mp3"; // MPEG frame sync
  return null;
}

const LANGUAGE_PATTERN = /^(?:auto|spanglish|[a-z]{2}(?:-[A-Z]{2})?)$/;

// The editor's language setting ("es-PR", "spanglish", ...) -> ISO-639-1 or
// undefined. Spanglish and Auto are left to the model's auto-detection, which
// copes with mixed speech far better than forcing one language.
export function engineLanguage(selection) {
  if (selection == null || selection === "") return undefined;
  if (typeof selection !== "string" || !LANGUAGE_PATTERN.test(selection)) return null; // invalid
  if (selection === "auto" || selection === "spanglish") return undefined;
  return selection.slice(0, 2);
}

export function buildPrompt({ selection, lyrics }) {
  const parts = ["Transcribe exactly what is said or sung. Do not translate."];
  if (selection === "spanglish") {
    parts.push("The speaker mixes Spanish and English (Spanglish). Keep every word in the language it was spoken.");
  }
  if (lyrics) {
    parts.push("This may be a song. Transcribe the sung lyrics, putting each lyric line on its own line.");
  }
  return parts.join(" ");
}

// Returns async ({ audio, format, language, prompt }) => text.
export function createOpenAITranscriber(apiKey, { fetchImpl = fetch, model = TRANSCRIBE_MODEL } = {}) {
  if (!apiKey) return null;
  return async function transcribe({ audio, format, language, prompt }) {
    const form = new FormData();
    form.append("file", new Blob([audio], { type: MIME_FOR[format] }), `audio.${format}`);
    form.append("model", model);
    form.append("response_format", "json");
    if (language) form.append("language", language);
    if (prompt) form.append("prompt", prompt);

    let res;
    try {
      res = await fetchImpl(OPENAI_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}` },
        body: form,
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
    } catch (err) {
      throw new TranscriptionError(err?.name === "TimeoutError" ? "upstream timeout" : "upstream unreachable");
    }
    if (!res.ok) throw new TranscriptionError(`upstream status ${res.status}`);
    const json = await res.json().catch(() => null);
    if (typeof json?.text !== "string") throw new TranscriptionError("upstream returned no text");
    return json.text;
  };
}

// Small per-user sliding-window limiter (in memory; fine for one server).
export function createRateLimiter({ max = 5, windowMs = 60_000, now = Date.now } = {}) {
  const hits = new Map();
  return function allow(key) {
    const t = now();
    const recent = (hits.get(key) ?? []).filter((at) => t - at < windowMs);
    if (recent.length >= max) {
      hits.set(key, recent);
      return false;
    }
    recent.push(t);
    hits.set(key, recent);
    return true;
  };
}
