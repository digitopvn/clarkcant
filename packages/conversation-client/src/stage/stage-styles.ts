/**
 * The stage layout's rules.
 *
 * Unlayered, so they win over the classic sheet's layers without editing it, and every rule starts at the shell marked as
 * the stage, so none of them reaches the classic layout.
 */
const S = '.cc-shell[data-experience="stage"]';
const CLOSED = `${S}[data-stage-chat="closed"]`;
const OPEN = `${S}[data-stage-chat="open"]`;
/** From this width the drawer sits beside the stage; below it, the drawer is the screen. */
const WIDE = "900px";

export const STAGE_CSS = `
${S} {
  background:
    radial-gradient(900px 620px at 50% 34%, var(--cc-stage-glow), transparent 70%),
    radial-gradient(800px 420px at 50% 105%, var(--cc-stage-glow-floor), transparent 70%),
    var(--cc-canvas);
}
${S} :is(.cc-dot-grid, .cc-orb-stage, .cc-hero-orb) { display: none; }
${S} .cc-body { position: relative; }

/* The header: model, what needs the person, light or dark, settings and the way into the chat. */
${S} .cc-header { min-height: 60px; }
${S} .cc-header-end .cc-icon-btn { width: 40px; height: 40px; }
${S} .cc-onstage-model {
  min-height: 34px; max-width: 24ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  padding: 0 14px; border-radius: 999px; border: 1px solid var(--cc-border);
  background: var(--cc-stage-surface); color: var(--cc-text-muted); cursor: pointer;
  font: var(--cc-text-label) var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
}
${S} .cc-onstage-chat {
  display: inline-flex; align-items: center; gap: 8px; min-height: 40px; padding: 0 14px;
  border-radius: 12px; border: 1px solid var(--cc-stage-line-strong); background: transparent;
  color: var(--cc-text); font: inherit; font-weight: 700; cursor: pointer;
}
${S} .cc-onstage-chat[aria-expanded="true"] { background: var(--cc-stage-highlight); }
${S} .cc-onstage-chat kbd, ${S} .cc-onstage-kbd {
  font: var(--cc-text-meta) var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); color: var(--cc-text-tertiary);
}

/* The Orb. Its canvas is wider than the ball, so the light around it is never cut off; only the ball takes the pointer. */
${S} .cc-onstage-top { position: relative; z-index: 0; flex: none; display: flex; flex-direction: column; align-items: center; gap: 8px; padding-top: 12px; }
${S}[data-canvas-open] .cc-onstage-top { display: none; }
${S} .cc-onstage-orb { position: relative; flex: none; }
${S} .cc-onstage-orb > .cc-orb-aura { position: absolute; inset: 0; }
${S} .cc-onstage-orb canvas { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); pointer-events: none; }
${S} .cc-onstage-talk { position: absolute; inset: 0; padding: 0; border: 0; border-radius: 999px; background: transparent; cursor: pointer; }
${S} .cc-onstage-talk:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 4px; }
${S} .cc-onstage-status { margin: 0; min-height: 1.4em; font-size: var(--cc-text-label); color: var(--cc-text-muted); }

${S} .cc-timeline { padding-bottom: var(--cc-space-lg); }
${S} .cc-assistant-body > .cc-card { border-radius: 22px; box-shadow: var(--cc-stage-shadow); }

/* Chat closed: the current turn in the middle of the stage, its results as cards under it. */
${CLOSED} .cc-onstage-top { margin-top: auto; }
${CLOSED}[data-view="conversation"] .cc-onstage-top { margin-top: 0; }
${CLOSED} .cc-timeline { width: 100%; box-sizing: border-box; padding-top: var(--cc-space-xs); }
${CLOSED} .cc-row[data-role="user"] { align-items: center; }
${CLOSED} .cc-row[data-role="user"] .cc-bubble {
  max-width: 640px; background: transparent; border: 0; box-shadow: none; text-align: center; text-wrap: balance;
  font-size: clamp(19px, 2.8vh, 26px); line-height: 1.3; font-weight: 700;
}
${CLOSED} .cc-row[data-role="user"] .cc-bubble::before {
  content: var(--cc-stage-said); display: block; margin-bottom: 6px;
  font-size: var(--cc-text-label); font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--cc-text-tertiary);
}
${CLOSED} .cc-assistant > .cc-avatar { display: none; }
${CLOSED} .cc-assistant-body > .cc-text { width: 100%; max-width: 640px; margin-inline: auto; text-align: center; }
${CLOSED} .cc-assistant-body > .cc-text :is(ul, ol, pre, table, blockquote) { text-align: start; }

/* The command bar. Stop is a control of its own here; the drawer's composer keeps send and stop in one place. */
${CLOSED} .cc-composer-wrap { margin-top: auto; padding-bottom: 24px; }
${CLOSED} .cc-composer-shell {
  display: flex; align-items: center; gap: 10px; max-width: 700px; min-height: 68px; padding: 6px 10px 6px 6px;
  border-radius: 999px; background: var(--cc-card); border: 1px solid var(--cc-stage-line-strong); box-shadow: var(--cc-stage-shadow);
}
${CLOSED} .cc-composer-shell:focus-within { border-color: color-mix(in oklab, var(--cc-focus) 70%, var(--cc-border)); }
${CLOSED} .cc-composer-glow { display: none; }
${CLOSED} .cc-composer { flex: 1; min-width: 0; min-height: 0; background: transparent; border: 0; box-shadow: none; padding-block: 0; }
${CLOSED} .cc-composer [data-stop="true"] { display: none; }
${CLOSED} .cc-composer [data-voice-open="true"] {
  width: 48px; height: 48px; flex: none; border-color: transparent;
  background: var(--cc-stage-primary); color: var(--cc-stage-on-primary); box-shadow: 0 0 0 5px var(--cc-stage-highlight);
}
${S} .cc-onstage-kbd { flex: none; padding: 2px 6px; border: 1px solid var(--cc-border); border-radius: 6px; }
${S} .cc-onstage-divider { flex: none; width: 1px; height: 28px; background: var(--cc-border); }
${S} .cc-onstage-stop {
  flex: none; display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  height: 48px; padding: 0 18px; border: 0; border-radius: 999px; cursor: pointer;
  background: var(--cc-stage-danger-fill); color: var(--cc-danger); font: inherit; font-weight: 700;
}
${S} .cc-onstage-stop:disabled { opacity: 0.45; cursor: default; }
${CLOSED} .cc-model-switch:not(:has([data-model-note="true"])) { display: none; }
${CLOSED} .cc-hint[data-statusline="true"] { display: none; }

/* Chat open: the transcript and composer become a drawer; the stage keeps the Orb, pins and canvas. */
${OPEN} .cc-onstage-chat-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 14px 14px 8px 18px; position: relative; z-index: 1; }
${S} .cc-onstage-chat-head h2 { margin: 0; font-size: var(--cc-text-body-lg); }
${S} .cc-onstage-chat-head p { margin: 0; font-size: var(--cc-text-label); color: var(--cc-text-muted); }

@media (min-width: ${WIDE}) {
  ${OPEN} .cc-body {
    display: grid; grid-template-columns: minmax(0, 1fr) minmax(340px, 408px); grid-template-rows: auto minmax(0, 1fr) auto auto auto;
    column-gap: 16px; padding: 8px 16px 16px;
  }
  ${OPEN} .cc-body::before {
    content: ""; grid-column: 2; grid-row: 1 / -1; border-radius: 26px;
    background: var(--cc-card); border: 1px solid var(--cc-border); box-shadow: var(--cc-stage-shadow);
  }
  ${OPEN} .cc-body > * { grid-column: 2; min-width: 0; }
  ${OPEN} .cc-onstage-top { grid-column: 1; grid-row: 1 / -1; align-self: start; justify-self: start; padding: 16px 24px; }
  ${OPEN} .cc-onstage-chat-head { grid-row: 1; }
  ${OPEN} .cc-scroll { grid-row: 2; visibility: visible; }
  ${OPEN} .cc-composer-wrap { grid-row: 5; margin-top: 0; padding: 8px 12px 12px; }
  ${OPEN} .cc-body > :is(.cc-pins, .cc-pin-expanded) { grid-column: 1; grid-row: 1 / -1; align-self: start; margin-top: 168px; }
  ${OPEN}[data-canvas-open] .cc-body > :is(.cc-pins, .cc-pin-expanded) { margin-top: 0; }
  ${OPEN} .cc-body > .cc-canvas { grid-column: 1; grid-row: 1 / -1; inset: 0; border: 0; }
  ${OPEN}[data-canvas-open="beside"] .cc-body { padding-inline-end: 16px; }
}
@media (max-width: 899.98px) {
  ${OPEN} .cc-onstage-top { display: none; }
}
@media (max-width: 599px) {
  ${S} .cc-onstage-model, ${S} .cc-onstage-chat kbd { display: none; }
  ${CLOSED} .cc-onstage-kbd, ${CLOSED} .cc-onstage-divider { display: none; }
  ${CLOSED} .cc-composer-wrap { padding: 8px 8px 12px; }
  ${CLOSED} .cc-composer-shell { min-height: 56px; gap: 4px; padding: 4px; }
  ${CLOSED} .cc-composer [data-voice-open="true"] { width: 44px; height: 44px; box-shadow: 0 0 0 3px var(--cc-stage-highlight); }
  ${S} .cc-onstage-stop { height: 44px; padding: 0 12px; }
}
@media (pointer: coarse) {
  ${S} .cc-onstage-chat, ${S} .cc-onstage-model { min-height: 44px; }
  ${S} .cc-header-end .cc-icon-btn { width: 44px; height: 44px; }
}
`;
