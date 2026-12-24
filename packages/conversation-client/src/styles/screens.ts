/**
 * The person's several screens: the phone's list of work, the line that says where they are talking, and why a phone
 * holds an approval back.
 *
 * In the panels layer and after the canvas's own rules, whose place the list takes.
 */
export const SCREENS_CSS = `
@layer panels {
.cc-phone { display: flex; flex-direction: column; background: var(--cc-canvas); }
.cc-phone-head {
  flex: none; display: flex; align-items: center; gap: var(--cc-space-xs); padding: var(--cc-space-xs) var(--cc-space-md);
  padding-inline: max(var(--cc-space-md), env(safe-area-inset-left)) max(var(--cc-space-md), env(safe-area-inset-right));
}
.cc-phone-head h2 { margin: 0 auto 0 0; font-size: var(--cc-text-title-sm, 1.125rem); }
.cc-phone-head :is(.cc-icon-btn, .cc-action) { min-width: 44px; min-height: 44px; }
.cc-phone-lists {
  flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain;
  padding: 0 max(var(--cc-space-md), env(safe-area-inset-right)) var(--cc-space-md) max(var(--cc-space-md), env(safe-area-inset-left));
}
/* A row of its own under the list, not over it: what is being read is never behind what was just said. */
.cc-phone .cc-canvas-foot { position: static; flex: none; padding: 0 var(--cc-space-xs) var(--cc-space-xs); }
.cc-phone-lists > * { max-width: 720px; margin-inline: auto; }
.cc-phone-away {
  margin-block: 0 var(--cc-space-sm); padding: var(--cc-space-sm); border-radius: var(--cc-radius-button);
  border: var(--cc-line, 1px solid) var(--cc-border); background: var(--cc-elevated); color: var(--cc-warning);
}
.cc-phone-section { margin-block-end: var(--cc-space-md); }
.cc-phone-section h3 { margin: 0 0 var(--cc-space-xs); font-size: var(--cc-text-label); font-weight: 600; color: var(--cc-text-muted); }
.cc-phone-section h3 span { font-weight: 400; font-variant-numeric: tabular-nums; }
.cc-phone-section ul { display: grid; gap: var(--cc-space-xs); margin: 0; padding: 0; list-style: none; }
.cc-phone-row { min-width: 0; border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-card); background: var(--cc-card); overflow: clip; }
.cc-phone-row-head {
  display: flex; align-items: center; gap: var(--cc-space-sm); width: 100%; min-height: 56px; padding: var(--cc-space-xs) var(--cc-space-sm);
  border: 0; background: none; color: var(--cc-text); font: inherit; text-align: start; cursor: pointer;
}
.cc-phone-row-head:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: -2px; border-radius: var(--cc-radius-card); }
.cc-phone-row-head:disabled { cursor: default; }
.cc-phone-row-head > .cc-badge { flex: none; }
.cc-phone-row-text { flex: 1 1 auto; min-width: 0; display: grid; }
.cc-phone-row-title {
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; font-weight: 600; overflow-wrap: anywhere;
}
.cc-phone-row-about { font-size: var(--cc-text-label); line-height: 1.35; color: var(--cc-text-muted); overflow-wrap: anywhere; }
.cc-phone-row > .cc-agent-words { margin: 0 var(--cc-space-sm) var(--cc-space-sm); }
.cc-phone-detail { display: grid; gap: var(--cc-space-sm); min-width: 0; padding: 0 var(--cc-space-sm) var(--cc-space-sm); }
.cc-phone-detail > * { min-width: 0; }
.cc-phone-detail p { margin: 0; }
.cc-phone-full { white-space: pre-wrap; overflow-wrap: anywhere; }
.cc-phone-card { min-width: 0; margin: 0; padding: 0; border: 0; }
.cc-phone-body { position: static; min-height: 120px; overflow: auto; }
.cc-phone-body[data-look="widget"] { height: min(60dvh, 480px); }
.cc-phone-body .cc-canvas-note { min-height: 140px; font-size: max(16px, 1em); }

/* On its side a phone is wide and very low: the two buttons stand beside the list, which gets the height. */
@media (max-height: 480px) {
  .cc-phone { display: grid; grid-template: "lists head" minmax(0, 1fr) "foot foot" auto / minmax(0, 1fr) auto; }
  .cc-phone-lists { grid-area: lists; }
  .cc-phone-head { grid-area: head; flex-direction: column; padding-inline-start: 0; }
  .cc-phone-head h2 { position: absolute; width: 1px; height: 1px; margin: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .cc-phone .cc-canvas-foot { grid-area: foot; }
}
/* While talking there, a full-size Orb pushes what was heard off the screen, and the words are what is read. */
@media (max-height: 480px) and (pointer: coarse) {
  .cc-voice-body { justify-content: safe center; gap: var(--cc-space-xs); padding-block: var(--cc-space-xs); }
  .cc-voice-orb-canvas { zoom: 0.35; }
}

/* A change is read from its first line to its last, so in a narrow column nothing of it is off to the side or in a box of its own. */
.cc-shell:is([data-screen-shape="phone"], [data-canvas-open="beside"]) :is([data-host-card="approval"] :is(.cc-code-body, .cc-code-body code), .cc-inbox-command, .cc-inbox-command code) {
  white-space: pre-wrap; overflow-wrap: anywhere; max-height: none;
}
/* The id of a task in a sentence is one long word, and a narrow column has no edge to scroll to. */
.cc-shell:is([data-screen-shape="phone"], [data-canvas-open="beside"]) [data-role="assistant"] p { overflow-wrap: anywhere; }
.cc-shell[data-canvas-open="beside"] .cc-setup-card { flex-wrap: wrap; }
.cc-shell[data-canvas-open="beside"] .cc-setup-card > .cc-setting-text { flex-basis: 100%; }

.cc-not-shown { margin: 0; padding-inline-start: var(--cc-space-sm); border-inline-start: 2px solid var(--cc-warning); color: var(--cc-text); }

.cc-screens-notice {
  position: fixed; top: calc(var(--cc-desktop-chrome-height, 0px) + 56px); left: 50%; transform: translateX(-50%); z-index: 76;
  width: min(460px, calc(100vw - 24px)); padding: var(--cc-space-sm) var(--cc-space-md);
  background: var(--cc-elevated); color: var(--cc-text); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-card);
  box-shadow: var(--cc-shadow-soft, 0 12px 32px rgb(0 0 0 / 35%)); font-size: var(--cc-text-body-sm); line-height: var(--cc-leading-body-sm);
}
.cc-screens-notice p { margin: 0 0 var(--cc-space-xs); }
@media (pointer: coarse) { .cc-screens-notice .cc-action { min-height: 44px; } }

.cc-kept { width: min(100%, 27rem); text-align: start; }
.cc-kept h2 { margin: 0 0 var(--cc-space-xxs); font-size: var(--cc-text-body-md); }
.cc-kept p { margin: 0 0 var(--cc-space-xs); color: var(--cc-text-muted); font-size: var(--cc-text-label); }
.cc-kept ul { display: grid; gap: var(--cc-space-xs); margin: 0; padding: 0; list-style: none; max-height: 45dvh; overflow: auto; }
.cc-kept li { display: grid; padding: var(--cc-space-xs) var(--cc-space-sm); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-button); overflow-wrap: anywhere; }
.cc-kept li > span { font-size: var(--cc-text-label); color: var(--cc-text-muted); }
.cc-kept li > p { margin: 0; white-space: pre-wrap; }
}
`;
