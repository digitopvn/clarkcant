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

/*
 * The same tray under the Orb. What goes with the message has a solid edge and what was only brought in a dashed one; the
 * words in the row say the same, so neither colour nor outline is the only thing that does.
 */
.cc-orb-tray-wrap { display: flex; flex-direction: column; align-items: center; gap: var(--cc-space-sm); width: min(100%, 40rem); }
.cc-voice-body:has(.cc-orb-tray-wrap) { justify-content: safe center; }
.cc-desk.cc-orb-tray {
  width: 100%; padding: var(--cc-space-md); text-align: start;
  background: var(--cc-elevated); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-card);
}
.cc-orb-tray-heading { flex: 1 1 auto; margin: 0; font-size: var(--cc-text-body-sm); font-weight: 600; }
.cc-orb-tray .cc-desk-items { display: flex; flex-direction: column; gap: var(--cc-space-xs); margin-top: var(--cc-space-sm); max-height: max(120px, 30vh); overflow: auto; overscroll-behavior: contain; }
.cc-orb-tray .cc-desk-items > li {
  padding: var(--cc-space-xs) var(--cc-space-sm); border: 1px solid var(--cc-border-strong, var(--cc-border)); border-radius: var(--cc-radius-button);
  background: var(--cc-window);
}
.cc-orb-tray .cc-desk-items > li[data-tray-row="suggested"] { border: 1px dashed color-mix(in srgb, var(--cc-text-muted) 60%, transparent); background: transparent; }
.cc-orb-tray li[data-tray-row="attached"] .cc-tray-state { color: var(--cc-text); }
.cc-orb-tray li[data-tray-pinned] .cc-tray-state { font-weight: 600; }
.cc-orb-tray .cc-desk-actions { margin-top: var(--cc-space-sm); }
.cc-orb-tray > .cc-panel-note { margin-top: var(--cc-space-sm); }
/* The next step stays in sight when the list and the Orb are taller than the window. */
.cc-orb-tray-talk { position: sticky; bottom: var(--cc-space-sm); width: 100%; margin-top: var(--cc-space-sm); justify-content: center; box-shadow: 0 0 0 var(--cc-space-sm) var(--cc-elevated); }
.cc-orb-tray-ways { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: var(--cc-space-sm); font-size: var(--cc-text-label); color: var(--cc-text-muted); }
.cc-orb-tray-add {
  min-height: 32px; padding: 0 var(--cc-space-sm); font: inherit; color: var(--cc-text-muted);
  background: none; border: 0; border-radius: var(--cc-radius-button); text-decoration: underline; text-underline-offset: 3px; cursor: pointer;
}
.cc-orb-tray-add:hover { color: var(--cc-text); }
.cc-orb-tray-add:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
.cc-orb-tray-wrap > .cc-desk-panel { width: 100%; box-sizing: border-box; margin-top: 0; text-align: start; font-size: var(--cc-text-body-sm); }
.cc-orb-tray-wrap > .cc-desk-panel .cc-panel-note { margin: 0; }
/* The Orb gives way to what it is about, and stays the one thing it is. */
.cc-voice-body:has([data-orb-tray]) .cc-voice-orb { zoom: .58; }
.cc-voice-body:has(.cc-voice-answer) .cc-voice-orb { zoom: .42; }
/* A short window gives its height to the rows, and the next step rests on its edge instead of over a row. */
@media (max-height: 640px) {
  .cc-voice-body:has([data-orb-tray]) { padding-block: var(--cc-space-sm) 0; gap: var(--cc-space-sm); }
  .cc-voice-body:has([data-orb-tray]) .cc-voice-orb { zoom: .42; }
}
.cc-voice-trouble { display: flex; flex-direction: column; align-items: center; gap: var(--cc-space-sm); }
/* One next step at a time: while it cannot listen, that is the one the reason offers. */
.cc-voice-body:has(.cc-voice-trouble) .cc-orb-tray-talk { display: none; }
.cc-voice-answer { width: min(100%, 40rem); text-align: start; }
.cc-voice-speaker::before, .cc-voice-tray-count::before { content: "·"; margin-inline-end: var(--cc-space-xs); }
@media (pointer: coarse) { .cc-orb-tray-add { min-height: 44px; } }
@media (max-width: 540px) {
  .cc-desk.cc-orb-tray { padding: var(--cc-space-sm); }
  .cc-orb-tray .cc-desk-name { flex-basis: 60%; }
}
}
`;
