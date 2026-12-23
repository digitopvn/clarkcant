/**
 * What was brought in from the person's computer: the tray above the composer, and its section in Settings.
 *
 * In the panels layer, the last one, because the buttons it sizes are drawn by an earlier layer and an earlier layer
 * never wins over them.
 */
export const DESKTOP_CONTEXT_CSS = `
@layer panels {
.cc-desk {
  position: relative; z-index: 2; box-sizing: border-box;
  width: min(100%, var(--cc-composer-max-width)); margin: 0 auto; padding: var(--cc-space-xs) var(--cc-space-lg) 0;
  font-size: var(--cc-text-body-sm); overflow-wrap: anywhere;
}
.cc-desk-bar, .cc-desk-actions, .cc-desk-targets { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-sm); }
.cc-desk-bar > [role="status"] { color: var(--cc-text-muted); font-size: var(--cc-text-label); }
.cc-desk .cc-action[data-tone="danger"] { border-color: var(--cc-danger); color: var(--cc-danger); }
.cc-desk .cc-panel-note { margin: 0; }
/* Not done is not broken: the warning colour, as for a file the composer could not take. */
.cc-desk-refusal { margin: var(--cc-space-xs) 0 0; color: var(--cc-warning); font-size: var(--cc-text-label); }
.cc-desk-panel {
  display: flex; flex-direction: column; gap: var(--cc-space-sm);
  margin-top: var(--cc-space-xs); padding: var(--cc-space-sm) var(--cc-space-md);
  max-height: 42vh; overflow: auto; overscroll-behavior: contain;
  background: var(--cc-elevated); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-card);
}
.cc-desk-latest { display: inline-flex; align-items: center; gap: var(--cc-space-xs); }
.cc-desk-latest input {
  box-sizing: border-box; width: 4em; min-height: 32px; padding: 0 var(--cc-space-sm); font: inherit; color: var(--cc-text);
  background: var(--cc-window); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-button);
}
.cc-desk-latest input:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
.cc-desk-targets { max-height: 9.5rem; overflow: auto; }
.cc-desk-targets > .cc-action { max-width: 100%; text-align: start; }
.cc-desk-items, .cc-desk-capabilities, .cc-desk-excluded { list-style: none; margin: 0; padding: 0; }
.cc-desk-items > li {
  display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-xs);
  padding: var(--cc-space-xs) 0; border-top: var(--cc-line, 1px solid) var(--cc-border);
}
.cc-desk-name { flex: 1 1 12rem; min-width: 0; }
.cc-desk-name > small { display: block; color: var(--cc-text-muted); font-size: var(--cc-text-meta); }
.cc-desk-preview { flex: 1 1 100%; max-width: 100%; max-height: 24vh; margin: 0; box-sizing: border-box; border-radius: var(--cc-radius-badge); }
img.cc-desk-preview { flex: 0 1 auto; object-fit: contain; }
pre.cc-desk-preview { padding: var(--cc-space-sm); overflow: auto; white-space: pre-wrap; background: var(--cc-window); font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-mono-sm); }
.cc-desk-capabilities > li { padding: var(--cc-space-xs) 0; font-size: var(--cc-text-label); }
.cc-desk-capabilities .cc-panel-note { display: block; margin: 0; }
.cc-desk-excluded > li { display: flex; align-items: center; justify-content: space-between; gap: var(--cc-space-sm); padding: var(--cc-space-xxs) 0; }
@media (pointer: coarse) { .cc-desk-latest input { min-height: 44px; } }
}
`;
