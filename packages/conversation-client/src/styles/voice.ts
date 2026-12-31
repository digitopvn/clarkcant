/**
 * Voice styles.
 *
 * Voice overlay: scrim, collapsed bar, waveform, transcript and controls.
 *
 * Wrapped in its own CSS `@layer` so the concatenation order in styles.ts stays the visible,
 * intentional cascade order rather than an accident of import order.
 */
export const VOICE_CSS = `
@layer voice {
/*
 * Voice mode.
 *
 * A screen rather than a panel: speaking and reading are different modes, and half of each is worse than
 * either. The waveform is driven by the loudness of real frames in both directions, so its movement means
 * something — a decorative equaliser would be a picture of a microphone, which is exactly what the
 * disabled button it replaces was.
 */
/*
 * Starts below the desktop's title strip: the window is frameless, so its minimize, close and compact buttons are
 * the only ones there are, and a voice screen over them would leave no way to press them. Zero in a browser. The
 * compact window's own rule, in the later panels layer, takes the whole window back.
 */
.cc-voice-scrim { position: fixed; inset: var(--cc-desktop-chrome-height, 0px) 0 0; z-index: 66; background: var(--cc-canvas); }
/*
 * Collapsed.
 *
 * A voice session that hides the conversation is the wrong trade while the agent is answering into it:
 * the person is talking about what they are looking at, and the answer belongs to the same
 * conversation. Collapsed keeps the session running and takes only the composer's height, and the scrim
 * stops swallowing clicks so the transcript above stays readable and scrollable.
 */
/*
 * While voice is open.
 *
 * The panel is narrower than the input beneath it, so the input showed at both ends - and a mode where two things
 * look ready to receive the same sentence is a mode nobody can read. Hidden rather than covered: opacity keeps the
 * element focusable, which matters because leaving voice focuses the composer again.
 */
.cc-shell[data-voice-open="true"] .cc-composer-wrap { opacity: 0; pointer-events: none; }

.cc-voice-scrim[data-voice-collapsed="true"] {
  display: flex; align-items: flex-end; justify-content: center;
  background: transparent; pointer-events: none;
  padding: 0 var(--cc-safe-right) var(--cc-safe-bottom) var(--cc-safe-left);
}
.cc-voice-scrim[data-voice-collapsed="true"] .cc-voice {
  position: static; inset: auto; pointer-events: auto; padding: 0;
  width: min(100%, var(--cc-composer-max-width));
  /* The composer's own spacing, so the bar sits exactly where the input it replaces sits. */
  margin: 0 auto var(--cc-space-lg);
  border: 1px solid color-mix(in oklab, var(--cc-accent) 34%, transparent);
  border-radius: var(--cc-radius-response);
  background: var(--cc-card);
  /* Clipped: the bar is smaller than the screen it replaces, and a stray pixel outside the curve reads as a bug. */
  overflow: hidden;
}
/*
 * Everything the full screen shows, except the one thing that has to keep moving.
 *
 * The waveform is the reason a collapsed bar is not just a status line: it is the only evidence on screen
 * that the microphone is live, and hiding it with the rest of the body left a silent-looking session.
 */
.cc-voice-scrim[data-voice-collapsed="true"] .cc-voice-body > *:not(.cc-voice-wave) { display: none; }
/*
 * One line, and nothing cut in half.
 *
 * The word beside the orb and the labels under the buttons are the first things to go: a status reading "Đang
 * nghâ¦" and a brand reading "Age" are worse than their absence, because they look like a rendering fault.
 */
.cc-voice-scrim[data-voice-collapsed="true"] .cc-brand span { display: none; }
.cc-voice-scrim[data-voice-collapsed="true"] .cc-voice-status {
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 46%;
}
.cc-voice-scrim[data-voice-collapsed="true"] .cc-voice-action-text { display: none; }
.cc-voice-scrim[data-voice-collapsed="true"] .cc-voice-head {
  min-height: 0; padding: var(--cc-space-sm) var(--cc-space-md) 0; border-bottom: none;
}
.cc-voice-scrim[data-voice-collapsed="true"] .cc-voice-body {
  flex: 0 0 auto; padding: var(--cc-space-xs) var(--cc-space-md);
}
.cc-voice-scrim[data-voice-collapsed="true"] .cc-voice-wave { height: 22px; width: 100%; }
.cc-voice-scrim[data-voice-collapsed="true"] .cc-voice-controls {
  padding: 0 var(--cc-space-sm) var(--cc-space-sm); gap: var(--cc-space-md);
  /* Keep every control on the bar when labels collapse. */
  flex-wrap: nowrap;
}
/* Move the waveform next to the mic state to leave room for the final reply in the same bar. */
.cc-voice:has(> .cc-voice-review-outcome:not(:empty)) {
  display: grid; grid-template-columns: auto minmax(0, 1fr); row-gap: var(--cc-space-xs);
  & .cc-voice-head { gap: var(--cc-space-sm); padding-inline-end: 0; }
  & .cc-voice-status { max-width: none; }
  & .cc-voice-body { padding-block: var(--cc-space-sm) 0; }
  & .cc-voice-controls { grid-column: 1 / -1; gap: var(--cc-space-sm); }
  & .cc-voice-action-icon { width: 44px; height: 44px; }
}
.cc-voice-review-outcome {
  grid-column: 1 / -1; margin: 0 var(--cc-space-md); text-align: center;
  font-size: var(--cc-text-body-sm); line-height: 1.35; overflow-wrap: anywhere;
  max-block-size: 3lh; overflow: auto; scrollbar-width: thin;
}
.cc-voice {
  position: absolute; inset: 0; display: flex; flex-direction: column;
  padding: var(--cc-safe-top) var(--cc-safe-right) var(--cc-safe-bottom) var(--cc-safe-left);
  background: var(--cc-canvas); color: var(--cc-text);
}
/* The dialog takes the keyboard as it opens. What it stands on after that has a ring of its own. */
.cc-voice:focus { outline: none; }
.cc-voice-head {
  display: flex; align-items: center; justify-content: space-between;
  min-height: var(--cc-topbar-height);
  padding: var(--cc-space-md) var(--cc-space-lg);
  border-bottom: var(--cc-line, 1px solid) var(--cc-border);
}
.cc-voice-head .cc-brand:has([data-voice-project]) { min-width: 0; max-width: 55%; }
[data-voice-project] { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cc-voice-status {
  display: flex; align-items: center; gap: var(--cc-space-xs);
  color: var(--cc-text-muted); font-size: var(--cc-text-label);
}
.cc-voice-body {
  flex: 1; min-height: 0; overflow-y: auto;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: var(--cc-space-md); padding: var(--cc-space-xl) var(--cc-space-lg); text-align: center;
}
/*
 * The orb grows a little with the voice, which is the one reaction the design's sphere has.
 *
 * Uses the raw micro duration rather than the 'press'/'release' helper: this is a continuous ambient
 * reaction to audio level, not feedback for something the user just did, and AGENTS.md reserves the
 * bounce for press/release/pin-drop/panel settle so an ambient effect stays subtle rather than springy.
 */
.cc-voice-orb {
  border-radius: var(--cc-radius-pill); transition: transform var(--cc-motion-micro) var(--cc-motion-easing);
  animation: cc-enter var(--cc-motion-enter) var(--cc-motion-bounce) both;
}
.cc-voice-orb-canvas { border-radius: var(--cc-radius-pill); display: block; }
.cc-voice-headline { margin: 0; font-size: var(--cc-text-heading-md); font-weight: 600; }
.cc-voice-sub { margin: 0; color: var(--cc-text-muted); }
.cc-voice-sub[data-voice-attachments] { max-width: min(52ch, 100%); overflow-wrap: anywhere; font-size: var(--cc-text-body-sm); }
/* Keep the first row reachable when the picker and transcript outgrow a small screen. */
.cc-voice-body:has([data-voice-attachments]), .cc-voice:has([data-voice-project]) .cc-voice-body { justify-content: safe center; }
.cc-voice:has([data-voice-project]) .cc-voice-sub { max-width: 48ch; }
.cc-voice-picks {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr)); gap: var(--cc-space-sm);
  width: min(100%, 32rem); flex: none;
}
.cc-action.cc-voice-pick {
  display: flex; align-items: center; gap: var(--cc-space-sm); min-height: 44px; min-width: 0;
  text-align: start; overflow-wrap: anywhere; padding-inline: var(--cc-space-sm);
}
.cc-voice-pick > bdi { min-width: 0; }
.cc-voice-pick > span {
  flex: none; display: grid; place-items: center; width: 1.5rem; height: 1.5rem; font-variant-numeric: tabular-nums;
  border-radius: var(--cc-radius-pill); border: 1px solid var(--cc-border);
}
.cc-action.cc-voice-pick[aria-pressed="true"] {
  border-color: var(--cc-accent); background: color-mix(in oklab, var(--cc-accent) 10%, var(--cc-elevated));
}
.cc-voice-pick[aria-pressed="true"] > span {
  color: var(--cc-on-accent); background: var(--cc-accent); border-color: var(--cc-accent);
}
.cc-voice-wave {
  display: flex; align-items: center; justify-content: center; gap: 4px;
  height: 64px; width: min(420px, 100%);
}
.cc-voice-bar {
  width: 4px; height: 100%; border-radius: var(--cc-radius-pill); background: var(--cc-accent);
  /*
   * Full height always; the level itself is drawn with 'transform: scaleY()' set inline per bar
   * (VoiceOverlay.tsx) rather than by animating 'height', which is a layout property AGENTS.md's
   * motion rules forbid animating every frame. Scaling from the bottom keeps a quiet bar pinned to
   * the baseline instead of shrinking from the middle.
   */
  transform-origin: bottom;
  /* Short, so the bars follow the voice rather than lagging behind it. */
  transition: transform var(--cc-motion-micro) var(--cc-motion-easing);
}
/* The live transcript of what the user said, as the design quotes it back to them. */
.cc-voice-transcript {
  margin: 0; max-width: 46ch; color: var(--cc-text); font-size: var(--cc-text-body-lg, var(--cc-text-body-md));
  line-height: var(--cc-leading-body-md);
}
.cc-voice-transcript-agent { margin: 0; max-width: 46ch; color: var(--cc-text-muted); font-size: var(--cc-text-body-sm); }
.cc-voice-note { margin: 0; color: var(--cc-text-tertiary); font-size: var(--cc-text-label); }
.cc-voice-problem { margin: 0; max-width: 52ch; color: var(--cc-warning); font-size: var(--cc-text-body-sm); }
.cc-voice-controls {
  display: flex; align-items: flex-start; justify-content: center; gap: var(--cc-space-xl);
  padding: var(--cc-space-lg) var(--cc-space-lg) var(--cc-space-xxl);
}
@media (max-width: 480px) {
  .cc-voice:has([data-voice-attachments], [data-voice-project]) .cc-voice-controls {
    gap: var(--cc-space-sm); padding-inline: var(--cc-space-sm);
  }
}
.cc-voice-action {
  display: flex; flex-direction: column; align-items: center; gap: var(--cc-space-xs);
  background: none; border: 0; cursor: pointer; color: var(--cc-text-muted);
  font: inherit; font-size: var(--cc-text-label);
}
.cc-voice-action-icon {
  display: grid; place-items: center; width: 52px; height: 52px;
  border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-pill);
  background: var(--cc-elevated); color: var(--cc-text); font-size: 18px;
  transition: border-color var(--cc-motion-micro) var(--cc-motion-easing), color var(--cc-motion-micro) var(--cc-motion-easing);
}
.cc-voice [data-voice-reply-sound][aria-pressed="true"] .cc-voice-action-icon {
  color: var(--cc-accent); border-color: currentColor; background: color-mix(in oklab, var(--cc-accent) 10%, transparent);
}
@media (max-width: 540px) {
  .cc-voice-scrim .cc-voice .cc-voice-controls:has([data-voice-reply-sound]) {
    padding-inline: var(--cc-space-xs); gap: var(--cc-space-xs);
  }
  .cc-voice-controls:has([data-voice-reply-sound]) .cc-voice-action {
    flex: 1 1 0; padding-inline: 0; min-width: 0; overflow-wrap: anywhere;
  }
  .cc-voice-controls:has([data-voice-reply-sound]) .cc-voice-action-icon { width: 44px; height: 44px; }
}
.cc-voice-action:hover:not(:disabled) .cc-voice-action-icon { border-color: var(--cc-accent); }
.cc-voice-action:disabled { cursor: default; opacity: 0.5; }
.cc-voice-action:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; border-radius: var(--cc-radius-badge); }
.cc-voice-action-end .cc-voice-action-icon {
  border-color: color-mix(in oklab, var(--cc-danger) 45%, transparent);
  color: var(--cc-danger); background: color-mix(in oklab, var(--cc-danger) 12%, transparent);
}

/*
 * The modal. The specification's numbers: 700px wide, radius 20. Focus is trapped inside while it
 * is up, and the page behind cannot scroll — a user scrolling a surface they cannot see loses
 * their place.
 */
.cc-modal-scrim { position: fixed; inset: 0; background: color-mix(in oklab, var(--cc-code) 78%, transparent); z-index: 70; }
.cc-modal {
  /* In the middle of what the screen leaves free, not of the screen: beside a notch those are two places. */
  position: fixed; top: calc(50% + (var(--cc-safe-top) - var(--cc-safe-bottom)) / 2); z-index: 71;
  left: calc(50% + (var(--cc-safe-left) - var(--cc-safe-right)) / 2); transform: translate(-50%, -50%);
  width: min(var(--cc-modal-width), calc(100vw - 32px - var(--cc-safe-left) - var(--cc-safe-right)));
  max-height: calc(100vh - 64px - var(--cc-safe-top) - var(--cc-safe-bottom));
  max-height: calc(100dvh - 64px - var(--cc-safe-top) - var(--cc-safe-bottom));
  display: flex; flex-direction: column;
  /* Glass is translucent and blurred here and nowhere else: one fixed surface over its scrim, so the blur is paid once. */
  background: var(--cc-modal-fill, var(--cc-elevated));
  background-image: var(--cc-surface-image, none);
  background-size: var(--cc-surface-size, auto);
  -webkit-backdrop-filter: var(--cc-modal-filter, none);
  backdrop-filter: var(--cc-modal-filter, none);
  border: var(--cc-modal-line, var(--cc-line, 1px solid)) var(--cc-modal-edge, var(--cc-border));
  border-radius: var(--cc-radius-modal);
  box-shadow: var(--cc-modal-shadow, var(--cc-shadow-modal, 0 24px 64px color-mix(in oklab, var(--cc-code) 70%, transparent)));
  animation: cc-modal-in var(--cc-motion-panel) var(--cc-motion-easing);
}
@keyframes cc-modal-in { from { opacity: 0; transform: translate(-50%, -48%); } to { opacity: 1; } }
.cc-modal:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
.cc-modal-head { display: flex; align-items: center; justify-content: space-between; gap: var(--cc-space-md); padding: var(--cc-space-lg); border-bottom: var(--cc-line, 1px solid) var(--cc-border); }
.cc-modal-head h2 { margin: 0; font-family: var(--cc-font-display, "Plus Jakarta Sans Variable", ui-sans-serif, -apple-system, "Segoe UI", Inter, system-ui, sans-serif); font-size: var(--cc-text-heading-md); line-height: var(--cc-leading-heading-md); }
.cc-modal-body { padding: var(--cc-space-lg); overflow-y: auto; display: flex; flex-direction: column; gap: var(--cc-space-md); }
.cc-modal-actions { display: flex; justify-content: flex-end; gap: var(--cc-space-sm); padding: var(--cc-space-md) var(--cc-space-lg); border-top: var(--cc-line, 1px solid) var(--cc-border); }

/*
 * Settings tabs. A tab that is selected says so with an underline and with aria-selected, so
 * the state does not depend on colour alone.
 */
/*
 * One line, always. A tab name that wraps reads as two tabs, and at phone width the strip used to squeeze each
 * name into a column one word wide. When the names do not fit, the strip scrolls sideways, an arrow stands at each
 * end that has more, and the panel scrolls the selected tab into view, so the selection is never off-screen.
 */
.cc-tabs {
  /* flex: none because a scroll container in the dialog's column may otherwise shrink to nothing when the panel
     below it is long: its automatic minimum height is zero once overflow is not visible. */
  display: flex; flex: none; flex-wrap: nowrap; gap: var(--cc-space-md);
  border-bottom: var(--cc-line, 1px solid) var(--cc-border); margin: 0 calc(var(--cc-space-lg) * -1);
  overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: none;
  /* As wide as the arrow, so a tab scrolled into view stops clear of it. */
  scroll-padding-inline: 44px;
}
.cc-tabs::-webkit-scrollbar { display: none; }
/*
 * The arrow lies over the row. All the room it takes there is the row's own margin before its first name and after its
 * last one, which is not padding because a browser holds what sticks inside a row's padding. The names run out under its ground, which is the row's own: a
 * mask on the row faded that ground as well, and what was scrolled beneath the row showed through at its ends.
 */
.cc-row-more {
  --cc-row-more-over: calc(var(--cc-space-lg) - 44px - var(--cc-space-md));
  position: sticky; z-index: 1; flex: none; width: 44px; display: flex; align-items: center;
  color: var(--cc-text); cursor: pointer; visibility: hidden;
}
.cc-row-more[data-more="true"] { visibility: visible; }
.cc-row-more[data-towards="start"] {
  left: 0; margin-inline-end: var(--cc-row-more-over); padding-inline-start: 2px;
  background: linear-gradient(to left, transparent, var(--cc-elevated) 50%);
}
.cc-row-more[data-towards="end"] {
  right: 0; margin-inline-start: var(--cc-row-more-over); padding-inline-end: 2px; justify-content: flex-end;
  background: linear-gradient(to right, transparent, var(--cc-elevated) 50%);
}
.cc-tab {
  appearance: none; background: none; border: none; cursor: pointer;
  flex: none; white-space: nowrap;
  font: inherit; font-size: var(--cc-text-body-sm); line-height: var(--cc-leading-body-sm); color: var(--cc-text-muted);
  padding: var(--cc-space-md) 0 var(--cc-space-sm); border-bottom: 2px solid transparent;
  transition: color var(--cc-motion-micro) var(--cc-motion-easing);
}
.cc-tab:hover { color: var(--cc-text); }
.cc-tab[data-selected="true"] { color: var(--cc-text); border-bottom-color: var(--cc-accent); }
.cc-tab:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: -2px; border-radius: var(--cc-radius-badge); }
.cc-tabpanel { display: flex; flex-direction: column; gap: var(--cc-space-md); }
.cc-modal-foot { display: flex; align-items: center; justify-content: space-between; gap: var(--cc-space-md); padding: var(--cc-space-md) var(--cc-space-lg); border-top: var(--cc-line, 1px solid) var(--cc-border); }
.cc-modal-done { cursor: pointer; font: inherit; padding: var(--cc-space-xs) var(--cc-space-md); }
/*
 * A tabbed dialog keeps one size. Sized to its content, it grew and shrank with every tab, and because it is centred
 * the tab strip itself jumped up and down under the pointer that had just pressed it. The strip stays at the top and
 * the footer at the bottom while a long tab scrolls between them, so switching tab never needs a scroll back up.
 */
.cc-modal:has(> .cc-modal-body > .cc-tabs) { height: calc(100vh - 64px - var(--cc-safe-top) - var(--cc-safe-bottom)); max-height: 900px; }
.cc-modal:has(> .cc-modal-body > .cc-tabs) > .cc-modal-body { flex: 1; min-height: 0; }
.cc-modal-body > .cc-tabs {
  position: sticky; top: calc(var(--cc-space-lg) * -1); z-index: 2; background: var(--cc-elevated);
}
.cc-modal-body > .cc-modal-foot {
  position: sticky; bottom: calc(var(--cc-space-lg) * -1); z-index: 2;
  margin: auto calc(var(--cc-space-lg) * -1) calc(var(--cc-space-lg) * -1); background: var(--cc-elevated);
}

/* Menu bar popover: the same connection wording the app window uses. */
.cc-menubar {
  display: flex; flex-direction: column; gap: var(--cc-space-sm);
  padding: var(--cc-space-md); min-width: 15rem;
  background: var(--cc-elevated); border: var(--cc-line, 1px solid) var(--cc-border);
  border-radius: var(--cc-radius-card);
}
.cc-menubar-head { display: flex; align-items: center; gap: var(--cc-space-sm); font-size: var(--cc-text-body-sm); color: var(--cc-text); }
.cc-notification-trigger { display: flex; align-items: center; gap: var(--cc-space-sm); flex-wrap: wrap; }

/*
 * The four starting chips.
 *
 * Each carries a label and a note about whether it needs a model. The note is visible rather than
 * a tooltip, because the question it answers — will this work on this node — is one the user has
 * before they click, not after.
 */
.cc-chip-row { display: flex; gap: var(--cc-space-sm); flex-wrap: wrap; justify-content: center; }
/* On a phone the start screen's suggestions share two rows evenly, rather than wrapping one, one, then two by the
   length of their labels. */
@media (max-width: 480px) {
  .cc-empty > .cc-chip-row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); width: 100%; }
  /* Half a phone is too narrow for the pill's wide ends: they wrapped each label and its note onto a second line. */
  .cc-empty > .cc-chip-row > .cc-chip { padding-inline: var(--cc-space-lg); }
}
.cc-chip {
  display: flex; flex-direction: column; align-items: flex-start; gap: 2px;
  cursor: pointer; font: inherit; text-align: left;
  /* Roomier on the sides than above and below: these are two lines of text in a pill, and the label
     and its note are read as one phrase, so the ends need the space the middle already has. */
  padding: var(--cc-space-sm) var(--cc-space-xl);
  background: var(--cc-card); color: var(--cc-text);
  border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-pill);
  transition: border-color var(--cc-motion-micro) var(--cc-motion-easing);
}
.cc-chip:hover { border-color: var(--cc-accent); }
.cc-chip:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
.cc-chip-label { font-size: var(--cc-text-body-sm); }
.cc-chip-detail { font-size: var(--cc-text-meta); color: var(--cc-text-tertiary); }

/*
 * A card's action row.
 *
 * A disabled action always sits next to the reason it is disabled. A disabled button on its own
 * reads as a bug; the reason turns it into a statement about what the node can do, which is the
 * distinction the whole settings surface is built around.
 */
.cc-card-actions { display: flex; align-items: center; gap: var(--cc-space-sm); flex-wrap: wrap; padding-top: var(--cc-space-xs); }
/* Under a terminal screen rather than under a card body's text, so the row keeps the card's own inset. */
.cc-card-actions.cc-terminal-actions { padding: var(--cc-space-sm) var(--cc-space-md); }
.cc-action {
  cursor: pointer; font: inherit; font-size: var(--cc-text-body-sm);
  padding: var(--cc-space-xs) var(--cc-space-md);
  background: var(--cc-button-bg, color-mix(in oklab, var(--cc-text) 5%, var(--cc-elevated))); color: var(--cc-text);
  border: var(--cc-line, 1px solid) var(--cc-border); border-color: var(--cc-button-edge, color-mix(in oklab, var(--cc-text) 16%, var(--cc-border)));
  border-radius: var(--cc-radius-button);
  box-shadow: var(--cc-button-shadow, none);
  min-height: 32px;
  transition-property: transform; transition-duration: var(--cc-motion-micro); transition-timing-function: var(--cc-motion-bounce);
}
/*
 * Inside the host's own cards and panels — an approval, a credential, a connection, the inbox's approvals and
 * reconcile answers — a button is Clark's own, whatever the theme's button recipe says. A recipe may draw a widget's
 * buttons quiet, solid or raised; it may not make the two answers to a consent look alike or the primary one as plain
 * as the other. The recipe variables are reset to Clark's values rather than the properties overridden, so every other
 * rule still draws the button exactly as Clark does, and its colours still follow the audited tokens.
 */
[data-owner="host"] .cc-action {
  --cc-button-bg: color-mix(in oklab, var(--cc-text) 5%, var(--cc-elevated));
  --cc-button-edge: color-mix(in oklab, var(--cc-text) 16%, var(--cc-border));
  --cc-button-shadow: none;
  --cc-button-press: scale(0.97);
  --cc-button-press-shadow: none;
}
.cc-action:hover:not(:disabled, [aria-disabled="true"]) { border-color: var(--cc-accent); }
.cc-action:active:not(:disabled, [aria-disabled="true"]) { transform: var(--cc-button-press, scale(0.97)); box-shadow: var(--cc-button-press-shadow, none); }
.cc-action:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
/* aria-disabled looks the same as disabled: it is used where the button must keep the focus that pressed it. */
/*
 * Host-owned, like the focus ring above: a recipe restyles a button's surface, never whether it can be pressed. A
 * disabled button drops its recipe's elevation too, so a raised shadow never suggests it can be pushed.
 */
.cc-action:disabled, .cc-action[aria-disabled="true"] { cursor: not-allowed; color: var(--cc-text-tertiary); box-shadow: none; }
/*
 * A thumb needs 44 px. Said here, in the layer that sets the 32 px a mouse is fine with, because a later layer wins
 * whatever its specificity: a 44 px rule for a button in an earlier layer (a card's, a form's) never applies.
 */
@media (pointer: coarse) { .cc-action { min-height: 44px; } }
/*
 * The one action a card is about. Filled, so "đang làm" looks different from the view controls beside it;
 * disabled, it drops back to the plain outline so a filled button never means "cannot".
 */
.cc-action[data-emphasis="primary"]:not(:disabled, [aria-disabled="true"]) { background: var(--cc-accent); border-color: var(--cc-accent); color: var(--cc-on-accent); font-weight: 600; }
.cc-action[data-emphasis="primary"]:hover:not(:disabled, [aria-disabled="true"]) { background: color-mix(in oklab, var(--cc-accent) 88%, var(--cc-text)); }
/*
 * An action that takes something away: a stored key, a kept copy, a project's memory. Said once, here, beside the rule
 * it has to beat: a card's own colour for it lost to the plain one above, whose layer comes later, and removing a key
 * looked like any other button. Disabled, it is as quiet as every disabled button.
 */
.cc-action[data-tone="danger"]:not(:disabled, [aria-disabled="true"]) { color: var(--cc-danger); border-color: color-mix(in oklab, var(--cc-danger) 55%, var(--cc-border)); }
.cc-action[data-tone="danger"]:hover:not(:disabled, [aria-disabled="true"]) { border-color: var(--cc-danger); }

/*
 * The choices a question offers.
 *
 * A list, one choice per row, read top to bottom like the options they are: the name first and in the reading tone,
 * what it means under it in the muted one. Centred buttons of uneven widths made each option a different shape and put
 * its explanation in the middle of the label it explains.
 */
.cc-question-options { flex-direction: column; align-items: stretch; gap: var(--cc-space-xs); }
/* The options of a question that no longer takes an answer: a record of what was offered, quiet and not pressable. */
ul.cc-question-options { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: row; flex-wrap: wrap; align-items: baseline; }
ul.cc-question-options > li {
  min-width: 0; padding: var(--cc-space-xxs) var(--cc-space-sm); border: 1px solid var(--cc-border); border-radius: var(--cc-radius-button);
  color: var(--cc-text-muted); font-size: var(--cc-text-label); overflow-wrap: anywhere;
}
.cc-action.cc-question-option {
  display: flex; flex-direction: column; align-items: flex-start; gap: 2px; text-align: left;
  padding: var(--cc-space-sm) var(--cc-space-md); border-radius: var(--cc-radius-button);
}
.cc-question-option-label { font-weight: 600; color: var(--cc-text); }
.cc-question-option-desc { font-size: var(--cc-text-label); color: var(--cc-text-muted); line-height: 1.45; }
.cc-question-option[data-selected="true"] { border-color: var(--cc-accent); background: color-mix(in oklab, var(--cc-accent) 10%, var(--cc-elevated)); }

/* Project roots the node has already approved. */
.cc-root-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--cc-space-xs); }
.cc-root-list li { display: flex; align-items: center; justify-content: space-between; gap: var(--cc-space-sm); padding: var(--cc-space-xs) 0; border-bottom: var(--cc-line, 1px solid) var(--cc-border); }
.cc-root-list li:last-child { border-bottom: none; }
.cc-root-list code { font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-meta); line-height: var(--cc-leading-meta); overflow-wrap: anywhere; }
}
`;
