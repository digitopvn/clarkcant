/**
 * What a sentence was taken to point at, drawn over the page on the thing itself.
 *
 * Nothing here takes a press but the numbers Clark asks about, so what is underneath stays as usable as before.
 */
export const TURN_MARKS_CSS = `
@layer panels {
.cc-turn-marks { position: fixed; inset: 0; z-index: 20; pointer-events: none; overflow: clip; }
.cc-turn-marks > p {
  position: absolute; inline-size: 1px; block-size: 1px; padding: 0; margin: -1px; overflow: hidden;
  clip-path: inset(50%); white-space: nowrap; border: 0;
}
.cc-turn-mark {
  position: absolute; box-sizing: border-box; border: 2px solid var(--cc-accent); border-radius: var(--cc-radius-card);
  animation: cc-turn-mark-in var(--cc-motion-enter) var(--cc-motion-easing);
}
.cc-turn-mark > span {
  position: absolute; inset-block-start: 6px; inset-inline-start: 6px; max-width: calc(100% - 12px); padding: 2px 8px; border-radius: 1em;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: var(--cc-text-label); color: var(--cc-on-accent); background: var(--cc-accent);
}
.cc-turn-choice {
  position: absolute; inset-block-start: 4px; inset-inline-start: 4px; pointer-events: auto; cursor: pointer;
  min-width: 44px; min-height: 44px; border: 0; border-radius: 22px;
  font: inherit; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--cc-on-accent); background: var(--cc-accent);
}
.cc-turn-choice:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
@keyframes cc-turn-mark-in { from { opacity: 0; } }
}
`;
