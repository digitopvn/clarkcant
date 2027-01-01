/*
 * Reference app A, second widget: a document with an outline, comments and versions.
 *
 * Each saved version is a Markdown file this frame writes through `api.artifacts`; widget state holds their references,
 * the comments and the one change of Clark's that waits for a decision. Every state write names the revision it was made
 * from, so two views of one document never overwrite each other silently. The frame never sees a path.
 *
 * Clark acts through the offered actions (`rewrite`, `write`, `comment`), which the host checks and asks this frame to
 * perform. A comment is only a note: its words are drawn and published as data, and nothing here acts on them.
 */

import { chunksOf, decodeText, isFileRef } from "../main/editor-core.js";
import { MAX_BLOCKS, inlineParts, itemsOf, outlineOf, plainBlock, tableRows } from "./blocks.js";
import {
  DOC_LIMITS,
  addComment,
  addReply,
  addRevision,
  changeBlocks,
  findBlock,
  headOf,
  locateChange,
  nextNumber,
  parseBlocks,
  plainDocument,
  readDocumentState,
  resolveAnchor,
  semanticDocument,
  serializeBlocks,
  undoChange,
} from "./document-core.js";
import { docxBytes, MAX_PDF_PAGES, pdfBytes } from "./export-files.js";
import { asChartSource, chartOf, chartRows, chartTable, EMBED_LIMITS, isChartBlock, parseDelimited, tableMarkdown } from "./table-data.js";
import { TEXT } from "./text.js";

const root = document.getElementById("root");

function element(tag, attributes = {}, text) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

function reasonOf(error) {
  const message = error && typeof error.message === "string" ? error.message : String(error);
  return message.slice(0, 300);
}

/** Host colour tokens this editor draws with; the values passed the host's schema, only their names are chosen here. */
const COLOR_TOKENS = {
  canvas: "--doc-canvas",
  card: "--doc-surface",
  code: "--doc-field",
  text: "--doc-text",
  textMuted: "--doc-muted",
  border: "--doc-line",
  accent: "--doc-accent",
  onAccent: "--doc-on-accent",
  focus: "--doc-focus",
  danger: "--doc-danger",
  success: "--doc-success",
  warning: "--doc-warning",
};

function applyAppearance(snapshot) {
  if (snapshot === undefined || snapshot === null) return;
  const style = document.documentElement.style;
  const colors = snapshot.tokens && snapshot.tokens.color ? snapshot.tokens.color : {};
  for (const [token, variable] of Object.entries(COLOR_TOKENS)) {
    const value = colors[token];
    if (typeof value === "string" && value.length <= 64) style.setProperty(variable, value);
  }
  style.setProperty("color-scheme", snapshot.scheme === "dark" ? "dark" : "light");
  document.documentElement.setAttribute("data-scheme", snapshot.scheme === "dark" ? "dark" : "light");
}

/* Not `randomUUID`, which a frame on a page opened over plain HTTP does not have. */
const randomId = () => `c${Array.from(window.crypto.getRandomValues(new Uint8Array(4)), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;

function start() {
  const runtime = window.clarkcantWidget;
  if (runtime === undefined || runtime.status() !== "ready") {
    setTimeout(start, 20);
    return;
  }
  if (root.dataset.drawn === "true") return;
  root.dataset.drawn = "true";
  const api = runtime.api();
  const props = () => api.props.read();
  // The app's language as it is now; on a host that does not say it, the one the widget was placed with, or the browser's.
  const locale = () => (String(api.locale?.current() || props().locale || navigator.language).toLowerCase().startsWith("vi") ? "vi" : "en");
  const t = () => TEXT[locale()];
  const title = () => String(props().title ?? "").trim() || t().documentName;
  document.documentElement.lang = locale();
  applyAppearance(api.appearance.current());
  api.appearance.subscribe(applyAppearance);
  const filesAvailable = api.artifacts.available();

  /* ------------------------------------------------------------ the model */

  let state = readDocumentState(api.state.get());
  /** The state revision what is on screen was read from, or written as. */
  let revision = api.state.revision();
  let blocks = [];
  let current = 0;
  let loading = true;
  /** True when the saved version could not be read: nothing may be written over it. */
  let unreadable = false;
  let working = false;
  let saveState = headOf(state.revisions) === undefined ? "none" : "saved";
  let editing;
  let showResolved = false;
  /** Words typed but not yet added, kept across redraws: the new comment's, and each reply's by comment id. */
  let commentDraft = "";
  const replyDrafts = new Map();
  /** The narrow layout shows one side panel at a time. */
  let panel = "comments";
  let history = false;
  /** The version Clark's waiting change was made from, read once. */
  let beforeText;
  let queue = Promise.resolve();
  let disposed = false;
  let lastPublished = "";

  const readOnly = () => loading || unreadable || !filesAvailable;

  /* ------------------------------------------------------------ markup */

  const heading = element("h1", { "data-doc-title": "" });
  const meta = element("p", { class: "meta", "data-doc-version": "" });
  const titleBox = element("div", { class: "title" });
  titleBox.append(heading, meta);

  const button = (name, label, extra = {}) => element("button", { type: "button", [`data-doc-${name}`]: "", ...extra }, label);
  const historyButton = button("history", "", { "aria-pressed": "false" });
  const outlineButton = button("outline-toggle", "", { class: "narrow-only", "aria-pressed": "false" });
  const commentsButton = button("comments-toggle", "", { "aria-pressed": "true" });
  const undoButton = button("undo", "");
  const openButton = button("open", "");
  const insertButton = button("insert-sheet", "");
  const exportMd = button("export-md", "");
  const exportTxt = button("export-txt", "");
  const exportPdf = button("export-pdf", "");
  const exportDocx = button("export-docx", "");
  const attachButton = button("attach", "");
  /* The four exports sit behind one control; Escape or a choice closes it and gives the focus back. */
  const exportSummary = element("summary", { "data-doc-export": "" });
  const exportList = element("div", { class: "menu-items" });
  exportList.append(exportPdf, exportDocx, exportMd, exportTxt);
  const exportMenu = element("details", { class: "menu" });
  exportMenu.append(exportSummary, exportList);
  const closeExports = () => {
    if (!exportMenu.open) return;
    exportMenu.open = false;
    exportSummary.focus();
  };
  exportMenu.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeExports();
  });
  exportList.addEventListener("click", closeExports);
  const toolbar = element("div", { class: "toolbar", role: "toolbar" });
  toolbar.append(outlineButton, historyButton, commentsButton, undoButton, openButton, insertButton, exportMenu, attachButton);
  const header = element("header", { class: "header" });
  header.append(titleBox, toolbar);

  const status = element("p", { role: "status", "aria-live": "polite", class: "status", "data-doc-status": "idle" });
  const outline = element("nav", { class: "outline", "data-doc-outline": "" });
  const body = element("article", { class: "body", "data-doc-body": "" });
  const side = element("aside", { class: "side", "data-doc-side": "" });
  const layout = element("div", { class: "layout" });
  layout.append(outline, body, side);
  root.append(header, status, layout);

  const say = (kind, message) => {
    status.setAttribute("data-doc-status", kind);
    status.textContent = message;
  };

  /** A refused text, followed by whatever was typed while it was being saved. */
  const both = (refused, newer) => (newer ? `${refused} ${newer}` : refused);

  /** What was said about the last attempt no longer holds once another is made. */
  const retrying = () => {
    if (/^(refused|conflict)$/u.test(status.getAttribute("data-doc-status") ?? "")) say("idle", "");
  };

  /** Two texts put back together can be longer than one comment holds; that is said, never cut. */
  const tooLong = (text) => {
    if (text.trim().length <= DOC_LIMITS.commentChars) return false;
    say("refused", t().commentTooLong(DOC_LIMITS.commentChars));
    return true;
  };

  /* ------------------------------------------------------------ files */

  async function readFile(ref) {
    const parts = [];
    let offset = 0;
    for (;;) {
      const { bytes, eof } = await api.artifacts.read(ref, { offset, length: DOC_LIMITS.chunk });
      parts.push(bytes);
      offset += bytes.byteLength;
      if (offset > DOC_LIMITS.bytes) throw new Error("FILE_TOO_LARGE");
      if (eof || bytes.byteLength === 0) break;
    }
    const text = decodeText(parts);
    if (text === undefined) throw new Error("NOT_UTF8");
    return text;
  }

  const fileName = (extension) => {
    const base = title().replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ").trim().slice(0, 80) || "document";
    return `${base}.${extension}`;
  };

  async function writeFile(content, mimeType, name) {
    const bytes = typeof content === "string" ? new window.TextEncoder().encode(content) : content;
    let ref = await api.artifacts.create({ mimeType, name });
    for (const chunk of chunksOf(bytes, DOC_LIMITS.chunk)) ref = await api.artifacts.write(ref, chunk);
    return api.artifacts.finalize(ref);
  }

  const discard = (ref) => api.artifacts.discard(ref).catch((error) => window.console.warn(`a file the document no longer needs was kept: ${reasonOf(error)}`));

  /* ------------------------------------------------------------ saving */

  const persisted = () => ({ name: title(), revisions: state.revisions, comments: state.comments, pending: state.pending });

  /** One write at a time, each on the revision the screen was built from. */
  const serial = (task) => {
    const next = queue.then(task, task);
    queue = next.catch(() => undefined);
    return next;
  };

  /** Write widget state; false when the host refused it or another view changed it first, and the screen is re-read. */
  async function writeState(patch) {
    try {
      await api.state.update(revision, patch);
      revision = api.state.revision();
      return true;
    } catch (error) {
      const elsewhere = /STALE|REVISION|cũ/iu.test(reasonOf(error));
      await reload();
      say("conflict", elsewhere ? t().changedElsewhere : t().refused(reasonOf(error)));
      return false;
    }
  }

  /**
   * A new version of the text: its file first, then the state that names it. `extra` changes the rest of the state in the
   * same write. Returns false, with the reason said, when nothing was kept.
   */
  function commit(nextBlocks, by, note, extra = {}) {
    return serial(async () => {
      if (readOnly()) return false;
      // Blocks past the most a document holds would be cut off its end, so nothing of the change is written.
      if (nextBlocks.length > MAX_BLOCKS) {
        say("refused", t().tooManyBlocks(MAX_BLOCKS));
        return false;
      }
      saveState = "saving";
      retrying();
      renderHeader();
      let ref;
      try {
        const text = serializeBlocks(nextBlocks);
        if (new window.TextEncoder().encode(text).byteLength > DOC_LIMITS.bytes) throw new Error(t().tooLarge);
        ref = await writeFile(text, "text/markdown", fileName("md"));
      } catch (error) {
        saveState = "unsaved";
        say("refused", t().refused(reasonOf(error)));
        renderHeader();
        return false;
      }
      const pending = extra.pending === undefined ? state.pending : extra.pending;
      const entry = { n: nextNumber(state.revisions), ref, at: new Date().toISOString(), by, note };
      const added = addRevision(state.revisions, entry, pending?.from);
      const patch = { ...persisted(), ...extra, revisions: added.revisions };
      const previous = state;
      state = readDocumentState(patch);
      if (!(await writeState(patch))) {
        void discard(ref);
        return false;
      }
      for (const old of added.dropped) void discard(old.ref);
      blocks = nextBlocks;
      if (previous.pending?.from !== state.pending?.from) beforeText = undefined;
      saveState = "saved";
      render();
      publish();
      return true;
    });
  }

  /** Change the state without a new version of the text: comments, and keeping Clark's change. */
  function saveNotes(extra) {
    return serial(async () => {
      if (readOnly()) return false;
      retrying();
      const patch = { ...persisted(), ...extra };
      state = readDocumentState(patch);
      if (!(await writeState(patch))) return false;
      render();
      publish();
      return true;
    });
  }

  /** Read the saved state again: on mount, and when another view changed it. */
  async function reload() {
    state = readDocumentState(api.state.get());
    revision = api.state.revision();
    beforeText = undefined;
    const head = headOf(state.revisions);
    if (head === undefined) {
      blocks = [];
      saveState = "none";
      unreadable = false;
    } else {
      try {
        blocks = parseBlocks(await readFile(head.ref)).slice(0, MAX_BLOCKS);
        saveState = "saved";
        unreadable = false;
      } catch (error) {
        unreadable = true;
        say("refused", t().loadFailed(reasonOf(error)));
      }
    }
    current = Math.min(current, Math.max(0, blocks.length - 1));
    render();
    publish();
  }

  async function blocksOfRevision(n) {
    if (n === 0) return [];
    const entry = state.revisions.find((candidate) => candidate.n === n);
    if (entry === undefined) return undefined;
    return parseBlocks(await readFile(entry.ref));
  }

  /* ------------------------------------------------------------ view */

  function publish() {
    if (loading) return;
    const next = semanticDocument({
      title: title(),
      blocks,
      current,
      version: headOf(state.revisions)?.n ?? 0,
      comments: state.comments,
      pending: state.pending,
      locale: locale(),
    });
    const key = JSON.stringify(next);
    if (key === lastPublished) return;
    lastPublished = key;
    api.semantic.publish(next.summary, next.selectedIds, next.values);
  }

  function renderHeader() {
    const head = headOf(state.revisions);
    heading.textContent = title();
    const saving = saveState === "saving" ? t().saving : saveState === "unsaved" ? t().unsaved : t().saved;
    meta.textContent = head === undefined ? t().notSavedYet : `${t().version(head.n)} · ${saving}`;
    meta.setAttribute("data-doc-save", saveState);
    const open = state.comments.filter((comment) => !comment.done).length;
    outlineButton.textContent = t().outline;
    historyButton.textContent = t().history;
    historyButton.setAttribute("aria-pressed", String(history));
    commentsButton.textContent = `${t().comments} ${String(open)}`;
    commentsButton.setAttribute("aria-pressed", String(panel === "comments" && !history));
    outlineButton.setAttribute("aria-pressed", String(panel === "outline"));
    undoButton.textContent = t().undo;
    openButton.textContent = t().open;
    insertButton.textContent = t().insertSheet;
    exportSummary.textContent = t().export;
    exportMd.textContent = t().exportMd;
    exportTxt.textContent = t().exportTxt;
    exportPdf.textContent = t().exportPdf;
    exportDocx.textContent = t().exportDocx;
    attachButton.textContent = t().attach;
    toolbar.setAttribute("aria-label", t().tools);
    undoButton.disabled = working || readOnly() || state.revisions.length < 2 || state.pending !== null;
    openButton.disabled = working || readOnly() || state.pending !== null;
    insertButton.disabled = working || readOnly() || state.pending !== null || editing !== undefined;
    const nothing = working || !filesAvailable || blocks.length === 0;
    for (const control of [exportMd, exportTxt, exportPdf, exportDocx, attachButton]) control.disabled = nothing;
    root.setAttribute("data-doc-panel", history ? "history" : panel);
  }

  function renderOutline() {
    const headings = outlineOf(blocks);
    const list = element("ul");
    for (const item of headings) {
      const link = element("button", { type: "button", class: `level-${String(Math.min(item.level, 3))}`, "data-doc-outline-item": String(item.index) }, item.text);
      if (item.index === current) link.setAttribute("aria-current", "true");
      link.addEventListener("click", () => {
        select(item.index);
        body.querySelector(`[data-block='b${String(item.index + 1)}']`)?.focus();
      });
      const line = element("li");
      line.append(link);
      list.append(line);
    }
    outline.setAttribute("aria-label", t().outline);
    outline.replaceChildren(element("h2", {}, t().outline), headings.length === 0 ? element("p", { class: "muted" }, t().noOutline) : list);
  }

  function inline(parent, text) {
    for (const part of inlineParts(text)) {
      if (part.type === "text") parent.append(document.createTextNode(part.text));
      else if (part.type === "bold") parent.append(element("strong", {}, part.text));
      else if (part.type === "italic") parent.append(element("em", {}, part.text));
      else if (part.type === "code") parent.append(element("code", {}, part.text));
      // A link is shown, not followed: the frame may not navigate anywhere.
      else parent.append(element("span", { class: "link", title: part.href }, part.text));
    }
  }

  function drawBlock(entry) {
    if (entry.type === "heading") {
      const node = element(`h${String(Math.min(entry.level + 1, 6))}`, { class: `level-${String(Math.min(entry.level, 3))}` });
      inline(node, entry.source.replace(/^#{1,6}\s+/u, ""));
      return node;
    }
    if (entry.type === "bullets" || entry.type === "numbers") {
      const list = element(entry.type === "bullets" ? "ul" : "ol");
      for (const item of itemsOf(entry)) {
        const line = element("li");
        inline(line, item);
        list.append(line);
      }
      return list;
    }
    if (entry.type === "quote") {
      const quote = element("blockquote");
      inline(quote, itemsOf(entry).join(" "));
      return quote;
    }
    if (entry.type === "table") {
      const [first, ...rest] = tableRows(entry);
      const table = element("table");
      const head = element("tr");
      for (const cell of first ?? []) {
        const th = element("th", { scope: "col" });
        inline(th, cell);
        head.append(th);
      }
      table.append(head);
      for (const cells of rest) {
        const row = element("tr");
        for (const cell of cells) {
          const td = element("td");
          inline(td, cell);
          row.append(td);
        }
        table.append(row);
      }
      const wrap = element("div", { class: "table-wrap" });
      wrap.append(table);
      return wrap;
    }
    if (isChartBlock(entry)) return drawChart(entry);
    if (entry.type === "code") return element("pre", {}, plainBlock(entry));
    if (entry.type === "rule") return element("hr");
    const paragraph = element("p");
    inline(paragraph, entry.source.split("\n").join(" "));
    return paragraph;
  }

  /** A chart block: the table it holds as labelled bars, the figures written out. A table with no figures is a table. */
  function drawChart(entry) {
    const chart = chartOf(chartRows(entry), locale());
    if (chart === undefined) return drawBlock({ type: "table", source: chartTable(entry) });
    const most = Math.max(...chart.points.map((point) => Math.abs(point.value)), 0);
    const table = element("table", { class: "chart", "data-doc-chart": "" });
    table.append(element("caption", {}, chart.title));
    for (const point of chart.points) {
      const row = element("tr");
      const bar = element("td", { class: "bar", "aria-hidden": "true" });
      const fill = element("span", point.value < 0 ? { class: "negative" } : {});
      fill.style.width = `${most === 0 ? 0 : (Math.abs(point.value) / most) * 100}%`;
      bar.append(fill);
      row.append(element("th", { scope: "row" }, point.label), bar, element("td", { class: "figure" }, point.text));
      table.append(row);
    }
    return table;
  }

  /** The banner and struck-through old text above what Clark wrote. */
  function changeBanner() {
    const pending = state.pending;
    const at = locateChange(blocks, pending);
    const box = element("div", { class: "change-actions", "data-doc-change": "" });
    const keep = button("keep", t().keep, { class: "primary" });
    keep.addEventListener("click", () => void keepChange());
    const undo = button("undo-change", t().undoChange);
    undo.addEventListener("click", () => void takeBack());
    keep.disabled = undo.disabled = working;
    box.append(element("span", { class: "change-label" }, pending.removed > 0 ? t().rewritten : t().written), keep, undo);
    return { at, box };
  }

  function beforeBlock() {
    const pending = state.pending;
    if (pending === null || pending.removed === 0) return undefined;
    const box = element("div", { class: "before", "data-doc-before": "" });
    box.append(element("span", { class: "visually-hidden" }, `${t().before}: `));
    if (beforeText === undefined) {
      const from = pending.from;
      beforeText = "";
      void blocksOfRevision(from)
        .then((all) => {
          if (all === undefined || state.pending?.from !== from) return;
          beforeText = all.slice(state.pending.index, state.pending.index + state.pending.removed).map(plainBlock).join("\n");
          renderBody();
        })
        .catch((error) => window.console.warn(`the previous text could not be read: ${reasonOf(error)}`));
    }
    box.append(element("del", {}, beforeText));
    return box;
  }

  /**
   * What the person is typing outlives the text under it: another view can change the document before it is saved. The
   * editor follows its paragraph. When that paragraph was changed or removed, the typed text goes in as a new one at the
   * end, so it never replaces words the person has not seen; an editor nothing was typed in just closes.
   */
  function placeDraft() {
    if (editing === undefined) return;
    if (!editing.insert) {
      if (blocks[editing.index]?.source === editing.before) return;
      const same = blocks.flatMap((entry, index) => (entry.source === editing.before ? [index] : []));
      if (same.length > 0) {
        editing.index = same.sort((a, b) => Math.abs(a - editing.index) - Math.abs(b - editing.index))[0];
        return;
      }
      if (editing.value === editing.before) {
        editing = undefined;
        return;
      }
      editing.insert = true;
      editing.before = "";
    }
    editing.index = blocks.length;
  }

  function editorFor() {
    const box = element("div", { class: "editor", "data-doc-editor": "" });
    const area = element("textarea", { "aria-label": t().source, "data-doc-source": "", rows: String(Math.min(14, editing.value.split("\n").length + 2)) });
    area.value = editing.value;
    area.addEventListener("input", () => {
      editing.value = area.value;
    });
    const format = element("div", { class: "format", role: "group", "aria-label": t().tools });
    const wrap = (mark) => () => {
      const { selectionStart: from, selectionEnd: to, value } = area;
      area.value = `${value.slice(0, from)}${mark}${value.slice(from, to)}${mark}${value.slice(to)}`;
      area.setSelectionRange(from + mark.length, to + mark.length);
      editing.value = area.value;
      area.focus();
    };
    const prefix = (marker) => () => {
      const lines = area.value.split("\n").map((line) => line.replace(/^(#{1,6}\s+|[-*+]\s+)/u, ""));
      const had = area.value.startsWith(marker);
      area.value = had ? lines.join("\n") : lines.map((line) => `${marker}${line}`).join("\n");
      editing.value = area.value;
      area.focus();
    };
    for (const [name, label, act] of [
      ["bold", t().bold, wrap("**")],
      ["italic", t().italic, wrap("*")],
      ["heading", t().heading, prefix("## ")],
      ["list", t().list, prefix("- ")],
    ]) {
      const control = button(`format-${name}`, label);
      control.addEventListener("click", act);
      format.append(control);
    }
    const done = button("done", t().done, { class: "primary" });
    const cancel = button("cancel", t().cancel);
    done.addEventListener("click", () => void finishEditing());
    cancel.addEventListener("click", cancelEditing);
    const actions = element("div", { class: "actions" });
    actions.append(done, cancel);
    area.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cancelEditing();
      } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        void finishEditing();
      }
    });
    box.append(format, area, actions);
    return box;
  }

  function renderBody() {
    const typing = body.querySelector("[data-doc-source]");
    // Kept over a redraw, so a change from elsewhere does not take the caret out of the box.
    const caret = typing !== null && typing === document.activeElement ? [typing.selectionStart, typing.selectionEnd] : undefined;
    placeDraft();
    const nodes = [];
    const change = state.pending === null ? undefined : changeBanner();
    const commentCounts = new Map();
    for (const comment of state.comments.filter((entry) => !entry.done)) {
      const { index } = resolveAnchor(blocks, comment);
      commentCounts.set(index, (commentCounts.get(index) ?? 0) + 1);
    }
    blocks.forEach((entry, index) => {
      if (change !== undefined && change.at === index) {
        const before = beforeBlock();
        if (before !== undefined) nodes.push(before);
      }
      const label = t().block(index + 1, t().kinds[entry.type]);
      const changed = change !== undefined && change.at !== -1 && index >= change.at && index < change.at + state.pending.added;
      const classes = changed ? "block changed" : "block";
      if (editing !== undefined && !editing.insert && editing.index === index) {
        nodes.push(editorFor());
        return;
      }
      const node = element("div", { class: classes, "data-block": `b${String(index + 1)}`, tabindex: "0", role: "group", "aria-label": label });
      node.append(drawBlock(entry));
      const count = commentCounts.get(index);
      if (count !== undefined) node.append(element("span", { class: "mark" }, `${String(count)} ${t().comments.toLowerCase()}`));
      node.addEventListener("focus", () => select(index));
      node.addEventListener("click", () => select(index));
      node.addEventListener("dblclick", () => startEditing(index, false));
      node.addEventListener("keydown", (event) => {
        if (event.target !== node) return;
        if (event.key === "Enter") {
          event.preventDefault();
          startEditing(index, false);
        }
      });
      nodes.push(node);
      if (change !== undefined && change.at !== -1 && index === change.at + state.pending.added - 1) nodes.push(change.box);
    });
    // A change whose text is gone (edited since) still waits for its answer.
    if (change !== undefined && (change.at === -1 || state.pending.added === 0)) nodes.unshift(change.box);
    if (editing !== undefined && editing.insert) nodes.push(editorFor());
    if (blocks.length === 0 && editing === undefined && !loading) nodes.push(element("p", { class: "muted", "data-doc-empty": "" }, t().empty));
    if (editing === undefined && !readOnly()) {
      const add = button("add", t().add, { class: "add" });
      add.addEventListener("click", () => startEditing(blocks.length, true));
      nodes.push(add);
    }
    body.setAttribute("aria-label", title());
    body.replaceChildren(...nodes);
    markCurrent();
    if (caret !== undefined) {
      const area = body.querySelector("[data-doc-source]");
      area?.focus();
      area?.setSelectionRange(...caret);
    }
  }

  /**
   * Show which block the person is on, without redrawing the text: a redraw on focus would take the node from under the
   * pointer. The current block carries its Edit and Comment buttons.
   */
  function markCurrent() {
    body.querySelector(".block-tools")?.remove();
    for (const node of body.querySelectorAll(".block")) node.classList.toggle("current", node.getAttribute("data-block") === `b${String(current + 1)}`);
    for (const link of outline.querySelectorAll("[data-doc-outline-item]")) {
      if (link.getAttribute("data-doc-outline-item") === String(current)) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
    const node = body.querySelector(`[data-block='b${String(current + 1)}']`);
    if (node === null || readOnly()) return;
    const tools = element("div", { class: "block-tools" });
    const edit = button("edit", t().edit);
    edit.addEventListener("click", () => startEditing(Number(node.getAttribute("data-block").slice(1)) - 1, false));
    const note = button("comment", t().comment);
    note.addEventListener("click", () => {
      history = false;
      panel = "comments";
      renderHeader();
      renderSide();
      side.querySelector("[data-doc-new-comment]")?.focus();
    });
    tools.append(edit, note);
    const index = Number(node.getAttribute("data-block").slice(1)) - 1;
    const view = blocks[index] === undefined || state.pending !== null ? undefined : otherView(blocks[index]);
    if (view !== undefined) {
      const swap = button("chart-toggle", view.label);
      swap.addEventListener("click", () => void showAs(index, view.source));
      tools.append(swap);
    }
    node.append(tools);
  }

  const who = (by) => (by === "clark" ? t().clark : t().you);
  const time = (iso) => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat(locale() === "vi" ? "vi-VN" : "en-GB", { hour: "2-digit", minute: "2-digit" }).format(date);
  };

  function commentCard(comment) {
    const anchor = resolveAnchor(blocks, comment);
    const card = element("li", { class: "card", "data-comment": comment.id, "data-anchor": anchor.stale ? "stale" : `b${String(anchor.index + 1)}` });
    const jump = element("button", { type: "button", class: "quote" }, t().quoted(comment.quote));
    jump.addEventListener("click", () => {
      if (blocks[anchor.index] === undefined) return;
      select(anchor.index);
      body.querySelector(`[data-block='b${String(anchor.index + 1)}']`)?.focus();
    });
    card.append(jump);
    if (anchor.stale) card.append(element("p", { class: "stale" }, t().stale));
    for (const entry of [comment, ...(comment.replies ?? [])]) {
      const line = element("p", { class: `note ${entry.by === "clark" ? "from-clark" : "from-you"}` });
      line.append(element("strong", {}, who(entry.by)), element("span", { class: "muted" }, ` ${time(entry.time)} `), document.createTextNode(entry.text));
      card.append(line);
    }
    const actions = element("div", { class: "actions" });
    const resolve = button("resolve", comment.done ? t().reopen : t().resolve);
    resolve.addEventListener("click", () => void saveNotes({ comments: state.comments.map((entry) => (entry.id === comment.id ? { ...entry, done: !entry.done } : entry)) }));
    const remove = button("remove", t().remove);
    remove.addEventListener("click", () => void saveNotes({ comments: state.comments.filter((entry) => entry.id !== comment.id) }));
    resolve.disabled = remove.disabled = readOnly();
    actions.append(resolve, remove);
    if (!comment.done && !readOnly()) {
      const reply = element("input", { type: "text", "aria-label": t().reply, placeholder: t().reply, maxlength: String(DOC_LIMITS.commentChars), "data-doc-reply": "" });
      reply.value = replyDrafts.get(comment.id) ?? "";
      reply.addEventListener("input", () => replyDrafts.set(comment.id, reply.value));
      reply.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || reply.value.trim() === "") return;
        event.preventDefault();
        if (tooLong(reply.value)) return;
        const added = addReply(state, comment.id, { text: reply.value, by: "you", time: new Date().toISOString() });
        if (!added.ok) {
          say("refused", t().commentsFull);
          return;
        }
        const typed = reply.value;
        replyDrafts.delete(comment.id);
        void saveNotes({ comments: added.comments }).then((kept) => {
          if (kept) return;
          replyDrafts.set(comment.id, both(typed, replyDrafts.get(comment.id)));
          renderSide();
        });
      });
      card.append(reply);
    }
    card.append(actions);
    return card;
  }

  function renderHistory() {
    const list = element("ul", { class: "cards", "data-doc-versions": "" });
    const head = headOf(state.revisions);
    for (const entry of [...state.revisions].reverse()) {
      const card = element("li", { class: "card" });
      card.append(
        element("strong", {}, t().version(entry.n)),
        element("p", { class: "muted" }, `${who(entry.by)} · ${t().note[entry.note] ?? entry.note} · ${time(entry.at)}`),
      );
      if (entry.n === head?.n) card.append(element("span", { class: "muted" }, t().current));
      else {
        const restore = button("restore", t().restore, { "data-version": String(entry.n) });
        restore.disabled = working || readOnly() || state.pending !== null;
        restore.addEventListener("click", () => void restoreVersion(entry.n));
        card.append(restore);
      }
      list.append(card);
    }
    side.replaceChildren(element("h2", {}, t().history), list);
  }

  function renderSide() {
    side.setAttribute("aria-label", history ? t().history : t().comments);
    if (history) {
      renderHistory();
      return;
    }
    const open = state.comments.filter((comment) => !comment.done);
    const done = state.comments.filter((comment) => comment.done);
    const parts = [element("h2", {}, `${t().comments} · ${String(open.length)}`)];
    if (!readOnly() && blocks.length > 0) {
      const form = element("form", { class: "new-comment" });
      const field = element("textarea", { rows: "2", "data-doc-new-comment": "", "aria-label": t().comment, placeholder: t().commentPlaceholder, maxlength: String(DOC_LIMITS.commentChars) });
      // Not a submit button: the host's frame allows no form submission, so the browser would never send one.
      const add = element("button", { type: "button", "data-doc-add-comment": "" }, t().addComment);
      field.value = commentDraft;
      field.addEventListener("input", () => {
        commentDraft = field.value;
      });
      form.append(field, add);
      add.addEventListener("click", () => {
        if (tooLong(field.value)) return;
        const added = addComment(state, blocks, { id: randomId(), index: current, text: field.value, by: "you", time: new Date().toISOString() });
        if (!added.ok) {
          if (added.reason === "full") say("refused", t().commentsFull);
          return;
        }
        const typed = field.value;
        commentDraft = "";
        void saveNotes({ comments: added.comments }).then((kept) => {
          if (kept) {
            say("saved", t().commented);
            return;
          }
          commentDraft = both(typed, commentDraft);
          renderSide();
        });
      });
      parts.push(form);
    }
    const list = element("ul", { class: "cards" });
    for (const comment of open) list.append(commentCard(comment));
    parts.push(open.length === 0 ? element("p", { class: "muted" }, t().noComments) : list);
    if (done.length > 0) {
      const toggle = button("resolved", t().resolved(done.length), { "aria-expanded": String(showResolved) });
      toggle.addEventListener("click", () => {
        showResolved = !showResolved;
        renderSide();
      });
      parts.push(toggle);
      if (showResolved) {
        const closed = element("ul", { class: "cards" });
        for (const comment of done) closed.append(commentCard(comment));
        parts.push(closed);
      }
    }
    side.replaceChildren(...parts);
  }

  function render() {
    renderHeader();
    renderOutline();
    renderBody();
    renderSide();
  }

  /* ------------------------------------------------------------ actions */

  function select(index) {
    if (index === current || blocks[index] === undefined || editing !== undefined) return;
    current = index;
    markCurrent();
    publish();
  }

  function startEditing(index, insert) {
    if (readOnly() || working) return;
    const before = insert ? "" : blocks[index].source;
    editing = { index, insert, before, value: before };
    if (!insert) current = index;
    renderBody();
    body.querySelector("[data-doc-source]")?.focus();
  }

  function cancelEditing() {
    const index = editing?.index ?? current;
    editing = undefined;
    renderBody();
    (body.querySelector(`[data-block='b${String(index + 1)}']`) ?? body.querySelector("[data-doc-add]"))?.focus();
  }

  async function finishEditing() {
    if (editing === undefined) return;
    const { index, insert, before, value } = editing;
    const added = parseBlocks(value);
    if (serializeBlocks(added).trimEnd() === before.trimEnd()) {
      cancelEditing();
      return;
    }
    const next = [...blocks.slice(0, index), ...added, ...blocks.slice(index + (insert ? 0 : 1))];
    // The typed text stays in the box until it is saved.
    const kept = await commit(next, "you", state.revisions.length === 0 ? "start" : "edit");
    if (!kept) {
      body.querySelector("[data-doc-source]")?.focus();
      return;
    }
    editing = undefined;
    current = Math.min(index, Math.max(0, blocks.length - 1));
    render();
    publish();
    body.querySelector(`[data-block='b${String(current + 1)}']`)?.focus();
  }

  /** How else a block can be shown: a table with figures as a chart, a chart as its table. */
  function otherView(entry) {
    if (isChartBlock(entry)) return { label: t().asTable, source: chartTable(entry) };
    if (entry.type === "table" && chartOf(tableRows(entry), locale()) !== undefined) return { label: t().asChart, source: asChartSource(entry.source) };
    return undefined;
  }

  async function showAs(index, source) {
    if (readOnly() || working || editing !== undefined) return;
    const next = [...blocks.slice(0, index), ...parseBlocks(source), ...blocks.slice(index + 1)];
    if (!(await commit(next, "you", "edit"))) return;
    render();
    publish();
    body.querySelector(`[data-block='b${String(index + 1)}']`)?.focus();
  }

  /** A CSV or TSV file the person picks goes in after the block they are on, as a table that says where it came from. */
  const insertSheet = () =>
    run(async () => {
      const ref = await api.artifacts.pick({ accept: ["text/csv", "text/tab-separated-values"] });
      if (ref === undefined || !isFileRef(ref)) return;
      if (ref.sizeBytes > DOC_LIMITS.bytes) {
        say("refused", t().tooLarge);
        return;
      }
      const delimiter = ref.mimeType === "text/tab-separated-values" ? "\t" : ",";
      const table = tableMarkdown(parseDelimited(await readFile(ref), delimiter));
      if (table === undefined) {
        say("refused", t().sheetEmpty);
        return;
      }
      const name = String(ref.name).replace(/[*_`[\]]/gu, " ");
      const date = new Intl.DateTimeFormat(locale() === "vi" ? "vi-VN" : "en-GB", { dateStyle: "medium" }).format(new Date());
      const added = parseBlocks(`${table.markdown}\n\n*${t().insertedFrom(name, date)}*`);
      const at = blocks.length === 0 ? 0 : Math.min(current + 1, blocks.length);
      const next = [...blocks.slice(0, at), ...added, ...blocks.slice(at)];
      if (!(await commit(next, "you", state.revisions.length === 0 ? "start" : "edit"))) return;
      current = at;
      say("saved", table.cut ? t().sheetCut(name, EMBED_LIMITS.rows, EMBED_LIMITS.columns) : t().inserted(name));
    });
  insertButton.addEventListener("click", () => void insertSheet());

  async function run(task) {
    if (working) return;
    working = true;
    render();
    try {
      await task();
    } catch (error) {
      say("refused", t().refused(reasonOf(error)));
    } finally {
      working = false;
      render();
    }
  }

  const keepChange = () =>
    run(async () => {
      if (await saveNotes({ pending: null })) say("kept", t().kept);
    });

  const takeBack = () =>
    run(async () => {
      const pending = state.pending;
      if (pending === null) return;
      const before = await blocksOfRevision(pending.from);
      const restored = before === undefined ? undefined : undoChange(blocks, before, pending);
      if (restored === undefined) {
        if (await saveNotes({ pending: null })) say("kept", t().undoneStale);
        return;
      }
      if (await commit(restored, "you", "undo", { pending: null })) say("undone", t().undone);
    });

  const restoreVersion = (n) =>
    run(async () => {
      const restored = await blocksOfRevision(n);
      if (restored !== undefined && (await commit(restored, "you", "restore"))) say("saved", t().restored(n));
    });

  undoButton.addEventListener("click", () => {
    const previous = state.revisions[state.revisions.length - 2];
    if (previous !== undefined) void restoreVersion(previous.n);
  });
  historyButton.addEventListener("click", () => {
    history = !history;
    render();
  });
  outlineButton.addEventListener("click", () => {
    history = false;
    panel = panel === "outline" ? "comments" : "outline";
    render();
  });
  commentsButton.addEventListener("click", () => {
    history = false;
    panel = "comments";
    render();
  });

  openButton.addEventListener("click", () =>
    void run(async () => {
      const ref = await api.artifacts.pick({ accept: ["text/markdown", "text/plain"] });
      if (ref === undefined || !isFileRef(ref)) return;
      if (ref.sizeBytes > DOC_LIMITS.bytes) {
        say("refused", t().tooLarge);
        return;
      }
      let text;
      try {
        text = await readFile(ref);
      } catch (error) {
        say("refused", /NOT_UTF8/u.test(reasonOf(error)) ? t().notText : reasonOf(error));
        return;
      }
      // The version before stays in the history, so opening a file never loses what was here.
      if (await commit(parseBlocks(text), "you", "open")) say("saved", t().opened(String(ref.name)));
    }),
  );

  /** `make` answers the file's text or bytes, or nothing when this document cannot be made into one. */
  const exportAs = (extension, mimeType, make) =>
    run(async () => {
      say("working", t().exporting);
      const content = await make();
      if (content === undefined) {
        say("refused", t().tooManyPages(MAX_PDF_PAGES));
        return;
      }
      const copy = await writeFile(content, mimeType, fileName(extension));
      let saved;
      try {
        saved = await api.artifacts.export(copy, { suggestedName: fileName(extension) });
      } finally {
        // The host has its own bytes by now, or none were wanted: the copy is given back either way, so an export
        // does not leave a second file beside the document in the library.
        void discard(copy);
      }
      if (saved) say("exported", t().exported);
      else say("cancelled", t().exportCancelled);
    });
  const content = () => ({ title: title(), blocks, locale: locale() });
  exportMd.addEventListener("click", () => void exportAs("md", "text/markdown", () => serializeBlocks(blocks)));
  exportTxt.addEventListener("click", () => void exportAs("txt", "text/plain", () => plainDocument(blocks)));
  exportPdf.addEventListener("click", () => void exportAs("pdf", "application/pdf", () => pdfBytes(content())));
  exportDocx.addEventListener("click", () =>
    void exportAs("docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", () => docxBytes(content())),
  );
  attachButton.addEventListener("click", () =>
    void run(async () => {
      const copy = await writeFile(serializeBlocks(blocks), "text/markdown", fileName("md"));
      await api.artifacts.attachToConversation(copy);
      say("attached", t().attached);
    }),
  );

  /* ---------------------------------------------------- what Clark asks */

  const refusal = (code, message) => api.actions.refuse(code, message);

  /** Nothing is changed while the person is typing, while another change waits, or while the text is not readable. */
  const ready = () => {
    if (readOnly() || working || editing !== undefined) throw refusal("DOCUMENT_BUSY", t().busy);
  };

  async function apply(index, count, markdown, note) {
    if (state.pending !== null) throw refusal("CHANGE_PENDING", t().pendingFirst);
    if (parseBlocks(markdown).length === 0) throw refusal("EMPTY_TEXT", t().emptyText);
    const from = headOf(state.revisions)?.n ?? 0;
    const change = changeBlocks(blocks, index, count, markdown, from);
    if (!(await commit(change.blocks, "clark", note, { pending: change.pending }))) {
      throw new Error("the change could not be saved");
    }
    current = Math.min(index, Math.max(0, blocks.length - 1));
    history = false;
    render();
    publish();
    body.querySelector("[data-doc-change]")?.scrollIntoView({ block: "nearest" });
  }

  if (typeof api.actions.offer === "function") {
    api.actions.offer("rewrite", async (input) => {
      ready();
      const index = findBlock(blocks, input.block, String(input.hash ?? ""));
      if (index === -1) throw refusal("PASSAGE_CHANGED", t().changedSince);
      await apply(index, 1, String(input.text ?? ""), "rewrite");
      const said = t().clarkRewrote(`b${String(index + 1)}`);
      say("applied", said);
      return said;
    });
    api.actions.offer("write", async (input) => {
      ready();
      const replace = input.mode === "replace";
      // Replacing everything needs the version Clark read, so newer text is never written over unseen.
      if (replace && blocks.length > 0 && input.version !== headOf(state.revisions)?.n) throw refusal("VERSION_CHANGED", t().staleVersion);
      await apply(replace ? 0 : blocks.length, replace ? blocks.length : 0, String(input.markdown ?? ""), "write");
      say("applied", t().clarkWrote);
      return t().clarkWrote;
    });
    api.actions.offer("comment", async (input) => {
      ready();
      const now = new Date().toISOString();
      let added;
      let index = current;
      if (typeof input.replyTo === "string") {
        added = addReply(state, input.replyTo, { text: input.text, by: "clark", time: now });
        const comment = state.comments.find((entry) => entry.id === input.replyTo);
        if (comment !== undefined) index = resolveAnchor(blocks, comment).index;
      } else {
        if (typeof input.block === "string") index = findBlock(blocks, input.block, String(input.hash ?? ""));
        if (index === -1 || blocks[index] === undefined) throw refusal("NO_SUCH_BLOCK", t().noSuchBlock);
        added = addComment(state, blocks, { id: randomId(), index, text: input.text, by: "clark", time: now });
      }
      if (!added.ok) {
        const reason = added.reason === "full" ? t().commentsFull : added.reason === "empty" ? t().emptyText : t().noSuchBlock;
        throw refusal("COMMENT_REFUSED", reason);
      }
      if (!(await saveNotes({ comments: added.comments }))) throw new Error("the comment could not be saved");
      const said = t().clarkCommented(`b${String(index + 1)}`);
      say("applied", said);
      return said;
    });
  }

  /* ------------------------------------------------------------ start */

  api.state.subscribe((_state, next) => {
    // This view's own writes move `revision` when they are answered; anything else came from another view.
    void serial(async () => {
      if (disposed || loading || next <= revision) return;
      await reload();
    });
  });
  api.props.subscribe(() => render());
  // Everything is drawn again in the new language; the last message was said in the old one.
  api.locale?.subscribe(() => {
    document.documentElement.lang = locale();
    if (!filesAvailable) say("refused", t().noFiles);
    else if (!unreadable && !loading) say("idle", "");
    render();
    if (!loading) publish();
  });
  api.lifecycle.onDispose(() => {
    disposed = true;
  });

  const fit = () => api.host.resize({ height: Math.ceil(document.documentElement.scrollHeight) });
  new window.ResizeObserver(fit).observe(document.body);

  render();
  say("working", t().loading);
  void (async () => {
    if (!filesAvailable) {
      loading = false;
      say("refused", t().noFiles);
      render();
    } else {
      await reload();
      loading = false;
      if (!unreadable) say("idle", "");
      // A document placed with its first text is saved as its first version, written by whoever placed it.
      const initial = props().markdown;
      if (!unreadable && headOf(state.revisions) === undefined && typeof initial === "string" && initial.trim() !== "") {
        await commit(parseBlocks(initial), "clark", "start");
      }
      render();
      publish();
    }
    fit();
    root.setAttribute("data-doc-ready", "true");
  })();
}

start();
