/** The library of what the person and Clark made: its panel, create tiles, filters, cards and one file's view. */
export const ARTIFACT_LIBRARY_CSS = `
@layer panels {
.cc-library-scrim { position: fixed; inset: 0; background: color-mix(in oklab, var(--cc-code) 78%, transparent); z-index: 80; }
.cc-library {
  position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%);
  width: min(1376px, calc(100vw - 32px)); height: calc(100vh - 32px);
  display: flex; flex-direction: column; box-sizing: border-box;
  background: var(--cc-elevated); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-modal);
  box-shadow: var(--cc-shadow-modal, 0 24px 64px color-mix(in oklab, var(--cc-code) 70%, transparent));
  z-index: 81; overflow: hidden;
  animation: cc-modal-in var(--cc-motion-panel) var(--cc-motion-easing);
}
.cc-library:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }

.cc-library-head { display: flex; align-items: center; gap: var(--cc-space-sm); min-height: 64px; padding: var(--cc-space-sm) var(--cc-space-md); border-bottom: var(--cc-line, 1px solid) var(--cc-border); }
.cc-library-mark {
  flex: none; display: grid; place-items: center; width: 36px; height: 36px; border-radius: var(--cc-radius-field, 10px);
  color: var(--cc-on-accent);
  background: linear-gradient(135deg, var(--cc-accent), color-mix(in oklab, var(--cc-accent) 45%, var(--cc-success)));
}
.cc-library-product { font-weight: 700; }
.cc-library-sep { color: var(--cc-text-tertiary); }
.cc-library-name { min-width: 0; }
.cc-library-name h2 { margin: 0; font-size: var(--cc-text-body-md); font-weight: 700; }
.cc-library-name p { margin: 0; color: var(--cc-text-tertiary); font-size: var(--cc-text-label); }
.cc-library-search {
  display: flex; align-items: center; gap: var(--cc-space-xs); flex: 0 1 300px; min-width: 0; min-height: 38px;
  margin-inline-start: auto; padding: 0 var(--cc-space-sm); color: var(--cc-text-tertiary);
  background: var(--cc-input-bg, var(--cc-card));
  border: var(--cc-line, 1px solid) var(--cc-border);
  border-color: var(--cc-input-edge, color-mix(in oklab, var(--cc-text) 12%, var(--cc-border)));
  border-radius: var(--cc-input-radius, var(--cc-radius-field, 10px));
}
.cc-library-search:focus-within { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
.cc-library-search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--cc-text); font: inherit; }
.cc-library-close { flex: none; width: 40px; height: 40px; margin-inline-start: auto; }
.cc-library-search + .cc-library-close { margin-inline-start: 0; }
.cc-library-close:focus-visible, .cc-library-view-head .cc-icon-btn:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }

.cc-library-body { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: var(--cc-space-md); padding: var(--cc-space-lg); }
.cc-library-section { margin: 0 0 var(--cc-space-sm); color: var(--cc-text-tertiary); font-size: var(--cc-text-label); font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }

.cc-library-tiles, .cc-library-grid { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--cc-space-md); }
.cc-library-tiles { grid-template-columns: repeat(auto-fill, minmax(min(100%, 190px), 1fr)); }
.cc-library-tiles li, .cc-library-grid li { display: flex; min-width: 0; }
.cc-library-tile {
  display: grid; grid-template-columns: auto minmax(0, 1fr); align-content: start; align-items: center; gap: var(--cc-space-xs) var(--cc-space-sm);
  width: 100%; padding: var(--cc-space-sm) var(--cc-space-md); text-align: start; cursor: pointer; font: inherit; color: inherit;
  background: var(--cc-card); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-card);
  transition: border-color var(--cc-motion-micro) var(--cc-motion-easing);
}
.cc-library-tile-name { font-weight: 700; overflow-wrap: anywhere; }
.cc-library-tile-note { grid-column: 1 / -1; color: var(--cc-text-tertiary); font-size: var(--cc-text-label); }

/* A kind is told apart by its icon first; the tint only helps the eye, so no meaning rests on colour alone. */
[data-artifact-library] [data-icon] { --cc-library-tint: var(--cc-accent); }
[data-artifact-library] [data-icon="document"] { --cc-library-tint: color-mix(in oklab, var(--cc-accent) 35%, var(--cc-success)); }
[data-artifact-library] [data-icon="sheet"] { --cc-library-tint: var(--cc-success); }
[data-artifact-library] [data-icon="slides"] { --cc-library-tint: var(--cc-warning); }
[data-artifact-library] [data-icon="canvas"] { --cc-library-tint: color-mix(in oklab, var(--cc-accent) 55%, var(--cc-danger)); }
[data-artifact-library] [data-icon="image"] { --cc-library-tint: color-mix(in oklab, var(--cc-warning) 55%, var(--cc-danger)); }
[data-artifact-library] [data-icon="file"] { --cc-library-tint: var(--cc-text-muted); }
.cc-library-kind-icon {
  display: grid; place-items: center; width: 32px; height: 32px; border-radius: var(--cc-radius-field, 10px); color: var(--cc-text);
  background: color-mix(in oklab, var(--cc-library-tint) 18%, transparent);
  border: 1px solid color-mix(in oklab, var(--cc-library-tint) 40%, transparent);
}
.cc-library-kind-icon-small { width: 24px; height: 24px; border-radius: var(--cc-radius-badge); }

.cc-library-bar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-sm); }
.cc-library-chips { display: flex; flex-wrap: wrap; gap: var(--cc-space-xs); }
.cc-library-chip {
  display: inline-flex; align-items: center; gap: var(--cc-space-xs); min-height: 32px; padding: 0 var(--cc-space-sm);
  cursor: pointer; font: inherit; font-weight: 600; color: var(--cc-text-muted); background: transparent;
  border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-pill);
}
.cc-library-chip span { font-size: var(--cc-text-label); }
.cc-library-chip[aria-pressed="true"] { color: var(--cc-elevated); background: var(--cc-text); border-color: var(--cc-text); }
.cc-library-sorted { display: inline-flex; align-items: center; gap: var(--cc-space-xs); margin-inline-start: auto; color: var(--cc-text-tertiary); font-size: var(--cc-text-label); }
.cc-library-sorted select {
  min-height: 32px; padding: 0 var(--cc-space-sm); font: inherit; color: var(--cc-text); cursor: pointer;
  background: var(--cc-elevated); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-pill);
}
.cc-library-sorted select:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }

.cc-library-grid { grid-template-columns: repeat(auto-fill, minmax(min(100%, 260px), 1fr)); }
.cc-library-card {
  display: flex; flex-direction: column; width: 100%; padding: 0; overflow: hidden; text-align: start; cursor: pointer; font: inherit; color: inherit;
  background: var(--cc-elevated); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-card);
  transition: border-color var(--cc-motion-micro) var(--cc-motion-easing);
}
.cc-library-tile:hover, .cc-library-card:hover:not(:disabled), .cc-library-chip:hover:not([aria-pressed="true"]) { border-color: color-mix(in oklab, var(--cc-text) 28%, var(--cc-border)); }
.cc-library-tile:focus-visible, .cc-library-card:focus-visible, .cc-library-chip:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
.cc-library-card:disabled { cursor: default; opacity: 0.6; }
.cc-library-preview { display: block; height: 118px; overflow: hidden; background: var(--cc-card); border-bottom: var(--cc-line, 1px solid) var(--cc-border); }
.cc-library-preview-icon { display: grid; place-items: center; height: 100%; color: color-mix(in oklab, var(--cc-library-tint) 70%, var(--cc-text)); }
.cc-library-preview img { display: block; width: 100%; height: 100%; object-fit: cover; }
.cc-library-preview-text {
  display: block; padding: var(--cc-space-sm) var(--cc-space-md); color: var(--cc-text-muted); font-size: var(--cc-text-label);
  line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere;
}
.cc-library-table { width: 100%; border-collapse: collapse; font-size: var(--cc-text-label); }
.cc-library-table td { max-width: 16ch; padding: 2px var(--cc-space-xs); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; border: var(--cc-line, 1px solid) var(--cc-border); }
.cc-library-card-body { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: var(--cc-space-xs) var(--cc-space-sm); padding: var(--cc-space-sm) var(--cc-space-md); }
.cc-library-card-title { overflow: hidden; font-weight: 700; white-space: nowrap; text-overflow: ellipsis; }
.cc-library-card-meta { grid-column: 1 / -1; color: var(--cc-text-tertiary); font-size: var(--cc-text-label); overflow-wrap: anywhere; }

.cc-library-card-making { cursor: default; border-color: color-mix(in oklab, var(--cc-accent) 55%, var(--cc-border)); }
.cc-library-making-preview { display: grid; grid-template-columns: auto minmax(0, 1fr); align-content: center; align-items: center; gap: var(--cc-space-xs) var(--cc-space-md); padding: var(--cc-space-md); }
.cc-library-making-dot { width: 36px; height: 36px; border-radius: 50%; background: radial-gradient(circle at 35% 30%, var(--cc-text), var(--cc-accent) 45%, transparent 75%); }
.cc-library-making-words { display: grid; min-width: 0; font-size: var(--cc-text-label); color: var(--cc-text-muted); }
.cc-library-making-words strong { color: var(--cc-text); }
.cc-library-making-words span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.cc-library-making-bar { grid-column: 1 / -1; position: relative; height: 4px; overflow: hidden; border-radius: var(--cc-radius-pill); background: color-mix(in oklab, var(--cc-text) 12%, transparent); }
.cc-library-making-bar::after { content: ""; position: absolute; inset-block: 0; left: 0; width: 35%; border-radius: inherit; background: var(--cc-accent); animation: cc-library-making 1.4s var(--cc-motion-easing) infinite; }
@keyframes cc-library-making { from { transform: translateX(-100%); } to { transform: translateX(290%); } }
@media (prefers-reduced-motion: reduce) { .cc-library-making-bar::after { animation: none; width: 100%; opacity: 0.5; } }
[data-cc-reduced-motion="true"] .cc-library-making-bar::after { animation: none !important; width: 100%; opacity: 0.5; }
.cc-library-making-cancel { align-self: flex-end; margin: 0 var(--cc-space-md) var(--cc-space-sm) 0; }

.cc-library-state { margin: auto; padding: var(--cc-space-lg); text-align: center; color: var(--cc-text-muted); }
.cc-library-note { margin: 0; color: var(--cc-text-muted); font-size: var(--cc-text-body-sm); }
.cc-library-note p { margin: 0 0 var(--cc-space-xs); }

.cc-library-view { display: flex; flex: 1; flex-direction: column; gap: var(--cc-space-md); min-height: 0; }
.cc-library-view-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-sm); }
.cc-library-view-head .cc-icon-btn { width: 36px; height: 36px; }
.cc-library-view-head .cc-action { display: inline-flex; align-items: center; gap: var(--cc-space-xs); }
.cc-library-view-name { flex: 1; min-width: 12ch; }
.cc-library-view-name h3 { margin: 0; font-size: var(--cc-text-heading-md); overflow-wrap: anywhere; }
.cc-library-view-name p { margin: 0; color: var(--cc-text-tertiary); font-size: var(--cc-text-label); }
.cc-library-view-body { flex: 1; min-height: 200px; overflow: auto; padding: var(--cc-space-md); background: var(--cc-card); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-card); }
.cc-library-view-body:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
.cc-library-view-body img { display: block; max-width: 100%; max-height: 100%; margin: auto; }
.cc-library-view-body pre { margin: 0; font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-mono-sm); white-space: pre-wrap; overflow-wrap: anywhere; }

@media (max-width: 700px) {
  .cc-library { width: 100vw; height: 100vh; height: 100dvh; border-radius: 0; }
  .cc-library-head { flex-wrap: wrap; }
  .cc-library-product, .cc-library-sep, .cc-library-name p { display: none; }
  .cc-library-close, .cc-library-search + .cc-library-close { margin-inline-start: auto; }
  .cc-library-search { order: 1; flex-basis: 100%; margin-inline-start: 0; }
  .cc-library-body { padding: var(--cc-space-md); }
  .cc-library-sorted { margin-inline-start: 0; }
}
@media (pointer: coarse) {
  .cc-library-chip, .cc-library-search, .cc-library-sorted select { min-height: 44px; }
  .cc-library-close, .cc-library-view-head .cc-icon-btn { width: 44px; height: 44px; }
}
}
`;
