/** Numbers over the page. Only the numbers and their bar take a press; everything under them stays as usable as before. */
export const LENS_CSS = `
@layer panels {
.cc-lens { position: fixed; inset: 0; z-index: 21; pointer-events: none; overflow: clip; }
.cc-lens > p {
  position: absolute; inline-size: 1px; block-size: 1px; padding: 0; margin: -1px; overflow: hidden;
  clip-path: inset(50%); white-space: nowrap; border: 0;
}
.cc-lens-list { position: absolute; inset: 0; outline: none; }
.cc-lens-thing { position: absolute; box-sizing: border-box; border-radius: var(--cc-radius-button); }
.cc-lens-thing[data-chosen] { box-shadow: inset 0 0 0 2px var(--cc-accent); background: color-mix(in srgb, var(--cc-accent) 12%, transparent); }
/* On the corner, half outside, so the first letters of a title can still be read. */
.cc-lens-number {
  position: absolute; inset-block-start: max(-12px, var(--cc-lens-down, -12px)); inset-inline-start: -12px; box-sizing: border-box; min-width: 28px; height: 28px; padding: 0 6px;
  display: grid; place-items: center; pointer-events: auto; cursor: pointer; user-select: none; border-radius: 14px;
  font-size: var(--cc-text-label); font-weight: 700; font-variant-numeric: tabular-nums;
  color: var(--cc-text); background: var(--cc-elevated); border: 2px solid var(--cc-accent);
}
/* A part of a thing is numbered at its other end, so it never lies under the number of the thing it is in. */
.cc-lens-thing[data-part] > .cc-lens-number { inset-block-start: max(2px, var(--cc-lens-down, 2px)); inset-inline: auto 2px; min-width: 24px; height: 24px; border-radius: 12px; border-style: dashed; }
.cc-lens-thing[data-chosen] > .cc-lens-number { color: var(--cc-on-accent); background: var(--cc-accent); border-style: solid; }
.cc-lens-list:focus-visible .cc-lens-number[data-active] { outline: 3px solid var(--cc-focus); outline-offset: 2px; z-index: 1; }
/* The squares of one thing. Two lines, one light and one dark, are seen on any picture. */
.cc-lens-thing[data-square] { border-radius: 0; outline: 1px solid rgb(0 0 0 / 65%); box-shadow: inset 0 0 0 1px rgb(255 255 255 / 75%); }
.cc-lens-thing[data-square][data-chosen] { box-shadow: inset 0 0 0 3px var(--cc-accent); }
.cc-lens-thing[data-square] > .cc-lens-number { inset-block-start: max(0px, var(--cc-lens-down, 0px)); inset-inline: 0 auto; border-style: solid; }
@media (pointer: coarse) {
  .cc-lens-thing[data-square] > .cc-lens-number,
  .cc-lens-thing:not([data-part]) > .cc-lens-number { min-width: 44px; height: 44px; border-radius: 22px; }
}
.cc-lens-bar {
  position: absolute; inset-block-start: calc(env(titlebar-area-height, 0px) + 64px); inset-inline: 0; margin-inline: auto; width: fit-content; max-width: calc(100% - 2 * var(--cc-space-sm)); box-sizing: border-box;
  display: flex; align-items: center; flex-wrap: wrap; gap: 4px; padding: 4px 4px 4px 12px; pointer-events: auto;
  color: var(--cc-text); background: var(--cc-elevated); border: var(--cc-line, 1px solid) var(--cc-border);
  border-radius: var(--cc-radius-card); box-shadow: var(--cc-shadow-popover, 0 8px 24px rgb(0 0 0 / 35%));
  font-size: var(--cc-text-label);
}
.cc-lens-bar > span { flex: 1 1 auto; min-width: 0; }
.cc-lens-problem { color: var(--cc-danger, var(--cc-text)); font-weight: 600; }
/* One set of numbers at a time: the canvas's own ones wait while these are up. And one bar, in the place of its tools. */
:root:has(.cc-lens[data-lens="open"]) :is([data-canvas-chrome="number"], .cc-canvas-bar) { visibility: hidden; }
/* Drawn over the canvas from outside it, so they are left out of a picture or a print here. */
:root:has([data-canvas-capturing]) :is(.cc-lens, .cc-lens *, .cc-turn-marks, .cc-turn-marks *) { visibility: hidden !important; }
@media print { .cc-lens, .cc-turn-marks { display: none !important; } }
}
`;
