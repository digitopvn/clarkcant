/**
 * @clarkcant/example-note-widget
 *
 * Reference custom widget: a personal note with a draft, revision-checked saves
 * and no network or filesystem access. It exists to prove the isolated mini-app path end
 * to end, including the part that is usually skipped — keeping the person's text when a
 * save is refused. `clarkcant.json` and `widgets/main/` are the installable package.
 *
 * @status-ref example.note-widget
 *
 * `NOTE_DEFINITION` below is the same as `widgets/main/widget.json`, which the package ships. `editor.ts`
 * is the draft lifecycle over the node's draft store, and it carries the package's one `NOTE_WIDGET_STATUS`
 * label; the frame runs the same lifecycle over widget state. The registry entry names what is still missing.
 *
 * Two properties the fixture exists to demonstrate:
 *   - the frame API keeps this instance's state without requesting any brokered capabilities,
 *     network origins, microphone, camera or filesystem access.
 *   - a save is revision-checked, so a stale save loses and the draft survives
 *     rather than silently overwriting newer content.
 */

import type { WidgetDefinition } from "@clarkcant/contracts";

export const NOTE_DEFINITION: WidgetDefinition = {
  id: "com.clarkcant.example.note.main@1",
  version: "0.3.1",
  renderer: "isolated-app",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: { title: { type: "string", maxLength: 120 } },
    required: ["title"],
  },
  eventSchemas: {
    "draft.changed": { type: "object" },
    "save.requested": { type: "object" },
  },
  stateSchema: {
    type: "object",
    properties: {
      body: { type: "string", maxLength: 10_000 },
      draft: { type: ["string", "null"], maxLength: 10_000 },
      draftBase: { type: ["string", "null"], maxLength: 40 },
      revision: { type: "number" },
    },
  },
  stateVersion: 0,
  semanticDescription: "A personal note with a preserved draft",
  requestedCapabilities: [],
  sizing: { compact: true, expanded: true, minHeight: 160 },
  textFallback: "Personal note. The note text is shown as plain text when the editor cannot be mounted.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/** Declared permissions: nothing. A note needs no network and no filesystem. */
export const PERMISSIONS = { networkOrigins: [], microphone: false, camera: false, filesystem: [] } as const;
