/**
 * The Memory tab: rows of the person's own words, each with where it came from and what can be done about it.
 *
 * In the panels layer, the last one, because the buttons and fields it places are drawn by earlier layers.
 */
export const MEMORY_CSS = `
@layer panels {
.cc-memory-now { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-sm) var(--cc-space-md); margin-top: var(--cc-space-md); }
.cc-memory-now > p { flex: 1 1 16rem; margin: 0; font-size: var(--cc-text-body-sm); }
.cc-memory-group { margin-top: var(--cc-space-lg); }
.cc-memory-group-title { margin: 0 0 var(--cc-space-xs); font-size: var(--cc-text-body-sm); font-weight: 600; color: var(--cc-text); }
.cc-memory-group-count { color: var(--cc-text-tertiary); font-weight: 400; font-variant-numeric: tabular-nums; }
.cc-memory-rows { list-style: none; margin: var(--cc-space-sm) 0 0; padding: 0; }
.cc-memory-group-title + .cc-memory-rows { margin-top: 0; }
.cc-memory-row {
  display: flex; flex-direction: column; gap: var(--cc-space-xs);
  padding: var(--cc-space-sm) 0; border-top: var(--cc-line, 1px solid) var(--cc-border); overflow-wrap: anywhere;
}
.cc-memory-row[data-memory-state="deleting"] { opacity: 0.6; }
.cc-memory-row[data-inline="true"] { flex-direction: row; align-items: center; justify-content: space-between; gap: var(--cc-space-md); }
.cc-memory-row[data-inline="true"] > :first-child { flex: 1 1 0; min-width: 0; }
.cc-memory-row[data-inline="true"] > :last-child { flex: none; }
.cc-memory-text { margin: 0; font-size: var(--cc-text-body-sm); line-height: var(--cc-leading-body-sm); color: var(--cc-text); white-space: pre-wrap; }
.cc-memory-meta { margin: 0; font-size: var(--cc-text-label); line-height: var(--cc-leading-label); color: var(--cc-text-muted); }
.cc-memory-meta[data-tone="warning"] { color: var(--cc-warning); }
[data-memory-notes] > p, [data-memory-names] > p:not(.cc-panel-note), .cc-memory-empty > p:not(.cc-panel-note) { margin: 0; font-size: var(--cc-text-body-sm); }
[data-memory-notes] > p[data-memory-removed] { margin-top: var(--cc-space-md); font-size: var(--cc-text-label); line-height: var(--cc-leading-label); }
.cc-memory-empty, .cc-memory-failed { margin-top: var(--cc-space-md); }
.cc-memory-failed > p { margin: 0 0 var(--cc-space-sm); color: var(--cc-danger); font-size: var(--cc-text-body-sm); }
/*
 * Always there, so what is written into it is read aloud; it takes no room while it is empty. It stays under the tabs
 * while its section scrolls: a refusal, or the way to undo, is no use above a long list that somebody has scrolled past.
 */
.cc-memory-notice { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-sm); font-size: var(--cc-text-body-sm); overflow-wrap: anywhere; }
.cc-memory-notice:not(:empty) {
  position: sticky; z-index: 1; margin: var(--cc-space-sm) 0; padding: var(--cc-space-sm) var(--cc-space-md);
  background: var(--cc-elevated); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-card);
  /* Nothing shows through the gap between it and the tabs. */
  box-shadow: 0 calc(var(--cc-space-sm) * -1) 0 var(--cc-elevated);
  top: calc(var(--cc-leading-body-sm) + var(--cc-space-md) + var(--cc-space-sm) + 3px + var(--cc-space-sm) - var(--cc-space-lg));
}
.cc-memory-notice[data-tone="error"] { color: var(--cc-danger); }
.cc-memory-notice:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; border-radius: var(--cc-radius-badge); }
.cc-memory-form { display: flex; flex-direction: column; gap: var(--cc-space-sm); margin: 0; }
.cc-memory-more { margin-top: var(--cc-space-md); }
.cc-memory-more > summary { width: fit-content; cursor: pointer; font-size: var(--cc-text-body-sm); color: var(--cc-text-muted); }
.cc-memory-more > summary:hover { color: var(--cc-text); }
.cc-memory-more > summary:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; border-radius: var(--cc-radius-badge); }
.cc-memory-project { margin-top: var(--cc-space-lg); }
.cc-memory-project p { margin-top: 0; }
.cc-memory-project .cc-action[data-tone="danger"]:not([aria-disabled="true"]) { border-color: var(--cc-danger); color: var(--cc-danger); }
.cc-memory-project select { flex: 1 1 12rem; width: auto; }
@media (pointer: coarse) { .cc-memory-more > summary { min-height: 44px; align-content: center; } }
}
`;
