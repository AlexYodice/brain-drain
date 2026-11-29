import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useAuth } from "../../auth/AuthContext";
import { useBackpacks } from "../BackpackContext";
import { AUDIO_ACCEPT, audioContentType, appendSeparator, formatUploadedTranscript, transcribeAudioFile } from "../audioTranscription";
import Icon from "../Icon";
import { formatLongDate, storageKeyForUser, uid } from "../storage";
import { TRANSCRIBE_LANGUAGES, useDictation } from "../useDictation";
import { IconButton, LockedGate, Sheet, SheetItem, TextButton, TopBar } from "../ui";

const BULLET = "• ";

// Adds a bullet to the start of the caret's line (or removes it if already there).
function toggleBulletAt(text, caret) {
  const lineStart = text.lastIndexOf("\n", caret - 1) + 1;
  if (text.startsWith(BULLET, lineStart)) {
    return { text: text.slice(0, lineStart) + text.slice(lineStart + BULLET.length), caret: caret - BULLET.length };
  }
  return { text: text.slice(0, lineStart) + BULLET + text.slice(lineStart), caret: caret + BULLET.length };
}

function withInterim(text, interim, lyricsLineBreaks) {
  if (!interim) return text;
  if (lyricsLineBreaks) return `${text}${text.endsWith("\n") || !text ? "" : "\n"}${interim}`;
  return `${text}${text && !text.endsWith(" ") && !text.endsWith("\n") ? " " : ""}${interim}`;
}

// Route: /note/new?backpack=<id>[&voice=1] creates; /note/:id edits (autosaves).
export default function NoteScreen() {
  const { id } = useParams();
  return <NoteEditor key={id ?? "new"} id={id} />;
}

function NoteEditor({ id }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { user, backpacks, getBackpack, getNote, createNote, updateNote, appendToNote, deleteNote, isOpenable, unlockForSession } =
    useBackpacks();

  const existing = id ? getNote(id) : null;
  const isNew = !id;
  const draftKey = `${storageKeyForUser(user)}_draft_v1`;
  const savedRef = useRef(false);
  const [draftError, setDraftError] = useState(false);
  const [draft, setDraft] = useState(() => {
    const requested = params.get("backpack");
    if (isNew) {
      try {
        const saved = JSON.parse(localStorage.getItem(draftKey));
        if (saved && !getNote(saved.id)) return saved;
      } catch {
        // An unusable draft does not prevent opening the editor.
      }
    }
    return {
      id: uid(),
      title: "",
      text: "",
      redaction: false,
      backpackId: backpacks.some((b) => b.id === requested) ? requested : null,
    };
  });
  const currentDraft = useRef(draft);

  function updateDraft(transform) {
    const next = transform(currentDraft.current);
    currentDraft.current = next;
    setDraft(next);
    try {
      localStorage.setItem(draftKey, JSON.stringify(next));
      setDraftError(false);
    } catch {
      setDraftError(true);
    }
  }

  function clearDraft() {
    try {
      localStorage.removeItem(draftKey);
    } catch {
      // The stable note ID also prevents a stale draft from being saved twice.
    }
  }

  const [menuOpen, setMenuOpen] = useState(false);
  const textareaRef = useRef(null);
  const { getAccessToken } = useAuth();
  // Audio upload: { status: "loading" | "ready" | "error", fileName, text, error }.
  // The transcript is only a preview until the user taps "Insert into note".
  const [upload, setUpload] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef(null);
  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);
  const uploadAbortRef = useRef(null);
  useEffect(() => () => uploadAbortRef.current?.abort(), []);

  const note = isNew ? draft : existing;
  const backpackId = isNew ? draft.backpackId : existing?.notebookId;
  const backpack = getBackpack(backpackId);

  // useDictation keeps the latest callback in a ref, so this needn't be memoized.
  const dictation = useDictation((chunk) => {
    if (isNew) updateDraft((d) => ({ ...d, text: `${d.text}${chunk}`.replace(/\n{3,}/g, "\n\n") }));
    else appendToNote(id, chunk);
  });
  const { start: startDictation } = dictation;

  // Voice shortcut from Home: try to start listening right away. Browsers that
  // require a tap first (iOS Safari) just stay idle until the mic is tapped.
  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (isNew && params.get("voice") === "1" && !autoStartedRef.current) {
      autoStartedRef.current = true;
      startDictation();
    }
  }, [isNew, params, startDictation]);

  if (!isNew && !existing) {
    return (
      <div className="bp-screen">
        <TopBar left={<IconButton icon="back" label="Back" onClick={() => navigate("/")} />} />
        <p className="bp-empty-title">That note doesn&apos;t exist anymore.</p>
      </div>
    );
  }

  if (!isNew && backpack && !isOpenable(backpack)) {
    return (
      <div className="bp-screen">
        <TopBar left={<IconButton icon="back" label="Back" onClick={() => navigate(-1)} />} />
        <LockedGate backpack={backpack} onUnlock={() => unlockForSession(backpack)} />
      </div>
    );
  }

  function patch(fields) {
    if (isNew) updateDraft((d) => ({ ...d, ...fields }));
    else updateNote(existing.id, fields);
  }

  const canSave = isNew && Boolean(backpack) && (draft.text.trim() || draft.title.trim());

  function handleSave() {
    if (!canSave || savedRef.current) return;
    savedRef.current = true;
    dictation.stop();
    if (createNote(currentDraft.current)) clearDraft();
    navigate(`/b/${draft.backpackId}`, { replace: true });
  }

  function handleBullet() {
    const el = textareaRef.current;
    if (!el || dictation.isRecording) return;
    const next = toggleBulletAt(note.text ?? "", el.selectionStart ?? 0);
    patch({ text: next.text });
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(next.caret, next.caret);
    });
  }

  function handleDelete() {
    setMenuOpen(false);
    if (!confirm("Delete this note?")) return;
    dictation.stop();
    deleteNote(existing.id);
    navigate(-1);
  }

  function pickAudio() {
    setMenuOpen(false);
    dictation.stop();
    fileInputRef.current?.click();
  }

  function handleAudioFile(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) processAudio(file);
  }

  function handleDrop(event) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file) processAudio(file);
  }

  async function processAudio(file) {
    dictation.stop();
    setPreviewUrl(audioContentType(file) && file.size ? URL.createObjectURL(file) : null);
    uploadAbortRef.current?.abort();
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    const { language, lyricsLineBreaks: lyrics } = dictation;
    setUpload({ status: "loading", fileName: file.name, text: "", error: "" });
    try {
      const raw = await transcribeAudioFile(file, { language, lyrics, getAccessToken: () => getAccessToken(user.id), signal: controller.signal });
      if (controller.signal.aborted) return;
      const text = formatUploadedTranscript(raw, { lyrics });
      setUpload({
        status: text ? "ready" : "error",
        fileName: file.name,
        text,
        error: text ? "" : "No words were detected in that file.",
      });
    } catch (err) {
      if (controller.signal.aborted) return;
      setUpload({ status: "error", fileName: file.name, text: "", error: err.message });
    }
  }

  function closeUpload() {
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    setUpload(null);
    setPreviewUrl(null);
  }

  // Adds the reviewed transcript below the existing text. Never replaces it.
  function insertTranscript() {
    const text = upload?.text?.trim();
    if (!text) return;
    if (isNew) updateDraft((d) => ({ ...d, text: `${d.text}${appendSeparator(d.text)}${text}` }));
    else appendToNote(existing.id, `${appendSeparator(existing.text ?? "")}${text}`);
    closeUpload();
  }

  const editorValue = withInterim(note.text ?? "", dictation.interim, dictation.lyricsLineBreaks);

  return (
    <div
      className={`bp-screen bp-note${dragging ? " bp-audio-drag" : ""}`}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false);
      }}
      onDrop={handleDrop}
    >
      {isNew ? (
        <TopBar
          left={<TextButton onClick={() => navigate(-1)}>Back</TextButton>}
          title="New Note"
          right={
            <TextButton variant="pill" onClick={handleSave} disabled={!canSave}>
              Save
            </TextButton>
          }
        />
      ) : (
        <TopBar
          left={<IconButton icon="back" label="Back" onClick={() => navigate(-1)} />}
          right={
            <>
              <IconButton
                icon="pin"
                label={existing.pinned ? "Unpin" : "Pin"}
                active={existing.pinned}
                onClick={() => updateNote(existing.id, { pinned: !existing.pinned })}
              />
              <IconButton icon="dots" label="Note options" onClick={() => setMenuOpen(true)} />
            </>
          }
        />
      )}

      {isNew ? (
        <>
          <input
            className="bp-input"
            placeholder="Title (optional)"
            maxLength={500}
            value={draft.title}
            onChange={(e) => patch({ title: e.target.value })}
          />
          <label className="bp-select">
            {backpack ? (
              <span className="bp-mini-circle" style={{ "--bp-color": backpack.color }}>
                <Icon name={backpack.icon} size={14} strokeWidth={2} />
              </span>
            ) : null}
            <select
              value={draft.backpackId ?? ""}
              onChange={(e) => patch({ backpackId: e.target.value })}
              aria-label="Backpack"
            >
              {!draft.backpackId ? <option value="">Choose a backpack</option> : null}
              {backpacks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <Icon name="chevronDown" size={18} />
          </label>
        </>
      ) : (
        <div className="bp-note-head">
          <input
            className="bp-note-title"
            value={existing.title}
            placeholder="Untitled"
            maxLength={500}
            onChange={(e) => patch({ title: e.target.value })}
            aria-label="Title"
          />
          <div className="bp-note-meta">
            <span>{formatLongDate(existing.createdAt)}</span>
            {backpack ? (
              <span className="bp-chip" style={{ "--bp-color": backpack.color }}>
                <Icon name={backpack.icon} size={12} strokeWidth={2.2} />
                {backpack.name}
              </span>
            ) : null}
          </div>
        </div>
      )}

      {draftError ? <p role="status">This device could not save the draft. Keep this page open.</p> : null}
      {isNew && (draft.title || draft.text) ? (
        <TextButton onClick={() => {
          if (!confirm("Discard this draft?")) return;
          clearDraft();
          navigate("/", { replace: true });
        }}>Discard draft</TextButton>
      ) : null}
      <textarea
        ref={textareaRef}
        className="bp-editor"
        placeholder="Start writing..."
        maxLength={1_000_000}
        value={editorValue}
        onChange={(e) => patch({ text: e.target.value })}
        readOnly={dictation.isRecording}
        aria-label="Note text"
      />

      {dictation.isRecording ? <p className="bp-listening">Listening… tap the mic to stop.</p> : null}

      <div className="bp-redaction">
        <button
          type="button"
          className={`bp-toggle${note.redaction ? " is-on" : ""}`}
          role="switch"
          aria-checked={Boolean(note.redaction)}
          onClick={() => patch({ redaction: !note.redaction })}
        >
          <span className="bp-toggle-track">
            <span className="bp-toggle-thumb" />
          </span>
          Redaction {note.redaction ? "ON" : "OFF"}
        </button>
        {note.redaction ? <span className="bp-redaction-note">Engine not built yet — this only flags the note.</span> : null}
      </div>

      <div className="bp-toolbar" role="toolbar" aria-label="Formatting">
        <button type="button" className="bp-tool" disabled title="Text styles — coming soon" aria-label="Text styles (coming soon)">
          Aa
        </button>
        <IconButton icon="list" label="Bullet list" onClick={handleBullet} disabled={dictation.isRecording} />
        <IconButton icon="image" label="Add image (coming soon)" disabled />
        <IconButton
          icon="mic"
          label={dictation.isRecording ? "Stop voice input" : "Voice input"}
          onClick={dictation.isRecording ? dictation.stop : dictation.start}
          disabled={!dictation.canUseSpeech}
          active={dictation.isRecording}
        />
      </div>

      {!isNew ? (
        <Sheet open={menuOpen} onClose={() => setMenuOpen(false)} title="Note">
          <VoiceSettings dictation={dictation} />
          <SheetItem icon="waveform" onClick={pickAudio}>
            Upload audio
          </SheetItem>
          <SheetItem icon="trash" danger onClick={handleDelete}>
            Delete note
          </SheetItem>
        </Sheet>
      ) : null}
      {isNew ? <VoiceSettingsInline dictation={dictation} onUploadAudio={pickAudio} /> : null}

      <input
        ref={fileInputRef}
        type="file"
        accept={AUDIO_ACCEPT}
        onChange={handleAudioFile}
        hidden
        aria-hidden="true"
        tabIndex={-1}
      />
      <TranscriptPreview
        upload={upload}
        previewUrl={previewUrl}
        onChange={(text) => setUpload((u) => ({ ...u, text }))}
        onInsert={insertTranscript}
        onClose={closeUpload}
        onRetry={pickAudio}
      />
    </div>
  );
}

function TranscriptPreview({ upload, previewUrl, onChange, onInsert, onClose, onRetry }) {
  if (!upload) return null;
  return (
    <Sheet open onClose={upload.status === "ready" ? undefined : onClose} title="Transcript preview">
      <p className="bp-preview-meta">{upload.fileName}</p>
      {previewUrl ? <audio className="bp-audio-player" controls preload="metadata" src={previewUrl} /> : null}
      {upload.status === "loading" ? <p className="bp-listening">Transcribing… this can take a minute.</p> : null}
      {upload.status === "error" ? <p className="bp-preview-error">{upload.error}</p> : null}
      {upload.status === "ready" ? (
        <>
          <textarea
            className="bp-preview-text"
            value={upload.text}
            onChange={(e) => onChange(e.target.value)}
            aria-label="Transcript preview"
          />
          <p className="bp-preview-meta">Edit if needed. It will be added below your note&apos;s text; nothing is replaced.</p>
        </>
      ) : null}
      <div className="bp-preview-actions">
        <TextButton onClick={onClose}>{upload.status === "ready" ? "Discard" : "Cancel"}</TextButton>
        {upload.status === "error" ? (
          <TextButton variant="pill" onClick={onRetry}>
            Choose another file
          </TextButton>
        ) : null}
        {upload.status === "ready" ? (
          <TextButton variant="pill" onClick={onInsert} disabled={!upload.text.trim()}>
            Insert into note
          </TextButton>
        ) : null}
      </div>
    </Sheet>
  );
}

function VoiceSettings({ dictation }) {
  return (
    <div className="bp-voice-settings">
      <label className="bp-field bp-field-compact">
        <span>Voice language</span>
        <select value={dictation.language} onChange={(e) => dictation.setLanguage(e.target.value)}>
          {TRANSCRIBE_LANGUAGES.map((l) => (
            <option key={l.value} value={l.value}>
              {l.label}
            </option>
          ))}
        </select>
      </label>
      <label className="bp-checkbox">
        <input
          type="checkbox"
          checked={dictation.lyricsLineBreaks}
          onChange={(e) => dictation.setLyricsLineBreaks(e.target.checked)}
        />
        <span>Lyrics mode — say &ldquo;new line&rdquo; or pause to break lines</span>
      </label>
    </div>
  );
}

function VoiceSettingsInline({ dictation, onUploadAudio }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="bp-voice-inline">
      <div className="bp-voice-links">
        <button type="button" className="bp-link" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          Voice settings
        </button>
        <button type="button" className="bp-link" onClick={onUploadAudio}>
          Upload audio
        </button>
      </div>
      {open ? <VoiceSettings dictation={dictation} /> : null}
    </div>
  );
}
