/*
 * Reference app A: a text editor that opens and saves a real file.
 *
 * The frame code. It holds a file only as an ArtifactRef from `api.artifacts`: the person picks in the host's chrome,
 * the editor reads the bytes in bounded chunks, keeps the draft in widget state, and asks the host to save a finalized
 * copy — back over the original on the desktop, as a download on the web — or to attach it to the conversation. It never
 * sees a path, a handle or a secret, because nothing it is given has one.
 *
 * Asking Clark goes through the editor's own `agent` binding, named in props by whoever placed it. The host sends the
 * semantic document this code publishes before it runs the press, reads the selection from it, starts the turn, and
 * returns Clark's reply as the binding's output. The reply is shown for review and touches the text only when the
 * person accepts it.
 *
 * The rules (what is unsaved, what is kept, which draft wins, what a reply may change) live in `editor-core.js`.
 */

import {
  ACCEPTED_TYPES,
  EDITOR_LIMITS,
  applyReplacement,
  askableSelection,
  chunksOf,
  clampSelection,
  createLoadOrder,
  decodeText,
  extractReplacement,
  isDirty,
  lineCount,
  markSaved,
  openDocument,
  persistedState,
  readPersistedState,
  reconcileState,
  restoreDocument,
  semanticProposal,
  withDraft,
} from "./editor-core.js";
import { TEXT } from "./text.js";

/** How long typing must pause before the draft is written to widget state. */
const DRAFT_WRITE_DELAY_MS = 400;

const root = document.getElementById("root");

function element(tag, attributes = {}, text) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

/** A refusal's sentence: the SDK rejects with the host's code first, which is the part a person can act on. */
function reasonOf(error) {
  const message = error && typeof error.message === "string" ? error.message : String(error);
  return message.slice(0, 400);
}

/** Host colour tokens this editor draws with. The values passed the host's schema; only their names are chosen here. */
const COLOR_TOKENS = {
  canvas: "--ed-canvas",
  card: "--ed-surface",
  code: "--ed-field",
  text: "--ed-text",
  textMuted: "--ed-muted",
  border: "--ed-line",
  accent: "--ed-accent",
  onAccent: "--ed-on-accent",
  focus: "--ed-focus",
  danger: "--ed-danger",
  success: "--ed-success",
  warning: "--ed-warning",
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

function start() {
  const runtime = window.clarkcantWidget;
  if (runtime === undefined || runtime.status() !== "ready") {
    setTimeout(start, 20);
    return;
  }
  if (root.dataset.drawn === "true") return;
  root.dataset.drawn = "true";
  const api = runtime.api();

  applyAppearance(api.appearance.current());
  api.appearance.subscribe(applyAppearance);
  // The app's language as it is now; on a host that does not say it, the one the widget was placed with, or the browser's.
  const locale = () => (String(api.locale?.current() || api.props.read().locale || navigator.language).toLowerCase().startsWith("vi") ? "vi" : "en");
  const t = () => TEXT[locale()];

  /** @type {import("./editor-core.js").EditorDocument | undefined} */
  let doc;
  /** What this view last knew the host held, so a change from another view can be told from this view's own. */
  let synced = readPersistedState(api.state.get());
  let selection = { start: 0, end: 0 };
  let busy = false;
  /** True from the press until Clark answers: the text area is read-only and the published selection is held. */
  let asking = false;
  let asked;
  let proposal;
  let incomingConflict;
  let draftTimer;
  let writing = false;
  let writeAgain = false;
  /** This view's write the host has not answered yet, so its commit is recognized as this view's own. */
  let pendingWrite;
  /** Holds state committed during the first restore, and drops a load a newer one has overtaken. */
  const loads = createLoadOrder();
  let lastPublished = "";
  let disposed = false;

  const props = () => api.props.read();
  const rewriteBinding = () => {
    const value = props().rewriteBinding;
    return typeof value === "string" && value !== "" ? value : undefined;
  };

  /* ------------------------------------------------------------ markup */

  const header = element("div", { class: "header" });
  const name = element("h2", { "data-editor-name": "", id: "editor-name" });
  const badge = element("span", { class: "badge", "data-editor-dirty": "false" }, "");
  header.append(name, badge);

  const toolbar = element("div", { class: "toolbar", role: "toolbar" });
  const openButton = element("button", { type: "button", "data-editor-open": "" });
  const saveButton = element("button", { type: "button", "data-editor-save": "", "aria-keyshortcuts": "Control+S Meta+S" });
  const attachButton = element("button", { type: "button", "data-editor-attach": "" });
  const askButton = element("button", { type: "button", class: "agent", "data-editor-ask": "", "aria-describedby": "editor-ask-reason" });
  toolbar.append(openButton, saveButton, attachButton, askButton);

  const fieldLabel = element("label", { for: "editor-text", class: "visually-hidden" });
  const textarea = element("textarea", {
    id: "editor-text",
    "data-editor-text": "",
    spellcheck: "false",
    rows: "12",
    "aria-describedby": "editor-meta editor-status",
  });
  textarea.disabled = true;

  const meta = element("p", { id: "editor-meta", class: "muted", "data-editor-meta": "" }, "");
  const askReason = element("p", { id: "editor-ask-reason", class: "muted", "data-editor-ask-reason": "" }, "");
  const status = element("p", { id: "editor-status", role: "status", "aria-live": "polite", "data-editor-status": "idle" }, "");
  const notice = element("p", { class: "notice", "data-editor-notice": "", hidden: "" }, "");

  // Asked before discarding unsaved work; the choice is the person's and stays inside the editor.
  const discardPanel = element("div", { class: "panel", role: "group", "aria-labelledby": "editor-discard-title", "data-editor-discard": "", hidden: "" });
  const discardTitle = element("p", { id: "editor-discard-title", tabindex: "-1" });
  const discardYes = element("button", { type: "button", "data-editor-discard-confirm": "" });
  const discardNo = element("button", { type: "button", "data-editor-discard-cancel": "" });
  discardPanel.append(discardTitle, element("div", { class: "actions" }));
  discardPanel.lastChild.append(discardYes, discardNo);

  // Another view of this editor changed the draft while this one had unsent edits. Neither is thrown away.
  const conflictPanel = element("div", { class: "panel warning", role: "group", "aria-labelledby": "editor-conflict-title", "data-editor-conflict": "", hidden: "" });
  const conflictTitle = element("p", { id: "editor-conflict-title", tabindex: "-1" });
  const keepMine = element("button", { type: "button", "data-editor-keep-mine": "" });
  const useTheirs = element("button", { type: "button", "data-editor-use-theirs": "" });
  conflictPanel.append(conflictTitle, element("div", { class: "actions" }));
  conflictPanel.lastChild.append(keepMine, useTheirs);

  // Clark's answer, shown before it touches anything. It is untrusted text, and it changes the draft only when accepted.
  const proposalPanel = element("section", { class: "panel proposal", "aria-labelledby": "editor-proposal-title", "data-editor-proposal": "", hidden: "" });
  const proposalTitle = element("h3", { id: "editor-proposal-title", tabindex: "-1" }, "");
  // The text the replacement would take the place of, so accepting it is a judgement the person can make.
  const proposalReplaces = element("p", { class: "muted", "data-editor-proposal-replaces": "" }, "");
  const proposalText = element("pre", { "data-editor-proposal-text": "" }, "");
  const applyButton = element("button", { type: "button", class: "primary", "data-editor-apply": "" });
  const dismissButton = element("button", { type: "button", "data-editor-dismiss": "" });
  proposalPanel.append(proposalTitle, proposalReplaces, proposalText, element("div", { class: "actions" }));
  proposalPanel.lastChild.append(applyButton, dismissButton);

  root.append(header, toolbar, discardPanel, conflictPanel, fieldLabel, textarea, meta, askReason, notice, proposalPanel, status);

  /* ------------------------------------------------------------ view */

  const say = (state, message) => {
    status.setAttribute("data-editor-status", state);
    status.textContent = message;
  };

  /** Which heading the open proposal panel carries. */
  let proposalKind = "reply";

  /** The fixed words, said again whenever the app's language changes. */
  function relabel() {
    const text = t();
    document.documentElement.lang = locale();
    document.title = text.pageTitle;
    toolbar.setAttribute("aria-label", text.toolbar);
    for (const [node, words] of [
      [openButton, text.open], [saveButton, text.save], [attachButton, text.attach], [askButton, text.ask], [fieldLabel, text.label],
      [discardTitle, text.discardQuestion], [discardYes, text.discardAndOpen], [discardNo, text.cancel],
      [conflictTitle, text.conflictQuestion], [keepMine, text.keepMine], [useTheirs, text.useTheirs],
      [applyButton, text.apply], [dismissButton, text.dismiss], [proposalTitle, text[proposalKind]],
    ]) {
      node.textContent = words;
    }
    proposalReplaces.textContent = asked === undefined ? "" : text.replaces(asked.text);
  }

  function askState() {
    if (rewriteBinding() === undefined) return { ok: false, reason: "no-binding" };
    if (busy) return { ok: false, reason: "busy" };
    return askableSelection(doc, selection);
  }

  function render() {
    const dirty = isDirty(doc);
    name.textContent = doc === undefined ? t().noFile : doc.file.name;
    name.setAttribute("data-editor-name", doc === undefined ? "" : doc.file.name);
    badge.textContent = doc === undefined ? "" : dirty ? t().unsaved : t().saved;
    badge.setAttribute("data-editor-dirty", String(dirty));
    textarea.disabled = doc === undefined;
    openButton.disabled = busy;
    saveButton.disabled = busy || doc === undefined;
    attachButton.disabled = busy || doc === undefined;
    const ask = askState();
    askButton.disabled = !ask.ok;
    askReason.textContent = ask.ok ? "" : t().askReason[ask.reason];
    const range = doc === undefined ? { start: 0, end: 0 } : clampSelection(doc.draft, selection);
    const chosen = doc === undefined ? 0 : Array.from(doc.draft.slice(range.start, range.end)).length;
    meta.textContent = doc === undefined ? "" : [t().lines(lineCount(doc.draft)), ...(chosen > 0 ? [t().selected(chosen)] : [])].join(" · ");
    const tooLarge = doc !== undefined && persistedState(doc).draftTooLarge;
    notice.hidden = !tooLarge;
    notice.textContent = tooLarge ? t().draftTooLarge : "";
    root.setAttribute("data-editor-busy", String(busy));
  }

  /** Tell the host what the editor shows. Unchanged documents are not sent again. */
  function publish() {
    const next = semanticProposal(doc, selection);
    const key = JSON.stringify(next);
    if (key === lastPublished) return;
    lastPublished = key;
    api.semantic.publish(next.summary, next.selectedIds, next.values);
  }

  function readSelection() {
    // While Clark is asked, the selection it was asked about stays the one published; it is read again afterwards.
    if (doc === undefined || asking) return;
    const next = clampSelection(doc.draft, { start: textarea.selectionStart, end: textarea.selectionEnd });
    if (next.start === selection.start && next.end === selection.end) return;
    selection = next;
    render();
    publish();
  }

  /* ------------------------------------------------------------ state */

  /** Write what the editor holds to widget state, one write at a time; a refusal is answered by the host's state. */
  async function writeState() {
    // A view with no document has nothing of its own to keep; until the person opens a file, it never writes.
    if (doc === undefined) return;
    if (writing) {
      writeAgain = true;
      return;
    }
    writing = true;
    const next = persistedState(doc);
    const expectedRevision = api.state.revision();
    // Set before the write: the host's commit reaches `onState` before the write's promise resolves here.
    pendingWrite = { state: next, expectedRevision };
    try {
      await api.state.update(expectedRevision, next);
      synced = next;
    } catch (error) {
      // A stale or refused write is followed by the host's committed state, which `onState` reconciles. Anything
      // else is said, and the draft stays on screen.
      if (!/STALE|REVISION/i.test(reasonOf(error))) say("refused", t().draftNotKept(reasonOf(error)));
    } finally {
      pendingWrite = undefined;
      writing = false;
      if (writeAgain && !disposed) {
        writeAgain = false;
        void writeState();
      }
    }
  }

  function scheduleWrite() {
    if (draftTimer !== undefined) window.clearTimeout(draftTimer);
    draftTimer = setTimeout(() => {
      draftTimer = undefined;
      void writeState();
    }, DRAFT_WRITE_DELAY_MS);
  }

  async function readAll(ref) {
    const parts = [];
    let offset = 0;
    for (;;) {
      const { bytes, eof } = await api.artifacts.read(ref, { offset, length: EDITOR_LIMITS.chunkBytes });
      parts.push(bytes);
      offset += bytes.byteLength;
      if (offset > EDITOR_LIMITS.openBytes) throw new Error("FILE_TOO_LARGE: the file is larger than this editor opens");
      if (eof || bytes.byteLength === 0) break;
    }
    const text = decodeText(parts);
    if (text === undefined) throw new Error("NOT_UTF8: the file is not UTF-8 text, so it is not opened as text");
    return text;
  }

  /**
   * Rebuild the document from persisted state: read the saved bytes again, then lay the unsaved draft over them.
   * Resolves `false`, having changed nothing, when a newer load or an opened file overtook it while it read.
   */
  async function load(persisted) {
    const current = loads.begin();
    if (persisted.file === null || persisted.base === null) {
      doc = undefined;
      textarea.value = "";
      return true;
    }
    let text;
    let failure;
    try {
      text = await readAll(persisted.base);
    } catch (error) {
      failure = reasonOf(error);
    }
    if (!current()) return false;
    doc = restoreDocument(persisted, text);
    textarea.value = doc === undefined ? "" : doc.draft;
    if (failure !== undefined) {
      // The draft is still the person's when the saved copy cannot be read back, so it is shown and kept unsaved.
      // Without one there is nothing to show, and an empty text area must not pass for the file.
      say("refused", doc === undefined ? t().fileNotRead(persisted.file.name, failure) : t().savedNotRead(failure));
      return true;
    }
    if (persisted.draftTooLarge) {
      say("draft-lost", t().draftLost);
    }
    return true;
  }

  async function onState(state, revision) {
    if (disposed) return;
    // Still restoring is not "no document": what arrives now is reconciled once the restore has finished.
    if (!loads.offer({ state, revision })) return;
    const incoming = readPersistedState(state);
    const decision = reconcileState({
      local: persistedState(doc),
      synced,
      incoming,
      revision,
      pending: pendingWrite,
      documentOpen: doc !== undefined,
    });
    if (decision === "unchanged" || decision === "echo") {
      // An echo is this view's own write; anything typed since is written by the write already scheduled for it.
      synced = incoming;
      return;
    }
    if (decision === "keep") return;
    if (decision === "adopt") {
      synced = incoming;
      // Overtaken by a newer load: that one shows its state and says so.
      if (!(await load(incoming))) return;
      selection = { start: 0, end: 0 };
      render();
      publish();
      say("updated", t().updatedElsewhere);
      return;
    }
    incomingConflict = incoming;
    conflictPanel.hidden = false;
    // Someone typing keeps the keyboard; the panel is announced by the status line and waits for them.
    if (document.activeElement !== textarea) conflictTitle.focus();
    say("conflict", t().twoDrafts);
  }

  /* ------------------------------------------------------------ actions */

  async function finalizedCopy() {
    const bytes = new window.TextEncoder().encode(doc.draft);
    let ref = await api.artifacts.create({ mimeType: doc.file.mimeType, name: doc.file.name });
    for (const chunk of chunksOf(bytes)) ref = await api.artifacts.write(ref, chunk);
    return api.artifacts.finalize(ref);
  }

  /** Give back a copy this editor made. The picked file is the person's and is never discarded here. */
  function release(ref) {
    if (ref === undefined || doc === undefined || ref.artifactId === doc.file.artifactId) return;
    api.artifacts.discard(ref).catch((error) => {
      // Space is returned when the conversation's files are cleaned up anyway; the person has nothing to do here.
      window.console.warn(`the editor could not give back a copy it no longer needs: ${reasonOf(error)}`);
    });
  }

  async function run(state, message, task) {
    busy = true;
    render();
    say(state, message);
    try {
      await task();
    } catch (error) {
      say("refused", reasonOf(error));
    } finally {
      busy = false;
      render();
    }
  }

  function pickAndOpen() {
    discardPanel.hidden = true;
    void run("working", t().picking, async () => {
      const ref = await api.artifacts.pick({ accept: ACCEPTED_TYPES });
      if (ref === undefined) {
        say("cancelled", t().pickClosed);
        return;
      }
      if (ref.sizeBytes > EDITOR_LIMITS.openBytes) {
        say("refused", t().tooLarge(ref.name));
        return;
      }
      const previous = doc;
      const text = await readAll(ref);
      if (previous !== undefined && previous.base.artifactId !== previous.file.artifactId) release(previous.base);
      // The picked file replaces the document: a load still reading an older state must not land over it.
      loads.begin();
      doc = openDocument(ref, text);
      textarea.value = text;
      selection = { start: 0, end: 0 };
      proposal = undefined;
      proposalPanel.hidden = true;
      await writeState();
      publish();
      say("opened", t().opened(ref.name));
    });
  }

  openButton.addEventListener("click", () => {
    if (isDirty(doc)) {
      discardPanel.hidden = false;
      discardTitle.focus();
      return;
    }
    pickAndOpen();
  });
  discardYes.addEventListener("click", pickAndOpen);
  discardNo.addEventListener("click", () => {
    discardPanel.hidden = true;
    openButton.focus();
  });

  function save() {
    if (doc === undefined || busy) return;
    void run("working", t().preparingSave, async () => {
      const text = doc.draft;
      const copy = await finalizedCopy();
      say("working", t().waitingSave);
      const saved = await api.artifacts.export(copy, { suggestedName: doc.file.name });
      if (!saved) {
        release(copy);
        say("cancelled", t().saveClosed);
        return;
      }
      const previousBase = doc.base;
      doc = markSaved(doc, copy, text);
      if (previousBase.artifactId !== doc.file.artifactId) release(previousBase);
      await writeState();
      publish();
      /*
       * The host decided where it went and says so in its own words. The editor only knows the host took the copy: on
       * the desktop it was written, on the web a download has only started. So this says what is true in both.
       */
      say("saved", t().handedOver(doc.file.name));
    });
  }
  saveButton.addEventListener("click", save);

  attachButton.addEventListener("click", () => {
    if (doc === undefined) return;
    void run("working", t().preparingAttach, async () => {
      const copy = await finalizedCopy();
      await api.artifacts.attachToConversation(copy);
      say("attached", t().attached(doc.file.name));
    });
  });

  askButton.addEventListener("click", () => {
    const binding = rewriteBinding();
    const ask = askableSelection(doc, selection);
    if (binding === undefined || !ask.ok || busy) return;
    /*
     * The range Clark is asked about is the trimmed selection, published as it is now. The host sends any publish still
     * settling before it runs the press, so Clark reads this selection; and until the answer comes the text area is
     * read-only and the published selection is held, so nothing on screen moves away from what Clark read.
     */
    asking = true;
    textarea.readOnly = true;
    selection = { start: ask.start, end: ask.end };
    textarea.setSelectionRange(ask.start, ask.end);
    publish();
    asked = ask;
    void run("asking", t().asking, async () => {
      try {
        const output = await api.actions.invoke(binding, {});
        const replacement = extractReplacement(output);
        if (replacement === undefined) {
          // Not a proposal: shown as what Clark said, with nothing to apply.
          proposal = undefined;
          showProposal("reply", typeof output === "string" ? output.slice(0, EDITOR_LIMITS.replyChars) : "", false);
          say("no-proposal", t().noProposal);
          return;
        }
        proposal = replacement;
        showProposal("proposal", replacement, true);
        say("proposed", t().proposed);
      } finally {
        asking = false;
        textarea.readOnly = false;
      }
    });
  });

  function showProposal(kind, text, applicable) {
    proposalKind = kind;
    proposalTitle.textContent = t()[kind];
    proposalReplaces.textContent = asked === undefined ? "" : t().replaces(asked.text);
    proposalReplaces.hidden = !applicable;
    proposalText.textContent = text;
    applyButton.hidden = !applicable;
    proposalPanel.hidden = false;
    proposalTitle.focus();
  }

  /**
   * Put the accepted text in through the browser's editing, so Undo takes it back like any typed change; the `input`
   * event that follows updates the draft. Where that is not available the value is set directly, which the browser does
   * not record for Undo, and the answer says so by not offering it.
   */
  function insertReplacement(range, replacement, expected) {
    textarea.focus();
    textarea.setSelectionRange(range.start, range.end);
    let inserted;
    try {
      inserted = document.execCommand("insertText", false, replacement);
    } catch {
      inserted = false;
    }
    if (inserted && textarea.value === expected) return true;
    textarea.value = expected;
    textarea.dispatchEvent(new window.Event("input"));
    return false;
  }

  applyButton.addEventListener("click", () => {
    if (doc === undefined || proposal === undefined || asked === undefined) return;
    const applied = applyReplacement(doc, asked, proposal);
    proposalPanel.hidden = true;
    proposal = undefined;
    if (!applied.ok) {
      say("changed", t().changedSinceAsked);
      textarea.focus();
      return;
    }
    const undoable = insertReplacement(asked, applied.doc.draft.slice(asked.start, applied.selection.end), applied.doc.draft);
    selection = applied.selection;
    textarea.setSelectionRange(selection.start, selection.end);
    render();
    publish();
    say("applied", t().applied(undoable));
  });

  /*
   * The action this widget offers Clark (`offeredActions` in widget.json): replace the selected text. The host has
   * already checked the input against the declared schema and the person's policy. The widget acts only on a selection
   * Clark could read in full — the same rule as the ask button — and, when Clark says what it read, only while the
   * selection still is that text. It goes in through the browser's editing, so Ctrl+Z takes it back like a typed change.
   */
  if (typeof api.actions.offer === "function") {
    api.actions.offer("replaceSelection", (input) => {
      // A refusal is made with actions.refuse, and only before anything changed: that is what tells Clark nothing did.
      if (busy || asking) throw api.actions.refuse("EDITOR_BUSY", t().refuseBusy);
      const ask = askableSelection(doc, selection);
      if (!ask.ok) throw api.actions.refuse("NO_USABLE_SELECTION", t().refuseSelection(t().askReason[ask.reason]));
      if (typeof input.expected === "string" && input.expected !== ask.text) {
        throw api.actions.refuse("SELECTION_CHANGED", t().refuseNotRead);
      }
      // eslint-disable-next-line no-control-regex
      const replacement = String(input.text ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, "");
      const applied = applyReplacement(doc, ask, replacement);
      if (!applied.ok) throw api.actions.refuse("SELECTION_CHANGED", t().refuseChanged);
      const undoable = insertReplacement(ask, replacement, applied.doc.draft);
      selection = applied.selection;
      textarea.setSelectionRange(selection.start, selection.end);
      render();
      publish();
      const said = t().clarkApplied(undoable);
      say("applied", said);
      return said;
    });
  }

  dismissButton.addEventListener("click", () => {
    proposalPanel.hidden = true;
    proposal = undefined;
    say("dismissed", t().dismissed);
    textarea.focus();
  });

  keepMine.addEventListener("click", () => {
    conflictPanel.hidden = true;
    // Only a view with a document has a draft to keep; `writeState` would refuse anyway, so nothing is claimed kept.
    if (doc === undefined) {
      incomingConflict = undefined;
      return;
    }
    // Mine is written over theirs at the revision the host now holds, which is what keeping it means.
    if (incomingConflict !== undefined) synced = incomingConflict;
    incomingConflict = undefined;
    void writeState();
    say("kept", t().keptMine);
    textarea.focus();
  });

  useTheirs.addEventListener("click", () => {
    conflictPanel.hidden = true;
    const incoming = incomingConflict;
    incomingConflict = undefined;
    if (incoming === undefined) return;
    synced = incoming;
    void load(incoming).then((applied) => {
      if (!applied) return;
      selection = { start: 0, end: 0 };
      render();
      publish();
      say("updated", t().usedTheirs);
      textarea.focus();
    });
  });

  textarea.addEventListener("input", () => {
    if (doc === undefined) return;
    doc = withDraft(doc, textarea.value);
    selection = clampSelection(doc.draft, { start: textarea.selectionStart, end: textarea.selectionEnd });
    render();
    publish();
    scheduleWrite();
  });
  for (const type of ["select", "keyup", "mouseup", "focus"]) textarea.addEventListener(type, readSelection);
  document.addEventListener("selectionchange", readSelection);

  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      save();
      return;
    }
    if (event.key !== "Escape") return;
    if (!proposalPanel.hidden) {
      event.preventDefault();
      dismissButton.click();
    } else if (!discardPanel.hidden) {
      event.preventDefault();
      discardNo.click();
    } else if (!conflictPanel.hidden) {
      // Closing the question keeps what is on screen, which is this view's draft.
      event.preventDefault();
      keepMine.click();
    }
  });

  api.state.subscribe((state, revision) => void onState(state, revision));
  api.props.subscribe(() => render());
  // What was last said was said in the old language; a refusal stays, since nothing else repeats it.
  api.locale?.subscribe(() => {
    relabel();
    render();
    const state = status.getAttribute("data-editor-status");
    if (state === "conflict") say("conflict", t().twoDrafts);
    else if (!busy && state !== "refused") say("idle", "");
  });
  api.lifecycle.onDispose(() => {
    disposed = true;
    if (draftTimer !== undefined) window.clearTimeout(draftTimer);
  });

  /*
   * The frame opens at the host's default height and cannot grow on its own, so it asks for its content's height
   * whenever that changes — on a phone the toolbar wraps and the panels push the status line down.
   */
  const fit = () => api.host.resize({ height: Math.ceil(document.documentElement.scrollHeight) });
  new window.ResizeObserver(fit).observe(document.body);

  relabel();
  render();
  void (async () => {
    const restored = readPersistedState(api.state.get());
    if (restored.file !== null) say("working", t().reopening(restored.file.name));
    // Overtaken only when the person opened a file meanwhile, which then shows itself.
    if (await load(restored)) {
      render();
      publish();
      if (restored.file !== null && status.getAttribute("data-editor-status") === "working") {
        say("restored", isDirty(doc) ? t().reopenedDraft : t().reopened);
      }
    }
    // State another view committed while this one restored is reconciled against what the restore produced.
    const held = loads.finishRestore();
    if (held !== undefined) await onState(held.state, held.revision);
    fit();
    root.setAttribute("data-editor-ready", "true");
  })();
}

start();
