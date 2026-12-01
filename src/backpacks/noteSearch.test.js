import assert from "node:assert/strict";
import test from "node:test";
import { searchNotes } from "./noteSearch.js";

const backpacks = [
  { id: "school", name: "School" },
  { id: "archive", name: "Grabaciones" },
  { id: "private", name: "Locked backpack", isLocked: true },
];
const notes = [
  { id: "first", notebookId: "school", title: "Trip planning", text: "Bring water and fruit." },
  { id: "audio", notebookId: "archive", title: "Field recording", text: `${"Background notes. ".repeat(13)}\n\nMañana compramos café en el mercado.` },
  { id: "locked", notebookId: "private", title: "Trip planning", text: "Private phrase about café." },
  { id: "orphan", notebookId: "missing", title: "Trip planning", text: "Private phrase about café." },
];
const canOpen = (backpack) => !backpack.isLocked;

test("search matches backpack names, note titles, and inserted transcript text across backpacks", () => {
  assert.deepEqual(searchNotes(notes, backpacks, "TRIP", canOpen).map(({ id }) => id), ["first"]);
  assert.deepEqual(searchNotes(notes, backpacks, "water", canOpen).map(({ id }) => id), ["first"]);
  const [result] = searchNotes(notes, backpacks, " grabaciones  MANANA cafe ", canOpen);
  assert.equal(result.id, "audio");
  assert.equal(result.backpackName, "Grabaciones");
  assert.match(result.preview, /^….*Mañana compramos café/);
  assert.ok(result.preview.length <= 112);
});

test("search omits notes from inaccessible and missing backpacks", () => {
  assert.deepEqual(searchNotes(notes, backpacks, "private phrase", canOpen), []);
  const unlocked = searchNotes(notes, backpacks, "private phrase", () => true);
  assert.deepEqual(unlocked.map(({ id }) => id), ["locked"]);
});

test("blank queries return no rows and matches are ordered by latest edit", () => {
  const entries = [
    { ...notes[0], updatedAt: "2026-11-01T00:00:00Z" },
    { ...notes[0], id: "newest", updatedAt: "2026-11-02T00:00:00Z" },
  ];
  assert.deepEqual(searchNotes(entries, backpacks, "  ", canOpen), []);
  assert.deepEqual(searchNotes(entries, backpacks, "trip", canOpen).map(({ id }) => id), ["newest", "first"]);
});
