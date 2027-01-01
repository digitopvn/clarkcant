# Text editor (reference app)

A widget that opens a text file the person picks, edits it, and saves it back — on the desktop over the original
file, on the web as a download — without ever seeing where the file lives. It is the shape `clark widget init
--template pure-ui` starts from.

- **One isolated UI facet, no service, no permissions.** Every file operation goes through `api.artifacts`.
- **Open:** `artifacts.pick({ accept })` shows the host's own prompt; the editor receives an `ArtifactRef` (an opaque
  id, a name, a type and a size) and reads the bytes in 256 KiB chunks. Files over 1 MiB, and bytes that are not
  UTF-8, are refused with the reason.
- **Edit:** the unsaved draft lives in widget state, so a reload, another window or another device shows it. A draft
  larger than the state can hold is not cut; the editor says it will not survive a reload. The editor recognizes its
  own write when the host commits it, even after the person has typed on, so that is never shown as a conflict. If
  the saved copy cannot be read back after a reload and there is no draft, no document is shown and Save stays off.
- **Save:** the editor writes a finalized copy and calls `artifacts.export`. The host decides where it goes: the
  desktop offers *Replace original* for the file picked in this frame until it reloads, the web starts a download. The
  editor learns only whether the host took the copy, and says no more than that.
- **Language:** the editor's words are in the app's language, Vietnamese or English, and change with it.
- **Attach:** a finalized copy is put in the composer with `artifacts.attachToConversation`.
- **Conflicts:** when another view of the same editor changes the draft while this one has unsent edits, the editor
  shows both choices and throws neither away.
- **Ask Clark:** select text on one line, up to 200 UTF-16 units, with nothing the host would hide or redact, and
  press *Ask Clark to rewrite the selection*. The editor presses its own `agent` action binding (named in props as
  `rewriteBinding`) and holds the selection read-only until the answer. The host sends the editor's latest semantic
  document before it runs the press, reads the selection through the binding's `contextRefs`, runs one turn, and
  returns Clark's reply as the press's output. Only a reply with exactly one closed fenced block is a proposal. The
  editor shows it with the text it would replace, and changes the text only when the person accepts it and the range
  still holds the text Clark read; Ctrl+Z undoes it.

The `place_widget` tool binds `rewriteBinding` when Clark places the editor with that button; without it the button is
disabled with its reason shown. The editor also offers Clark a `replaceSelection` action (`{text, expected?}`) through
`actions.perform@1`, so a request typed in the composer, such as "uppercase the selection", can replace the selected
text: the editor refuses when it is busy, when nothing usable is selected or when the selection no longer holds
`expected`, and Ctrl+Z undoes the change. See
[widget development §10.3](https://github.com/digitopvn/clarkcant/blob/main/docs/widget-development.md#103-actions-clark-performs-actionsperform1).

## Documents

The package's second facet, `com.clarkcant.reference.text-editor.document@1`, is a document written in Markdown with an
outline, comments and versions. The library of what the person and Clark made opens it for its "Document" kind.
`clark widget init --template pure-ui` copies the text editor only.

- **Versions.** Each save is a Markdown file of its own, written through `artifacts@1`; widget state names the last
  eight, who wrote each (the person or Clark), the comments and a pending change. Every state write carries the
  revision it was built from, so a view that fell behind reloads the newer version instead of writing over it. The
  library hides these version files and lists one card for the document.
- **Editing.** Headings, paragraphs, lists, tables, quotes and code are edited as Markdown, one block at a time. A file
  up to 1 MiB can be opened; the version before stays in the history, and "Undo last version" or a version's "Restore"
  brings it back.
- **Comments.** A comment is anchored to the text of a block, not its position. When that text is no longer there, the
  comment says it is stale. A comment is a note: it changes no text and grants nothing, and it is never read as an
  instruction.
- **Clark.** The widget offers `rewrite` (one block, checked against the hash Clark read), `write` (append, or replace
  the version Clark read) and `comment` through `actions.perform@1`. Clark's change to the text is shown with the old
  words struck through until the person presses **Keep** or **Undo**; one change waits at a time, and nothing is
  applied to a passage that changed after Clark read it.
- **Sheets and charts.** "Insert sheet" copies a CSV or TSV file the person picks into the document as a table, with a
  line saying which file it came from and when. It is a copy, not a link: a later change to the file does not change
  the document. A table with figures can be shown as a chart and back; the block stays a Markdown table inside a
  `chart` fence. At most 40 rows and 8 columns are copied, and the status says when something was left out.
- **Export and attach.** PDF, Word, Markdown or plain text through the host's export prompt, or a Markdown copy put in
  the composer. The PDF is A4: each page is a picture painted by the browser, so any script reads as on screen, with
  the same words over it as invisible text a reader can select and search. It stops at 100 pages. The Word file holds
  headings, paragraphs, lists, tables and each chart as a picture followed by its figures. There is no share link.
- **Props:** `title`, `locale` (`vi` or `en`, used where the host does not tell the widget the app's language) and
  `markdown` (up to 8,000 characters), which becomes the first version.

The browser journey is `apps/web/e2e/artifact-docs.spec.ts`, and unit tests are in `test/document.spec.ts` and
`test/export.spec.ts`.

## Files

- `clarkcant.json` — the manifest (schema version 2).
- `widgets/document/` — the document editor: `document-core.js` and `blocks.js` hold its rules as pure functions.
- `widgets/main/widget.json` — props (`title`, `rewriteBinding`), the state schema, sizing and the text fallback.
- `widgets/main/editor-core.js` — the editor's rules as pure functions, tested in `test/editor-core.spec.ts`.
- `widgets/main/main.js` — the frame code: the DOM, the SDK calls and the keyboard shortcuts (Ctrl/Cmd+S saves,
  Escape closes whichever panel is open).
- `fixtures/` — the four prop sets the conformance suite requires.

## Check it

```sh
node packages/widget-cli/src/cli.ts widget test examples/reference-apps/text-editor
node packages/widget-cli/src/cli.ts widget pack examples/reference-apps/text-editor
corepack pnpm exec vitest run examples/reference-apps/text-editor
```

The browser journeys (open, edit, save on the web and, against a simulated shell, on the desktop; typing on while a
draft write is held; ask Clark; keyboard only; light and dark; 390 px; reduced motion) are in
`apps/web/e2e/text-editor.spec.ts`.

## npm package: Quick Notes

This app is packaged for npm as **`@clarkcant/quick-notes`** 1.0.0 under Apache-2.0 (`package.json`, `LICENSE`).
**It is not on npm yet.** Publishing needs an account that owns the `@clarkcant` npm scope, and no version has been
published, so no Marketplace lists it either. The source is
[examples/reference-apps/text-editor](https://github.com/digitopvn/clarkcant/tree/main/examples/reference-apps/text-editor).

- **What it asks for:** nothing. No network origin, no filesystem path, no microphone or camera, no requested
  capability and no lifecycle script. Files reach it only through the host's picker and export prompt.
- **Platforms:** macOS, Linux and Windows on x64 and arm64, and `web`, as `clarkcant.json` declares. Its widgets are
  plain web pages with no native code.
- **What the archive ships:** `clarkcant.json`, `widgets/`, the four `fixtures/` prop sets, this README and the
  licence. The tests stay in the repository.
- **Build the archive:** `node packages/widget-cli/src/cli.ts widget pack examples/reference-apps/text-editor` writes
  `dist/clarkcant-quick-notes-1.0.0.tgz`, and `widget publish` prepares `dist/directory-entry.json`, which names that
  exact npm version and the archive's content digest. Neither command uploads anything, and `dist/` is not committed.
- **It ships with ClarkCant:** a node installs it by itself when it first starts, so the steps below are only for a
  copy you changed.
- **Install it today:** put the entry `widget publish --source local` prepares in a JSON array, point the node's
  `CC_DIRECTORY_INDEX` at that file, and install it from Clark's directory search.
- **Install it once published:** a node installs the exact npm version a directory entry names, and refuses the
  archive unless npm's integrity and the entry's content digest both match.
- **Known limits:** files up to 1 MiB of UTF-8 text; Ask Clark rewrites one line of at most 200 UTF-16 units; the
  desktop *Replace original* path is tested against a simulated shell, not the real one. The package has no preview
  screenshots yet.
