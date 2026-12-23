/** Tools a person saved: the list, one tool, and matching new data to it. */
export const SAVED_TOOLS_CSS = `
@layer panels {
.cc-saved-tools { width: min(100%, 60rem); margin-inline: auto; display: flex; flex-direction: column; gap: var(--cc-space-md); }
.cc-saved-tool { display: flex; flex-direction: column; gap: var(--cc-space-md); min-width: 0; overflow-wrap: anywhere; }
.cc-saved-tool p, .cc-saved-tool h4, .cc-saved-tool h5, .cc-saved-tool-heading { margin: 0; }
.cc-saved-tool-heading { font-size: var(--cc-text-heading-md); overflow-wrap: anywhere; }
.cc-saved-tool-heading:focus-visible, .cc-saved-tool h4:focus-visible, .cc-saved-tool-found:focus-visible, .cc-saved-tool-scroll:focus-visible {
  outline: 2px solid var(--cc-focus); outline-offset: 2px; border-radius: var(--cc-radius-badge);
}
.cc-saved-tool ul, .cc-saved-tool ol { margin: 0; padding-inline-start: 1.25em; }
.cc-saved-tool-part { display: flex; flex-direction: column; gap: var(--cc-space-sm); padding-top: var(--cc-space-md); border-top: var(--cc-line, 1px solid) var(--cc-border); }
.cc-saved-tool-part h4 { font-size: var(--cc-text-body-md); }
.cc-saved-tool-part > .cc-action { align-self: flex-start; }
.cc-saved-tool-part + .cc-saved-tool-actions { padding-top: var(--cc-space-md); border-top: var(--cc-line, 1px solid) var(--cc-border); }
.cc-saved-tool-found { display: flex; flex-direction: column; align-items: flex-start; gap: var(--cc-space-sm); padding: var(--cc-space-md); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-button); }
.cc-saved-tool-found:focus-visible { border-radius: var(--cc-radius-button); }
.cc-saved-tool-input { display: flex; flex-direction: column; gap: var(--cc-space-xs); }
.cc-saved-tool-input + .cc-saved-tool-input { margin-top: var(--cc-space-md); }
.cc-saved-tool-parts { gap: 0; }
.cc-saved-tool-input h5 { font-size: var(--cc-text-body-md); }
.cc-saved-tool-input li > strong { display: inline-block; margin-inline-end: var(--cc-space-xs); font-weight: 600; }
.cc-saved-tool-input li > span { color: var(--cc-text-muted); font-size: var(--cc-text-body-sm); }
.cc-saved-tool-actions, .cc-saved-tool-inline { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-sm); }
.cc-saved-tool-inline > .cc-field-input { flex: 1 1 10rem; width: auto; min-width: 0; }
.cc-saved-tool .cc-action[aria-disabled="true"] { cursor: default; color: var(--cc-text-tertiary); border-color: var(--cc-border); background: transparent; }
.cc-saved-tool-more > summary { cursor: pointer; min-height: 44px; display: flex; align-items: center; font-weight: 600; }
.cc-saved-tool-more > summary::before { content: "▸"; content: "▸" / ""; margin-inline-end: var(--cc-space-xs); }
.cc-saved-tool-more[open] > summary::before { content: "▾"; content: "▾" / ""; }
.cc-saved-tool-more > summary:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
.cc-saved-tool-more > .cc-action { margin-top: var(--cc-space-sm); }
.cc-saved-tool-text { white-space: pre-wrap; }
.cc-saved-tool-versions { display: flex; flex-direction: column; gap: var(--cc-space-md); list-style: none; }
.cc-saved-tool ol.cc-saved-tool-versions { padding: 0; margin-top: var(--cc-space-sm); }
.cc-saved-tool-versions li { display: flex; flex-direction: column; gap: var(--cc-space-xs); }

.cc-saved-tool ul.cc-saved-tool-list { list-style: none; padding: 0; display: flex; flex-direction: column; gap: var(--cc-space-sm); }
.cc-saved-tool-list button {
  cursor: pointer; font: inherit; color: inherit; text-align: start; width: 100%; min-height: 44px;
  display: flex; flex-direction: column; gap: var(--cc-space-xxs); padding: var(--cc-space-sm) var(--cc-space-md);
  border-radius: var(--cc-radius-button); border: var(--cc-line, 1px solid) var(--cc-border); background: var(--cc-elevated);
}
.cc-saved-tool-list button:hover { border-color: var(--cc-accent); }
.cc-saved-tool-list button:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
.cc-saved-tool-list button > span { color: var(--cc-text-muted); font-size: var(--cc-text-body-sm); }
.cc-saved-tool-list button > .cc-saved-tool-state { color: var(--cc-warning); }

.cc-saved-tool-scroll { overflow-x: auto; }
.cc-saved-tool-table { border-collapse: collapse; font-size: var(--cc-text-body-sm); }
.cc-saved-tool-table th, .cc-saved-tool-table td { padding: var(--cc-space-xs) var(--cc-space-sm); border: var(--cc-line, 1px solid) var(--cc-border); text-align: start; white-space: nowrap; }

.cc-saved-tool-map { width: 100%; border-collapse: collapse; table-layout: fixed; }
.cc-saved-tool-map th, .cc-saved-tool-map td { padding: var(--cc-space-sm); border-top: var(--cc-line, 1px solid) var(--cc-border); vertical-align: top; text-align: start; }
.cc-saved-tool-map thead th { border-top: 0; font-size: var(--cc-text-label); color: var(--cc-text-muted); font-weight: 600; }
.cc-saved-tool-map th[scope="row"] { font-weight: 600; }
.cc-saved-tool-map small { display: block; margin-top: var(--cc-space-xxs); font-size: var(--cc-text-label); font-weight: 400; color: var(--cc-text-muted); }
.cc-saved-tool-map .cc-field-input { width: 100%; min-width: 0; }
.cc-saved-tool-map ul { list-style: none; padding: 0; }
.cc-saved-tool-fit { display: flex; flex-direction: column; gap: var(--cc-space-xs); padding: var(--cc-space-sm) var(--cc-space-md); border-radius: var(--cc-radius-button); background: var(--cc-elevated); }
.cc-saved-tool-examples { font-size: var(--cc-text-body-sm); font-variant-numeric: tabular-nums; }
.cc-saved-tool-issues { color: var(--cc-danger); font-size: var(--cc-text-body-sm); }
.cc-saved-tool-issues, .cc-saved-tool-fix { margin-top: var(--cc-space-xs); }
.cc-saved-tool-map td > .cc-field { margin-top: var(--cc-space-sm); }
.cc-saved-tool-fix { display: flex; flex-direction: column; gap: var(--cc-space-sm); }
.cc-saved-tool-variant { display: flex; flex-direction: column; align-items: flex-start; gap: var(--cc-space-sm); }
.cc-saved-tool-variant .cc-field { width: 100%; }
}

/* A row of the match becomes a block of its own: three columns of controls do not fit beside each other on a phone. */
@layer panels {
@media (max-width: 640px) {
  .cc-saved-tool-map, .cc-saved-tool-map tbody, .cc-saved-tool-map tr, .cc-saved-tool-map th[scope="row"], .cc-saved-tool-map td { display: block; }
  .cc-saved-tool-map thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .cc-saved-tool-map tr { padding-block: var(--cc-space-sm); border-top: var(--cc-line, 1px solid) var(--cc-border); }
  .cc-saved-tool-map th[scope="row"], .cc-saved-tool-map td { border: 0; padding: var(--cc-space-xxs) 0; }
}
@media (pointer: coarse) {
  .cc-saved-tool .cc-action, .cc-saved-tool .cc-field-input { min-height: 44px; }
}
}
`;
