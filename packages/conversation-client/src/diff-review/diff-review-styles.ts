/** The line-by-line sheet. It draws with the appearance in use, so it follows both themes; nothing in it moves. */
import { createSheet } from "../stage/stage-sheets.ts";

const CSS = `
.cc-diff-review {
  position: fixed; z-index: 40; inset-inline: max(8px, calc(50% - 560px)); top: 64px; bottom: var(--cc-diff-review-bottom, 120px);
  display: flex; flex-direction: column; min-height: 0; overflow: hidden; box-shadow: 0 16px 48px rgb(0 0 0 / 0.28);
  background: var(--cc-card); color: var(--cc-text); border: 1px solid var(--cc-border); border-radius: var(--cc-radius-card);
}
.cc-diff-review-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-sm); padding: var(--cc-space-sm) var(--cc-space-md); border-bottom: 1px solid var(--cc-line); }
.cc-diff-review-head h2 { margin: 0; font-size: var(--cc-text-heading-md); }
.cc-diff-review-head p { margin: 0; color: var(--cc-text-muted); font-size: var(--cc-text-meta); }
.cc-diff-review-views { margin-inline-start: auto; display: flex; gap: var(--cc-space-xxs); }
.cc-diff-review .cc-action[aria-pressed="true"] { border-color: var(--cc-accent); box-shadow: inset 0 0 0 1px var(--cc-accent); font-weight: 600; }
.cc-diff-review-apply { max-height: 30%; overflow: auto; padding: var(--cc-space-xs) var(--cc-space-md); border-bottom: 1px solid var(--cc-line); }
.cc-diff-review-apply:empty { display: none; }
.cc-diff-review-files { display: flex; flex: none; gap: var(--cc-space-xs); overflow-x: auto; padding: var(--cc-space-xs) var(--cc-space-md); border-bottom: 1px solid var(--cc-line); }
.cc-diff-review-files .cc-action { flex: none; font-family: var(--cc-font-mono); }
.cc-diff-review-added { color: var(--cc-success); margin-inline-start: var(--cc-space-xs); }
.cc-diff-review-removed { color: var(--cc-danger); margin-inline-start: var(--cc-space-xxs); }
.cc-diff-review-stale { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-sm); padding: var(--cc-space-sm) var(--cc-space-md); border-bottom: 1px solid var(--cc-line); background: color-mix(in srgb, var(--cc-warning) 16%, transparent); }
.cc-diff-review-stale p { margin: 0; flex: 1 1 24ch; }
.cc-diff-review-body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; font-family: var(--cc-font-mono); font-size: var(--cc-text-mono-sm); }
.cc-diff-review-row, .cc-diff-review-sides { display: grid; grid-template-columns: minmax(0, 1fr); }
.cc-diff-review[data-view="split"] .cc-diff-review-row, .cc-diff-review[data-view="split"] .cc-diff-review-sides { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); column-gap: 1px; }
.cc-diff-review-sides { position: sticky; top: 0; z-index: 1; background: var(--cc-card); border-bottom: 1px solid var(--cc-line); color: var(--cc-text-muted); }
.cc-diff-review-sides span { padding: var(--cc-space-xxs) var(--cc-space-sm); }
.cc-diff-review-hunk { padding: var(--cc-space-xxs) var(--cc-space-sm); color: var(--cc-text-tertiary); overflow-wrap: anywhere; }
.cc-diff-line {
  display: grid; grid-template-columns: 5ch 2ch minmax(0, 1fr); align-items: start; width: 100%; min-width: 0; min-height: 24px; margin: 0;
  padding: 2px var(--cc-space-xs); border: 0; border-radius: 0; background: transparent; color: inherit; font: inherit; text-align: start;
}
button.cc-diff-line { cursor: pointer; }
.cc-diff-line[data-kind="add"] { background: color-mix(in srgb, var(--cc-success) 14%, transparent); }
.cc-diff-line[data-kind="remove"] { background: color-mix(in srgb, var(--cc-danger) 14%, transparent); }
button.cc-diff-line:hover { box-shadow: inset 0 0 0 1px var(--cc-border); }
button.cc-diff-line:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: -2px; }
.cc-diff-line[data-pointed="true"], button.cc-diff-line[data-pointed="true"]:hover { box-shadow: inset 0 0 0 2px var(--cc-accent); background: color-mix(in srgb, var(--cc-accent) 18%, transparent); }
.cc-diff-number { color: var(--cc-text-tertiary); text-align: end; padding-inline-end: 1ch; user-select: none; }
.cc-diff-text { white-space: pre-wrap; overflow-wrap: anywhere; }
.cc-diff-chip { margin: var(--cc-space-xxs) var(--cc-space-sm) var(--cc-space-xs); padding: var(--cc-space-xs) var(--cc-space-sm); border: 1px solid var(--cc-accent); border-radius: var(--cc-radius-badge); background: var(--cc-elevated); font-family: inherit; }
.cc-diff-chip p { margin: 0; overflow-wrap: anywhere; }
.cc-diff-chip p + p { color: var(--cc-text-muted); font-size: var(--cc-text-meta); }
.cc-diff-review-foot { flex: none; max-height: 40%; overflow: auto; padding: var(--cc-space-sm) var(--cc-space-md); border-top: 1px solid var(--cc-line); }
.cc-diff-review-foot p { margin: 0; overflow-wrap: anywhere; }
.cc-diff-review-foot p + p, .cc-diff-review-foot .cc-card-actions { margin-top: var(--cc-space-xs); }
.cc-diff-review-muted { color: var(--cc-text-muted); }
.cc-diff-review-reply { flex: none; max-height: 30%; overflow: auto; padding: var(--cc-space-xs) var(--cc-space-md); border-top: 1px solid var(--cc-line); }
.cc-diff-review-reply p { margin: 0; overflow-wrap: anywhere; }
.cc-diff-review-understood { font-weight: 600; color: var(--cc-accent); text-transform: uppercase; letter-spacing: 0.06em; font-size: var(--cc-text-meta); }
@media (pointer: coarse) { button.cc-diff-line, .cc-diff-review .cc-action { min-height: 44px; } }
@media (max-width: 760px) { .cc-diff-review { inset-inline: 0; top: 56px; border-radius: var(--cc-radius-card) var(--cc-radius-card) 0 0; } }
`;

let installed = false;

export function installDiffReviewStyles(): void {
  if (installed) return;
  installed = true;
  createSheet()(CSS);
}
