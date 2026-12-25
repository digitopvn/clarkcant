/**
 * The widget `clark widget init` writes for the `blank`, `form` and `dashboard` templates: an entry page, its styles and
 * the code that draws it.
 *
 * Each one draws something as soon as a host loads it, and holds the boot code every frame needs: wait for the bridge
 * the host adds to the page, read props and state through it, follow the host's colours, and ask for the height the
 * content needs. They import nothing, so the folder is the whole widget and it packs as it is.
 */
import type { ScaffoldFile } from "./scaffold.ts";

export const STARTER_TEMPLATES = ["blank", "form", "dashboard"] as const;
export type StarterTemplate = (typeof STARTER_TEMPLATES)[number];

const page = (title: string): string => `<!doctype html>
<html lang="vi">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</title>
    <link rel="stylesheet" href="./main.css" />
  </head>
  <body>
    <main id="root"></main>
    <!-- The host adds the bridge to this page as window.clarkcantWidget; main.js waits for it. -->
    <script type="module" src="./main.js"></script>
  </body>
</html>
`;

const STYLES = `/*
 * main.js sets these from the host's theme. The values here are what shows before the host has said, and on a host that
 * sends no theme.
 */
:root {
  color-scheme: light dark;
  --w-surface: #ffffff;
  --w-text: #18181b;
  --w-muted: #52525b;
  --w-line: #d4d4d8;
  --w-accent: #2563eb;
  --w-on-accent: #ffffff;
  --w-focus: #2563eb;
}
@media (prefers-color-scheme: dark) {
  :root {
    --w-surface: #1f1f23;
    --w-text: #f4f4f5;
    --w-muted: #a1a1aa;
    --w-line: #3f3f46;
    --w-accent: #60a5fa;
    --w-on-accent: #0b1220;
    --w-focus: #93c5fd;
  }
}

* { box-sizing: border-box; }
html, body { margin: 0; }
body { padding: 12px; background: var(--w-surface); color: var(--w-text); font: 14px/1.5 system-ui, sans-serif; }
h1 { margin: 0; font-size: 16px; overflow-wrap: anywhere; }
p { margin: 8px 0 0; }
.muted { color: var(--w-muted); }
label { display: block; margin-top: 8px; }
input {
  display: block;
  width: 100%;
  min-height: 44px;
  padding: 8px 10px;
  border: 1px solid var(--w-line);
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font: inherit;
}
button {
  min-height: 44px;
  margin-top: 12px;
  padding: 0 16px;
  border: 0;
  border-radius: 8px;
  background: var(--w-accent);
  color: var(--w-on-accent);
  font: inherit;
  cursor: pointer;
}
:focus-visible { outline: 2px solid var(--w-focus); outline-offset: 2px; }
ul { margin: 8px 0 0; padding: 0; list-style: none; }
li { display: grid; grid-template-columns: 5rem 1fr 2.5rem; align-items: center; gap: 8px; margin-top: 6px; }
.bar { height: 10px; border-radius: 5px; background: var(--w-accent); }
.value { text-align: right; font-variant-numeric: tabular-nums; }
`;

/** The words each template shows, in Vietnamese and English, chosen by the app's language. */
const WORDS: Record<StarterTemplate, { vi: Record<string, string>; en: Record<string, string> }> = {
  blank: {
    vi: { untitled: "Chưa có tiêu đề", hint: "Sửa widgets/main/main.js để làm widget của bạn." },
    en: { untitled: "No title yet", hint: "Edit widgets/main/main.js to build your widget." },
  },
  form: {
    vi: {
      untitled: "Chưa có tiêu đề",
      field: "Ô",
      save: "Lưu",
      saving: "Đang lưu…",
      saved: "Đã lưu.",
      failed: "Chưa lưu được. Những gì bạn nhập vẫn còn đây.",
    },
    en: {
      untitled: "No title yet",
      field: "Field",
      save: "Save",
      saving: "Saving…",
      saved: "Saved.",
      failed: "Not saved. What you typed is still here.",
    },
  },
  dashboard: {
    vi: { untitled: "Chưa có tiêu đề", series: "Chuỗi", sample: "Dữ liệu mẫu. Hãy thay bằng dữ liệu của bạn." },
    en: { untitled: "No title yet", series: "Series", sample: "Sample data. Replace it with your own." },
  },
};

/** `render(api, props)` and `follow(api)` for each template: everything that differs between them. */
const BODY: Record<StarterTemplate, string> = {
  blank: `function render(api, props) {
  const title = String(props.title || TEXT.untitled);
  root.replaceChildren(element("h1", title), element("p", TEXT.hint, "muted"));
  // What the widget shows, in its own words, so Clark can talk about it.
  api.semantic.publish(title, []);
}

function follow() {}
`,
  form: `const inputs = [];
let status;
let saving = false;

/* The values the node has stored for this widget, shown in the fields the person has not typed in. */
function fill(state) {
  const saved = Array.isArray(state.values) ? state.values : [];
  inputs.forEach((input, index) => {
    if (input.dataset.typed !== "true") input.value = typeof saved[index] === "string" ? saved[index] : "";
  });
}

async function save(api) {
  // One write at a time: the next is planned against the revision this one produces.
  if (saving) return;
  saving = true;
  status.textContent = TEXT.saving;
  const values = inputs.map((input) => input.value);
  try {
    // Resolves once the node has stored it. A refusal (a stale revision, a read-only widget) rejects with its reason.
    await api.state.update(api.state.revision(), { values });
    // What matches the stored value follows the store again; anything typed since stays the person's.
    inputs.forEach((input, index) => {
      if (input.value === values[index]) delete input.dataset.typed;
    });
    status.textContent = TEXT.saved;
  } catch (error) {
    status.textContent = TEXT.failed + " (" + String(error && error.message ? error.message : error) + ")";
  } finally {
    saving = false;
  }
}

function render(api, props) {
  const title = String(props.title || TEXT.untitled);
  const count = Number.isInteger(props.fields) ? Math.min(6, Math.max(1, props.fields)) : 2;
  const typed = inputs.map((input) => (input.dataset.typed === "true" ? input.value : undefined));
  inputs.length = 0;
  const nodes = [element("h1", title)];
  for (let index = 0; index < count; index += 1) {
    const label = element("label", TEXT.field + " " + String(index + 1));
    const input = element("input");
    input.maxLength = 200;
    input.addEventListener("input", () => {
      input.dataset.typed = "true";
    });
    // A sandboxed frame may not submit a <form>, so Enter saves here.
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) save(api);
    });
    if (typed[index] !== undefined) {
      input.value = typed[index];
      input.dataset.typed = "true";
    }
    label.append(input);
    inputs.push(input);
    nodes.push(label);
  }
  const button = element("button", TEXT.save);
  button.type = "button";
  button.addEventListener("click", () => save(api));
  status = element("p", "", "muted");
  status.setAttribute("role", "status");
  nodes.push(button, status);
  root.replaceChildren(...nodes);
  fill(api.state.get());
  api.semantic.publish(title, []);
}

function follow(api) {
  api.state.subscribe(fill);
}
`,
  dashboard: `// Sample numbers so there is something to look at. Replace them with data from your props or your state.
const SAMPLE = [12, 19, 7, 15, 11, 9, 14, 8];

function render(api, props) {
  const title = String(props.title || TEXT.untitled);
  const count = Number.isInteger(props.series) ? Math.min(SAMPLE.length, Math.max(1, props.series)) : 3;
  const list = element("ul");
  for (let index = 0; index < count; index += 1) {
    const value = SAMPLE[index];
    const bar = element("span", "", "bar");
    bar.style.width = String(Math.round((value / Math.max(...SAMPLE)) * 100)) + "%";
    bar.setAttribute("aria-hidden", "true");
    const item = element("li");
    item.append(element("span", TEXT.series + " " + String(index + 1)), bar, element("span", String(value), "value"));
    list.append(item);
  }
  root.replaceChildren(element("h1", title), list, element("p", TEXT.sample, "muted"));
  api.semantic.publish(title + ". " + TEXT.sample, []);
}

function follow() {}
`,
};

function script(template: StarterTemplate): string {
  const words = WORDS[template];
  return `/*
 * Your widget's code.
 *
 * The frame has no network, storage or session of its own. The host adds a bridge to the page, window.clarkcantWidget,
 * and everything the widget reads or asks for goes through it. See the widget developer docs, "Widget SDK surface".
 */
const WORDS = {
  vi: ${JSON.stringify(words.vi)},
  en: ${JSON.stringify(words.en)},
};
let TEXT;

/* The app's language, or the browser's on a host that does not say. */
function useLanguage(tag) {
  const language = String(tag || navigator.language).toLowerCase().startsWith("vi") ? "vi" : "en";
  TEXT = WORDS[language];
  document.documentElement.lang = language;
}
useLanguage();

const root = document.getElementById("root");

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className !== undefined) node.className = className;
  return node;
}

/** The host's colours, so the widget matches the theme it is shown in. main.css holds the fallbacks. */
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

${BODY[template]}
function start() {
  const runtime = window.clarkcantWidget;
  // The bridge, and the host's first message on it, arrive after this script starts.
  if (runtime === undefined || runtime.status() !== "ready") {
    if (window.__clarkcantBridgeError) root.textContent = String(window.__clarkcantBridgeError);
    else setTimeout(start, 20);
    return;
  }
  const api = runtime.api();
  useLanguage(api.locale?.current());
  api.locale?.subscribe((tag) => {
    useLanguage(tag);
    render(api, api.props.read());
  });
  applyAppearance(api.appearance.current());
  api.appearance.subscribe(applyAppearance);
  api.props.subscribe((props) => render(api, props));
  follow(api);
  render(api, api.props.read());
  // The frame opens at the host's height and cannot grow on its own, so ask for the content's height as it changes.
  new ResizeObserver(() => {
    if (runtime.status() === "ready") api.host.resize({ height: Math.ceil(document.documentElement.scrollHeight) });
  }).observe(document.body);
}

start();
`;
}

/** The widget files of one starter template, under the package's `widgets/main/`. */
export function starterWidgetFiles(template: StarterTemplate, name: string): ScaffoldFile[] {
  return [
    { path: "widgets/main/index.html", contents: page(name) },
    { path: "widgets/main/main.css", contents: STYLES },
    { path: "widgets/main/main.js", contents: script(template) },
  ];
}

/** The state each starter template keeps, so the node refuses anything else. */
export function starterStateSchema(template: StarterTemplate): Record<string, unknown> {
  if (template !== "form") return { type: "object", properties: {}, additionalProperties: true };
  return {
    type: "object",
    properties: { values: { type: "array", maxItems: 6, items: { type: "string", maxLength: 200 } } },
    additionalProperties: false,
  };
}
