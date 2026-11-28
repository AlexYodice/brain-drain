import { formatTranscriptChunk } from "./useDictation.js";

// Must match server/transcribe.js.
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
export const AUDIO_ACCEPT = ".mp3,.m4a,.wav,audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/x-wav";

const TYPE_BY_EXTENSION = { mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav" };
const ALLOWED_TYPES = new Set([
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/wav",
  "audio/wave",
  "audio/x-wav",
  "audio/vnd.wave",
]);

// Browsers sometimes report an empty or odd type (especially for .m4a), so fall
// back to the extension. Returns null for anything we don't support.
export function audioContentType(file) {
  const type = (file?.type ?? "").toLowerCase();
  if (ALLOWED_TYPES.has(type)) return type;
  const ext = /\.([a-z0-9]+)$/i.exec(file?.name ?? "")?.[1]?.toLowerCase();
  return TYPE_BY_EXTENSION[ext] ?? null;
}

export async function transcribeAudioFile(file, { language, lyrics, getAccessToken, signal }) {
  const contentType = audioContentType(file);
  if (!contentType) throw new Error("Choose an MP3, M4A, or WAV file.");
  if (file.size > MAX_AUDIO_BYTES) throw new Error("That file is over 25 MB. Try a shorter clip.");
  if (file.size === 0) throw new Error("That file is empty.");

  const token = await getAccessToken();
  if (!token) throw new Error("Your session expired. Sign in again.");

  const query = new URLSearchParams({ language: language ?? "auto" });
  if (lyrics) query.set("lyrics", "1");

  let res;
  try {
    res = await fetch(`/api/transcribe?${query}`, {
      method: "POST",
      headers: { "content-type": contentType, authorization: `Bearer ${token}` },
      body: file,
      signal,
    });
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    throw new Error("Couldn't reach the server. Check your connection and try again.");
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.error ?? "Transcription failed. Try again in a moment.");
  return typeof json?.text === "string" ? json.text : "";
}

// Shapes raw engine text for the preview. Lyrics mode reuses the dictation
// formatter ("new line" commands) and, if the engine gave one long line,
// breaks it at sentence ends so it reads like lyrics.
export function formatUploadedTranscript(text, { lyrics }) {
  const raw = (text ?? "").trim();
  if (!raw) return "";
  if (!lyrics) return raw;
  let out = formatTranscriptChunk(raw, { lyricsLineBreaks: true, pauseMs: null }).trim();
  if (!out.includes("\n")) out = out.replace(/([.!?…])\s+(?=\S)/g, "$1\n");
  return out;
}

// Text to append after an existing note: never replaces, only adds below.
export function appendSeparator(existing) {
  if (!existing) return "";
  if (existing.endsWith("\n\n")) return "";
  return existing.endsWith("\n") ? "\n" : "\n\n";
}
