/**
 * The canvas: the space over the conversation, what stands on it, and its list.
 *
 * In the panels layer, the last one, so the shared buttons it places keep their look and only their place is decided
 * here. Only `transform` and `opacity` are animated, and the durations are tokens, which reduced motion sets to nothing.
 */
export const CANVAS_CSS = `
@layer panels {
/* The conversation stays laid out under it, so its scroll position is still there when the canvas goes. */
.cc-shell[data-canvas-open] .cc-body { position: relative; }
.cc-shell[data-canvas-open="instead"] .cc-body { justify-content: flex-end; }
.cc-shell[data-canvas-open="instead"] :is(.cc-scroll, .cc-pins, .cc-pin-expanded, .cc-dot-grid) { visibility: hidden; }
/* Beside it, the chat keeps a column wide enough to read and to write in, and the canvas has the rest. */
.cc-shell[data-canvas-open="beside"] { --cc-canvas-chat: clamp(380px, 36%, 560px); }
.cc-shell[data-canvas-open="beside"] .cc-body { padding-inline-end: calc(100% - var(--cc-canvas-chat)); }
.cc-shell[data-canvas-open="beside"] .cc-canvas {
  inset-inline-start: var(--cc-canvas-chat); background: var(--cc-canvas); border-inline-start: var(--cc-line, 1px solid) var(--cc-border);
}
.cc-shell[data-canvas-open="beside"] .cc-pin-expanded[data-away] .cc-live-slot { display: none; }
.cc-away {
  display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-xs); padding: var(--cc-space-sm) var(--cc-space-md);
  font-size: var(--cc-text-label); color: var(--cc-text-muted); border: 1px dashed var(--cc-border); border-radius: var(--cc-radius-card);
}
.cc-away > span { margin-inline-end: auto; }
.cc-shell[data-canvas-open="instead"] .cc-orb-stage { opacity: 0.28; transition: opacity var(--cc-motion-panel) var(--cc-motion-easing); }

.cc-canvas {
  position: absolute; inset: 0; z-index: 2; overflow: clip; outline: none;
  font-size: var(--cc-text-body-sm); line-height: var(--cc-leading-body-sm);
  animation: cc-canvas-in var(--cc-motion-panel) var(--cc-motion-easing);
}
/* Their own ring says where the keyboard is; the app's would be a second one round it, and square off the corners. */
:is(.cc-canvas, .cc-canvas-item):focus-visible { outline: none; border-radius: 0; }
.cc-canvas-item:focus-visible { border-radius: var(--cc-radius-card); }
.cc-canvas:focus-visible::after {
  content: ""; position: absolute; inset: 2px; pointer-events: none;
  border: 2px solid var(--cc-focus); border-radius: var(--cc-radius-card);
}
@keyframes cc-canvas-in { from { opacity: 0; } }

/* ---- the space ---- */
.cc-canvas-stage {
  position: absolute; inset: 0; overflow: clip; touch-action: none; cursor: grab; user-select: none;
  --cc-canvas-dot: color-mix(in srgb, var(--cc-text-tertiary) 26%, transparent);
  background-image: radial-gradient(circle, var(--cc-canvas-dot) 1px, transparent 1.6px);
  background-size: 22px 22px;
  background-position: calc(50% + var(--cc-canvas-grid-x, 0px)) calc(50% + var(--cc-canvas-grid-y, 0px));
}
.cc-canvas-stage[data-tool="select"] { cursor: crosshair; }
.cc-canvas-stage[data-gesture="pan"] { cursor: grabbing; }
.cc-canvas-stage[data-focused] { cursor: default; touch-action: auto; }
.cc-canvas[data-space="list"] .cc-canvas-stage:not([data-focused]) { visibility: hidden; }
.cc-canvas-world { position: absolute; left: 50%; top: 50%; width: 0; height: 0; transform-origin: 0 0; }
.cc-canvas-world[data-gliding] { transition: transform var(--cc-motion-enter) var(--cc-motion-easing); }
.cc-canvas-lasso {
  position: absolute; display: none; pointer-events: none; border-radius: var(--cc-radius-badge);
  border: 1px solid var(--cc-accent); background: color-mix(in srgb, var(--cc-accent) 12%, transparent);
}

/* ---- an item ---- */
.cc-canvas-item {
  position: absolute; display: flex; flex-direction: column; transform-origin: 0 0; outline: none;
  color: var(--cc-text); background: var(--cc-card);
  border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-card);
  box-shadow: 0 1px 2px rgb(0 0 0 / 12%);
}
.cc-canvas-item:not([data-detail="full"]) { cursor: grab; }
.cc-canvas-item[data-dragging] { opacity: 0.92; box-shadow: var(--cc-shadow-popover, 0 8px 24px rgb(0 0 0 / 35%)); cursor: grabbing; }
.cc-canvas-stage[data-focused] :is(.cc-canvas-item:not([data-presented]), .cc-canvas-group) { visibility: hidden; }
.cc-canvas-item[data-presented] { cursor: default; box-shadow: var(--cc-shadow-popover, 0 8px 24px rgb(0 0 0 / 35%)); animation: cc-canvas-in var(--cc-motion-normal) var(--cc-motion-easing); }
/* Drawn at one thickness whatever the zoom, and never wider than the space beside a neighbour. */
.cc-canvas-outline, .cc-canvas-item:focus-visible::after, .cc-canvas-item[data-lassoed]::after {
  content: ""; position: absolute; pointer-events: none;
  inset: calc(-3px * var(--cc-canvas-inverse, 1)); border-radius: calc(var(--cc-radius-card) + 2px * var(--cc-canvas-inverse, 1));
  border: calc(2px * var(--cc-canvas-inverse, 1)) solid var(--cc-accent);
}
.cc-canvas-item:focus-visible::after { inset: calc(-6px * var(--cc-canvas-inverse, 1)); border-color: var(--cc-focus); }
.cc-canvas-item[data-presented]:focus-visible::after { inset: 0; border-width: 2px; border-radius: inherit; }

.cc-canvas-head {
  flex: none; display: flex; align-items: center; gap: 0.4em; min-width: 0;
  min-height: 2.7em; padding: 0 0.3em 0 0.75em;
  font-size: calc(var(--cc-text-label) * var(--cc-canvas-text, 1)); line-height: 1.3;
  border-bottom: var(--cc-line, 1px solid) var(--cc-border);
}
.cc-canvas-head[data-canvas-grip] { cursor: grab; touch-action: none; }
.cc-canvas-item[data-pinned] .cc-canvas-head { cursor: default; }
.cc-canvas-item[data-presented] .cc-canvas-head { min-height: 48px; font-size: var(--cc-text-body-sm); padding-inline: var(--cc-space-xs); gap: var(--cc-space-xs); }
.cc-canvas-look, .cc-canvas-pin { flex: none; display: inline-flex; color: var(--cc-text-muted); }
.cc-canvas-head :is(.cc-canvas-look, .cc-canvas-pin, .cc-canvas-knob, .cc-canvas-mark) .cc-icon { width: 1.25em; height: 1.25em; }
.cc-canvas-title { flex: 1 1 auto; min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cc-canvas-name-field {
  flex: 1 1 auto; min-width: 0; font: inherit; font-weight: 600; color: var(--cc-text); background: var(--cc-canvas);
  border: 1px solid var(--cc-accent); border-radius: var(--cc-radius-badge); padding: 0.2em 0.4em; user-select: text;
}
.cc-canvas-knob, .cc-canvas-mark {
  flex: none; display: inline-grid; place-items: center; width: 2.15em; height: 2.15em; padding: 0; font: inherit;
  color: var(--cc-text-muted); background: transparent; border: 0; border-radius: var(--cc-radius-button); cursor: pointer;
}
.cc-canvas-mark { color: var(--cc-warning); }
.cc-canvas-knob:hover { color: var(--cc-text); background: var(--cc-elevated); }
:is(.cc-canvas-knob, .cc-canvas-mark, .cc-canvas-tool, .cc-canvas-line, .cc-canvas-folded, .cc-canvas-row input):focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 1px; }

.cc-canvas-body { flex: 1 1 auto; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: var(--cc-space-sm); user-select: text; cursor: auto; touch-action: pan-x pan-y; }
.cc-canvas-item[data-item-kind="note"] .cc-canvas-body { padding: 0; }
.cc-canvas-item[data-item-kind="note"] { background: color-mix(in srgb, var(--cc-warning) 7%, var(--cc-card)); }
/* The item's own bar says the name already. */
.cc-canvas-body .cc-live-title { visibility: hidden; }
.cc-canvas-note {
  display: block; width: 100%; height: 100%; padding: var(--cc-space-sm); resize: none; font: inherit;
  font-size: var(--cc-text-body-md); line-height: 1.5; color: var(--cc-text); background: transparent; border: 0; outline: none;
}
.cc-canvas-note:focus-visible { box-shadow: inset 0 0 0 2px var(--cc-focus); border-radius: 0 0 var(--cc-radius-card) var(--cc-radius-card); }
.cc-canvas-note::placeholder { color: var(--cc-text-muted); }
.cc-canvas-card { display: flex; flex-direction: column; align-items: flex-start; gap: var(--cc-space-xs); height: 100%; overflow: hidden; }
.cc-canvas-card > .cc-action { flex: none; margin-top: auto; }
.cc-canvas-card[data-canvas-fallback] { padding: var(--cc-space-sm); border-radius: var(--cc-radius-button); background: color-mix(in srgb, var(--cc-warning) 8%, transparent); }
.cc-canvas-said, .cc-canvas-summary { margin: 0; text-wrap: pretty; overflow-wrap: anywhere; }
.cc-canvas-summary { color: var(--cc-text-muted); min-height: 0; overflow: hidden; }
.cc-canvas-said[data-tone="warning"] { color: var(--cc-text); font-weight: 600; }
.cc-canvas-picture { flex: 1 1 auto; min-height: 0; max-width: 100%; object-fit: contain; border-radius: var(--cc-radius-badge); }
.cc-canvas-corner { position: absolute; right: 0; bottom: 0; width: calc(18px * var(--cc-canvas-text, 1)); height: calc(18px * var(--cc-canvas-text, 1)); cursor: nwse-resize; touch-action: none; }
.cc-canvas-corner::after {
  content: ""; position: absolute; right: 26%; bottom: 26%; width: 38%; height: 38%;
  border: solid var(--cc-text-muted); border-width: 0 calc(1.5px * var(--cc-canvas-text, 1)) calc(1.5px * var(--cc-canvas-text, 1)) 0; border-bottom-right-radius: 3px;
}

/* Too small to read in place: its name at a size that can be read, or only its picture. */
.cc-canvas-small {
  flex: 1; min-height: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center;
  gap: calc(4px * var(--cc-canvas-inverse, 1)); padding: calc(4px * var(--cc-canvas-inverse, 1)); overflow: hidden;
  font-size: calc(11px * var(--cc-canvas-inverse, 1)); line-height: 1.25; font-weight: 600; color: var(--cc-text);
}
.cc-canvas-small > .cc-icon { flex: none; width: calc(16px * var(--cc-canvas-inverse, 1)); height: calc(16px * var(--cc-canvas-inverse, 1)); color: var(--cc-text-muted); }
.cc-canvas-small > span { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; overflow: hidden; overflow-wrap: anywhere; }
.cc-canvas-number {
  position: absolute; left: calc(-8px * var(--cc-canvas-inverse, 1)); top: calc(-8px * var(--cc-canvas-inverse, 1)); pointer-events: none;
  display: grid; place-items: center; min-width: 1.8em; height: 1.8em; padding: 0 0.4em; border-radius: 1em;
  font-size: calc(12px * var(--cc-canvas-inverse, 1)); font-weight: 700; font-variant-numeric: tabular-nums;
  color: var(--cc-on-accent); background: var(--cc-accent);
}

/* ---- a group ---- */
.cc-canvas-group {
  position: absolute; border-radius: calc(var(--cc-radius-card) + 6px); background: color-mix(in srgb, var(--cc-text) 4%, transparent);
  border: calc(1px * var(--cc-canvas-inverse, 1)) solid color-mix(in srgb, var(--cc-text) 14%, transparent);
}
.cc-canvas-group-head {
  position: absolute; left: 0; bottom: 100%; width: max-content; transform-origin: 0 100%;
  display: flex; align-items: center; gap: 2px; min-height: 32px; padding: 0 4px; font-size: var(--cc-text-label); cursor: grab; touch-action: none;
}
/* From far away the name is taller than the room above the group. It is read over what stands there, not cut by it. */
.cc-canvas-group-head[data-far] { z-index: 1000; background: var(--cc-elevated); border-radius: var(--cc-radius-button); }
.cc-canvas-folded {
  width: 100%; height: 100%; display: flex; flex-direction: column; justify-content: center; gap: 4px; padding: var(--cc-space-sm); overflow: hidden;
  text-align: start; font: inherit; font-size: calc(var(--cc-text-label) * var(--cc-canvas-text, 1)); color: var(--cc-text-muted);
  background: var(--cc-card); border: 0; border-radius: inherit; cursor: pointer;
}
.cc-canvas-folded > strong { color: var(--cc-text); }
.cc-canvas-folded > span { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }

/* ---- what floats over it ---- */
.cc-canvas-tools, .cc-canvas-line, .cc-canvas-reply, .cc-canvas-finder, .cc-canvas-menu {
  color: var(--cc-text); background: var(--cc-elevated); border: var(--cc-line, 1px solid) var(--cc-border);
  border-radius: var(--cc-radius-card); box-shadow: var(--cc-shadow-popover, 0 8px 24px rgb(0 0 0 / 35%));
}
.cc-canvas-tools { display: flex; align-items: center; gap: 2px; padding: 4px; }
.cc-canvas-bar { position: absolute; z-index: 3; top: var(--cc-space-sm); left: 50%; transform: translateX(-50%); max-width: calc(100% - 2 * var(--cc-space-xs)); }
.cc-canvas-tools-gap { flex: none; width: 1px; height: 18px; margin: 0 4px; background: var(--cc-border); }
.cc-canvas-tool {
  flex: none; display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-width: 32px; height: 32px; padding: 0 7px;
  font: inherit; font-size: var(--cc-text-label); font-weight: 600; white-space: nowrap; color: var(--cc-text);
  background: transparent; border: 0; border-radius: var(--cc-radius-button); cursor: pointer;
}
.cc-canvas-tool:hover:not(:disabled) { background: color-mix(in srgb, var(--cc-text) 9%, transparent); }
.cc-canvas-tool:active:not(:disabled) { transform: scale(0.97); }
.cc-canvas-tool:disabled { color: var(--cc-text-tertiary); cursor: default; }
.cc-canvas-tool[aria-pressed="true"] { color: var(--cc-accent); background: color-mix(in srgb, var(--cc-accent) 14%, transparent); }
.cc-canvas-percent { flex: none; min-width: 4.2ch; padding: 0 4px; text-align: center; font-size: var(--cc-text-label); font-variant-numeric: tabular-nums; color: var(--cc-text-muted); white-space: nowrap; }
.cc-canvas-foot {
  position: absolute; z-index: 3; inset: auto var(--cc-space-sm) var(--cc-space-xs); display: flex; align-items: flex-end; gap: var(--cc-space-xs); pointer-events: none;
}
.cc-canvas-foot > * { pointer-events: auto; }
.cc-canvas-foot-start { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: var(--cc-space-xs); pointer-events: none; }
.cc-canvas-foot-start > * { max-width: min(100%, 440px); }
.cc-canvas-zoom, .cc-canvas-choice { flex: none; }
.cc-canvas-status { display: flex; flex-direction: column; align-items: flex-start; gap: var(--cc-space-xs); }
.cc-canvas-line, .cc-canvas-reply {
  pointer-events: auto; display: flex; align-items: center; gap: var(--cc-space-xs); margin: 0; padding: 5px 6px 5px 12px; min-height: 40px;
  font: inherit; font-size: var(--cc-text-label); line-height: 1.35; text-align: start; animation: cc-canvas-in var(--cc-motion-normal) var(--cc-motion-easing);
}
.cc-canvas-line > span, .cc-canvas-reply-words { min-width: 0; padding-inline-end: 6px; overflow-wrap: anywhere; }
.cc-canvas-line .cc-icon { flex: none; color: var(--cc-warning); }
button.cc-canvas-line { cursor: pointer; }
.cc-canvas-line .cc-action, .cc-canvas-reply .cc-action { flex: none; }
.cc-canvas-line[data-tone="warning"], .cc-canvas-reply[data-tone="warning"] { border-color: color-mix(in srgb, var(--cc-warning) 55%, var(--cc-border)); }
.cc-canvas-reply-words { flex: 1 1 auto; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }

.cc-canvas-menu {
  position: absolute; z-index: 5; display: flex; flex-direction: column; min-width: 190px; max-width: min(300px, calc(100% - 16px)); max-height: calc(100% - 16px); overflow: auto; padding: 4px;
  animation: cc-canvas-in var(--cc-motion-micro) var(--cc-motion-easing);
}
.cc-canvas-menu button {
  flex: none; min-height: 34px; padding: 6px 10px; font: inherit; text-align: start; color: var(--cc-text); background: transparent; border: 0; border-radius: var(--cc-radius-button); cursor: pointer;
}
.cc-canvas-menu button:is(:hover, :focus-visible) { outline: none; background: color-mix(in srgb, var(--cc-text) 10%, transparent); }
.cc-canvas-menu button:focus-visible { box-shadow: inset 0 0 0 2px var(--cc-focus); }
.cc-canvas-menu button[data-tone="danger"] { color: var(--cc-danger); }

.cc-canvas-finder {
  position: absolute; z-index: 4; top: var(--cc-space-sm); left: 50%; transform: translateX(-50%);
  display: flex; flex-direction: column; width: min(480px, calc(100% - 2 * var(--cc-space-xs))); max-height: calc(100% - 2 * var(--cc-space-sm));
  animation: cc-canvas-in var(--cc-motion-normal) var(--cc-motion-easing);
}
.cc-canvas-finder-field { flex: none; display: flex; align-items: center; gap: var(--cc-space-xs); padding: 6px 8px 6px 14px; border-bottom: var(--cc-line, 1px solid) var(--cc-border); }
.cc-canvas-finder-field > .cc-icon { flex: none; color: var(--cc-text-muted); }
.cc-canvas-finder-field input { flex: 1; min-width: 0; height: 36px; font: inherit; font-size: var(--cc-text-body-md); color: var(--cc-text); background: transparent; border: 0; outline: none; }
.cc-canvas-finder-field input::placeholder { color: var(--cc-text-muted); }
.cc-canvas-finder:focus-within { border-color: var(--cc-focus); }
.cc-canvas-finder-head { flex: none; margin: 0; padding: 10px 14px 4px; font-size: var(--cc-text-label); color: var(--cc-text-muted); }
.cc-canvas-finder ul { margin: 0; padding: 0 6px 6px; list-style: none; overflow: auto; }
.cc-canvas-finder li { display: flex; align-items: center; gap: 10px; padding: 7px 8px; min-height: 48px; border-radius: var(--cc-radius-button); cursor: pointer; }
.cc-canvas-finder li > .cc-icon { flex: none; color: var(--cc-text-muted); }
.cc-canvas-finder li > span { display: grid; min-width: 0; }
.cc-canvas-finder li[aria-selected="true"] { background: color-mix(in srgb, var(--cc-accent) 14%, transparent); }

/* ---- nothing to draw ---- */
.cc-canvas-blank {
  position: absolute; inset: 0; margin: auto; width: min(100% - 2 * var(--cc-space-lg), 400px); height: max-content; text-align: center; color: var(--cc-text-muted); text-wrap: pretty;
}
.cc-canvas-blank h2 { margin: 0 0 var(--cc-space-xs); font-size: var(--cc-text-heading-md); color: var(--cc-text); }
.cc-canvas-blank p { margin: 0 0 var(--cc-space-md); }
.cc-canvas-side-actions { display: flex; flex-wrap: wrap; gap: var(--cc-space-xs); }
.cc-canvas-blank .cc-canvas-side-actions { justify-content: center; }

/* ---- the list ---- */
/* Below the tools, so no row and no focus is ever under them. */
.cc-canvas-list { position: absolute; inset: 60px 0 0; overflow: auto; overscroll-behavior: contain; padding: 8px var(--cc-space-md) 72px; scroll-padding-block: 8px 72px; }
.cc-canvas-list > * { max-width: 760px; margin: 0 auto var(--cc-space-sm); }
.cc-canvas-rows { margin-block: 0; padding: 0; list-style: none; }
.cc-canvas-run { padding: var(--cc-space-xs); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-card); background: color-mix(in srgb, var(--cc-text) 3%, transparent); }
.cc-canvas-run > header { display: flex; align-items: center; gap: var(--cc-space-xs); min-height: 36px; }
.cc-canvas-run h3 { min-width: 0; margin: 0; font-size: var(--cc-text-body-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cc-canvas-run > header > .cc-canvas-row-about { flex: 1 0 auto; }
.cc-canvas-row {
  display: flex; align-items: center; gap: 10px; min-height: 56px; padding: 6px 10px; margin-top: 4px; border-radius: var(--cc-radius-button); outline-offset: -2px;
  background: var(--cc-card); border: var(--cc-line, 1px solid) var(--cc-border);
}
.cc-canvas-row:focus-visible { outline: 2px solid var(--cc-focus); }
.cc-canvas-row[data-chosen] { border-color: var(--cc-accent); }
.cc-canvas-row input[type="checkbox"] { flex: none; width: 18px; height: 18px; margin: 0; accent-color: var(--cc-accent); }
.cc-canvas-row-number { flex: none; width: 2.4ch; text-align: end; font-size: var(--cc-text-label); font-variant-numeric: tabular-nums; color: var(--cc-text-muted); }
.cc-canvas-row-text { flex: 1 1 auto; min-width: 0; display: grid; }
.cc-canvas-row-title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cc-canvas-row-about { font-size: var(--cc-text-label); line-height: 1.35; color: var(--cc-text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cc-canvas-row-about[data-tone="warning"] { white-space: normal; color: var(--cc-warning); }
.cc-canvas-row .cc-action, .cc-canvas-row .cc-canvas-knob { flex: none; }
:is(.cc-canvas-row, .cc-canvas-run > header, .cc-canvas-finder, .cc-canvas-reply, .cc-canvas-item[data-presented]) .cc-canvas-knob { width: 32px; height: 32px; }

/* ---- changes to look at ---- */
.cc-canvas-review { display: grid; gap: var(--cc-space-md); }
.cc-canvas-dispute { display: grid; gap: var(--cc-space-xs); }
.cc-canvas-dispute h3 { margin: 0; font-size: var(--cc-text-body-md); overflow-wrap: anywhere; }
.cc-canvas-dispute p { margin: 0; }
.cc-canvas-side { display: grid; justify-items: start; gap: 6px; padding: var(--cc-space-sm); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-button); }
.cc-canvas-side p, .cc-canvas-dispute blockquote { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 12em; overflow: auto; }
.cc-canvas-dispute blockquote { padding-inline-start: var(--cc-space-sm); border-inline-start: 2px solid var(--cc-border); }
.cc-canvas-side-by { font-size: var(--cc-text-label); color: var(--cc-text-muted); }
.cc-canvas-merge { width: 100%; font: inherit; color: var(--cc-text); background: var(--cc-canvas); border: 1px solid var(--cc-border); border-radius: var(--cc-radius-button); padding: var(--cc-space-xs); resize: vertical; }
.cc-canvas-merge:focus-visible { outline: 2px solid var(--cc-focus); }

[data-open-live] + [data-put-on-canvas], .cc-action + [data-put-on-canvas] { margin-block-start: var(--cc-space-xs); margin-inline-start: var(--cc-space-xs); }
.cc-card-actions > [data-put-on-canvas] { margin: 0; }
.cc-card-actions:empty { display: none; }
.cc-canvas-dispute blockquote[data-conflict-keeps] { color: var(--cc-text); }
[data-canvas-mark][aria-pressed="true"] { color: var(--cc-accent); }

/* A picture or a print shows the things, not what is drawn over them to work on them, nor the Orb behind them. Each keeps its place meanwhile. */
.cc-canvas[data-canvas-capturing] { background: var(--cc-canvas); }
.cc-canvas[data-canvas-capturing] :is([data-canvas-chrome], [data-canvas-chrome] *, .cc-canvas-knob, .cc-canvas-mark) { visibility: hidden !important; }
.cc-canvas[data-canvas-capturing]::after, .cc-canvas[data-canvas-capturing] .cc-canvas-item::after { display: none !important; }
.cc-canvas[data-canvas-capturing] * { outline: none !important; caret-color: transparent; }
.cc-canvas[data-canvas-capturing] .cc-canvas-note { box-shadow: none; }
@media print {
  .cc-canvas :is([data-canvas-chrome], [data-canvas-chrome] *, .cc-canvas-knob, .cc-canvas-mark) { visibility: hidden !important; }
  .cc-canvas::after, .cc-canvas .cc-canvas-item::after { display: none !important; }
}

@media (max-width: 639px) {
  /* The bar takes the width, and the words beside its first sign go before any of its buttons does. */
  .cc-canvas-bar { left: var(--cc-space-xs); right: var(--cc-space-xs); transform: none; justify-content: space-between; gap: 0; max-width: none; }
  .cc-canvas-bar .cc-canvas-tools-gap { display: none; }
  .cc-canvas-foot { inset-inline: var(--cc-space-xs); flex-wrap: wrap-reverse; justify-content: flex-end; }
  .cc-canvas-foot-start { flex-basis: 100%; }
  .cc-canvas-choice .cc-canvas-tool > span { display: none; }
  .cc-canvas-list { padding-inline: var(--cc-space-xs); }
  .cc-canvas-row { gap: 8px; padding-inline: 8px; }
  .cc-canvas-row-number { display: none; }
  .cc-canvas-item[data-presented] { border-radius: 0; border-inline: 0; }
}
@media (pointer: coarse) {
  .cc-canvas-tool { min-width: 44px; height: 44px; }
  .cc-canvas-bar .cc-canvas-tool { min-width: 40px; padding: 0 4px; }
  .cc-canvas-menu button { min-height: 44px; }
  .cc-canvas-group-head { min-height: 44px; }
  .cc-canvas-item:not([data-presented]) .cc-canvas-head { min-height: calc(44px * var(--cc-canvas-text, 1)); }
  .cc-canvas-head :is(.cc-canvas-knob, .cc-canvas-mark) { width: calc(40px * var(--cc-canvas-text, 1)); height: calc(40px * var(--cc-canvas-text, 1)); }
  .cc-canvas-group-head .cc-canvas-knob, :is(.cc-canvas-row, .cc-canvas-run > header, .cc-canvas-finder, .cc-canvas-reply, .cc-canvas-item[data-presented]) .cc-canvas-knob { width: 44px; height: 44px; }
  .cc-canvas-row input[type="checkbox"] { width: 24px; height: 24px; }
  .cc-canvas-corner { width: calc(32px * var(--cc-canvas-text, 1)); height: calc(32px * var(--cc-canvas-text, 1)); }
}
}
`;
