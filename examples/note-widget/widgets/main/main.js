/*
 * A note with a draft. Typing keeps a draft in the widget's state and never changes the note; Save makes the draft the
 * note, and Discard drops it. A note saved somewhere else while this one is being typed is shown beside it: the typed
 * text stays on screen, and the person decides which of the two to keep. This is the lifecycle `src/editor.ts` runs
 * over the node's draft store, carried here over widget state, which is what a frame can reach.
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

  /* Whether the person has typed here since the last save or discard, and the saved text that typing started from. */
  let typed = false;
  let base = "";
  let conflict = false;
  let notice = "";
  let writing = false;
  let pause;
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

  /* Bring the screen up to what the node holds. Text being typed here is never replaced. */
  const follow = () => {
    if (!typed) {
      base = saved();
      input.value = draft() ?? base;
      conflict = false;
      if (input.value !== base && notice === "") notice = "unsaved";
      else if (input.value === base && notice === "unsaved") notice = "";
    } else if (saved() !== base) {
      if (saved() === input.value) {
        typed = false;
        conflict = false;
        base = saved();
        notice = "saved";
      } else {
        conflict = true;
        notice = "conflict";
      }
    }
    show();
    publish();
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
    if (next === (draft() ?? null)) return;
    const refused = await write({ draft: next });
    if (refused === undefined) notice = next === null ? "" : "unsaved";
    else notice = refused.startsWith("STATE_TOO_LARGE") ? "tooLarge" : "notKept";
    follow();
    // Refused only because something else was written first: keep it at the revision the node holds now.
    if (again && refused?.startsWith("STATE_REVISION_STALE")) await keepDraft(false);
  }

  async function saveNote() {
    const text = input.value;
    // Saved elsewhere since this was typed, and not yet shown: show it first, so replacing it is the person's choice.
    if (typed && !conflict && saved() !== base && saved() !== text) {
      follow();
      return;
    }
    notice = "saving";
    show();
    const refused = await write({ body: text, draft: null });
    if (refused === undefined) {
      typed = input.value !== text;
      base = text;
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
    const refused = draft() === undefined ? undefined : await write({ draft: null });
    if (refused !== undefined) notice = "notDiscarded";
    else if (input.value === text) {
      typed = false;
      conflict = false;
      notice = "discarded";
    }
    follow();
  }

  function schedule() {
    clearTimeout(pause);
    pause = setTimeout(() => inTurn(() => keepDraft()), 400);
  }

  input.addEventListener("input", () => {
    if (!typed) base = saved();
    typed = true;
    if (!conflict) notice = "";
    show();
    schedule();
  });
  saveButton.addEventListener("click", () => {
    clearTimeout(pause);
    inTurn(saveNote);
  });
  discardButton.addEventListener("click", () => {
    clearTimeout(pause);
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
  follow();
  relabel();
  new ResizeObserver(() => {
    if (runtime.status() === "ready") api.host.resize({ height: Math.ceil(document.documentElement.scrollHeight) });
  }).observe(document.body);
}

start();
