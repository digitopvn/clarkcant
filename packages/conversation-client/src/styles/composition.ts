/**
 * A composed surface with rows of its own: what it says about them, the rules behind it, and the parts that show time,
 * candidates and a drawing.
 *
 * In the panels layer, the last one, because the buttons it sizes are drawn by an earlier layer and an earlier layer
 * never wins over them.
 */
export const COMPOSITION_CSS = `
@layer panels {
/* Said and undone above the parts. Quiet until there is something to say. */
.cc-composition, .cc-rules, .cc-part-foot { font-size: var(--cc-text-body-sm); overflow-wrap: anywhere; min-width: 0; }
.cc-composition { display: flex; flex-direction: column; gap: var(--cc-space-sm); }
.cc-composition-tools { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-xs) var(--cc-space-sm); }
.cc-composition-said { color: var(--cc-text-muted); font-size: var(--cc-text-label); }
.cc-composition h4, .cc-rules h4 { margin: 0; font-size: var(--cc-text-body-sm); font-weight: 600; }
.cc-composition p, .cc-rules p { margin: 0; }
.cc-composition-refusal { color: var(--cc-warning); }
.cc-composition-refusal details { color: var(--cc-text-muted); font-size: var(--cc-text-label); }
.cc-proposal, .cc-gap {
  display: flex; flex-direction: column; gap: var(--cc-space-sm); padding: var(--cc-space-md);
  background: var(--cc-elevated); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-badge);
}
.cc-proposal { border-color: var(--cc-accent); }
.cc-proposal > ul { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: var(--cc-space-sm); }
.cc-proposal > ul > li > span { display: block; font-variant-numeric: tabular-nums; }
.cc-gap > div:not(.cc-row-actions) { display: flex; flex-direction: column; gap: var(--cc-space-xs); }
.cc-preview { max-height: 45vh; overflow: auto; overscroll-behavior: contain; }
.cc-preview ul { list-style: none; margin: 0; padding: 0; }
.cc-preview-rows > li { padding: var(--cc-space-xs) 0; border-top: var(--cc-line, 1px solid) var(--cc-border); }
.cc-preview-rows > li > ul { padding-inline-start: var(--cc-space-md); font-variant-numeric: tabular-nums; }
.cc-preview small, .cc-preview [data-follows] { color: var(--cc-text-muted); }
.cc-preview [data-preview-stale] { color: var(--cc-warning); }
.cc-preview-totals { padding-top: var(--cc-space-xs); border-top: 2px solid var(--cc-border); font-variant-numeric: tabular-nums; }
.cc-needs { display: flex; flex-direction: column; gap: var(--cc-space-sm); }
.cc-need { display: flex; flex-direction: column; gap: var(--cc-space-xs); padding: var(--cc-space-xs) 0; }
.cc-composition summary, .cc-rules summary, .cc-part-foot summary, .cc-pick-more > summary { cursor: pointer; min-height: 32px; display: flex; align-items: center; gap: var(--cc-space-xs); width: fit-content; list-style: none; }
.cc-composition summary::-webkit-details-marker, .cc-rules summary::-webkit-details-marker, .cc-part-foot summary::-webkit-details-marker, .cc-pick-more > summary::-webkit-details-marker { display: none; }
.cc-composition summary::before, .cc-rules summary::before, .cc-part-foot summary::before, .cc-pick-more > summary::before { content: "▸"; content: "▸" / ""; color: var(--cc-text-tertiary); font-size: var(--cc-text-meta); }
.cc-composition details[open] > summary::before, .cc-rules[open] > summary::before, .cc-part-foot details[open] > summary::before, .cc-pick-more[open] > summary::before { content: "▾"; content: "▾" / ""; }
.cc-composition summary:focus-visible, .cc-rules summary:focus-visible, .cc-part-foot summary:focus-visible, .cc-pick-more > summary:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; border-radius: var(--cc-radius-badge); }

/* The rules, closed until wanted. */
.cc-rules { border-top: var(--cc-line, 1px solid) var(--cc-border); padding-top: var(--cc-space-xs); }
.cc-rules > summary { font-weight: 600; }
.cc-rules-body { display: flex; flex-direction: column; gap: var(--cc-space-lg); padding-top: var(--cc-space-sm); }
.cc-rules-body > section { display: flex; flex-direction: column; gap: var(--cc-space-sm); min-width: 0; }
.cc-rules ul { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: var(--cc-space-xs); }
.cc-transforms > li { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--cc-space-xs) var(--cc-space-sm); }
.cc-transforms small { color: var(--cc-text-muted); }
.cc-build { display: flex; flex-wrap: wrap; align-items: flex-end; gap: var(--cc-space-sm); }
.cc-build-field { display: flex; flex-direction: column; gap: var(--cc-space-xxs); flex: 1 1 11rem; max-width: 22rem; min-width: 0; }
.cc-check { display: inline-flex; align-items: center; gap: var(--cc-space-xs); min-height: 32px; }

/* The values of one row, as fields. */
.cc-row-panel { display: flex; flex-direction: column; gap: var(--cc-space-sm); padding-top: var(--cc-space-sm); border-top: var(--cc-line, 1px solid) var(--cc-border); }
.cc-row-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 9.5rem), 1fr)); gap: var(--cc-space-sm); }
.cc-row-field { display: flex; flex-direction: column; gap: var(--cc-space-xxs); min-width: 0; }
.cc-row-field > .cc-field-label { font-weight: 400; color: var(--cc-text-muted); font-size: var(--cc-text-label); }
.cc-row-field > .cc-action { align-self: flex-start; }
.cc-row-field output { min-height: 32px; display: flex; align-items: center; font-variant-numeric: tabular-nums; }
.cc-row-field > input[type="checkbox"], .cc-check > input { width: 20px; height: 20px; margin: 0; accent-color: var(--cc-accent); }
.cc-row-field[data-missing="true"] .cc-field-input { border-color: var(--cc-warning); }
.cc-row-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-xs); }
.cc-origin { color: var(--cc-text-muted); font-size: var(--cc-text-meta); }
.cc-origin[data-origin="assumed"] { color: var(--cc-warning); }
.cc-missing { color: var(--cc-warning); font-size: var(--cc-text-label); }
.cc-stale { display: flex; flex-direction: column; align-items: flex-start; gap: var(--cc-space-xs); }
.cc-stale > p { margin: 0; }

/* A value in a table is the button that opens it for typing, drawn as the value it is. */
.cc-cell { display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-xxs) var(--cc-space-xs); max-width: 100%; }
.cc-cell > .cc-field-input { width: 9rem; max-width: 100%; }
.cc-cell-value {
  cursor: text; font: inherit; color: inherit; text-align: inherit; min-height: 28px; min-width: 2.5rem; padding: 0 var(--cc-space-xs); margin-inline-start: calc(-1 * var(--cc-space-xs));
  background: transparent; border: 1px solid transparent; border-bottom: 1px dashed var(--cc-border); border-radius: var(--cc-radius-badge) var(--cc-radius-badge) 0 0;
}
.cc-cell-value:hover { border-color: var(--cc-accent); }
.cc-cell-value:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 1px; }
.cc-cell:has(> .cc-row-remove) { display: flex; }
.cc-row-remove {
  margin-inline-start: auto; cursor: pointer; font: inherit; color: var(--cc-text-muted); background: transparent; border: 1px solid transparent; border-radius: var(--cc-radius-badge);
  min-width: 28px; min-height: 28px; padding: 0;
}
.cc-row-remove:hover { color: var(--cc-text); border-color: var(--cc-border); }
.cc-row-remove:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 1px; }

/*
 * Tracks. A stretch's place and length are its start and its duration, so both are positions on the strip rather than
 * widths that push each other. The strip keeps a readable width and scrolls by itself; the page never does.
 */
.cc-track { min-width: 0; }
.cc-track-scroll { overflow-x: auto; overscroll-behavior-x: contain; padding-bottom: var(--cc-space-xs); }
.cc-track-lanes { display: flex; flex-direction: column; gap: var(--cc-space-sm); min-width: 480px; padding-inline-end: var(--cc-space-lg); }
.cc-track-axis { position: relative; height: 1.4em; color: var(--cc-text-muted); font-size: var(--cc-text-meta); font-variant-numeric: tabular-nums; }
.cc-track-axis > span { position: absolute; inset-block-start: 0; border-inline-start: 1px solid var(--cc-border); padding-inline-start: 3px; white-space: nowrap; }
.cc-track-lane { display: flex; flex-direction: column; align-items: flex-start; gap: var(--cc-space-xxs); }
.cc-track-name { position: sticky; inset-inline-start: 0; color: var(--cc-text-muted); font-size: var(--cc-text-label); }
.cc-track-add { position: sticky; inset-inline-start: 0; }
.cc-track-strip {
  position: relative; width: 100%; height: 44px; background: var(--cc-elevated);
  border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-badge); box-sizing: border-box;
}
.cc-track-item {
  position: absolute; inset-block: 2px; min-width: 14px; box-sizing: border-box; padding: 0 var(--cc-space-sm); overflow: hidden; display: flex; align-items: center;
  font: inherit; font-size: var(--cc-text-label); color: var(--cc-text); text-align: start; cursor: pointer;
  background: color-mix(in oklab, var(--cc-slice, var(--cc-accent)) 24%, var(--cc-card)); border: 1px solid var(--cc-slice, var(--cc-accent)); border-radius: var(--cc-radius-badge);
  /* A finger that means the page still scrolls it up and down; sideways belongs to the stretch. */
  touch-action: pan-y; user-select: none; -webkit-user-select: none;
}
.cc-track-item[data-editable="true"] { cursor: grab; }
.cc-track-item[data-dragging="true"] { cursor: grabbing; z-index: 2; opacity: 0.9; }
.cc-track-item[aria-pressed="true"] { border-width: 2px; z-index: 1; }
.cc-track-item[data-stale="true"] { border-style: dashed; border-color: var(--cc-warning); }
.cc-track-item:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; z-index: 3; }
.cc-track-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; pointer-events: none; }
.cc-track-end { position: absolute; inset-block: 0; inset-inline-end: 0; width: 10px; cursor: ew-resize; border-inline-end: 3px solid var(--cc-slice, var(--cc-accent)); }

/* Candidates. What is chosen is said in words and drawn as a frame, never by colour alone. */
.cc-picks { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 13rem), 1fr)); gap: var(--cc-space-sm); align-items: start; }
.cc-pick {
  display: flex; flex-direction: column; gap: var(--cc-space-xs); min-width: 0; padding: var(--cc-space-sm); box-sizing: border-box;
  border: 1px solid var(--cc-border); border-radius: var(--cc-radius-badge); background: var(--cc-elevated); font-size: var(--cc-text-body-sm); overflow-wrap: anywhere;
}
.cc-pick[data-chosen="true"] { border-color: var(--cc-accent); box-shadow: inset 0 0 0 1px var(--cc-accent); }
.cc-pick[data-chosen="false"] { border-style: dashed; }
.cc-pick[data-chosen="false"] .cc-pick-picture { opacity: 0.5; }
.cc-pick:has(.cc-pick-more[open]) { grid-column: 1 / -1; }
.cc-pick-picture { display: flex; justify-content: center; }
.cc-pick-name { cursor: pointer; font: inherit; font-weight: 600; color: var(--cc-text); background: transparent; border: 0; padding: 0; min-height: 28px; text-align: start; }
.cc-pick-name[aria-current="true"] { text-decoration: underline; text-underline-offset: 3px; }
.cc-pick-name:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; border-radius: var(--cc-radius-badge); }
.cc-pick-note { margin: 0; color: var(--cc-text-muted); font-size: var(--cc-text-label); }
.cc-pick-choice { display: flex; flex-wrap: wrap; gap: var(--cc-space-xs); }
.cc-pick-more { display: flex; flex-direction: column; }
.cc-pick-more[open] > :not(summary) { margin-top: var(--cc-space-sm); }
.cc-pick-choice > .cc-action[aria-pressed="true"], .cc-sketch-examples > .cc-action[aria-pressed="true"], .cc-gap .cc-action[aria-pressed="true"] { border-color: var(--cc-accent); box-shadow: inset 0 0 0 1px var(--cc-accent); font-weight: 600; }
.cc-pick-choice > .cc-action[aria-pressed="true"]::before, .cc-sketch-examples > .cc-action[aria-pressed="true"]::before, .cc-gap .cc-action[aria-pressed="true"]::before { content: "✓ "; content: "✓ " / ""; }

/* The part of a picture that will be used: the rest stays visible, dimmed. */
.cc-crop { position: relative; display: inline-block; overflow: hidden; max-width: 100%; line-height: 0; border-radius: var(--cc-radius-badge); }
.cc-crop > img { display: block; max-width: 100%; max-height: 220px; width: auto; height: auto; }
.cc-crop-window { position: absolute; box-sizing: border-box; border: 2px solid var(--cc-accent); box-shadow: 0 0 0 100vmax rgb(0 0 0 / 0.5); }
.cc-crop-handle { position: absolute; inset: 0; width: 100%; height: 100%; padding: 0; background: transparent; border: 0; cursor: move; touch-action: none; }
.cc-crop-handle:focus-visible { outline: 3px solid var(--cc-focus); outline-offset: -3px; }
.cc-crop-corner { position: absolute; inset-block-end: 0; inset-inline-end: 0; width: 18px; height: 18px; cursor: nwse-resize; background: var(--cc-accent); clip-path: polygon(100% 0, 100% 100%, 0 100%); }

.cc-cell > input[type="checkbox"] { width: 20px; height: 20px; margin: 0; accent-color: var(--cc-accent); }

/* A drawing. */
.cc-sketch-examples { display: flex; flex-wrap: wrap; gap: var(--cc-space-xs); }
.cc-sketch-examples > .cc-action { text-align: start; }
.cc-sketch-area { display: block; width: 100%; max-width: 34rem; height: auto; aspect-ratio: 8 / 5; background: var(--cc-window); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-badge); box-sizing: border-box; }
.cc-sketch-area[data-editable="true"] { cursor: crosshair; touch-action: none; }
.cc-sketch-area polyline { fill: none; stroke: var(--cc-text); stroke-width: 6; stroke-linecap: round; stroke-linejoin: round; }

/* Under a part: what it could not place, and a new row. */
.cc-part-foot { display: flex; flex-direction: column; gap: var(--cc-space-sm); padding-top: var(--cc-space-sm); }
.cc-unplaced { border: 1px dashed var(--cc-warning); border-radius: var(--cc-radius-badge); padding: var(--cc-space-sm); }
.cc-unplaced ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--cc-space-sm); }

@media (pointer: coarse) {
  .cc-composition summary, .cc-rules summary, .cc-part-foot summary, .cc-pick-more > summary, .cc-cell-value, .cc-pick-name, .cc-check, .cc-row-field .cc-field-input, .cc-build-field .cc-field-input, .cc-cell > .cc-field-input { min-height: 44px; }
  .cc-row-remove { min-width: 44px; min-height: 44px; }
  .cc-cell > input[type="checkbox"], .cc-row-field > input[type="checkbox"], .cc-check > input { width: 28px; height: 28px; }
  .cc-track-strip { height: 52px; }
  .cc-track-item { min-width: 24px; }
  .cc-track-end { width: 20px; }
  .cc-crop-corner { width: 32px; height: 32px; }
  .cc-keys-help { display: none; }
}
}
`;
