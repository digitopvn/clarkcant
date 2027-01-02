/**
 * The stage layout's rules.
 *
 * Unlayered, so they win over the classic sheet's layers without editing it, and every rule starts at the shell marked as
 * the stage, so none of them reaches the classic layout.
 */
const S = '.cc-shell[data-experience="stage"]';
const CLOSED = `${S}[data-stage-chat="closed"]`;
const OPEN = `${S}[data-stage-chat="open"]`;
/** A card waits for the person and stands in the conversation, not beside the Orb. */
const HELD = `${S}[data-stage-card]`;
/** From this width the drawer sits beside the stage; below it, the drawer is the screen. */
const WIDE = "900px";
/** A collapsed voice session without a website review's outcome, which needs its own shape (`styles/voice.ts`). */
const VOICE_BAR = `${S} .cc-voice-scrim[data-voice-collapsed="true"] .cc-voice:not(:has(> .cc-voice-review-outcome:not(:empty)))`;
/* The same microphone in the label's grey, which reads on both themes: generated content cannot take the text colour. */
const SAID_MIC =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23868296' stroke-width='2.4' stroke-linecap='round'%3E%3Crect x='9' y='3' width='6' height='11' rx='3'/%3E%3Cpath d='M5 11a7 7 0 0 0 14 0M12 18v3'/%3E%3C/svg%3E\")";
export const STAGE_CSS = `
${S} {
  background:
    radial-gradient(900px 620px at 50% 34%, var(--cc-stage-glow), transparent 70%),
    radial-gradient(800px 420px at 50% 105%, var(--cc-stage-glow-floor), transparent 70%),
    var(--cc-canvas);
}
${S} :is(.cc-dot-grid, .cc-orb-stage, .cc-hero-orb) { display: none; }
${S} .cc-body { position: relative; }

/* The header: model, what needs the person, the library, light or dark, settings and the way into the chat. */
${S} .cc-header { min-height: 60px; }
${S} .cc-header-end .cc-icon-btn { width: 40px; height: 40px; }
${S} .cc-header-end { margin-inline-start: auto; }
${S} .cc-onstage-project { position: relative; min-width: 0; margin-inline-start: var(--cc-space-sm); }
${S} .cc-onstage-project-pill {
  display: inline-flex; align-items: center; gap: 6px; min-height: 34px; max-width: min(28ch, 100%);
  padding: 0 12px; border-radius: 999px; border: 1px solid var(--cc-border);
  background: var(--cc-stage-surface); color: var(--cc-text); cursor: pointer; font: inherit; font-size: var(--cc-text-label); font-weight: 600;
  overflow: hidden;
}
${S} .cc-onstage-project-pill span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
${S} .cc-onstage-project-pill svg { flex: none; color: var(--cc-text-muted); }
/* What a header control or the command bar summons over the stage. */
${S} .cc-onstage-popover {
  position: absolute; z-index: 6; top: calc(100% + 8px); left: 0; box-sizing: border-box; width: min(320px, calc(100vw - 24px));
  max-height: min(60vh, 420px); overflow-y: auto; padding: 8px; text-align: start;
  background: var(--cc-elevated); border: 1px solid var(--cc-stage-line-strong); border-radius: 16px; box-shadow: var(--cc-stage-shadow);
}
${S} .cc-onstage-popover-title { margin: 4px 8px 6px; font-size: var(--cc-text-label); font-weight: 700; color: var(--cc-text-muted); }
${S} .cc-onstage-popover ul { list-style: none; margin: 0; padding: 0; }
${S} .cc-onstage-popover li button {
  display: flex; flex-direction: column; align-items: flex-start; width: 100%; min-height: 40px; justify-content: center; padding: 4px 8px;
  border: 0; border-radius: 10px; background: transparent; color: var(--cc-text); font: inherit; text-align: start; cursor: pointer;
  overflow-wrap: anywhere;
}
${S} .cc-onstage-popover li button:is(:hover, :focus-visible):not(:disabled) { background: var(--cc-stage-highlight); }
${S} .cc-onstage-popover li button[aria-current] { font-weight: 700; }
${S} .cc-onstage-popover li button:disabled { opacity: 0.55; cursor: default; }

${S} .cc-onstage-model {
  display: inline-flex; align-items: center; gap: 6px; min-height: 34px; max-width: 24ch;
  padding: 0 12px; border-radius: 999px; border: 1px solid var(--cc-border);
  background: var(--cc-stage-surface); color: var(--cc-text-muted); cursor: pointer;
  font: var(--cc-text-label) var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
}
${S} .cc-onstage-model span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
${S} .cc-onstage-model svg { flex: none; }
${S} .cc-onstage-chat {
  display: inline-flex; align-items: center; gap: 8px; min-height: 40px; padding: 0 14px;
  border-radius: 12px; border: 1px solid var(--cc-stage-line-strong); background: transparent;
  color: var(--cc-text); font: inherit; font-weight: 700; cursor: pointer;
}
${S} .cc-onstage-chat[aria-expanded="true"] { background: var(--cc-stage-highlight); color: var(--cc-stage-primary); }
${S} .cc-onstage-chat kbd, ${S} .cc-onstage-model kbd, ${S} .cc-onstage-kbd {
  font: var(--cc-text-meta) var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); color: var(--cc-text-tertiary);
}

/* The Orb. Its canvas is wider than the ball, so the light around it is never cut off; only the ball takes the pointer. */
${S} .cc-onstage-top { position: relative; z-index: 0; flex: none; box-sizing: border-box; }
/* The canvas covers the stage. Naming the drawer's state as well outweighs both of its layouts below. */
${S}[data-stage-chat][data-canvas-open] .cc-onstage-top { display: none; }
/* The desktop's Settings window and its collapsed Orb show nothing of the stage: said again so the rules above do not. */
${S}[data-stage-chat][data-settings-window] > :is(.cc-header, .cc-body, .cc-desktop-chrome),
${S}[data-stage-chat]:has(> .cc-desktop-collapsed) > :not(.cc-desktop-collapsed, .cc-voice-scrim) { display: none; }
${S} .cc-onstage-core { display: flex; flex-direction: column; align-items: center; gap: 8px; min-width: 0; }
${S} .cc-onstage-orb { position: relative; flex: none; }
${S} .cc-onstage-orb > .cc-orb-aura { position: absolute; inset: 0; }
/* The aura greys the Orb with a filter, which makes this wrapper what the canvas is placed in: it must fill the Orb. */
${S} .cc-onstage-orb .cc-orb-aura-orb { position: absolute; inset: 0; }
${S} .cc-onstage-orb canvas { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); pointer-events: none; }
${S} .cc-onstage-talk { position: absolute; inset: 0; padding: 0; border: 0; border-radius: 999px; background: transparent; cursor: pointer; }
${S} .cc-onstage-talk:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 4px; }
${S} .cc-onstage-status { margin: 0; min-height: 1.4em; font-size: var(--cc-text-label); color: var(--cc-text-muted); }
${S} .cc-onstage-hearing {
  margin: 0; max-width: 520px; text-align: center; font-size: var(--cc-text-body-lg); font-weight: 600;
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden;
}

/* Cards, the steps and the lines to them. */
${S} .cc-onstage-result { min-width: 0; text-align: start; border-radius: 22px; }
${S} .cc-onstage-result:focus { outline: none; }
${S} .cc-onstage-result:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 3px; }
${S} :is(.cc-onstage-result, .cc-assistant-body) > .cc-card { border-radius: 22px; margin: 0; }
/* The host's own cards keep their plain surface: the stage's lift is mixed from the theme's colours (styles/cards.ts). */
${S} :is(.cc-onstage-result, .cc-assistant-body) > .cc-card:not([data-owner="host"]) { box-shadow: var(--cc-stage-shadow); }
${S} .cc-onstage-result .cc-row { animation: none; }
${S} .cc-onstage-result .cc-assistant > .cc-avatar { display: none; }
/* A card beside the Orb is narrow: a long line of a change wraps in it rather than running out of sight. */
${S} .cc-onstage-result .cc-diff-line { white-space: pre-wrap; }
${S} .cc-onstage-result :is(.cc-diff-line > code:last-child, .cc-diff-file-head > code) { min-width: 0; overflow-wrap: anywhere; }
${S} .cc-onstage-result .cc-diff-line > :not(:last-child) { flex: none; white-space: pre; }
/* The file viewer makes a hunk as wide as its longest line, to scroll it; here the hunk is the card's width instead. */
${S} .cc-onstage-result .cc-viewer-hunk { min-width: 0; }
${S} .cc-onstage-links { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; color: var(--cc-text-tertiary); opacity: 0.6; }
${S} .cc-onstage-links path { fill: none; stroke: currentColor; stroke-width: 1.2; stroke-dasharray: 2 6; stroke-linecap: round; }
${S} .cc-onstage-links circle { fill: currentColor; }
${S} .cc-onstage-steps {
  list-style: none; display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 8px;
  width: 100%; max-width: 840px; margin: 4px auto 0; padding: 0;
}
${S} .cc-onstage-step {
  display: inline-flex; align-items: center; gap: 6px; min-height: 30px; padding: 0 12px; border: 0; border-radius: 999px;
  background: var(--cc-stage-chip); color: var(--cc-text-muted); font: inherit; font-size: var(--cc-text-label); font-weight: 600; cursor: pointer;
}
${S} .cc-onstage-step-mark { color: var(--cc-success); }
${S} .cc-onstage-step[data-step-status="failed"] { color: var(--cc-danger); background: var(--cc-stage-danger-fill); }
${S} .cc-onstage-step[data-step-status="failed"] .cc-onstage-step-mark { color: var(--cc-danger); }
${S} .cc-onstage-step[data-step-status="running"] .cc-onstage-step-mark { color: var(--cc-text-muted); }
${S} .cc-onstage-step-label { max-width: 36ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
${S} .cc-onstage-step-time, ${S} .cc-onstage-elapsed { font-size: var(--cc-text-label); font-weight: 500; color: var(--cc-text-tertiary); }

/* A row whose every block is drawn elsewhere has nothing to show. */
${S} .cc-row[data-role="assistant"]:has(.cc-assistant-body:empty) { display: none; }
${S} .cc-timeline { padding-bottom: var(--cc-space-lg); }

/* A change opened line by line covers the stage: nothing of the reply peeks out around it, and the sheet says it. */
${CLOSED}:has(.cc-diff-review) :is(.cc-onstage-top, .cc-scroll) { visibility: hidden; }

/* Chat closed: the Orb with the turn's cards beside it, and the turn's words under it. */
${CLOSED} .cc-onstage-top {
  display: grid; grid-template-columns: minmax(0, 428px) minmax(240px, 528px) minmax(0, 428px); justify-content: center;
  align-items: start; width: 100%; margin-top: auto; padding: clamp(8px, 6vh, 56px) 16px 0;
}
${CLOSED}[data-view="conversation"] .cc-onstage-top { margin-top: 0; z-index: 1; }
${CLOSED} .cc-onstage-core { grid-column: 2; grid-row: 1; margin-top: clamp(0px, 5.5vh, 48px); }
${CLOSED} .cc-onstage-headline { display: none; }
${CLOSED} .cc-onstage-results { display: contents; }
/* The columns reach down beside the words without pushing them: their margin box is empty, so the row is the Orb's. */
${CLOSED} .cc-onstage-side {
  --cc-stage-side-room: max(240px, calc(100dvh - 60px - clamp(8px, 6vh, 56px) - 116px));
  grid-row: 1; display: flex; flex-direction: column; gap: 16px; min-width: 0;
  /* A column longer than the stage scrolls. The padding keeps the shadows. */
  max-height: var(--cc-stage-side-room); margin: 0 -24px calc(-1 * var(--cc-stage-side-room)); padding: 0 24px 44px;
  overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin;
}
/* With cards beside them, the turn's words keep to the middle column. */
${CLOSED} .cc-body:has(.cc-onstage-result) :is(.cc-timeline, .cc-onstage-steps) {
  max-width: min(544px, calc(100vw - 636px)); margin-inline: auto;
}
${CLOSED} .cc-onstage-side[data-side="start"] { grid-column: 1; }
${CLOSED} .cc-onstage-side[data-side="end"] { grid-column: 3; }
${CLOSED} .cc-timeline { width: 100%; box-sizing: border-box; padding-top: var(--cc-space-xs); }
${CLOSED} .cc-row[data-role="user"] { align-items: center; }
${CLOSED} .cc-row[data-role="user"] .cc-bubble {
  max-width: 760px; max-height: calc(1.3em * 5 + 40px); overflow-y: auto; background: transparent; border: 0; box-shadow: none;
  text-align: center; text-wrap: balance; font-size: clamp(20px, 3vh, 27px); line-height: 1.3; font-weight: 700; letter-spacing: -0.02em;
}
${CLOSED} .cc-row[data-role="user"] .cc-bubble::before {
  content: var(--cc-stage-asked); display: block; margin-bottom: 10px;
  font-size: var(--cc-text-label); font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--cc-text-tertiary);
}
${CLOSED} .cc-row[data-role="user"][data-stage-spoken] .cc-bubble::before { content: ${SAID_MIC} "\\00a0\\00a0" var(--cc-stage-said); }
${CLOSED} .cc-row[data-role="user"] .cc-bubble p:first-child::before { content: "“"; }
${CLOSED} .cc-row[data-role="user"] .cc-bubble p:last-child::after { content: "”"; }
${CLOSED} .cc-assistant > .cc-avatar { display: none; }
/* The Undo under a reply stands under its words: in the middle, or at their start when they are read from the left. */
${CLOSED} .cc-notice-undo { justify-content: center; padding-left: 0; }
${CLOSED} .cc-row:has(.cc-text[data-stage-lines]) + .cc-notice-undo { justify-content: flex-start; }
${CLOSED} .cc-assistant-body > .cc-evidence { justify-content: center; }
${CLOSED} .cc-assistant-body > .cc-text {
  width: 100%; max-width: 640px; margin-inline: auto; text-align: center;
  font-size: var(--cc-text-body-lg); line-height: 1.55; color: var(--cc-text-muted);
}
${CLOSED} .cc-assistant-body > .cc-text[data-stage-lines], ${CLOSED} .cc-assistant-body > .cc-text :is(ul, ol, pre, table, blockquote) {
  text-align: start;
}

/* The command bar: the microphone, what is typed, and Stop as a control of its own. */
${CLOSED} .cc-composer-wrap { margin-top: auto; padding-bottom: 8px; }
${CLOSED} .cc-composer-shell {
  display: flex; align-items: center; gap: 10px; max-width: 700px; min-height: 68px; padding: 6px 10px;
  border-radius: 999px; background: var(--cc-card); border: 1px solid var(--cc-stage-line-strong); box-shadow: var(--cc-stage-shadow);
}
${CLOSED} .cc-composer-shell:focus-within { border-color: color-mix(in oklab, var(--cc-focus) 70%, var(--cc-border)); }
${CLOSED} .cc-composer-glow { display: none; }
${CLOSED} .cc-composer { flex: 1; min-width: 0; min-height: 0; background: transparent; border: 0; box-shadow: none; padding: 0; reading-flow: flex-visual; }
${CLOSED} .cc-composer [data-stop="true"], ${CLOSED} .cc-composer [data-send="true"]:disabled { display: none; }
${CLOSED} .cc-composer :is([data-attachment-open], [data-attachment-camera]) { order: 1; }
${CLOSED} .cc-composer [data-send="true"] { order: 2; }
/* Off until pressed: the filled microphone is kept for one that is on. */
${CLOSED} .cc-composer [data-voice-open="true"] {
  order: -1; width: 48px; height: 48px; flex: none; border-radius: 999px;
  border: 1px solid var(--cc-stage-line-strong); background: var(--cc-stage-chip); color: var(--cc-text);
}
${S} .cc-onstage-kbd { flex: none; padding: 2px 6px; border: 1px solid var(--cc-border); border-radius: 6px; }
${S} .cc-onstage-divider { flex: none; width: 1px; height: 28px; background: var(--cc-border); }
${S} .cc-onstage-stop {
  flex: none; display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  height: 48px; padding: 0 18px; border: 0; border-radius: 999px; cursor: pointer;
  background: var(--cc-stage-danger-fill); color: var(--cc-danger); font: inherit; font-weight: 700;
}
${S} .cc-onstage-stop:disabled { opacity: 0.45; cursor: default; }
/* The header's pill names the model. Where the header has no room for it, the open drawer says it beside the composer. */
${CLOSED} .cc-model-switch:not(:has([data-model-note="true"])) { display: none; }
@media (min-width: 600px) {
  ${S} .cc-model-switch:not(:has([data-model-note="true"])) { display: none; }
}
${CLOSED}:not([data-stage-status="open"]) .cc-hint[data-statusline="true"] { display: none; }
${S} .cc-onstage-details {
  display: flex; align-items: center; gap: 4px; margin: 4px auto 0; min-height: 24px; padding: 0 10px; border: 0; border-radius: 999px;
  background: transparent; color: var(--cc-text-tertiary); font: inherit; font-size: var(--cc-text-label); cursor: pointer;
}
${S} .cc-onstage-details:hover, ${S} .cc-onstage-details:focus-visible { color: var(--cc-text); background: var(--cc-stage-chip); }
${S} .cc-onstage-details[aria-expanded="true"] svg { transform: rotate(180deg); }
/* Nothing to unfold until the node has said something about the model. */
${S} .cc-composer-wrap:not(:has(.cc-statusline-part)) .cc-onstage-details { display: none; }

/* Talking: the open session is the command bar, with the microphone that is on where the microphone was. */
${VOICE_BAR} {
  position: relative; overflow: visible; flex-direction: row; align-items: center; gap: 10px; width: min(100% - 24px, 700px); min-height: 68px;
  margin-bottom: 24px; padding: 0 10px; border-radius: 999px; border: 1px solid var(--cc-stage-line-strong);
  box-shadow: var(--cc-stage-shadow);
}
${VOICE_BAR} .cc-voice-controls { display: contents; }
${VOICE_BAR} .cc-voice-head { order: 1; flex: none; padding: 0; }
${VOICE_BAR} .cc-brand { display: none; }
${VOICE_BAR} .cc-voice-status { max-width: 22ch; }
${VOICE_BAR} .cc-voice-body { order: 2; flex: 1; min-width: 0; padding: 0; overflow: hidden; }
/* Adding files while talking sits above the bar, like a chip, and opens upwards. The small bar hides the voice screen's
   body, so the tray that stands in it is shown again here: what waits in it is said yes to without opening the screen. */
${VOICE_BAR} .cc-orb-tray-wrap {
  display: flex; visibility: visible;
  position: absolute; bottom: calc(100% + 10px); left: 50%; transform: translateX(-50%); flex-direction: column-reverse;
  width: max-content; max-width: min(40rem, calc(100vw - 32px)); max-height: calc(100dvh - 130px); overflow-y: auto;
}
${VOICE_BAR} .cc-orb-tray-add {
  min-height: 36px; padding: 0 14px; border-radius: 999px; border: 1px solid var(--cc-stage-line-strong);
  background: var(--cc-stage-surface); text-decoration: none;
}
${VOICE_BAR} .cc-orb-tray-wrap > .cc-desk-panel { background: var(--cc-stage-surface); box-shadow: var(--cc-stage-shadow); }
${VOICE_BAR} [data-voice-type-instead] > span:not(.cc-voice-action-icon) {
  position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap;
}
/* What Clark answered is said on the bar itself, as its first line: the voice screen behind it need not be opened. */
${VOICE_BAR}:has([data-voice-transcript-agent]) { flex-wrap: wrap; border-radius: 28px; padding: 8px 10px; row-gap: 6px; }
${VOICE_BAR}:has([data-voice-transcript-agent]) .cc-voice-body { display: contents; }
${VOICE_BAR}:has([data-voice-transcript-agent]) .cc-voice-wave { order: 2; flex: 1 1 0; width: auto; min-width: 0; }
${VOICE_BAR} .cc-voice-transcript-agent {
  display: block; visibility: visible; order: -1; flex: 0 0 100%; box-sizing: border-box; max-width: none; margin: 0;
  max-height: 4.6em; overflow-y: auto; padding: 0 14px; text-align: start; color: var(--cc-text); overflow-wrap: anywhere;
}
${VOICE_BAR} .cc-voice-action { order: 3; flex: none; }
${VOICE_BAR} .cc-voice-action-icon { width: 40px; height: 40px; }
${VOICE_BAR} [data-voice-mute] { order: 0; }
${VOICE_BAR} [data-voice-mute] .cc-voice-action-icon { width: 48px; height: 48px; }
${VOICE_BAR} [data-voice-mute][data-muted="false"]:not(:disabled) .cc-voice-action-icon {
  border-color: transparent; background: var(--cc-stage-primary); color: var(--cc-stage-on-primary); box-shadow: 0 0 0 5px var(--cc-stage-highlight);
}
${VOICE_BAR} .cc-onstage-stop { order: 4; }

/* The bar lies over what is typed. Where it stands taller than that, the conversation ends above it, not under it. */
${S}:has(.cc-voice-scrim[data-voice-collapsed="true"]) .cc-composer-wrap {
  display: flex; flex-direction: column; justify-content: flex-end; min-height: var(--cc-stage-voice-room, 0px);
}

/* Chat open: the transcript and composer become a drawer; the stage keeps the Orb, the newest cards, pins and canvas. */
${OPEN} .cc-onstage-chat-head {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 14px 14px 10px 20px;
  position: relative; z-index: 1; border-bottom: 1px solid var(--cc-border);
}
${S} .cc-onstage-chat-head h2 { margin: 0; font-size: var(--cc-text-body-lg); }
${S} .cc-onstage-chat-head p { margin: 0; font-size: var(--cc-text-label); color: var(--cc-text-muted); }
/*
 * Both marks are written after a row is drawn and measured, so neither may change its height: a row that grew then would
 * move what is being read. The time's line is there from the start, and the day is written in the gap above its first
 * row, which also lets it move to an older row when an older page arrives.
 */
${OPEN} .cc-row[data-role="user"]::before {
  content: attr(data-stage-at); display: block; height: 1.4em; line-height: 1.4; font-size: var(--cc-text-label); color: var(--cc-text-tertiary);
}
${OPEN} [data-row-id][data-stage-day] { position: relative; }
${OPEN} [data-row-id][data-stage-day]::before {
  content: attr(data-stage-day); position: absolute; right: 0; bottom: calc(100% + 1px); left: 0; text-align: center; pointer-events: none;
  font-size: var(--cc-text-label); line-height: 1.1; font-weight: 700; color: var(--cc-text-tertiary);
}
${OPEN} .cc-row[data-role="user"] .cc-bubble {
  border-radius: 18px 18px 6px 18px; background: var(--cc-stage-highlight); border: 1px solid var(--cc-border);
}
${OPEN} .cc-composer-glow { display: none; }
/* The drawer is narrow: the model notice stacks, as it does beside an open canvas, instead of a word per line. */
${OPEN} .cc-setup-card { flex-wrap: wrap; }
${OPEN} .cc-setup-card > .cc-setting-text { flex-basis: 100%; }
${OPEN} .cc-composer-shell { border-radius: 18px; }
${OPEN} .cc-composer {
  flex-wrap: wrap; row-gap: 4px; border-radius: 18px; padding: 8px 10px; background: var(--cc-stage-surface);
  border-color: var(--cc-stage-line-strong); reading-flow: flex-visual;
}
${OPEN} .cc-composer-field { order: -1; flex-basis: 100%; }
${OPEN} .cc-composer [data-voice-open="true"] { margin-inline-start: auto; border-radius: 999px; background: var(--cc-stage-chip); }
${OPEN} .cc-composer :is([data-send="true"], [data-stop="true"]) { border-radius: 999px; background: var(--cc-stage-primary); color: var(--cc-stage-on-primary); }
${S} .cc-onstage-refs { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding-inline-start: 34px; }
${S} .cc-onstage-ref {
  display: grid; grid-template-columns: auto minmax(0, 1fr); column-gap: 10px; align-items: center; max-width: 100%; padding: 8px 14px 8px 10px; cursor: pointer;
  border: 1px solid var(--cc-stage-line-strong); border-radius: 14px; background: var(--cc-stage-surface); color: var(--cc-text);
  font: inherit; text-align: start;
}
${S} .cc-onstage-ref-title { font-size: var(--cc-text-body-sm); font-weight: 700; overflow-wrap: anywhere; }
${S} .cc-onstage-ref-note { font-size: var(--cc-text-label); color: var(--cc-text-tertiary); }
${S} .cc-onstage-ref-mark {
  grid-row: span 2; display: grid; place-items: center; width: 30px; height: 30px; border-radius: 9px;
  background: var(--cc-stage-chip); color: var(--cc-stage-primary);
}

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
  ${OPEN} .cc-onstage-top {
    grid-column: 1; grid-row: 1 / -1; min-height: 0; display: grid; grid-template-columns: auto minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr); column-gap: 24px; row-gap: 16px; padding: 16px 16px 0 40px;
  }
  ${OPEN} .cc-onstage-core { grid-column: 1; grid-row: 1; }
  ${OPEN} .cc-onstage-headline { grid-column: 2; grid-row: 1; align-self: center; max-width: 620px; min-width: 0; }
  ${OPEN} .cc-onstage-results {
    grid-column: 1 / -1; grid-row: 2; min-height: 0; max-width: 934px; display: flex; flex-direction: column; gap: 16px;
    overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; margin: -8px -24px 0; padding: 8px 24px 40px;
  }
  ${OPEN} .cc-onstage-side { display: contents; }
  ${OPEN} .cc-onstage-result { flex: none; }
  ${OPEN} .cc-onstage-chat-head { grid-row: 1; }
  ${OPEN} .cc-scroll { grid-row: 2; visibility: visible; }
  ${OPEN} .cc-composer-wrap { grid-row: 5; margin-top: 0; padding: 8px 12px 12px; }
  /* Above the stage's own column, which is empty while pins stand here but would still take their clicks. */
  ${OPEN} .cc-body > :is(.cc-pins, .cc-pin-expanded) { position: relative; z-index: 1; grid-column: 1; grid-row: 1 / -1; align-self: start; margin-top: 168px; }
  /* An open view can be taller than the window, and the shell does not scroll: it scrolls in the room under the Orb. */
  ${OPEN} .cc-body > .cc-pin-expanded { max-height: calc(100% - 168px - var(--cc-space-sm)); }
  /* What still plays out of view is said, with its Stop, beside the drawer and above what the stage's column holds. */
  ${OPEN} .cc-body { --cc-notice-inset-end: calc(408px + 32px); }
  ${OPEN} .cc-body > .cc-pin-expanded:has([data-offscreen-playing]) { z-index: 3; }
  /* The canvas takes the stage's column, so pins and an open view stand in the drawer with the conversation. */
  ${OPEN}[data-canvas-open] .cc-body > :is(.cc-pins, .cc-pin-expanded) { grid-column: 2; margin-top: 0; visibility: visible; }
  /* Each in a row of its own between the conversation and what is typed, where nothing is placed over the other. */
  ${OPEN}[data-canvas-open] .cc-body > .cc-pin-expanded { grid-row: 3; max-height: 40dvh; padding-inline: var(--cc-space-md); }
  ${OPEN}[data-canvas-open] .cc-body > .cc-pins { grid-row: 4; }
  /* The shelf shares its cell with an open view, whose close button is in the same line: only the pins take a press. */
  ${OPEN} .cc-body > .cc-pins { pointer-events: none; }
  ${OPEN} .cc-body > .cc-pins > * { pointer-events: auto; }
  /* Both grid lines: a placed box with no end line reaches the window's edge, over the drawer and what it says. */
  ${OPEN} .cc-body > .cc-canvas { grid-column: 1 / 2; grid-row: 1 / -1; inset: 0; border: 0; }
  ${OPEN}[data-canvas-open="beside"] .cc-body { padding-inline-end: 16px; }
  /* The voice bar stands where the drawer's composer is. */
  ${OPEN} .cc-voice-scrim[data-voice-collapsed="true"] { justify-content: flex-end; }
  ${OPEN} .cc-voice-scrim[data-voice-collapsed="true"] .cc-voice { width: 384px; margin: 0 28px 28px 0; gap: 6px; }
  ${OPEN} .cc-voice-scrim[data-voice-collapsed="true"] .cc-voice-status { max-width: 10ch; }
  /* Above that bar the tray keeps to its width, so it never reaches past the window's edge. */
  ${OPEN} .cc-voice-scrim[data-voice-collapsed="true"] .cc-orb-tray-wrap { max-width: 100%; }
}
.cc-onstage-headline-main, .cc-onstage-headline-detail {
  margin: 0; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden;
}
.cc-onstage-headline-main { font-size: var(--cc-text-heading-md); font-weight: 700; letter-spacing: -0.02em; }
.cc-onstage-headline-detail { margin-top: 6px; line-height: 1.5; color: var(--cc-text-muted); }
@media (max-width: 899.98px) {
  ${OPEN} .cc-onstage-top { display: none; }
}
/* The start screen's suggestions have to clear the command bar, so a phone or a short window spends nothing above the Orb. */
@media (max-width: 599px), (max-height: 759px) {
  ${CLOSED}[data-view="hero"] .cc-onstage-top { padding-top: 8px; }
  ${CLOSED}[data-view="hero"] .cc-onstage-core { margin-top: 0; }
  ${CLOSED}[data-view="hero"] .cc-onstage-status:empty { min-height: 0; }
}
/* Short of room beside the project's name: the chat gives up its chord, and the inbox keeps its dot and count. */
@media (max-width: 799.98px) {
  ${S} .cc-header-end { gap: var(--cc-space-sm); }
  ${S} .cc-onstage-chat kbd { display: none; }
  ${S} .cc-header .cc-inbox-mark > span:not(.cc-dot) {
    position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap;
  }
}
@media (max-width: 599px) {
  ${S} .cc-onstage-model { display: none; }
  /* The project's name is said, not drawn: the header has no room for it. */
  ${S} .cc-onstage-project { margin-inline-start: 0; }
  ${S} .cc-onstage-project-pill { width: 44px; min-height: 40px; justify-content: center; padding: 0; }
  ${S} .cc-onstage-project-pill > :is(span, svg:last-child) { display: none; }
  ${S} .cc-onstage-popover { position: fixed; top: 60px; left: 12px; }
  /* The header is shorter of room still: the mark and the chat say their names to assistive tech only too. */
  ${S} .cc-header > .cc-brand > span {
    position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap;
  }
  /* Every control keeps a finger's width. What does not fit beside the mark takes a line of its own. */
  ${S} .cc-header { flex-wrap: wrap; justify-content: flex-start; gap: 4px 2px; padding-inline: 8px; }
  ${S} .cc-header-end { flex-wrap: wrap; justify-content: flex-end; gap: 2px; }
  ${S} .cc-header > .cc-brand, ${S} .cc-header-end > :is(button, [data-stage-slot] > button), ${S} .cc-onstage-project-pill {
    flex: none; min-width: 44px; justify-content: center;
  }
  ${S} .cc-onstage-project { flex: none; }
  ${S} .cc-onstage-chat { width: 44px; justify-content: center; gap: 0; padding: 0; font-size: 0; }
  ${CLOSED} .cc-onstage-kbd, ${CLOSED} .cc-onstage-divider { display: none; }
  ${CLOSED} .cc-onstage-top { grid-template-columns: 0 minmax(0, 1fr) 0; }
  ${CLOSED} .cc-composer-wrap { padding: 8px 8px 12px; }
  ${CLOSED} .cc-composer-shell { min-height: 56px; gap: 4px; padding: 4px; }
  ${CLOSED} .cc-composer [data-voice-open="true"] { width: 44px; height: 44px; }
  ${S} .cc-onstage-stop { height: 44px; padding: 0 12px; }
  /* Stop keeps its name and shows its square, which leaves what is typed room for one line. */
  ${CLOSED} .cc-onstage-stop { width: 44px; justify-content: center; gap: 0; padding: 0; font-size: 0; }
  ${VOICE_BAR} { gap: 4px; min-height: 56px; margin-bottom: 12px; padding: 0 4px; }
  ${VOICE_BAR} .cc-voice-body { visibility: hidden; }
  ${VOICE_BAR} .cc-voice-status { max-width: 9ch; }
  ${VOICE_BAR} .cc-voice-action-icon, ${VOICE_BAR} [data-voice-mute] .cc-voice-action-icon { width: 36px; height: 36px; }
  ${VOICE_BAR} .cc-onstage-stop { width: 40px; padding: 0; gap: 0; font-size: 0; }
}
/*
 * A card that waits for the person has the room: the conversation takes what it needs, and the Orb keeps what is left,
 * or steps aside where that would not hold it. A short window never squeezes the card to a line under it.
 */
${HELD}[data-stage-chat="closed"] .cc-body > .cc-onstage-top {
  display: block; flex: 1 1 0; min-height: 0; overflow: hidden; margin: 0; padding: 0; container: cc-stage-hero / size;
}
${HELD}[data-stage-chat="closed"][data-canvas-open] .cc-body > .cc-onstage-top { display: none; }
${HELD}[data-stage-chat="closed"] .cc-body > .cc-scroll { flex: 0 1 auto; min-height: 0; margin-top: 0; }
${HELD}[data-stage-chat="closed"] .cc-body > .cc-pin-expanded { flex: 0 1 auto; min-height: 0; overflow: auto; }
@container cc-stage-hero (max-height: 279px) {
  ${HELD} .cc-onstage-core { display: none; }
}
/*
 * On a short window there is no room for an open view or pinned widgets beside it: they wait, still open, until the card
 * is answered. The open chat gives up its heading's second line and puts what is typed beside its controls.
 */
@media (max-height: 599.98px) {
  ${HELD}[data-stage-chat="closed"] .cc-body > :is(.cc-pins, .cc-pin-expanded) { display: none; }
  ${HELD}[data-stage-chat="open"] .cc-onstage-chat-head { padding-block: 4px; }
  ${HELD}[data-stage-chat="open"] .cc-onstage-chat-head p { display: none; }
  ${HELD}[data-stage-chat="open"] .cc-composer-wrap { padding-block: 4px; }
  ${HELD}[data-stage-chat="open"] .cc-composer { flex-wrap: nowrap; padding-block: 4px; }
  ${HELD}[data-stage-chat="open"] .cc-composer-field { order: 0; flex-basis: auto; }
}
/*
 * A phone on its side with its keyboard up has barely the header and one line. The closed stage keeps the command bar
 * and gives the Orb's room away; the open chat gives its heading away, which the header's Chat button already says and
 * closes, and puts what is typed beside its controls.
 */
@media (max-height: 299.98px) {
  ${CLOSED} .cc-body > .cc-onstage-top { display: none; }
  ${CLOSED} .cc-composer-wrap { padding-block: 4px; }
  ${OPEN} .cc-onstage-chat-head { display: none; }
  ${OPEN} .cc-composer-wrap { padding-block: 4px; }
  ${OPEN} .cc-composer { flex-wrap: nowrap; padding-block: 4px; }
  ${OPEN} .cc-composer-field { order: 0; flex-basis: auto; }
}
/* A chord is only said to a keyboard that has room for it. */
@media (max-width: 899.98px), (hover: none) and (pointer: coarse) {
  ${S} .cc-onstage-model kbd { display: none; }
}
@media (pointer: coarse) {
  ${S} .cc-onstage-details { min-height: 44px; }
  ${S} .cc-onstage-chat, ${S} .cc-onstage-model, ${S} .cc-onstage-step, ${S} .cc-onstage-project-pill, ${S} .cc-onstage-popover li button { min-height: 44px; }
  ${S} .cc-header-end .cc-icon-btn { width: 44px; height: 44px; }
  ${VOICE_BAR} .cc-voice-action-icon { width: 44px; height: 44px; }
}
`;
