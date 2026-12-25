/*
 * A note that saves itself. Every save names the revision it was typed over, so a note changed elsewhere refuses it
 * rather than being overwritten; the text on screen stays, and the person decides whether to save it over.
 */
const WORDS = {
  vi: {
    untitled: "Ghi chú",
    note: "Nội dung",
    save: "Lưu",
    saving: "Đang lưu…",
    saved: "Đã lưu.",
    refused: "Chưa lưu được: ghi chú đã thay đổi ở nơi khác. Chữ bạn gõ vẫn còn đây; bấm Lưu để ghi đè.",
    summary: (title, length) => `${title}: ghi chú ${String(length)} ký tự`,
  },
  en: {
    untitled: "Note",
    note: "Text",
    save: "Save",
    saving: "Saving…",
    saved: "Saved.",
    refused: "Not saved: the note changed elsewhere. What you typed is still here; press Save to replace it.",
    summary: (title, length) => `${title}: a note of ${String(length)} characters`,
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
  const button = element("button");
  button.type = "button";
  const status = element("p");
  status.setAttribute("role", "status");
  root.replaceChildren(heading, label, button, status);

  /* What the person has typed and the node has not stored: kept on screen whatever the node says. */
  let unsaved = false;
  let saving = false;
  let pause;

  const stored = () => (typeof api.state.get().body === "string" ? api.state.get().body : "");
  const describe = () => {
    const title = String(api.props.read().title || TEXT.untitled);
    heading.textContent = title;
    caption.textContent = TEXT.note;
    button.textContent = TEXT.save;
    api.semantic.publish(TEXT.summary(title, input.value.length), []);
  };
  const follow = () => {
    if (!unsaved) input.value = stored();
  };

  async function save() {
    clearTimeout(pause);
    if (saving || !unsaved) return;
    saving = true;
    const body = input.value;
    status.textContent = TEXT.saving;
    try {
      await api.state.update(api.state.revision(), { body });
      unsaved = input.value !== body;
      status.textContent = TEXT.saved;
      describe();
    } catch {
      // Not retried on its own: saving again replaces the other change, so that is the person's choice.
      status.textContent = TEXT.refused;
      saving = false;
      return;
    }
    saving = false;
    if (unsaved) pause = setTimeout(save, 800);
  }

  input.addEventListener("input", () => {
    unsaved = true;
    status.textContent = "";
    clearTimeout(pause);
    pause = setTimeout(save, 800);
  });
  button.addEventListener("click", () => {
    unsaved = unsaved || input.value !== stored();
    void save();
  });

  useLanguage(api.locale?.current());
  api.locale?.subscribe((tag) => {
    useLanguage(tag);
    status.textContent = "";
    describe();
  });
  applyAppearance(api.appearance.current());
  api.appearance.subscribe(applyAppearance);
  api.props.subscribe(describe);
  api.state.subscribe(follow);
  follow();
  describe();
  new ResizeObserver(() => {
    if (runtime.status() === "ready") api.host.resize({ height: Math.ceil(document.documentElement.scrollHeight) });
  }).observe(document.body);
}

start();
