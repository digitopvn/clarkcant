/**
 * Composer styles.
 *
 * Composer shell, attachment chips, drop target and inline attachment cards.
 *
 * Wrapped in its own CSS `@layer` so the concatenation order in styles.ts stays the visible,
 * intentional cascade order rather than an accident of import order.
 */
export const COMPOSER_CSS = `
@layer composer {
/* Composer */
.cc-composer-wrap {
  padding: var(--cc-space-md) var(--cc-space-lg) var(--cc-space-lg);
  /*
   * Floating, with no bar and no divider.
   *
   * The design puts the composer in the middle of the page as a pill, and a divider across the whole width
   * turns it into a toolbar instead. The trade is that the orb behind it is no longer hidden by an opaque
   * strip, which is why the stage masks its own lower half (see the orb stage rule below).
   */
  position: relative; z-index: 2;
}
/*
 * The start screen has no bar either: the composer floats under the chips as one composition. Not while the canvas stands
 * in the conversation's place: the canvas ends where the composer begins, so the first message would move what is on it.
 */
.cc-shell[data-view="hero"]:not(:where([data-canvas-open="instead"])) .cc-composer-wrap { padding-bottom: var(--cc-space-md); }

/*
 * The files waiting to be sent.
 *
 * Above the pill rather than inside it, because the pill is a fixed stadium whose height is the design's,
 * and chips that made it grow would move the send button away from where the eye left it. The row is inside
 * the drop target, though: a file dropped anywhere on the composer - including on a chip - is the same
 * gesture. It is outside the ring, though, which is drawn around the pill alone.
 *
 * Its own classes rather than .cc-chip: that one is the two-line suggestion button, and its layer comes later, so a
 * shared name turned every file and reference here into a tall pill with its remove button on a second line.
 */
.cc-tray {
  display: flex; flex-wrap: wrap; gap: var(--cc-space-xs);
  list-style: none; margin: 0 auto var(--cc-space-xs); padding: 0 var(--cc-space-md);
  max-width: var(--cc-composer-max-width);
}
.cc-tray-chip {
  display: inline-flex; align-items: center; gap: var(--cc-space-xs);
  padding: 2px var(--cc-space-xs) 2px var(--cc-space-sm); border-radius: var(--cc-radius-pill);
  background: var(--cc-elevated); border: var(--cc-line, 1px solid) var(--cc-border);
  font-size: var(--cc-text-label); color: var(--cc-text);
  max-width: 100%;
  animation: cc-reference-in var(--cc-motion-normal) var(--cc-motion-easing);
}
.cc-chip-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 220px; }
.cc-chip-size, .cc-chip-reason { color: var(--cc-text-muted); }
/* A refusal is stated in words next to the file it is about, and in the warning colour rather than red:
   the file was not sent, which is not the same as the app having failed. */
.cc-tray-chip[data-attachment-state="failed"] { border-color: var(--cc-warning); }
.cc-tray-chip[data-attachment-state="failed"] .cc-chip-reason { color: var(--cc-warning); }
/* Still on its way. The chip is visible and removable the whole time, so an upload that is slow or stuck is
   never a click that did nothing. */
.cc-tray-chip[data-attachment-state="checking"] { opacity: 0.7; }
.cc-chip-remove {
  background: none; border: none; color: var(--cc-text-muted); cursor: pointer;
  font: inherit; line-height: 1; padding: 0 2px;
}
.cc-chip-remove:hover { color: var(--cc-text); }
.cc-tray[data-attachment-chips] { align-items: center; }
.cc-attachment-list {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: var(--cc-space-xs);
  width: 100%; max-height: min(32vh, 18rem); overflow-y: auto; scrollbar-width: thin;
  list-style: none; padding: 0; margin: 0;
}
.cc-attachment-list:has(> :only-child) { display: flex; width: auto; min-width: 0; }
.cc-attachment-list > .cc-tray-chip {
  min-width: 0; flex-wrap: wrap; border-radius: var(--cc-radius-card); padding-block: var(--cc-space-xs);
}
.cc-chip-index { color: var(--cc-text-muted); font-variant-numeric: tabular-nums; }
.cc-chip-preview { width: 72px; height: 44px; object-fit: contain; border-radius: var(--cc-radius-badge); }
span.cc-chip-preview { display: inline-block; flex: none; }
.cc-chip-info { display: flex; flex-direction: column; min-width: 0; flex: 1 1 3rem; overflow-wrap: anywhere; }
.cc-chip-reason { flex-basis: 100%; overflow-wrap: anywhere; }
.cc-attachment-list button {
  display: grid; place-items: center; flex: none; width: 28px; height: 28px;
  border: none; border-radius: var(--cc-radius-pill); background: none;
  padding: 0; color: var(--cc-text-muted); cursor: pointer;
}
.cc-attachment-list button[aria-disabled="true"] { opacity: 0.4; cursor: default; }
.cc-attachment-list button:is(:hover, :active):not([aria-disabled="true"]) {
  color: var(--cc-text); background: color-mix(in oklab, var(--cc-text) 9%, transparent);
}
@media (pointer: coarse) {
  .cc-attachment-list button { width: 44px; height: 44px; }
  /* Four buttons a finger wide leave no room for words beside a picture, so they get a line of their own. */
  .cc-attachment-list:not(:has(> :only-child)) .cc-chip-preview + .cc-chip-info { flex-basis: calc(100% - 100px); }
  .cc-chip-info + button { margin-left: auto; }
}
@media (max-width: 560px) {
  .cc-chip-move .cc-icon { transform: rotate(90deg); }
}
@media (max-width: 360px) {
  .cc-chip-preview { width: 44px; }
  .cc-chip-info { flex-basis: 2rem; }
}
.cc-photo {
  display: grid; grid-template-columns: minmax(0, 1fr) minmax(248px, 34%); gap: var(--cc-space-lg);
  color: var(--cc-text); font-size: var(--cc-text-label);
}
.cc-photo-stage, .cc-photo-tools { display: flex; flex-direction: column; gap: var(--cc-space-sm); min-width: 0; }
.cc-photo-tools { margin: 0; padding: 0; border: 0; }
.cc-photo-meta, .cc-photo-actions { display: flex; align-items: center; gap: var(--cc-space-sm); }
.cc-photo-meta { justify-content: space-between; font-variant-numeric: tabular-nums; }
.cc-photo-meta bdi { min-width: 0; text-overflow: ellipsis; overflow: hidden; white-space: nowrap; font-weight: 600; }
.cc-photo-meta span { flex: none; }
.cc-photo-well {
  display: grid; place-items: center; min-height: 9rem; flex: 1; border-radius: var(--cc-radius-card); overflow: hidden;
  background: color-mix(in oklab, var(--cc-text) 6%, transparent);
}
.cc-photo-image { position: relative; max-width: 100%; overflow: hidden; }
.cc-photo-image canvas { display: block; max-width: 100%; max-height: 47vh; touch-action: none; cursor: crosshair; }
.cc-photo-selection {
  position: absolute; pointer-events: none; outline: 1px solid white;
  box-shadow: inset 0 0 0 1px #0009, 0 0 0 100vmax #0005;
}
.cc-photo-tools input[type="range"] { display: block; width: 100%; margin: 0; min-height: 32px; accent-color: var(--cc-accent); }
.cc-photo-area { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--cc-space-sm); }
.cc-photo-area input {
  display: block; width: 100%; min-height: 34px; font: inherit; font-variant-numeric: tabular-nums; color: var(--cc-text);
  padding-inline: var(--cc-space-sm); border-radius: var(--cc-radius-badge); background: var(--cc-elevated);
  border: 1px solid var(--cc-border);
}
.cc-photo-actions button { flex: 1; }
.cc-photo p { color: var(--cc-text-muted); margin: 0; overflow-wrap: anywhere; }
.cc-photo-note { grid-column: 1 / -1; }
/* What an image service would be given, set apart from what this device does by itself. */
.cc-photo-service {
  display: flex; flex-direction: column; gap: var(--cc-space-sm); padding: var(--cc-space-sm) var(--cc-space-md);
  border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-card);
}
.cc-photo-facts { display: grid; gap: var(--cc-space-xs); margin: 0; padding-inline-start: 1.1em; overflow-wrap: anywhere; }
.cc-photo-actions { flex-wrap: wrap; }
/* Photo edits the node still holds: rows like the attached files, because each one is about a file. */
.cc-photo-edits { display: grid; gap: var(--cc-space-xs); width: 100%; margin: 0; padding: 0; list-style: none; }
.cc-photo-edits > li { flex-wrap: wrap; }
.cc-photo-edits .cc-action { min-height: 28px; }
@media (pointer: coarse) {
  .cc-photo-edits .cc-action { min-height: 44px; }
}
@media (max-width: 670px) {
  .cc-photo { grid-template-columns: minmax(0, 1fr); gap: var(--cc-space-md); }
  .cc-photo-image canvas { max-height: 30vh; }
  .cc-photo-tools input, .cc-photo .cc-action { min-height: 44px; }
}
/* Many refused files: one sentence, and a reason opens to the names, which scroll in their own place. */
.cc-refused {
  box-sizing: border-box; width: 100%; padding: var(--cc-space-xs) var(--cc-space-sm);
  border: var(--cc-line, 1px solid) var(--cc-warning); border-radius: var(--cc-radius-card);
  background: var(--cc-elevated); color: var(--cc-text); font-size: var(--cc-text-label); text-align: start;
}
.cc-refused-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--cc-space-xs); }
.cc-refused p { margin: 0; color: var(--cc-warning); }
/* The focus ring is drawn around a reason, so there is room for it below the button and above the names. */
.cc-refused details { margin-block-start: var(--cc-space-xs); }
.cc-refused summary { cursor: pointer; padding-block: 2px; overflow-wrap: anywhere; }
.cc-refused ul { max-height: 8rem; overflow-y: auto; margin: var(--cc-space-xs) 0 0; padding-inline-start: 1.5rem; color: var(--cc-text-muted); overflow-wrap: anywhere; }
@media (pointer: coarse) {
  .cc-refused summary { min-height: 44px; align-content: center; }
}
.cc-reference-row { display: flex; align-items: center; flex-wrap: wrap; gap: var(--cc-space-xs); min-width: 0; }
.cc-tray-chip[data-reference-chip] { border-color: color-mix(in oklab, var(--cc-accent) 45%, var(--cc-border)); }
/* Why the files are still here after a command answered: quiet, under the files it is about. */
.cc-tray-note {
  margin: 0 auto var(--cc-space-xs); padding: 0 var(--cc-space-md); max-width: var(--cc-composer-max-width);
  font-size: var(--cc-text-label); color: var(--cc-text-muted);
}

/*
 * The / and @ picker.
 *
 * Right above the pill, the width of it, so the rows sit where the eye already is while typing; the textarea keeps
 * focus the whole time and drives the list through aria-activedescendant.
 */
.cc-reference-picker {
  position: absolute; left: 0; right: 0; bottom: calc(100% + var(--cc-space-xs));
  z-index: 6;
  background: var(--cc-elevated); border: var(--cc-line, 1px solid) var(--cc-border);
  border-radius: var(--cc-radius-card);
  box-shadow: var(--cc-shadow-raised, 0 12px 32px color-mix(in oklab, var(--cc-code) 42%, transparent));
  padding: var(--cc-space-xs);
  /* The popover motion: opacity and a short rise from the field that opened it, no bounce. The reduced token set
     makes the duration zero, so a reduced-motion reader gets the list in place. */
  transform-origin: bottom left;
  animation: cc-reference-in var(--cc-motion-normal) var(--cc-motion-easing);
}
@keyframes cc-reference-in { from { opacity: 0; transform: translateY(4px); } }
.cc-reference-list { list-style: none; margin: 0; padding: 0; max-height: 280px; overflow-y: auto; }
.cc-reference-option {
  display: flex; align-items: baseline; gap: var(--cc-space-sm);
  padding: 6px var(--cc-space-sm); border-radius: var(--cc-radius-button);
  cursor: pointer; min-height: 32px;
}
.cc-reference-option[data-active="true"] { background: var(--cc-card); outline: 1px solid var(--cc-focus); outline-offset: -1px; }
.cc-reference-option[aria-disabled="true"] { cursor: default; opacity: 0.6; }
.cc-reference-kind {
  flex: none; min-width: 72px;
  color: var(--cc-text-muted); font-size: var(--cc-text-label);
}
.cc-reference-label { flex: none; max-width: 50%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cc-reference-note {
  flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: var(--cc-text-muted); font-size: var(--cc-text-label);
}
.cc-reference-note[data-reference-disabled="true"] { color: var(--cc-warning); }
.cc-reference-open {
  flex: none; margin-left: auto; align-self: center;
  width: 24px; height: 24px; border-radius: var(--cc-radius-pill);
  border: var(--cc-line, 1px solid) var(--cc-border); background: var(--cc-card); color: var(--cc-text);
  font: inherit; line-height: 1; cursor: pointer;
}
.cc-reference-open:hover { border-color: var(--cc-accent); }
.cc-reference-hint, .cc-reference-status {
  margin: var(--cc-space-xs) var(--cc-space-sm) 0;
  color: var(--cc-text-muted); font-size: var(--cc-text-label);
}
.cc-reference-status:first-child { margin-top: 0; }

/* A reference in the timeline: the token the person saw, and what the node found when it checked. */
.cc-reference-chip {
  display: inline-flex; align-items: baseline; gap: var(--cc-space-xs);
  margin: var(--cc-space-xs) var(--cc-space-xs) 0 0; padding: 2px var(--cc-space-sm);
  border-radius: var(--cc-radius-pill); border: 1px solid color-mix(in oklab, var(--cc-accent) 45%, var(--cc-border));
  background: var(--cc-elevated); font-size: var(--cc-text-label); max-width: 100%;
}
.cc-reference-chip-token { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cc-reference-chip-note { color: var(--cc-text-muted); }
/* The drop target. A dashed outline appears only while a file is over it, so the composer is not permanently
   claiming a state the person is not in. */
.cc-composer-wrap[data-composer-drop="true"]::after {
  content: ""; position: absolute; inset: var(--cc-space-xs) var(--cc-space-md);
  border: 1px dashed var(--cc-accent); border-radius: var(--cc-composer-radius, var(--cc-radius-pill));
  pointer-events: none; z-index: 3;
}

/* An attachment in the timeline: a picture at its own size, or a card that can be opened. */
.cc-attachment {
  display: flex; align-items: center; gap: var(--cc-space-sm);
  margin: var(--cc-space-xs) 0; padding: var(--cc-space-xs) var(--cc-space-sm);
  border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-card);
  background: var(--cc-elevated); max-width: 100%;
}
figure.cc-attachment { display: block; }
.cc-attachment img { display: block; max-width: 100%; max-height: 320px; border-radius: var(--cc-radius-button); }
figure.cc-attachment figcaption { margin-top: var(--cc-space-xs); color: var(--cc-text-muted); font-size: var(--cc-text-label); }
.cc-attachment-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cc-attachment-size, .cc-attachment-missing, .cc-attachment-status { color: var(--cc-text-muted); font-size: var(--cc-text-label); }
/* A failure sentence is longer than the card's row: the card wraps rather than pushing its button out of view. */
div.cc-attachment { flex-wrap: wrap; }
.cc-attachment-status { min-width: 0; overflow-wrap: anywhere; }
/* A read that failed is an error, in the error tone every other failure uses, not metadata beside the size. */
.cc-attachment-status[data-attachment-status="failed"] { color: var(--cc-danger); }
.cc-attachment-open { margin-left: auto; }
/*
 * The composer's frame, and the light that travels around it.
 *
 * The ring is a square of conic gradient, much larger than the composer and rotating inside a frame
 * that clips it to the composer's outline. Rotating a gradient rather than animating a gradient's
 * angle keeps this working on browsers that have no support for registered custom properties, where
 * an animated angle in a conic-gradient would simply never interpolate.
 */
.cc-composer-shell {
  position: relative;
  max-width: var(--cc-composer-max-width); margin: 0 auto;
  /* A stadium, as the design draws it: the radius is half the height for a single line, and the shape
     stays a pill as it grows because the radius is larger than half of the tallest it gets. A composer recipe may
     square it off; the glow and the drop target follow. */
  border-radius: var(--cc-composer-radius, var(--cc-radius-pill));
}
.cc-composer-glow {
  position: absolute; inset: -1.5px; border-radius: inherit; overflow: hidden;
  pointer-events: none; z-index: 0;
  box-shadow: 0 0 24px color-mix(in oklab, var(--cc-accent) 24%, transparent);
}
.cc-composer-glow::before {
  content: ""; position: absolute; left: 50%; top: 50%; width: 200%; aspect-ratio: 1 / 1;
  transform: translate(-50%, -50%);
  background: conic-gradient(
    from 0deg,
    transparent 0deg,
    transparent 214deg,
    color-mix(in oklab, var(--cc-accent) 50%, transparent) 266deg,
    var(--cc-accent) 300deg,
    color-mix(in oklab, var(--cc-accent) 40%, transparent) 332deg,
    transparent 360deg
  );
  animation: cc-glow-orbit var(--cc-motion-glow) linear infinite;
}
@keyframes cc-glow-orbit { to { transform: translate(-50%, -50%) rotate(1turn); } }
/*
 * Without a GPU, the light steps round about fifteen times a second instead of on every display frame.
 *
 * The rotation is already compositor-only; what costs is the frame itself. While any value keeps changing, the
 * compositor produces a frame for every display frame, and with software compositing each one costs the CPU whatever
 * it draws: about 0.6 of a core for this glow alone. A stepped timing function changes the value only 108 times a
 * turn (fifteen a second at the default 7.2 s), so the frames in between are never made. The Orb already detects a
 * software rasteriser, and a browser with no WebGL at all ("none", where the Orb shows its still gradient), and publishes
 * either on its canvas, so the glow reads that rather than detecting anything itself.
 * A GPU machine matches nothing here and keeps the smooth orbit, and reduced motion's "animation: none" still wins.
 */
:root:has(canvas[data-orb-renderer="software"], canvas[data-orb-renderer="none"]) .cc-composer-glow::before { animation-timing-function: steps(108); }

.cc-composer {
  /* As wide as the column above it: the elevation and the pill shape are what mark it as the control,
     so it does not need extra width to stand apart from the transcript. */
  position: relative; z-index: 1;
  min-height: var(--cc-composer-min-height);
  display: flex;
  /*
   * Centred, not bottom-aligned.
   *
   * Bottom-aligned was the shape the buttons took when the field grew: the icons sat on the last line
   * of the text with all the empty height above them, and the control read as though it had come
   * apart. Centring keeps the row as one object at every height.
   */
  align-items: center;
  gap: var(--cc-space-sm);
  /* Opaque under every effect: the Orb sits behind the composer, and typed text is never drawn over it. */
  background: var(--cc-surface-fill, var(--cc-card));
  background-image: var(--cc-surface-image, none);
  background-size: var(--cc-surface-size, auto);
  border: var(--cc-composer-line, var(--cc-line, 1px solid)) var(--cc-composer-edge, var(--cc-border));
  border-radius: var(--cc-composer-radius, var(--cc-radius-pill));
  /* A heavier padding than the composer's own inline spacing, because a pill that floats needs a
     silhouette rather than a box, and a soft shadow is what separates it from the transcript behind. */
  padding: var(--cc-space-sm) var(--cc-space-md);
  box-shadow: var(--cc-composer-shadow, var(--cc-shadow-raised, 0 12px 32px color-mix(in oklab, var(--cc-code) 42%, transparent)));
  transition: border-color var(--cc-motion-normal) var(--cc-motion-easing), box-shadow var(--cc-motion-normal) var(--cc-motion-easing);
}
/*
 * Focus belongs to the pill, not to the field inside it.
 *
 * A rectangle drawn around the textarea sat inside the stadium as a second, square outline. The pill's own edge takes
 * the accent instead, with a soft halo, so the whole control reads as focused and keyboard users still see where they are.
 */
.cc-composer:focus-within {
  border-color: color-mix(in oklab, var(--cc-focus) 70%, var(--cc-border));
  box-shadow:
    0 0 0 3px color-mix(in oklab, var(--cc-focus) 18%, transparent),
    var(--cc-composer-shadow, var(--cc-shadow-raised, 0 12px 32px color-mix(in oklab, var(--cc-code) 42%, transparent)));
}
.cc-composer textarea {
  flex: 1; background: none; border: none; color: var(--cc-text); font: inherit;
  /* The height is set from the content by the component, within the five-line ceiling it enforces;
     resizing by hand is off, because a drag handle in the corner of a control that already grows by
     itself is a second, disagreeing way to size it. */
  resize: none; padding: var(--cc-space-xs);
}
.cc-composer textarea:focus { outline: none; }
/*
 * Markdown, marked while it is typed (composer-markdown.ts).
 *
 * The mirror sits exactly under the textarea and draws the draft; the textarea keeps the caret, the selection and every
 * keystroke, with its own glyphs transparent. The two share every property that decides where a character lands —
 * font, line height, padding, wrapping, tab width — and the marks below change only colour, a tint behind code, a
 * stroke and a line through, never a width, so the caret never drifts from the letter it is beside.
 */
.cc-composer-field { position: relative; flex: 1; min-width: 0; display: flex; }
.cc-composer-field > textarea {
  position: relative; z-index: 1; width: 100%; box-sizing: border-box;
  color: transparent; caret-color: var(--cc-text); -webkit-text-fill-color: transparent;
  /* Past five lines the field scrolls; a hairline thumb, not a platform scrollbar with arrows inside the pill. */
  scrollbar-width: thin; scrollbar-color: color-mix(in oklab, var(--cc-text) 22%, transparent) transparent;
  /* On a phone on its side with the keyboard open there is no room for five: the line being written stays on the screen. */
  max-height: max(2.5em, calc(100dvh - 130px - var(--cc-safe-top) - var(--cc-safe-bottom)));
}
.cc-composer-field > textarea::placeholder { color: var(--cc-text-muted); -webkit-text-fill-color: var(--cc-text-muted); }
.cc-composer-field > textarea::selection { background: color-mix(in oklab, var(--cc-accent) 32%, transparent); }
.cc-composer-field > textarea, .cc-composer-mirror {
  font: inherit; line-height: var(--cc-leading-body-md, 1.5); letter-spacing: inherit; tab-size: 4;
  white-space: pre-wrap; overflow-wrap: break-word; word-break: normal;
}
.cc-composer-mirror {
  position: absolute; inset: 0 auto auto 0; box-sizing: border-box; overflow: hidden; pointer-events: none;
  padding: var(--cc-space-xs); color: var(--cc-text);
}
.cc-md-live-syntax { color: var(--cc-text-tertiary, var(--cc-text-muted)); }
.cc-md-live-strong:not(.cc-md-live-syntax), .cc-md-live-heading:not(.cc-md-live-syntax) { -webkit-text-stroke: 0.035em currentColor; }
.cc-md-live-heading:not(.cc-md-live-syntax) { color: var(--cc-text); }
.cc-md-live-emphasis:not(.cc-md-live-syntax) { color: color-mix(in oklab, var(--cc-accent) 45%, var(--cc-text)); }
.cc-md-live-strike:not(.cc-md-live-syntax) { text-decoration: line-through; text-decoration-color: var(--cc-text-muted); color: var(--cc-text-muted); }
.cc-md-live-code, .cc-md-live-fence {
  background: color-mix(in oklab, var(--cc-text) 8%, transparent); border-radius: 3px;
  box-decoration-break: clone; -webkit-box-decoration-break: clone;
}
.cc-md-live-code:not(.cc-md-live-syntax), .cc-md-live-fence:not(.cc-md-live-syntax) { color: color-mix(in oklab, var(--cc-accent) 30%, var(--cc-text)); }
.cc-md-live-link { color: var(--cc-accent); text-decoration: underline; text-decoration-color: color-mix(in oklab, var(--cc-accent) 45%, transparent); text-underline-offset: 2px; }
.cc-md-live-url { color: var(--cc-text-muted); }
.cc-md-live-list { color: var(--cc-accent); }
.cc-md-live-quote:not(.cc-md-live-syntax) { color: var(--cc-text-muted); }
.cc-md-live-quote.cc-md-live-syntax { color: var(--cc-accent); }
/* Where the system draws its own colours, the textarea draws its text itself and the mirror steps aside. */
@media (forced-colors: active) {
  .cc-composer-mirror { display: none; }
  .cc-composer-field > textarea { color: CanvasText; -webkit-text-fill-color: CanvasText; }
}
.cc-icon-btn {
  display: grid; place-items: center;
  width: 28px; height: 28px; border-radius: var(--cc-radius-pill);
  border: var(--cc-line, 1px solid) var(--cc-border); background: var(--cc-elevated);
  color: var(--cc-text); cursor: pointer; font: inherit;
}
.cc-icon-btn:disabled { opacity: 0.45; cursor: default; }
/* On a phone the words being written need its room. The file button beside it can take a photo too. */
@media (max-width: 599px) {
  .cc-composer:has(textarea:not(:placeholder-shown)) [data-attachment-camera] { display: none; }
}
/* Line icons are drawn at the theme's stroke; the attribute on each icon is the same value, for a page without this sheet. */
.cc-icon { stroke-width: var(--cc-icon-stroke, 1.8); }
.cc-hint {
  max-width: var(--cc-composer-max-width); margin: var(--cc-space-xs) auto 0;
  font-size: var(--cc-text-label); color: var(--cc-text-muted);
  display: flex; justify-content: space-between; gap: var(--cc-space-sm);
}

/*
 * The statusline reads as data rather than as prose, because it is data: a tabular figure, a separator, and
 * no sentence. Monospaced numbers keep the line from shifting as they change, and the gaps are wide enough
 * that two figures never read as one.
 */
.cc-hint[data-statusline="true"] {
  display: flex; flex-wrap: wrap; gap: var(--cc-space-sm);
  /* One run of figures under the middle of the pill, rather than four words pushed to its corners: spread out,
     they read as four separate labels and the eye has to cross the whole composer to collect them. */
  justify-content: center; margin-top: var(--cc-space-sm);
  font-size: var(--cc-text-meta); color: var(--cc-text-tertiary);
  font-variant-numeric: tabular-nums; letter-spacing: 0.01em;
}
.cc-statusline-part { white-space: nowrap; }
/* A failed send is said under the pill, from its inset like the model line, in the warning tone: it is the one line
   here that asks for something. */
.cc-hint[data-statusline="false"] { box-sizing: border-box; padding-inline: var(--cc-space-md); color: var(--cc-warning); }
.cc-statusline-part + .cc-statusline-part::before { content: "·"; margin-inline-end: var(--cc-space-sm); opacity: 0.7; }
/* The model line is two facts - which model, and how to change it - so they get the statusline's gap rather than
   running together as one word. */
.cc-model-switch { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--cc-space-sm); }
/* Under the pill it belongs to, from the pill's own inset, rather than in the corner of the window or touching its edge. */
.cc-model-switch { box-sizing: border-box; max-width: var(--cc-composer-max-width); margin: var(--cc-space-xs) auto 0; padding-inline: var(--cc-space-md); }
.cc-model-switch [data-model-note] { color: var(--cc-text-tertiary); }
/* A key chord is advice for a keyboard. On a touch screen with nothing to press it is a hint that cannot be followed. */
@media (hover: none) and (pointer: coarse) { .cc-model-switch [data-model-note="shortcut"] { display: none; } }

/*
 * What a command could not do. A short-lived line near the top of the conversation, above an open panel, rather
 * than loose text at the page's edge: it has to be readable when Settings is open and when nothing is.
 */
.cc-intent-notice {
  position: fixed; top: calc(var(--cc-desktop-chrome-height, 0px) + var(--cc-safe-top) + 56px); left: 50%; transform: translateX(-50%);
  z-index: 75; margin: 0; max-width: min(560px, calc(100vw - 32px - 2 * max(var(--cc-safe-left), var(--cc-safe-right))));
  padding: var(--cc-space-xs) var(--cc-space-md);
  background: var(--cc-elevated); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-card);
  box-shadow: var(--cc-shadow-soft, 0 12px 32px rgb(0 0 0 / 35%));
  color: var(--cc-text); font-size: var(--cc-text-label); line-height: 1.45; overflow-wrap: anywhere;
}
.cc-delete-question { width: min(560px, calc(100vw - 32px)); padding: var(--cc-space-md); }
.cc-delete-question p { margin: 0 0 var(--cc-space-sm); }
.cc-delete-question button {
  min-height: 44px; padding: var(--cc-space-xs) var(--cc-space-sm);
  border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-button);
  background: var(--cc-elevated); color: var(--cc-text); font: inherit; cursor: pointer;
}
.cc-delete-question button:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
.cc-delete-question button:disabled { opacity: .6; cursor: wait; }

/*
 * Task cards.
 *
 * The step marker is a glyph and a status attribute, not a coloured dot: the state has to
 * survive a monochrome screen and a black-and-white screenshot, which a colour alone does not.
 */
.cc-steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--cc-space-xs); }
.cc-steps li { display: flex; align-items: baseline; gap: var(--cc-space-sm); font-size: var(--cc-text-body-md); line-height: var(--cc-leading-body-md); }
.cc-step-mark { flex: none; width: 1em; text-align: center; color: var(--cc-text-tertiary); }
.cc-steps li[data-step-status="active"] .cc-step-mark { color: var(--cc-accent); }
.cc-steps li[data-step-status="done"] .cc-step-mark { color: var(--cc-success); }
.cc-steps li[data-step-status="failed"] .cc-step-mark { color: var(--cc-danger); }
.cc-steps li[data-step-status="active"] .cc-step-label { color: var(--cc-text); font-weight: 600; }
.cc-steps li[data-step-status="done"] .cc-step-label,
.cc-steps li[data-step-status="skipped"] .cc-step-label,
.cc-steps li[data-step-status="pending"] .cc-step-label { color: var(--cc-text-muted); }
.cc-steps li[data-step-status="skipped"] .cc-step-label { text-decoration: line-through; }
.cc-step-label { flex: 1; }

/*
 * The one-line record of which model answered.
 *
 * Small, muted, and closed: it is a footnote to a reply, and a footnote that competes with the text it
 * annotates has been mis-sized. A disclosure element rather than a button with state, so it is keyboard
 * operable and findable as a disclosure without any JavaScript behind it.
 */
.cc-model-note { font-size: var(--cc-text-label); color: var(--cc-text-muted); }
.cc-model-note-summary { cursor: pointer; display: flex; align-items: baseline; flex-wrap: wrap; gap: var(--cc-space-sm); list-style: none; }
.cc-model-note-summary::-webkit-details-marker { display: none; }
.cc-model-note-summary::before { content: "▸"; color: var(--cc-text-tertiary); font-size: var(--cc-text-meta); }
.cc-model-note[open] > .cc-model-note-summary::before { content: "▾"; }
.cc-model-note-summary:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; border-radius: var(--cc-radius-badge); }
.cc-model-note-meta { color: var(--cc-text-tertiary); font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-meta); }
.cc-model-note-body { padding: var(--cc-space-xs) 0 0 var(--cc-space-md); display: flex; flex-direction: column; gap: var(--cc-space-xs); }
.cc-model-note[data-fallback="true"] > .cc-model-note-summary > span:first-of-type { color: var(--cc-warning); }

.cc-changes { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--cc-space-xxs); font-size: var(--cc-text-label); }
.cc-changes li { display: flex; gap: var(--cc-space-sm); align-items: baseline; }
.cc-change-kind { flex: none; width: 5.5rem; color: var(--cc-text-tertiary); text-transform: uppercase; letter-spacing: 0.04em; font-size: var(--cc-text-meta); }
.cc-changes code { font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-mono-sm); line-height: var(--cc-leading-mono-sm); color: var(--cc-text-muted); overflow-wrap: anywhere; }
.cc-changes li[data-change-kind="deleted"] code { color: var(--cc-danger); }
.cc-changes li[data-change-kind="created"] code { color: var(--cc-success); }

.cc-task-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--cc-space-xs); }
.cc-task-list li { display: flex; align-items: baseline; gap: var(--cc-space-sm); font-size: var(--cc-text-body-sm); line-height: var(--cc-leading-body-sm); flex-wrap: wrap; }
.cc-task-list li > span:nth-child(2) { flex: 1; min-width: 12rem; }

/*
 * Diffs.
 *
 * Rendered line by line rather than as one pre-coloured block, so the colours come from the theme
 * and the text stays selectable. The gutter glyph repeats what the colour says, so a line's kind
 * survives without colour.
 */
.cc-diff-file { display: flex; flex-direction: column; gap: var(--cc-space-xxs); margin-bottom: var(--cc-space-sm); }
.cc-diff-file-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--cc-space-sm); }
.cc-diff-file-head code { font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-mono-sm); line-height: var(--cc-leading-mono-sm); color: var(--cc-text); overflow-wrap: anywhere; }
.cc-diff-hunk { background: var(--cc-code); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-badge); overflow-x: auto; }
.cc-diff-header { padding: 0 var(--cc-space-sm); color: var(--cc-text-tertiary); font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-meta); line-height: var(--cc-leading-meta); background: var(--cc-elevated); }
.cc-diff-line { display: flex; gap: var(--cc-space-sm); padding: 0 var(--cc-space-sm); white-space: pre; }
.cc-diff-line code { font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-mono-sm); line-height: var(--cc-leading-mono-sm); color: var(--cc-text-muted); }
.cc-diff-gutter { flex: none; width: 1ch; color: var(--cc-text-tertiary); font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-mono-sm); }
.cc-diff-line[data-line-kind="add"] { background: color-mix(in oklab, var(--cc-success) 14%, transparent); }
.cc-diff-line[data-line-kind="add"] .cc-diff-gutter { color: var(--cc-success); }
.cc-diff-line[data-line-kind="remove"] { background: color-mix(in oklab, var(--cc-danger) 14%, transparent); }
.cc-diff-line[data-line-kind="remove"] .cc-diff-gutter { color: var(--cc-danger); }

/*
 * The orb, behind the composer.
 *
 * One element for both screens. It is drawn at the docked size and scaled down to the hero's size, so
 * its drawing buffer never changes: a canvas that resized mid-animation would reallocate GPU memory
 * on every frame, and the shader would restart its own motion from wherever the resize caught it.
 * The position is set by the component, because where it belongs is a measurement — the middle of the
 * start screen, or a third of the way above the composer's frame — and neither is expressible in CSS.
 */
@keyframes cc-orb-in { from { opacity: 0; } to { opacity: 1; } }
.cc-orb-stage {
  position: absolute; inset: 0; pointer-events: none; z-index: 1;
  /*
   * Fading towards the bottom, because the composer no longer clips it.
   *
   * When the composer sat on an opaque bar, the bar was the edge the orb disappeared behind. With the
   * composer floating, the orb would otherwise show its whole lower half around and below the pill. A
   * mask says the same thing the bar said — this is where the orb goes away — without a hard line
   * across the page, and it keeps the light only where it reads as light.
   */
  mask-image: linear-gradient(to bottom, #000 0%, #000 58%, transparent 94%);
  -webkit-mask-image: linear-gradient(to bottom, #000 0%, #000 58%, transparent 94%);
  /*
   * The orb is wider than a phone. Cut here, at the stage's own box, rather than left for the shell to cut: the shell
   * is a scroll container, and an orb overflowing it gave focus something to scroll sideways, which slid the whole
   * conversation off the left edge of the screen. Clip, not hidden, so the stage itself cannot be scrolled either.
   */
  overflow: clip;
}
.cc-stage-orb {
  position: absolute;
  width: var(--cc-orb-dock, 240px); height: var(--cc-orb-dock, 240px);
  animation: cc-orb-in var(--cc-motion-enter) var(--cc-motion-easing) both;
  transition:
    left var(--cc-motion-orb) var(--cc-motion-easing),
    top var(--cc-motion-orb) var(--cc-motion-easing),
    transform var(--cc-motion-orb) var(--cc-motion-easing);
}
/*
 * In the dock the orb is dimmed and slightly out of focus. It is behind the input rather than beside
 * it, and an orb at full strength under the text being typed competes with the text.
 */
/*
 * The canvas is drawn at ORB_DRAW_SIZE, which is larger than the box the dock arithmetic uses, so it has
 * to be centred on that box explicitly. Left to itself it overflows to the right and downwards, which
 * puts the ball 24 pixels right of and below the point the component measured - the lean a person sees.
 * A grid track is not the way: the track grows to the canvas, so centring an item inside it moves nothing.
 */
.cc-stage-orb > .cc-empty-orb {
  position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
  transition: opacity var(--cc-motion-orb) var(--cc-motion-easing), filter var(--cc-motion-orb) var(--cc-motion-easing);
}
.cc-stage-orb[data-docked="true"] > .cc-empty-orb { opacity: 0.5; filter: blur(1px) brightness(0.85); }
/*
 * Without WebGL the canvas shows a still picture as its background, which is opaque and would fill the whole drawing
 * buffer: a dark square far larger than the ball. Cut it to the ball (ORB_RADIUS of the canvas, 54% across), and put
 * the stage behind the page, since unlike the glass a painted disc would dim the transcript it lies over.
 * \`!important\` because the component sets the background inline, which resets size and position.
 */
.cc-empty-orb[data-orb="fallback"],
.cc-onstage-orb canvas[data-orb="fallback"] {
  clip-path: circle(27%);
  background-size: 54% 54% !important; background-position: center !important; background-repeat: no-repeat !important;
}
.cc-orb-stage:has(canvas[data-orb="fallback"]) { z-index: -1; }
/*
 * The docked orb reports what the agent is doing.
 *
 * One ring, coloured by the single state the shell publishes, rather than each panel growing its own
 * indicator: the orb is already where the eye goes, and a second spinner somewhere else would be a second
 * thing to keep in sync. The idle state draws nothing, because a ring that is always there stops meaning anything.
 */
.cc-stage-orb::after {
  content: ""; position: absolute; inset: 12%; border-radius: var(--cc-radius-pill);
  pointer-events: none; opacity: 0;
  transition: opacity var(--cc-motion-normal) var(--cc-motion-easing);
}
.cc-shell[data-agent-state="thinking"] .cc-stage-orb::after,
.cc-shell[data-agent-state="tooling"] .cc-stage-orb::after,
.cc-shell[data-agent-state="listening"] .cc-stage-orb::after,
.cc-shell[data-agent-state="responding"] .cc-stage-orb::after {
  opacity: 1;
  box-shadow: 0 0 26px color-mix(in oklab, var(--cc-accent) 30%, transparent);
}
/*
 * A tool call and a reply are different amounts of activity, so they are different strengths of the same
 * signal rather than different signals. The listening state is the brightest, because that is where the
 * user is being recorded and should be able to see it without reading anything.
 */
.cc-shell[data-agent-state="listening"] .cc-stage-orb::after {
  box-shadow: 0 0 34px color-mix(in oklab, var(--cc-success) 46%, transparent);
}
.cc-shell[data-agent-state="responding"] .cc-stage-orb::after {
  box-shadow: 0 0 30px color-mix(in oklab, var(--cc-accent) 40%, transparent);
}
.cc-shell[data-agent-state="error"] .cc-stage-orb::after {
  opacity: 1;
  box-shadow: 0 0 30px color-mix(in oklab, var(--cc-danger, var(--cc-accent)) 42%, transparent);
}

/*
 * Keyboard interaction gets a visible focus ring on the orb's own button.
 *
 * The global :focus-visible rule already covers this, so the modality attribute is not what draws the
 * ring — it only removes the pointer's own affordance, so a mouse hovering the wordmark does not look
 * like a keyboard focus. That is the honest use of the attribute: it says which input is in play, and the
 * focus ring stays a function of focus rather than of the last thing that moved.
 */
.cc-shell[data-input-modality="keyboard"] .cc-brand:hover { opacity: 1; }
.cc-shell[data-input-modality="touch"] .cc-brand:hover { opacity: 1; }

/*
 * Tool activity and reasoning.
 *
 * The same disclosure frame for both, because they are the same kind of thing to a reader: work the
 * agent did that is not the reply. The glyph carries the state, and it is a glyph rather than a colour so
 * the state survives a monochrome screen: a ring while it runs, a tick when it finished, a cross when it
 * did not.
 */
/*
 * A run of steps reads as one list, not a stack of cards.
 *
 * Each step is a quiet line: no frame, the label in the muted tone, the place it ran in small monospace at the end.
 * A frame appears only where there is something inside it — on hover, as the press target, and while it is open —
 * so ten finished steps are ten lines of receipt rather than ten boxes competing with the reply. Consecutive steps
 * sit closer than the reply's own blocks, which is what makes them read as one group.
 */
.cc-tool {
  border: var(--cc-line, 1px solid) transparent; background: transparent;
  border-radius: var(--cc-radius-button); overflow: hidden;
  /* The frame bleeds past the column so the mark and label line up with the reply's text, not inside it. */
  margin-inline: calc(-1 * var(--cc-space-sm));
  transition: background-color var(--cc-motion-normal) var(--cc-motion-easing), border-color var(--cc-motion-normal) var(--cc-motion-easing);
}
.cc-tool:hover { background: color-mix(in oklab, var(--cc-card) 70%, transparent); }
.cc-tool[open] { background: var(--cc-card); border-color: var(--cc-border); border-radius: var(--cc-radius-card); }
.cc-tool + .cc-tool, .cc-tool + .cc-evidence, .cc-evidence + .cc-tool { margin-top: calc(var(--cc-space-xxs) - var(--cc-space-sm)); }
.cc-tool-head {
  display: flex; align-items: baseline; gap: var(--cc-space-sm);
  padding: var(--cc-space-xs) var(--cc-space-sm);
  cursor: pointer; list-style: none; font-size: var(--cc-text-body-sm); line-height: var(--cc-leading-body-sm, 1.45);
  color: var(--cc-text-muted);
}
.cc-tool-head::-webkit-details-marker { display: none; }
.cc-tool-head:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: -2px; }
.cc-tool:hover .cc-tool-label, .cc-tool[open] .cc-tool-label { color: var(--cc-text); }
.cc-tool-mark { flex: none; width: 1em; text-align: center; color: var(--cc-text-tertiary); }
.cc-tool-mark[data-status="running"] { color: var(--cc-accent); animation: cc-tool-spin var(--cc-motion-orb) linear infinite; }
.cc-tool-mark[data-status="done"] { color: var(--cc-success); }
.cc-tool-mark[data-status="failed"] { color: var(--cc-danger); }
@keyframes cc-tool-spin { to { transform: rotate(1turn); } }
.cc-tool-label { flex: 1; min-width: 0; color: var(--cc-text-muted); transition: color var(--cc-motion-normal) var(--cc-motion-easing); }
/* One line at most: the full place is in the open step and in the title, and a path that wraps pushes the label into a column. */
.cc-tool-path {
  flex: 0 1 auto; max-width: 38%; min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-meta);
  color: var(--cc-text-tertiary);
}
.cc-tool-body { padding: 0 var(--cc-space-md) var(--cc-space-md); display: flex; flex-direction: column; gap: var(--cc-space-sm); }
.cc-tool[open] > .cc-tool-body { border-top: var(--cc-line, 1px solid) var(--cc-border); padding-top: var(--cc-space-sm); }
.cc-tool[open] > .cc-tool-head { padding: var(--cc-space-sm) var(--cc-space-md); }

/* The check under a step, lined up with the step's label rather than with its mark. */
.cc-tool + .cc-evidence {
  padding-left: calc(var(--cc-space-sm) + 1em + var(--cc-space-sm));
  font-size: var(--cc-text-meta); color: var(--cc-text-tertiary);
}
.cc-evidence-verdict { flex: none; white-space: nowrap; }
.cc-evidence-summary { min-width: 0; overflow-wrap: anywhere; }
.cc-reasoning-body { color: var(--cc-text-muted); }
/*
 * The reasoning block, while the model is still writing it.
 *
 * The words are the whole indicator and they carry no animation of their own: the mark already spins while a
 * block is running, and that animation is switched off in the reduced-motion block. A second endless animation
 * making the same statement would be one more thing that has to be remembered there, and one more chance for
 * the two to disagree about whether the block is finished.
 */
.cc-reasoning-writing {
  flex: none; font-size: var(--cc-text-meta); color: var(--cc-text-muted);
}
/*
 * A run of steps folded into one receipt line. Open, the steps hang off a rule under the line's mark, so they read as
 * what that line was made of rather than as more of the reply.
 */
.cc-work-steps { margin-inline: calc(-1 * var(--cc-space-sm)); }
.cc-work-steps > .cc-tool-head {
  border-radius: var(--cc-radius-button);
  transition: background-color var(--cc-motion-normal) var(--cc-motion-easing);
}
.cc-work-steps > .cc-tool-head:hover { background: color-mix(in oklab, var(--cc-card) 70%, transparent); }
.cc-work-steps > .cc-tool-head:hover .cc-tool-label, .cc-work-steps[open] > .cc-tool-head .cc-tool-label { color: var(--cc-text); }
.cc-work-steps-failed { color: var(--cc-danger); }
.cc-work-steps-body {
  display: flex; flex-direction: column;
  margin-left: calc(var(--cc-space-sm) + 0.5em); padding-left: var(--cc-space-xs);
  border-left: var(--cc-line, 1px solid) var(--cc-border);
}
.cc-work-steps-body > .cc-tool { margin-inline: 0; }
.cc-work-steps + .cc-tool, .cc-tool + .cc-work-steps, .cc-work-steps + .cc-work-steps {
  margin-top: calc(var(--cc-space-xxs) - var(--cc-space-sm));
}
}
`;
