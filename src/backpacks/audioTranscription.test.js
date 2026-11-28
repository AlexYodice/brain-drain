import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { appendSeparator, audioContentType, formatUploadedTranscript } from "./audioTranscription.js";

describe("audio upload helpers", () => {
  test("audioContentType trusts known types and falls back to the extension", () => {
    assert.equal(audioContentType({ name: "song.mp3", type: "audio/mpeg" }), "audio/mpeg");
    assert.equal(audioContentType({ name: "Memo.M4A", type: "" }), "audio/mp4");
    assert.equal(audioContentType({ name: "take.wav", type: "application/octet-stream" }), "audio/wav");
    assert.equal(audioContentType({ name: "clip.ogg", type: "audio/ogg" }), null);
    assert.equal(audioContentType({ name: "notes.txt", type: "text/plain" }), null);
  });

  test("plain mode keeps the transcript as spoken, including Spanglish", () => {
    assert.equal(formatUploadedTranscript("  Hola, I'm going al store mañana. ", { lyrics: false }), "Hola, I'm going al store mañana.");
    assert.equal(formatUploadedTranscript("   ", { lyrics: false }), "");
  });

  test("lyrics mode keeps engine line breaks", () => {
    assert.equal(formatUploadedTranscript("Line one\nLine two", { lyrics: true }), "Line one\nLine two");
  });

  test("lyrics mode honors 'new line' and splits one long line at sentence ends", () => {
    assert.equal(formatUploadedTranscript("first verse new line second verse", { lyrics: true }), "first verse\nsecond verse");
    assert.equal(
      formatUploadedTranscript("Te quiero, baby. You know it's true! ¿Me oyes?", { lyrics: true }),
      "Te quiero, baby.\nYou know it's true!\n¿Me oyes?"
    );
  });

  test("appendSeparator adds below existing text without touching it", () => {
    assert.equal(appendSeparator(""), "");
    assert.equal(appendSeparator("my lyrics"), "\n\n");
    assert.equal(appendSeparator("my lyrics\n"), "\n");
    assert.equal(appendSeparator("my lyrics\n\n"), "");
  });
});
