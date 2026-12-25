/*
 * A note with a draft. Typing keeps a draft in the widget's state and never changes the note; Save makes the draft the
 * note, and Discard drops it. A note saved somewhere else while a draft is unsaved is shown beside it, before or after a
 * reload: the typed text stays on screen, and the person decides which of the two to keep. This is the lifecycle
 * `src/editor.ts` runs over the node's draft store, carried here over widget state, which is what a frame can reach.
 */
const WORDS = {
  vi: {
    untitled: "Ghi chú",
    note: "Nội dung",
    save: "Lưu",
    discard: "Bỏ thay đổi",
    elsewhere: "Bản được lưu ở nơi khác:",
    status: {
      unsaved: "Đã giữ bản nháp. Chưa lưu vào ghi chú.",
      saving: "Đang lưu…",
      saved: "Đã lưu.",
      discarded: "Đã bỏ thay đổi.",
      conflict: "Ghi chú đã được lưu ở nơi khác. Chữ bạn gõ vẫn còn đây; bấm Lưu để ghi đè, hoặc Bỏ thay đổi để dùng bản kia.",
      tooLarge: "Ghi chú dài quá nên không giữ được bản nháp. Bấm Lưu để không mất khi tải lại.",
      saveTooLarge: "Chưa lưu được vì ghi chú dài quá. Chữ bạn gõ vẫn còn đây; hãy rút ngắn rồi lưu lại.",
      notKept: "Chưa giữ được bản nháp. Chữ bạn gõ vẫn còn đây; bấm Lưu để thử lại.",
      notSaved: "Chưa lưu được. Chữ bạn gõ vẫn còn đây; bấm Lưu để thử lại.",
      notDiscarded: "Chưa bỏ được thay đổi. Hãy thử lại.",
    },
    summary: (title, length, unsaved) => `${title}: ghi chú ${String(length)} ký tự${unsaved ? ", có thay đổi chưa lưu" : ""}`,
  },
  en: {
    untitled: "Note",
    note: "Text",
    save: "Save",
    discard: "Discard changes",
    elsewhere: "Saved elsewhere:",
    status: {
      unsaved: "Draft kept. The note is not saved yet.",
      saving: "Saving…",
      saved: "Saved.",
      discarded: "Changes discarded.",
      conflict: "The note was saved elsewhere. What you typed is still here; press Save to replace it, or Discard changes to use it.",
      tooLarge: "This note is too long to keep a draft. Press Save so a reload does not lose it.",
      saveTooLarge: "Not saved: the note is too long. What you typed is still here; shorten it and save again.",
      notKept: "The draft could not be kept. What you typed is still here; press Save to try again.",
      notSaved: "Not saved. What you typed is still here; press Save to try again.",
      notDiscarded: "The changes could not be discarded. Try again.",
    },
    summary: (title, length, unsaved) => `${title}: a note of ${String(length)} characters${unsaved ? ", with unsaved changes" : ""}`,
  },
};
let TEXT = WORDS.en;

/* The draft is kept after a pause in typing, at this interval while there is no pause, and as the person leaves. A host
 * takes a limited number of messages from a frame, so it is not written for every key. */
const PAUSE_MS = 400;
const LONGEST_MS = 3_000;

/* A short mark of a saved text (FNV-1a), so a draft can say which note it was typed over without keeping a copy. */
function mark(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return `${String(text.length)}.${(hash >>> 0).toString(36)}`;
}

/* The app's language, or the browser's on a host that does not say. */
function useLanguage(tag) {
  const language = String(tag || navigator.language).toLowerCase().startsWith("vi") ? "vi" : "en";
  TEXT = WORDS[language];
  document.documentElement.lang = language;
}

const root = document.getElementById("root");

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function applyAppearance(snapshot) {
  if (!snapshot) return;
  const color = snapshot.tokens.color;
  const variables = {
    "--w-surface": color.card,
    "--w-text": color.text,
    "--w-muted": color.textMuted,
    "--w-line": color.border,
    "--w-accent": color.accent,
    "--w-on-accent": color.onAccent,
    "--w-focus": color.focus,
  };
  for (const [name, value] of Object.entries(variables)) {
    if (value) document.documentElement.style.setProperty(name, value);
  }
  document.documentElement.style.colorScheme = snapshot.scheme;
}

function start() {
  const runtime = window.clarkcantWidget;
  if (runtime === undefined || runtime.status() !== "ready") {
    if (window.__clarkcantBridgeError) root.textContent = String(window.__clarkcantBridgeError);
    else setTimeout(start, 20);
    return;
  }
  const api = runtime.api();

  const heading = element("h1");
  const label = element("label");
  const caption = element("span");
  const input = element("textarea");
  input.maxLength = 10000;
  label.append(caption, input);
  const saveButton = element("button");
  saveButton.type = "button";
  saveButton.setAttribute("data-note-save", "");
  const discardButton = element("button");
  discardButton.type = "button";
  discardButton.className = "secondary";
  discardButton.setAttribute("data-note-discard", "");
  const actions = element("div");
  actions.className = "actions";
  actions.append(saveButton, discardButton);
  const status = element("p");
  status.setAttribute("role", "status");
  const elsewhere = element("section");
  elsewhere.setAttribute("data-note-conflict", "");
  const elsewhereCaption = element("p");
  const newer = element("p");
  newer.className = "newer";
  elsewhere.append(elsewhereCaption, newer);
  root.replaceChildren(heading, label, actions, status, elsewhere);

  /* The note and its draft, as the node holds them. */
  const saved = () => (typeof api.state.get().body === "string" ? api.state.get().body : "");
  const draft = () => (typeof api.state.get().draft === "string" ? api.state.get().draft : undefined);

  /* The mark of the note the held draft was typed over. A draft that does not say is taken to be over the note now. */
  const draftBase = () => (typeof api.state.get().draftBase === "string" ? api.state.get().draftBase : mark(saved()));

  /*
   * `typed`: the text on screen is the person's and not saved, typed here or found as a draft when this view opened;
   * nothing written elsewhere replaces it. `base` marks the note it was typed over, `seen` the note last shown.
   */
  let typed = false;
  let base = mark("");
  let seen = mark("");
  let conflict = false;
  let notice = "";
  let writing = false;
  let pause;
  let longest;
  let pressedOn;
  let turn = Promise.resolve();
  let published = "";

  const title = () => String(api.props.read().title || TEXT.untitled);

  /* What changes as the person works. The fixed words are `relabel`'s, so a press never lands on a replaced label. */
  const show = () => {
    discardButton.disabled = input.value === saved() && draft() === undefined;
    status.textContent = notice === "" ? "" : TEXT.status[notice];
    status.setAttribute("data-note-status", notice);
    elsewhere.hidden = !conflict;
    newer.textContent = conflict ? saved() : "";
  };
  const publish = () => {
    // Said once the typing pauses, not at each write made while it goes on.
    if (pause !== undefined) return;
    const summary = TEXT.summary(title(), input.value.length, input.value !== saved());
    if (summary === published) return;
    published = summary;
    api.semantic.publish(summary, []);
  };
  const relabel = () => {
    heading.textContent = title();
    caption.textContent = TEXT.note;
    saveButton.textContent = TEXT.save;
    discardButton.textContent = TEXT.discard;
    elsewhereCaption.textContent = TEXT.elsewhere;
    show();
    publish();
  };

  /* Bring the screen up to what the node holds. The person's unsaved text is never replaced. */
  const follow = () => {
    const note = mark(saved());
    // The note was saved elsewhere and the draft went with it, so the text on screen has to be kept again.
    const dropped = typed && note !== seen && draft() === undefined && input.value !== saved();
    seen = note;
    if (!typed) {
      input.value = draft() ?? saved();
      base = draft() === undefined ? note : draftBase();
      conflict = false;
      if (notice === "conflict" || (notice === "unsaved" && input.value === saved())) notice = "";
      if (notice === "" && input.value !== saved()) notice = "unsaved";
    }
    if (note !== base) {
      if (saved() === input.value) {
        if (typed) notice = "saved";
        typed = false;
        conflict = false;
        base = note;
      } else {
        conflict = true;
        // A draft that could not be kept is the more urgent thing to say; the other note is shown either way.
        if (notice !== "tooLarge" && notice !== "notKept") notice = "conflict";
      }
    }
    show();
    publish();
    // Only while the node holds no draft, so a newer one written meanwhile is not replaced.
    if (dropped) inTurn(() => (draft() === undefined ? keepDraft(false) : undefined));
  };

  /* One write at a time, each at the revision the one before it left. Answers the host's reason when it refuses. */
  const write = async (patch) => {
    writing = true;
    try {
      await api.state.update(api.state.revision(), patch);
      return undefined;
    } catch (error) {
      return String(error?.message ?? error);
    } finally {
      writing = false;
    }
  };
  const inTurn = (task) => {
    turn = turn.then(task).catch(() => undefined);
  };

  /* Keep what is typed as the draft. The note itself is not touched. */
  async function keepDraft(again = true) {
    if (!typed) return;
    const text = input.value;
    const next = text === saved() ? null : text;
    const refused = next === (draft() ?? null) ? undefined : await write({ draft: next, draftBase: next === null ? null : base });
    if (refused !== undefined) notice = refused.startsWith("STATE_TOO_LARGE") ? "tooLarge" : "notKept";
    // While the typing goes on the status stays quiet; the write after the pause says the draft is kept.
    else if (input.value === text && pause === undefined) notice = next === null ? "" : "unsaved";
    else if (notice === "tooLarge" || notice === "notKept") notice = "";
    follow();
    // Refused only because something else was written first: keep it at the revision the node holds now.
    if (again && refused?.startsWith("STATE_REVISION_STALE")) await keepDraft(false);
  }

  /* `onScreen` marks the note that was shown when Save was pressed: the only one this press may replace. */
  async function saveNote(onScreen) {
    const text = input.value;
    // Saved elsewhere and not on screen at the press: show it first, so replacing it is the person's choice.
    if (mark(saved()) !== onScreen && saved() !== text) {
      follow();
      if (typed) schedule();
      return;
    }
    notice = "saving";
    show();
    const refused = await write({ body: text, draft: null, draftBase: null });
    if (refused === undefined) {
      typed = input.value !== text;
      base = mark(text);
      conflict = false;
      notice = "saved";
      if (typed) schedule();
    } else {
      typed = true;
      notice = refused.startsWith("STATE_TOO_LARGE") ? "saveTooLarge" : "notSaved";
    }
    follow();
  }

  async function discardDraft() {
    const text = input.value;
    const refused = draft() === undefined ? undefined : await write({ draft: null, draftBase: null });
    if (refused !== undefined) notice = "notDiscarded";
    else if (input.value === text) {
      typed = false;
      conflict = false;
      notice = "discarded";
    }
    follow();
  }

  function stopTimers() {
    clearTimeout(pause);
    clearTimeout(longest);
    pause = longest = undefined;
  }
  function keepNow() {
    stopTimers();
    // The summary is said here too, for a pause that finds nothing left to write.
    inTurn(() => keepDraft().then(publish));
  }
  function schedule() {
    clearTimeout(pause);
    pause = setTimeout(keepNow, PAUSE_MS);
    longest ??= setTimeout(() => {
      longest = undefined;
      inTurn(() => keepDraft());
    }, LONGEST_MS);
  }

  input.addEventListener("input", () => {
    typed = true;
    if (!conflict && notice !== "tooLarge" && notice !== "notKept") notice = "";
    show();
    schedule();
  });
  input.addEventListener("blur", keepNow);
  // On a reload or a close, this is the event from which a frame's write still reaches the host.
  window.addEventListener("beforeunload", keepNow);
  /* Read as the press begins: pressing takes the focus from the text, and the write made then may find a newer note. */
  const press = () => {
    pressedOn = seen;
  };
  saveButton.addEventListener("pointerdown", press);
  saveButton.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") press();
  });
  saveButton.addEventListener("click", () => {
    const onScreen = pressedOn ?? seen;
    pressedOn = undefined;
    stopTimers();
    inTurn(() => saveNote(onScreen));
  });
  discardButton.addEventListener("click", () => {
    stopTimers();
    inTurn(discardDraft);
  });

  useLanguage(api.locale?.current());
  api.locale?.subscribe((tag) => {
    useLanguage(tag);
    relabel();
  });
  applyAppearance(api.appearance.current());
  api.appearance.subscribe(applyAppearance);
  api.props.subscribe(relabel);
  // The answer to this view's own write is handled where the write is made.
  api.state.subscribe(() => {
    if (!writing) follow();
  });
  // A draft found on opening is text the person typed and has not saved.
  const found = draft();
  if (found !== undefined && found !== saved()) {
    typed = true;
    input.value = found;
    base = draftBase();
    notice = "unsaved";
  }
  follow();
  relabel();
  new ResizeObserver(() => {
    if (runtime.status() === "ready") api.host.resize({ height: Math.ceil(document.documentElement.scrollHeight) });
  }).observe(document.body);
}

start();
