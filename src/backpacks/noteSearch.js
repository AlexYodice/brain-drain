function normalize(text) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function textPreview(body, matches) {
  const length = 110;
  const firstMatch = matches.reduce((first, index) => index < 0 ? first : Math.min(first, index), Infinity);
  const start = firstMatch < body.length ? Math.max(0, firstMatch - 30) : 0;
  const end = start + length;
  return `${start ? "…" : ""}${body.slice(start, end).trim()}${end < body.length ? "…" : ""}`;
}

export function searchNotes(notes, backpacks, query, isOpenable) {
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];

  const openBackpacks = new Map(backpacks.filter(isOpenable).map((backpack) => [backpack.id, backpack.name]));
  const results = [];
  for (const note of notes) {
    if (!openBackpacks.has(note.notebookId)) continue;
    const backpackName = openBackpacks.get(note.notebookId);
    const title = note.title?.trim() || "Untitled";
    const body = (note.text ?? "").replace(/\s+/g, " ").trim();
    const heading = normalize(`${title} ${backpackName}`);
    const content = normalize(body);
    const matches = terms.map((term) => content.indexOf(term));
    if (!terms.every((term, index) => matches[index] >= 0 || heading.includes(term))) continue;

    results.push({
      id: note.id,
      title,
      backpackName,
      preview: textPreview(body, matches),
      updatedAt: note.updatedAt,
    });
  }

  return results.sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
}
