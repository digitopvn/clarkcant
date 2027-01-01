/**
 * Cards styles.
 *
 * Generic cards, tables, charts, notes and the pin shelf.
 *
 * Wrapped in its own CSS `@layer` so the concatenation order in styles.ts stays the visible,
 * intentional cascade order rather than an accident of import order.
 */
import { SURFACE_PHASE_MARK, SURFACE_PHASES } from "@clarkcant/contracts";

/**
 * The mark before each phase's words, drawn by the stylesheet rather than written into the badge: the badge's text
 * stays exactly its words for anything that reads it, and the empty alternative after the slash keeps a screen reader
 * from reading the mark aloud. The first declaration is the fallback for an engine without alternative text. Static on
 * purpose, so reduced motion has nothing to stop.
 */
const PHASE_MARK_CSS = SURFACE_PHASES.map(
  (phase) =>
    `.cc-badge[data-surface-phase="${phase}"]::before { content: "${SURFACE_PHASE_MARK[phase]} "; content: "${SURFACE_PHASE_MARK[phase]} " / ""; }`,
).join("\n");

export const CARDS_CSS = `
@layer cards {
/*
 * The detached widget window: one widget and the way back. No height is forced, because the window is sized to what
 * this element measures.
 */
.cc-detached {
  display: flex; flex-direction: column; gap: var(--cc-space-sm);
  padding: calc(var(--cc-space-md) + var(--cc-safe-top)) calc(var(--cc-space-md) + var(--cc-safe-right))
    calc(var(--cc-space-md) + var(--cc-safe-bottom)) calc(var(--cc-space-md) + var(--cc-safe-left));
}
.cc-detached:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: -2px; }
.cc-detached-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--cc-space-sm); }
.cc-detached-title { margin: 0; min-width: 0; overflow-wrap: anywhere; font-family: var(--cc-font-display, "Plus Jakarta Sans Variable", ui-sans-serif, -apple-system, "Segoe UI", Inter, system-ui, sans-serif); font-size: var(--cc-text-body-md); font-weight: var(--cc-weight-heading, 600); }
/* The window's other states are cards; they keep the same room inside them. */
.cc-card[data-detached-surface] { margin: var(--cc-space-md); padding: var(--cc-space-md); }
/* Cards */
.cc-card {
  border: var(--cc-line, 1px solid) var(--cc-border);
  border-color: var(--cc-card-edge, var(--cc-border));
  background: var(--cc-surface-fill, var(--cc-card));
  background-image: var(--cc-surface-image, none);
  background-size: var(--cc-surface-size, auto);
  box-shadow: var(--cc-card-shadow, none);
  border-radius: var(--cc-radius-card);
  overflow: hidden;
}
/*
 * The host's own cards — an approval, a credential, a connection, a task the host runs — keep their edge and their
 * plain card surface whatever a recipe or an effect says. A theme may draw widget cards flat, frosted, textured or with
 * a hard shadow; it may not make the card that asks for consent look like one of them, or disappear into the page. The
 * surface variables are reset here rather than the properties overridden, so every other rule a host card has still
 * draws it exactly as Clark does. The width follows the theme's line, which is never less than a pixel.
 */
.cc-card[data-owner="host"] {
  border-color: var(--cc-border);
  --cc-surface-fill: var(--cc-card);
  --cc-surface-image: none;
  --cc-surface-size: auto;
  --cc-card-shadow: none;
}
.cc-card-head {
  display: flex; align-items: center; justify-content: space-between; gap: var(--cc-space-sm);
  padding: var(--cc-space-sm) var(--cc-space-md);
  border-bottom: var(--cc-line, 1px solid) var(--cc-border);
  font-size: var(--cc-text-label); color: var(--cc-text-muted);
}
.cc-card-title { font-family: var(--cc-font-display, "Plus Jakarta Sans Variable", ui-sans-serif, -apple-system, "Segoe UI", Inter, system-ui, sans-serif); font-weight: var(--cc-weight-heading, 600); color: var(--cc-text); }
.cc-card-body { padding: var(--cc-space-md); display: flex; flex-direction: column; gap: var(--cc-space-sm); }
/* A badge in a card body is a mark, not a field: stretched across the column it read as an empty input. */
.cc-card-body > .cc-badge { align-self: flex-start; }
/*
 * A session's last frame, across the top of its card. Without these the figure kept the browser's 40px indent and the
 * picture its captured size, so a 1280px frame ran past the card's edge and was cut off on the right.
 */
.cc-card-preview { margin: 0; border-bottom: 1px solid var(--cc-border); background: var(--cc-elevated); }
.cc-card-preview img { display: block; width: 100%; height: auto; max-height: 420px; object-fit: contain; }
.cc-card-preview figcaption, .cc-card-preview-pending {
  margin: 0; padding: var(--cc-space-xs) var(--cc-space-md);
  color: var(--cc-text-muted); font-size: var(--cc-text-label);
}
.cc-website-shots {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
  gap: var(--cc-space-md); padding: 0; margin: 0; list-style: none;
}
.cc-website-shots li { display: flex; flex-direction: column; gap: var(--cc-space-xs); min-width: 0; }
.cc-website-shots .cc-card-actions strong { flex: 1 0 100%; }
.cc-website-shots .cc-card-preview img { max-height: 240px; }
.cc-readme-preview { width: 100%; min-width: 0; margin: 0; padding: 0; list-style: none; }
.cc-readme-preview li + li { margin-top: var(--cc-space-md); }
.cc-readme-preview img { display: block; width: 100%; height: auto; }
.cc-fields { display: grid; grid-template-columns: max-content 1fr; gap: var(--cc-space-xs) var(--cc-space-md); margin: 0; }
.cc-fields dt { color: var(--cc-text-muted); }
.cc-fields dd { margin: 0; }
.cc-badge {
  font-size: var(--cc-text-label);
  padding: 2px var(--cc-space-sm);
  border-radius: var(--cc-badge-radius, var(--cc-radius-pill));
  border: var(--cc-line, 1px solid) var(--cc-border);
  /*
   * Both of these are set explicitly because a badge is sometimes a button. A badge with no
   * background is painted by the user agent, which gives it a light grey that ignores the
   * theme, and the muted text on top of that grey measured 2.2:1 — the worst contrast in the
   * product, on the first three things a new user is invited to click.
   */
  background: transparent;
  color: var(--cc-text-muted);
  /*
   * A badge is a label, not a paragraph. In a flex row narrow enough to squeeze it, the default
   * was breaking "chưa dùng được" across three lines, which reads as three words rather than one
   * state and made the row taller than the text beside it.
   */
  white-space: nowrap;
  flex: none;
}
button.cc-badge, .cc-badge[role="button"] { cursor: pointer; font: inherit; transition: color var(--cc-motion-micro) var(--cc-motion-easing), border-color var(--cc-motion-micro) var(--cc-motion-easing), background var(--cc-motion-micro) var(--cc-motion-easing); }
button.cc-badge:hover, .cc-badge[role="button"]:hover { color: var(--cc-text); border-color: var(--cc-focus); background: var(--cc-elevated); }
.cc-badge[data-tone="warn"] { color: var(--cc-warning); border-color: color-mix(in oklab, var(--cc-warning) 45%, transparent); }
.cc-badge[data-tone="danger"] { color: var(--cc-danger); border-color: color-mix(in oklab, var(--cc-danger) 45%, transparent); }
.cc-badge[data-tone="ok"] { color: var(--cc-success); border-color: color-mix(in oklab, var(--cc-success) 45%, transparent); }
.cc-freshness { font-size: var(--cc-text-label); color: var(--cc-text-muted); }
/* The mark beside a state's words: a second, colour-free signal of how it went. */
${PHASE_MARK_CSS}
/* A live note's wrapper takes no space of its own; its regions stay mounted while empty. */
.cc-live-note { display: contents; }
.cc-widget-frame-document { display: block; width: 100%; border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-card); }
.cc-widget-frame-document[hidden] { display: none; }
/* A frame that could not load again: in place of the document, with the one way forward beside what failed. */
.cc-widget-frame-failure { display: flex; flex-direction: column; align-items: flex-start; gap: var(--cc-space-sm); padding: var(--cc-space-sm) var(--cc-space-md); border: 1px solid color-mix(in oklab, var(--cc-danger) 45%, var(--cc-border)); border-radius: var(--cc-radius-card); color: var(--cc-text); overflow-wrap: anywhere; }
.cc-widget-frame-failure p { margin: 0; }
.cc-widget-frame-failure [data-frame-failure-reason] { font-size: var(--cc-text-label); color: var(--cc-text-muted); }
.cc-widget-frame-failure button { cursor: pointer; font: inherit; min-height: 40px; padding: var(--cc-space-xs) var(--cc-space-md); border-radius: var(--cc-radius-button); border: var(--cc-line, 1px solid) var(--cc-border); background: transparent; color: inherit; }
.cc-widget-frame-failure button:hover { border-color: var(--cc-focus); background: var(--cc-elevated); }
.cc-widget-frame-failure button:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
/*
 * A widget's file request, answered in host chrome beside the frame. The widget cannot draw here: the buttons are the
 * host's, and so is the file input they open. Nothing animates, so reduced motion needs no override.
 */
.cc-artifact-prompt {
  position: relative; display: flex; flex-direction: column; gap: var(--cc-space-sm); min-width: 0; margin-top: var(--cc-space-sm);
  padding: var(--cc-space-sm) var(--cc-space-md); border: 1px solid var(--cc-focus); border-radius: var(--cc-radius-card);
  background: var(--cc-elevated); color: var(--cc-text); overflow-wrap: anywhere;
}
.cc-artifact-prompt[data-artifact-prompt="notice"] { border-color: var(--cc-border); background: transparent; }
/*
 * In the window's top layer, so it takes no room beside the frame and nothing around the widget can clip it. Where it
 * goes is worked out at the question (host-question-place.ts). While another view is in front it waits, unseen.
 */
.cc-artifact-prompt[popover] {
  position: fixed; inset: auto; margin: 0; width: min(420px, calc(100vw - 24px)); max-height: calc(100dvh - 24px); overflow: auto;
  box-shadow: var(--cc-shadow-popover, 0 8px 24px rgb(0 0 0 / 35%));
}
.cc-artifact-prompt[popover][data-artifact-prompt="notice"] { background: var(--cc-elevated); }
.cc-artifact-prompt[data-question-waiting] { display: none; }
/* A question with no room beside the widget lies over it, and the widget takes no press until it is answered. */
.cc-widget-frame-document[data-held-by-question] { opacity: 0.45; }
.cc-artifact-prompt p { margin: 0; }
.cc-artifact-prompt-title { font-weight: 600; }
.cc-artifact-prompt-detail { font-size: var(--cc-text-label); color: var(--cc-text-muted); }
.cc-artifact-prompt-actions { display: flex; flex-wrap: wrap; gap: var(--cc-space-xs); }
.cc-artifact-notice { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--cc-space-xs); }
.cc-artifact-notice p { flex: 1 1 16ch; min-width: 0; }
.cc-artifact-notice[data-tone="error"] p { color: var(--cc-danger); }
/* Marketplace results: one row per package, divided by a hairline rather than bulleted like prose. */
.cc-marketplace-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
.cc-marketplace-item { display: flex; flex-direction: column; gap: var(--cc-space-xxs); min-width: 0; padding-block: var(--cc-space-sm); }
.cc-marketplace-item + .cc-marketplace-item { border-top: 1px solid var(--cc-border); }
.cc-marketplace-item:first-child { padding-top: 0; }
.cc-marketplace-item:last-child { padding-bottom: 0; }
/* What the node has of a package is a sentence, so on a phone it wraps rather than running off the card. */
.cc-marketplace-item .cc-badge { display: inline-block; white-space: normal; }
/* Older versions of a package sit folded under its row, so a result is one row per package until asked. */
.cc-marketplace-versions > summary { cursor: pointer; font-size: var(--cc-text-label); color: var(--cc-text-muted); }
.cc-marketplace-versions > summary:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
.cc-marketplace-versions li { display: flex; flex-direction: column; gap: var(--cc-space-xxs); padding-block: var(--cc-space-xs); }
.cc-marketplace-name { font-weight: 600; overflow-wrap: anywhere; }
.cc-marketplace-version { font-weight: 400; color: var(--cc-text-muted); font-size: var(--cc-text-label); }
.cc-marketplace-desc { color: var(--cc-text); overflow-wrap: anywhere; }
/* A marketplace result's source, risk lane and digest: three parts that read apart and wrap on a phone. */
.cc-marketplace-meta { display: flex; flex-wrap: wrap; gap: var(--cc-space-xxs) var(--cc-space-md); min-width: 0; font-size: var(--cc-text-label); color: var(--cc-text-muted); }
.cc-marketplace-meta > span { min-width: 0; overflow-wrap: anywhere; }
.cc-artifact-notice p:focus-visible, .cc-artifact-prompt-title:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
/* The browser's own file input, opened by the host's button: kept in the page for the browser, out of the tab order. */
.cc-artifact-file-input { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.cc-artifact-button, .cc-viewer-file-button {
  cursor: pointer; font: inherit; min-height: 40px; padding: var(--cc-space-xs) var(--cc-space-md); border-radius: var(--cc-radius-button);
  border: 1px solid var(--cc-border); background: transparent; color: inherit; max-width: 100%; overflow-wrap: anywhere;
}
.cc-artifact-button[data-primary="true"] { border-color: var(--cc-accent); font-weight: 600; }
.cc-artifact-button:hover:not(:disabled, [aria-disabled="true"]), .cc-viewer-file-button:hover:not(:disabled, [aria-disabled="true"]) { border-color: var(--cc-focus); background: var(--cc-card); }
.cc-artifact-button:focus-visible, .cc-viewer-file-button:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
.cc-artifact-button:disabled, .cc-artifact-button[aria-disabled="true"], .cc-viewer-file-button:disabled, .cc-viewer-file-button[aria-disabled="true"] { cursor: default; opacity: 0.6; }
/* Tables */
.cc-table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.cc-table th, .cc-table td { text-align: left; padding: var(--cc-space-xs) var(--cc-space-sm); border-bottom: var(--cc-line, 1px solid) var(--cc-border); }
.cc-table th { color: var(--cc-text-muted); font-weight: 500; font-size: var(--cc-text-label); }
.cc-table [data-numeric="true"] { text-align: right; }
.cc-table tr[aria-selected="true"] td { background: color-mix(in oklab, var(--cc-accent) 12%, var(--cc-card)); }
.cc-table tr[aria-selected="true"] td:first-child { box-shadow: inset 2px 0 0 var(--cc-accent); }
/* Only a row that does something on click says so; the table alternative under a chart is read-only. */
.cc-table tbody tr[data-selectable="true"]:hover td { background: var(--cc-elevated); cursor: pointer; }
.cc-table tbody tr[data-selectable="true"]:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: -2px; }
.cc-table tbody tr:last-child td { border-bottom: none; }
/* Tall enough for a ten-row page with its header and totals; a longer page scrolls inside the table. */
/*
 * A shadow shows at whichever side still has columns to scroll to, so a table cut off at the edge of a phone says so
 * instead of looking finished. The card-coloured covers scroll with the content and hide the shadow once that side is
 * reached; the shadows themselves stay fixed to the edges. No script: it follows the scroll position by itself.
 */
.cc-table-scroll {
  overflow: auto; max-height: min(28rem, 70vh); border-radius: var(--cc-radius-badge);
  background:
    linear-gradient(to right, var(--cc-card) 40%, transparent) left / 24px 100% no-repeat local,
    linear-gradient(to left, var(--cc-card) 40%, transparent) right / 24px 100% no-repeat local,
    radial-gradient(farthest-side at 0 50%, color-mix(in oklab, var(--cc-text) 22%, transparent), transparent) left / 12px 100% no-repeat scroll,
    radial-gradient(farthest-side at 100% 50%, color-mix(in oklab, var(--cc-text) 22%, transparent), transparent) right / 12px 100% no-repeat scroll,
    var(--cc-card);
}
.cc-table-scroll:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
.cc-table-scroll thead th { position: sticky; top: 0; background: var(--cc-card); z-index: 1; }
.cc-table [data-align="end"] { text-align: right; }
.cc-table [data-align="center"] { text-align: center; }
/*
 * A number or a date reads as one unit, so it never breaks across lines, and a text cell keeps a readable width
 * rather than folding a short name onto three lines. A table wider than its card scrolls inside its own region.
 */
.cc-table td[data-type]:not([data-type="text"]) { white-space: nowrap; }
.cc-table td[data-type="text"] { min-width: 12ch; }
/*
 * A sortable header is a real button filling its cell, so the whole header is the target and the focus ring is on
 * the thing that acts. The arrow says which way it sorts; aria-sort says it to a screen reader.
 */
.cc-table th[aria-sort] { padding: 0; }
.cc-table-sort {
  display: inline-flex; align-items: center; gap: var(--cc-space-xxs); width: 100%; min-height: 32px;
  padding: var(--cc-space-xs) var(--cc-space-sm); background: transparent; border: 0; border-radius: var(--cc-radius-badge);
  color: inherit; font: inherit; font-weight: 500; text-align: inherit; white-space: nowrap; cursor: pointer;
}
.cc-table th[data-align="end"] .cc-table-sort { justify-content: flex-end; }
.cc-table th[data-align="center"] .cc-table-sort { justify-content: center; }
.cc-table-sort:hover { color: var(--cc-text); }
.cc-table-sort:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: -2px; }
.cc-table th[aria-sort="ascending"], .cc-table th[aria-sort="descending"] { color: var(--cc-text); }
.cc-table-sort-icon { font-size: 0.75em; color: var(--cc-text-tertiary); }
.cc-table-sort-icon[data-sorted="ascending"], .cc-table-sort-icon[data-sorted="descending"] { color: var(--cc-accent); }
.cc-table { --cc-table-check-width: 36px; }
.cc-table .cc-table-check-cell { width: var(--cc-table-check-width); min-width: var(--cc-table-check-width); padding: 0; text-align: center; }
/*
 * The checkbox and the column that names a row stay at the start edge while the rest scroll under them, with a rule
 * where they end. They carry the card's colour so the scrolled cells pass beneath; a selected or hovered row's own
 * colour still wins, being more specific.
 */
.cc-table-scroll .cc-table-check-cell, .cc-table-scroll .cc-table-sticky {
  position: sticky; inset-inline-start: 0; z-index: 1; background: var(--cc-card);
}
.cc-table-scroll .cc-table[data-multi="true"] .cc-table-sticky { inset-inline-start: var(--cc-table-check-width); }
/* The edge is drawn by a pseudo-element: a collapsed-border table does not paint a cell's own shadow. */
.cc-table-scroll .cc-table-sticky::after {
  content: ""; position: absolute; top: 0; bottom: 0; inset-inline-end: -6px; width: 6px; pointer-events: none;
  border-inline-start: var(--cc-line, 1px solid) var(--cc-border);
  background: linear-gradient(to right, color-mix(in oklab, var(--cc-text) 12%, transparent), transparent);
}
.cc-table-scroll thead :is(.cc-table-check-cell, .cc-table-sticky), .cc-table-scroll tfoot :is(.cc-table-check-cell, .cc-table-sticky) { z-index: 2; }
.cc-table-check { display: inline-flex; align-items: center; justify-content: center; min-width: 36px; min-height: 32px; cursor: pointer; }
.cc-table-check input { width: 16px; height: 16px; margin: 0; accent-color: var(--cc-accent); cursor: pointer; }
.cc-table-check input:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
.cc-table td.cc-table-empty { color: var(--cc-text-muted); text-align: center; padding: var(--cc-space-md); }
/* Totals stay in view at the bottom of a long page, as the header does at the top. */
.cc-table tfoot td { border-top: 2px solid var(--cc-border); border-bottom: none; font-weight: 600; }
.cc-table-scroll tfoot td { position: sticky; bottom: 0; background: var(--cc-card); z-index: 1; }
.cc-table-total { display: block; white-space: nowrap; }
.cc-table-total-fn { color: var(--cc-text-muted); font-weight: 500; font-size: var(--cc-text-label); }
.cc-table-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-sm); margin-bottom: var(--cc-space-sm); }
.cc-table-search { flex: 1 1 200px; min-width: 0; display: flex; }
.cc-table-search input {
  flex: 1; min-width: 0; min-height: 32px; font: inherit; font-size: var(--cc-text-body-sm); color: var(--cc-text);
  background: var(--cc-input-bg, var(--cc-card)); border: var(--cc-line, 1px solid) var(--cc-border);
  border-color: var(--cc-input-edge, color-mix(in oklab, var(--cc-text) 12%, var(--cc-border))); border-radius: var(--cc-input-radius, var(--cc-radius-badge));
  padding: var(--cc-space-xs) var(--cc-space-sm);
}
.cc-table-search input:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 1px; }
.cc-table-selected { font-size: var(--cc-text-label); color: var(--cc-text-muted); }
.cc-table-export { margin-inline-start: auto; }
.cc-table-note { margin: 0 0 var(--cc-space-sm); font-size: var(--cc-text-label); }
.cc-table-note[role="alert"] { color: var(--cc-danger); }
.cc-table-pager { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: var(--cc-space-sm); margin-top: var(--cc-space-sm); }
.cc-table-page-status { font-size: var(--cc-text-label); color: var(--cc-text-muted); font-variant-numeric: tabular-nums; }
/* On a narrow screen the page status takes its own line, with previous and next under it at either edge. */
@media (max-width: 480px) {
  .cc-table-pager { justify-content: space-between; }
  .cc-table-page-status { order: -1; flex-basis: 100%; text-align: center; }
}
/* Touch: every table control grows to the 44 px a thumb needs, the visible shape with it. */
@media (pointer: coarse) {
  .cc-table-sort, .cc-table-check, .cc-table-search input, .cc-table-toolbar .cc-action, .cc-table-pager .cc-action { min-height: 44px; }
  .cc-table-check { min-width: 44px; }
  .cc-table { --cc-table-check-width: 44px; }
}

/* Charts */
/*
 * The SVG is drawn at its measured width, so these sizes are real pixels at every card width.
 * Gridlines stay quieter than the axis, and the axis quieter than the data.
 */
.cc-chart-box { width: 100%; min-width: 0; }
.cc-chart { width: 100%; height: 180px; display: block; overflow: visible; }
.cc-chart .axis { stroke: var(--cc-border); }
.cc-chart .grid { stroke: var(--cc-border); stroke-dasharray: 2 4; opacity: 0.7; }
.cc-chart .label { fill: var(--cc-text-muted); font-size: 11px; font-variant-numeric: tabular-nums; }
.cc-chart .value { fill: var(--cc-text); font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums; }
.cc-chart .series { fill: none; stroke: var(--cc-accent); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.cc-chart .area { fill: var(--cc-accent); opacity: 0.1; stroke: none; }
.cc-chart .point { fill: var(--cc-card); stroke: var(--cc-accent); stroke-width: 2; }
.cc-chart .bar { fill: var(--cc-accent); }
.cc-chart .datum:hover .point { fill: var(--cc-accent); }
.cc-chart .datum:hover .bar { fill: color-mix(in oklab, var(--cc-accent) 80%, var(--cc-text)); }
/* Grouped bars: each series in its own tone, named beside the same tone in the legend above the plot. */
.cc-chart .bar[data-slice-tone], .cc-bar-key .swatch { fill: var(--cc-slice, var(--cc-accent)); }
.cc-chart .datum:hover .bar[data-slice-tone] { fill: color-mix(in oklab, var(--cc-slice, var(--cc-accent)) 80%, var(--cc-text)); }
.cc-bar-legend-item { display: inline-flex; align-items: center; gap: var(--cc-space-xs); min-height: 24px; max-width: 100%; font-size: var(--cc-text-label); }
.cc-bar-key { width: 12px; }
/*
 * Area and scatter charts. Each series reads its tone from data-slice-tone and is told apart by its line pattern and
 * point shape too, so no series is known by colour alone. A point is a button: the focused one takes the focus colour,
 * the selected one is filled and larger. Past a few dozen rows an area draws only the points a person is on.
 */
.cc-chart .xy-area { fill: var(--cc-slice, var(--cc-accent)); opacity: 0.12; stroke: none; }
.cc-chart[data-stacked="true"] .xy-area { opacity: 0.32; }
.cc-chart .xy-line, .cc-xy-key line { fill: none; stroke: var(--cc-slice, var(--cc-accent)); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.cc-chart .marker, .cc-xy-key .marker { fill: var(--cc-card); fill-rule: evenodd; stroke: var(--cc-slice, var(--cc-accent)); stroke-width: 1.75; }
.cc-chart .marker { cursor: pointer; }
.cc-chart .marker:hover { fill: var(--cc-slice, var(--cc-accent)); }
.cc-chart .marker[aria-pressed="true"] { fill: var(--cc-slice, var(--cc-accent)); stroke: var(--cc-text); stroke-width: 2; }
.cc-chart .marker:focus { outline: none; }
.cc-chart .marker:focus-visible { stroke: var(--cc-focus); stroke-width: 3; opacity: 1; }
.cc-chart[data-dense="true"] .marker { opacity: 0; }
.cc-chart[data-dense="true"] .marker:hover, .cc-chart[data-dense="true"] .marker[aria-pressed="true"] { opacity: 1; }
.cc-xy-legend { list-style: none; margin: 0 0 var(--cc-space-xs); padding: 0; display: flex; flex-wrap: wrap; gap: var(--cc-space-xs); }
.cc-xy-legend button {
  display: inline-flex; align-items: center; gap: var(--cc-space-xs); min-height: 32px; max-width: 100%;
  padding: 0 var(--cc-space-sm); border: 1px solid var(--cc-border); border-radius: var(--cc-radius-badge);
  background: var(--cc-elevated); color: var(--cc-text); font: inherit; font-size: var(--cc-text-label); cursor: pointer;
}
.cc-xy-legend button[aria-pressed="false"] { background: transparent; color: var(--cc-text-muted); }
.cc-xy-legend button[aria-pressed="false"] .cc-xy-legend-name { text-decoration: line-through; }
.cc-xy-legend button[aria-pressed="false"] .cc-xy-key { opacity: 0.45; }
.cc-xy-legend button:focus-visible, .cc-xy-clear:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
.cc-xy-legend-name { min-width: 0; overflow-wrap: anywhere; }
.cc-xy-key { width: 26px; height: 12px; flex: none; overflow: visible; }
.cc-xy-selected { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-sm); min-height: 0; font-size: var(--cc-text-label); overflow-wrap: anywhere; }
.cc-xy-selected:empty { display: none; }
.cc-xy-axis { margin: 0; font-size: var(--cc-text-label); color: var(--cc-text-muted); overflow-wrap: anywhere; }
.cc-xy-axis-x { text-align: end; }
.cc-xy-clear {
  min-height: 28px; padding: 0 var(--cc-space-sm); border: 1px solid var(--cc-border); border-radius: var(--cc-radius-badge);
  background: transparent; color: var(--cc-text); font: inherit; font-size: var(--cc-text-label); cursor: pointer;
}

/* Note */
.cc-note-area {
  width: 100%; background: var(--cc-input-bg, var(--cc-card)); color: var(--cc-text);
  border: var(--cc-line, 1px solid) var(--cc-border); border-color: var(--cc-input-edge, color-mix(in oklab, var(--cc-text) 12%, var(--cc-border)));
  border-radius: var(--cc-input-radius, var(--cc-radius-badge));
  padding: var(--cc-space-sm); font: inherit;
}
.cc-note-area { min-height: 120px; resize: vertical; line-height: var(--cc-leading-body-md); }
.cc-note-area:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 1px; }
.cc-note-meta[data-note-status="draft"] { color: var(--cc-warning); }
.cc-note-meta[data-note-status="conflict"] { color: var(--cc-danger); }
.cc-note-newer {
  margin: 0; max-height: 12rem; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere;
  padding: var(--cc-space-sm); border-inline-start: 2px solid var(--cc-danger); background: var(--cc-elevated);
}
.cc-note-newer:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 1px; }
/* "saved" stays muted: the save is optimistic until the host confirms it, so it is not shown as a success. */
.cc-note-meta { font-size: var(--cc-text-label); color: var(--cc-text-muted); }

/*
 * Code, diff and file viewers.
 *
 * A long line scrolls inside its own block, never across the page, and a long block scrolls inside a bounded height. The
 * scroll is focusable, so it is ringed from the inside: the rounded card around it clips anything drawn outside. Diff
 * hunks take their own class rather than the host card's .cc-diff-hunk, whose later composer layer scrolls each hunk on
 * its own and would leave a keyboard in the outer scroll unable to reach a long line.
 */
.cc-viewer-head { flex-wrap: wrap; gap: var(--cc-space-xxs) var(--cc-space-sm); }
.cc-viewer-name { flex: 1 1 auto; min-width: 0; color: var(--cc-text); overflow-wrap: anywhere; }
.cc-viewer-meta { font-variant-numeric: tabular-nums; }
/* The head is monospace for the path; the button is a control and keeps the interface's own face. */
.cc-viewer-copy { font-family: var(--cc-font-body, "Plus Jakarta Sans Variable", ui-sans-serif, -apple-system, "Segoe UI", Inter, system-ui, sans-serif); }
.cc-viewer-scroll { max-block-size: min(24rem, 60vh); overflow: auto; overscroll-behavior: contain; }
.cc-viewer-code .cc-viewer-scroll { display: grid; grid-template-columns: max-content minmax(max-content, 1fr); }
/*
 * The block itself takes the code's size and leading, not only the <code> inside it: a line box is never shorter than
 * its block's own line height, so a larger one here would space the lines apart from the numbers beside them.
 */
.cc-viewer-code .cc-code-body {
  overflow: visible;
  font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-mono-sm); line-height: var(--cc-leading-mono-sm);
}
.cc-viewer-gutter {
  position: sticky; left: 0; margin: 0; padding: var(--cc-space-sm) var(--cc-space-xs) var(--cc-space-sm) var(--cc-space-sm);
  background: var(--cc-code); border-inline-end: var(--cc-line, 1px solid) var(--cc-border); color: var(--cc-text-tertiary); text-align: end;
  font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-mono-sm); line-height: var(--cc-leading-mono-sm);
  font-variant-numeric: tabular-nums; user-select: none;
}
/*
 * The copy status is always in the page, so a screen reader is already listening when a result is written into it. With
 * nothing to say it takes no room and draws nothing, but stays in the accessibility tree, which display:none would not.
 */
.cc-viewer-copy-status { margin: 0; }
.cc-viewer-copy-status[data-copy-state="idle"] {
  position: absolute; inline-size: 1px; block-size: 1px; padding: 0; margin: -1px; overflow: hidden;
  clip-path: inset(50%); white-space: nowrap; border: 0;
}
/*
 * A hidden character drawn as its code point. Only horizontal room is added, so a marked line is exactly as tall as any
 * other and the numbers beside the code stay on their lines.
 */
.cc-hidden-char {
  padding-inline: 2px; border-radius: 3px; color: var(--cc-text);
  background: color-mix(in oklab, var(--cc-warning) 22%, transparent);
  outline: 1px solid color-mix(in oklab, var(--cc-warning) 55%, transparent); outline-offset: -1px;
}
.cc-viewer-hidden { color: var(--cc-text); border-inline-start: 3px solid var(--cc-warning); padding-inline-start: var(--cc-space-xs); }
.cc-viewer-copy-status[data-copy-state="failed"] { color: var(--cc-danger); }
.cc-viewer-diff-file { display: flex; flex-direction: column; gap: var(--cc-space-xxs); min-width: 0; }
/* A long path wraps; the counts beside it do not, so "+2 −0" never splits across two lines. */
.cc-viewer-diff-counts { flex: none; white-space: nowrap; }
.cc-viewer-diff-scroll { background: var(--cc-code); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-badge); }
.cc-viewer-hunk { min-inline-size: max-content; }
.cc-viewer-hunk + .cc-viewer-hunk { border-top: var(--cc-line, 1px solid) var(--cc-border); }
.cc-viewer-num {
  flex: none; min-inline-size: 4ch; text-align: end; color: var(--cc-text-tertiary); user-select: none;
  font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-mono-sm); font-variant-numeric: tabular-nums;
}
.cc-viewer-file { display: flex; align-items: flex-start; gap: var(--cc-space-sm); min-width: 0; }
.cc-viewer-file-mark {
  flex: none; display: inline-grid; place-items: center; min-inline-size: 44px; block-size: 44px; padding: 0 var(--cc-space-xxs);
  border-radius: var(--cc-radius-button); border: var(--cc-line, 1px solid) var(--cc-border); background: var(--cc-elevated);
  font-size: var(--cc-text-label); font-weight: 700; color: var(--cc-text-muted); letter-spacing: 0.04em;
}
.cc-viewer-file-text { display: flex; flex-direction: column; gap: var(--cc-space-xs); min-width: 0; flex: 1 1 auto; }
.cc-viewer-file-name { margin: 0; font-weight: 600; color: var(--cc-text); overflow-wrap: anywhere; }
.cc-viewer-file-summary { margin: 0; font-size: var(--cc-text-body-sm); color: var(--cc-text-muted); overflow-wrap: anywhere; }
.cc-viewer-file-artifact { display: flex; flex-direction: column; gap: var(--cc-space-xs); min-width: 0; }
.cc-viewer-file-actions { display: flex; flex-wrap: wrap; gap: var(--cc-space-xs); }
.cc-viewer-file-preview {
  margin: 0; max-block-size: 320px; overflow: auto; padding: var(--cc-space-sm); background: var(--cc-code);
  border: 1px solid var(--cc-border); border-radius: var(--cc-radius-badge); white-space: pre-wrap; overflow-wrap: anywhere;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--cc-text-mono-sm); color: var(--cc-text);
}
.cc-viewer-file-preview:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
.cc-viewer-file-image { display: block; max-inline-size: 100%; block-size: auto; max-block-size: 320px; border-radius: var(--cc-radius-badge); }.cc-viewer-facts {
  display: grid; grid-template-columns: minmax(0, max-content) minmax(0, 1fr); gap: var(--cc-space-xxs) var(--cc-space-md); margin: 0;
  font-size: var(--cc-text-body-sm);
}
/* Each pair is a row of the parent grid, so a label and its value line up whatever their lengths. */
.cc-viewer-fact { display: contents; }
.cc-viewer-facts dt { color: var(--cc-text-muted); }
.cc-viewer-facts dd { margin: 0; min-width: 0; color: var(--cc-text); overflow-wrap: anywhere; }
@media (max-width: 480px) {
  .cc-viewer-facts { grid-template-columns: minmax(0, 1fr); row-gap: 0; }
  .cc-viewer-facts dd { margin-bottom: var(--cc-space-xs); }
}

/* Fields, forms, search and lists */
/*
 * Every field is at least 44 px tall so a thumb can hit it (a button grows to it on a touch screen, in the voice layer
 * where its size is set), and every control shows the same focus ring. A problem is said in text under the field; the
 * red border is a second signal, never the only one.
 */
.cc-form { display: flex; flex-direction: column; gap: var(--cc-space-md); margin: 0; }
.cc-field { display: flex; flex-direction: column; gap: var(--cc-space-xxs); min-width: 0; margin: 0; padding: 0; border: none; }
.cc-field-label { font-size: var(--cc-text-body-sm); font-weight: 600; color: var(--cc-text); padding: 0; }
.cc-field-required { color: var(--cc-danger); }
.cc-field-help { margin: 0; font-size: var(--cc-text-label); color: var(--cc-text-muted); }
.cc-field-error { margin: 0; font-size: var(--cc-text-label); color: var(--cc-danger); }
.cc-field-input {
  width: 100%; min-width: 0; min-height: 44px; font: inherit; font-size: var(--cc-text-body-sm); color: var(--cc-text);
  background: var(--cc-input-bg, var(--cc-card)); border: var(--cc-line, 1px solid) var(--cc-border);
  border-color: var(--cc-input-edge, color-mix(in oklab, var(--cc-text) 12%, var(--cc-border))); border-radius: var(--cc-input-radius, var(--cc-radius-badge));
  padding: var(--cc-space-xs) var(--cc-space-sm);
}
textarea.cc-field-input { resize: vertical; line-height: var(--cc-leading-body-md); }
.cc-field-input[aria-invalid="true"], .cc-field [aria-invalid="true"].cc-field-chip { border-color: var(--cc-danger); }
.cc-field-input:focus-visible, .cc-field input:focus-visible, .cc-field-chip:focus-visible, .cc-switch:focus-visible {
  outline: 2px solid var(--cc-focus); outline-offset: 2px;
}
.cc-field-input:disabled { color: var(--cc-text-tertiary); cursor: not-allowed; }
.cc-field-slider { display: flex; align-items: center; gap: var(--cc-space-sm); min-height: 44px; }
.cc-field-slider input { flex: 1; min-width: 0; accent-color: var(--cc-accent); }
.cc-field-slider input[data-field-unset="true"] { opacity: 0.6; }
.cc-field-output { min-width: 4ch; text-align: end; font-variant-numeric: tabular-nums; font-size: var(--cc-text-body-sm); }
.cc-field-range { display: flex; flex-wrap: wrap; gap: var(--cc-space-sm); }
.cc-field-range-part { flex: 1 1 140px; display: flex; flex-direction: column; gap: var(--cc-space-xxs); min-width: 0; }
.cc-field-options { display: flex; flex-direction: column; gap: 0; }
.cc-field-check { display: inline-flex; align-items: center; gap: var(--cc-space-sm); min-height: 44px; cursor: pointer; font-size: var(--cc-text-body-sm); }
.cc-field-check input { width: 18px; height: 18px; margin: 0; flex: none; accent-color: var(--cc-accent); cursor: pointer; }
.cc-field-chips { display: flex; flex-wrap: wrap; gap: var(--cc-space-xs); }
.cc-field-chip {
  min-height: 44px; padding: 0 var(--cc-space-md); font: inherit; font-size: var(--cc-text-body-sm); color: var(--cc-text);
  background: var(--cc-elevated); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-pill); cursor: pointer;
  transition: background var(--cc-motion-micro), border-color var(--cc-motion-micro);
}
/* Pressed is said by a check mark as well as by colour. */
.cc-field-chip[aria-pressed="true"] { background: var(--cc-accent); border-color: var(--cc-accent); color: var(--cc-on-accent); font-weight: 600; }
/* The empty alternative keeps a screen reader from reading the mark out on top of "pressed". */
.cc-field-chip[aria-pressed="true"]::before { content: "✓ "; content: "✓ " / ""; }
.cc-field-chip:disabled { cursor: not-allowed; color: var(--cc-text-tertiary); }
.cc-switch {
  align-self: flex-start; display: inline-flex; align-items: center; gap: var(--cc-space-sm); min-height: 44px; padding: 0;
  font: inherit; font-size: var(--cc-text-body-sm); color: var(--cc-text); background: none; border: none; cursor: pointer;
}
.cc-switch-track {
  position: relative; width: 40px; height: 24px; flex: none; border-radius: var(--cc-radius-pill);
  background: var(--cc-elevated); border: var(--cc-line, 1px solid) var(--cc-border); transition: background var(--cc-motion-micro);
}
.cc-switch-thumb {
  position: absolute; top: 3px; inset-inline-start: 3px; width: 16px; height: 16px; border-radius: 50%;
  background: var(--cc-text-muted); transition: transform var(--cc-motion-micro), background var(--cc-motion-micro);
}
.cc-switch[data-on="true"] .cc-switch-track { background: var(--cc-accent); border-color: var(--cc-accent); }
.cc-switch[data-on="true"] .cc-switch-thumb { background: var(--cc-on-accent); transform: translateX(16px); }
[dir="rtl"] .cc-switch[data-on="true"] .cc-switch-thumb { transform: translateX(-16px); }
.cc-switch:disabled { cursor: not-allowed; opacity: 0.6; }
.cc-form-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: var(--cc-space-sm); }
.cc-form-foot > p { flex: 1 1 200px; margin: 0; }
/* A closed form's answer is what was said, so it reads as text rather than as a chip that looks pressable. */
/* A group inside a card body that keeps the body's rhythm between its own parts. */
.cc-card-stack { display: flex; flex-direction: column; gap: var(--cc-space-sm); min-width: 0; }
.cc-agent-changes { list-style: none; margin: 0; padding: 0; max-block-size: 320px; overflow: auto; overscroll-behavior: contain; }
.cc-agent-changes:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
.cc-agent-changes code { overflow-wrap: anywhere; }
.cc-agent-changes small { display: block; }
.cc-form-answer { font-size: var(--cc-text-body-md); color: var(--cc-text); overflow-wrap: anywhere; white-space: pre-wrap; }
.cc-form-foot [data-form-result="refused"], .cc-form-foot [data-form-result="invalid"] { color: var(--cc-danger); }
.cc-search-row { display: flex; gap: var(--cc-space-sm); align-items: center; }
.cc-search-row .cc-action { flex: none; }
/* The page draws its own clear button, which every browser shows the same way and a screen reader can name. */
.cc-search-row input::-webkit-search-cancel-button { appearance: none; }
.cc-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
.cc-list-item {
  display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-xs) var(--cc-space-sm);
  padding: var(--cc-space-xs) 0; border-bottom: var(--cc-line, 1px solid) var(--cc-border);
}
.cc-list-item:last-child { border-bottom: none; }
.cc-list-item[data-selected="true"] { background: color-mix(in oklab, var(--cc-accent) 10%, transparent); }
.cc-list-main { flex: 1 1 180px; display: flex; align-items: center; gap: var(--cc-space-sm); min-width: 0; min-height: 44px; }
label.cc-list-main { cursor: pointer; }
/* Two badges beside a sentence: on a narrow row they go under it rather than leave it a column one word wide. */
[data-decision-current] > .cc-list-main { flex-wrap: wrap; padding: var(--cc-space-xs) 0; }
[data-decision-current] .cc-list-text { flex: 1 1 18rem; }
.cc-list-main input { width: 18px; height: 18px; margin: 0; flex: none; accent-color: var(--cc-accent); cursor: pointer; }
.cc-list-main input:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
.cc-list-text { display: flex; flex-direction: column; min-width: 0; }
.cc-list-title { font-size: var(--cc-text-body-sm); overflow-wrap: anywhere; }
.cc-list-subtitle { font-size: var(--cc-text-label); color: var(--cc-text-muted); overflow-wrap: anywhere; }
.cc-list-meta { font-size: var(--cc-text-label); color: var(--cc-text-muted); font-variant-numeric: tabular-nums; }
.cc-list-item .cc-action { margin-inline-start: auto; }
/* A command card's row: its buttons sit together at the end, and what a press did or a sign-in needs reads below it. */
.cc-command-actions { display: flex; flex-wrap: wrap; gap: var(--cc-space-xs); margin-inline-start: auto; }
.cc-command-actions .cc-action { margin-inline-start: 0; }
.cc-command-current { color: var(--cc-text-muted); font-size: var(--cc-text-label); }
.cc-command-status, .cc-command-outcome, .cc-command-row .cc-sign-in { flex-basis: 100%; margin: 0; }
/* A row's outcome regions are always there, empty until a press; an empty one takes no room in the row. */
.cc-command-outcome:not(:has(p)) { margin-block-start: calc(-1 * var(--cc-space-xs)); }
.cc-command-status { font-size: var(--cc-text-label); color: var(--cc-text-muted); }
.cc-command-status[data-result="failed"] { color: var(--cc-danger); }
/* The changelog: one disclosure per release, its changes grouped by kind; the summary is a 44px target. */
.cc-changelog-release { border-top: var(--cc-line, 1px solid) var(--cc-border); }
.cc-changelog-release > summary {
  display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-xs) var(--cc-space-sm);
  min-height: 44px; cursor: pointer; font-size: var(--cc-text-body-sm);
}
.cc-changelog-release > summary:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
.cc-changelog-group { margin: var(--cc-space-xs) 0 0; font-size: var(--cc-text-label); color: var(--cc-text-muted); font-weight: 600; }
.cc-changelog-commit { font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-label); color: var(--cc-text-muted); }
.cc-sign-in-code { font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-body-md); user-select: all; }
@media (pointer: coarse) { .cc-sign-in .cc-field-input { min-height: 44px; } }
/* The model picker: search and provider side by side where there is room, stacked on a narrow screen; the list scrolls inside the card. */
.cc-model-picker-filters { display: flex; flex-wrap: wrap; gap: var(--cc-space-sm); }
.cc-model-picker-field { display: flex; flex-direction: column; gap: 2px; flex: 1 1 200px; min-width: 0; }
.cc-model-picker-list { border: 0; margin: 0; padding: 0; min-width: 0; }
.cc-model-picker-list legend { padding: 0; margin-block-end: var(--cc-space-xs); }
.cc-model-picker-list .cc-list { max-height: min(50vh, 420px); overflow-y: auto; overscroll-behavior: contain; }
.cc-model-picker-list .cc-list-item { padding-inline: var(--cc-space-xs); }
.cc-model-picker-list .cc-badge { flex: none; }
.cc-after-sign-in .cc-command-actions { margin-inline-start: 0; }

.cc-feedback-form { display: flex; flex-direction: column; gap: var(--cc-space-xs); }
/* What a feedback press came to and what can follow it: no room until it says something, and where focus waits after Try again or Check again. */
.cc-feedback-press { display: contents; }
.cc-feedback-press:has(p, button) { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-sm); width: 100%; min-width: 0; }
.cc-feedback-kind { display: flex; flex-wrap: wrap; gap: var(--cc-space-sm); border: 0; margin: 0; padding: 0; }
.cc-feedback-kind legend { padding: 0; margin-block-end: var(--cc-space-xs); }
.cc-feedback-kind-option, .cc-feedback-include { display: inline-flex; align-items: center; gap: var(--cc-space-xs); }
.cc-feedback-description { width: 100%; min-height: 6em; resize: vertical; font: inherit; }
.cc-feedback-shared > summary, .cc-feedback-related > summary { cursor: pointer; font-size: var(--cc-text-label); color: var(--cc-text-muted); }
.cc-feedback-diagnostics { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 2px var(--cc-space-sm); margin: var(--cc-space-xs) 0; font-size: var(--cc-text-label); }
.cc-feedback-diagnostic { display: contents; }
.cc-feedback-diagnostics dt { color: var(--cc-text-muted); }
.cc-feedback-diagnostics dd { margin: 0; overflow-wrap: anywhere; }
.cc-feedback-preview { border-inline-start: 2px solid var(--cc-border, currentColor); padding-inline-start: var(--cc-space-sm); }
.cc-feedback-body { max-height: 16em; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-size: var(--cc-text-label); margin: 0; }
.cc-feedback-handling, .cc-feedback-philosophy { margin-block-start: var(--cc-space-xs); }
@media (pointer: coarse) { .cc-feedback-kind-option, .cc-feedback-include { min-height: 44px; } }

.cc-tree-root, .cc-tree-group { list-style: none; margin: 0; padding: 0; min-width: 0; }
.cc-tree-group { margin-inline-start: 12px; padding-inline-start: 12px; border-inline-start: 1px solid var(--cc-border); }
.cc-tree-item { min-width: 0; }
.cc-tree-row {
  display: flex; align-items: center; gap: var(--cc-space-xs); min-width: 0; min-height: 44px;
  padding: 4px var(--cc-space-xs); border-radius: var(--cc-radius-sm, 6px); cursor: default;
}
.cc-tree-row:hover { background: var(--cc-elevated); }
.cc-tree-row[data-selected="true"] { background: color-mix(in oklab, var(--cc-accent) 12%, transparent); }
.cc-tree-row:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 1px; }
.cc-tree-disclosure, .cc-tree-disclosure-spacer {
  display: inline-grid; place-items: center; flex: none; width: 28px; height: 32px; padding: 0;
}
.cc-tree-disclosure { border: 0; background: transparent; color: var(--cc-text-muted); cursor: pointer; font: inherit; }
.cc-tree-icon { flex: none; width: 20px; color: var(--cc-text-muted); text-align: center; }
.cc-tree-label { min-width: 0; overflow-wrap: anywhere; font-size: var(--cc-text-body-sm); }
.cc-tree-secondary { min-width: 0; margin-inline-start: auto; color: var(--cc-text-muted); font-size: var(--cc-text-label); overflow-wrap: anywhere; }

/* Diagram. The drawing keeps its own size and scrolls inside the card; nothing about it moves, so there is nothing for
   reduced motion to turn off. Selection is said by aria-pressed and a heavier outline, not by colour alone. */
.cc-diagram-root { display: flex; flex-direction: column; gap: var(--cc-space-xs); min-width: 0; }
.cc-diagram-scroll { max-width: 100%; overflow: auto; overscroll-behavior-inline: contain; border: 1px solid var(--cc-border); border-radius: var(--cc-radius-sm, 6px); }
.cc-diagram-svg { display: block; color: var(--cc-text); font-size: 13px; }
.cc-diagram-node { cursor: pointer; outline: none; }
.cc-diagram-shape { fill: var(--cc-elevated); stroke: var(--cc-border); stroke-width: 1.5; }
.cc-diagram-node:hover .cc-diagram-shape { stroke: var(--cc-text-muted); }
.cc-diagram-node[data-neighbour="true"] .cc-diagram-shape { stroke: var(--cc-accent); stroke-width: 1.5; stroke-dasharray: 5 3; }
.cc-diagram-node[data-selected="true"] .cc-diagram-shape { fill: color-mix(in oklab, var(--cc-accent) 16%, var(--cc-elevated)); stroke: var(--cc-accent); stroke-width: 3; stroke-dasharray: none; }
.cc-diagram-focus-ring { fill: none; stroke: transparent; stroke-width: 2; }
.cc-diagram-node:focus-visible .cc-diagram-focus-ring { stroke: var(--cc-focus); }
.cc-diagram-label { fill: currentColor; }
.cc-diagram-group { fill: var(--cc-text-muted); font-size: 11px; }
.cc-diagram-edge path { stroke: var(--cc-text-muted); stroke-width: 1.5; }
.cc-diagram-edge[data-lit="true"] path { stroke: var(--cc-accent); stroke-width: 2.5; }
.cc-diagram-arrow path { stroke: none; }
.cc-diagram-arrow-plain path { fill: var(--cc-text-muted); }
.cc-diagram-arrow-lit path { fill: var(--cc-accent); }
.cc-diagram-edge-label rect { fill: var(--cc-elevated); stroke: var(--cc-border); }
.cc-diagram-edge-label text { fill: currentColor; font-size: 11px; }
.cc-diagram-detail { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-xs); font-size: var(--cc-text-body-sm); overflow-wrap: anywhere; }
.cc-diagram-clear { margin-inline-start: auto; min-height: 44px; }
.cc-diagram-text { font-size: var(--cc-text-body-sm); color: var(--cc-text-muted); }
.cc-diagram-text ul { margin: var(--cc-space-xs) 0 0; padding-inline-start: 1.25em; overflow-wrap: anywhere; }
/* Map. Every colour is a theme token, so light, dark and a package theme each draw their own basemap. */
.cc-map { display: flex; flex-direction: column; gap: var(--cc-space-sm); min-width: 0; container-type: inline-size; }
.cc-map-viewport {
  position: relative; min-width: 0; overflow: hidden;
  border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-sm, 6px);
}
.cc-map-viewport:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
/* A swipe across a map that has not been tapped scrolls the conversation; once tapped (focused), a drag pans it. */
.cc-map-svg { display: block; width: 100%; height: auto; touch-action: pan-y pinch-zoom; cursor: grab; user-select: none; }
.cc-map-viewport:focus-within .cc-map-svg { touch-action: none; }
.cc-map-svg:active { cursor: grabbing; }
.cc-map-ocean { fill: color-mix(in oklab, var(--cc-accent) 9%, var(--cc-elevated)); }
.cc-map-land { fill: color-mix(in oklab, var(--cc-text) 9%, var(--cc-card)); stroke: color-mix(in oklab, var(--cc-text) 28%, transparent); stroke-width: 0.6; }
.cc-map-graticule { fill: none; stroke: color-mix(in oklab, var(--cc-text) 12%, transparent); stroke-width: 0.5; }
.cc-map-line { fill: none; stroke: var(--cc-accent); stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; cursor: pointer; }
.cc-map-area { fill: color-mix(in oklab, var(--cc-accent) 22%, transparent); fill-rule: evenodd; stroke: var(--cc-accent); stroke-width: 2; cursor: pointer; }
.cc-map-point { cursor: pointer; }
.cc-map-point circle { fill: var(--cc-accent); stroke: var(--cc-card); stroke-width: 2; }
.cc-map-line[data-selected="true"], .cc-map-area[data-selected="true"] { stroke: var(--cc-text); stroke-width: 4; }
.cc-map-point[data-selected="true"] circle { stroke: var(--cc-text); stroke-width: 3; }
.cc-map-label {
  font-size: 12px; font-family: var(--cc-font-body, "Plus Jakarta Sans Variable", ui-sans-serif, -apple-system, "Segoe UI", Inter, system-ui, sans-serif); fill: var(--cc-text);
  paint-order: stroke; stroke: var(--cc-card); stroke-width: 3px; stroke-linejoin: round; pointer-events: none;
}
.cc-map-controls { position: absolute; top: var(--cc-space-xs); inset-inline-end: var(--cc-space-xs); display: flex; flex-direction: column; gap: 4px; }
.cc-map-control {
  display: inline-grid; place-items: center; width: 44px; height: 44px; padding: 0; font: inherit; font-size: 18px; line-height: 1;
  color: var(--cc-text); background: var(--cc-card); border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-sm, 6px); cursor: pointer;
}
.cc-map-control:hover:not(:disabled) { background: var(--cc-elevated); }
.cc-map-control:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 1px; }
.cc-map-control:disabled { opacity: 0.5; cursor: not-allowed; }
.cc-map-attribution { display: flex; flex-wrap: wrap; gap: 0 var(--cc-space-sm); font-size: var(--cc-text-label); color: var(--cc-text-muted); overflow-wrap: anywhere; }
.cc-map-table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: var(--cc-text-body-sm); }
.cc-map-table th, .cc-map-table td { padding: var(--cc-space-xs); text-align: start; vertical-align: middle; overflow-wrap: anywhere; border-bottom: var(--cc-line, 1px solid) var(--cc-border); }
.cc-map-table thead th { font-size: var(--cc-text-label); color: var(--cc-text-muted); font-weight: 600; }
.cc-map-table th:last-child, .cc-map-table td:last-child { width: 88px; text-align: end; }
.cc-map-table tbody th { font-weight: 400; }
/* A narrow map draws its fixed 640-wide picture smaller, so labels and markers are drawn larger to read the same, and the
   controls sit in a row under the picture rather than covering half of it. */
@container (max-width: 480px) {
  .cc-map-label { font-size: 22px; stroke-width: 5px; }
  .cc-map-point circle { r: 10px; }
  .cc-map-point[data-selected="true"] circle { r: 14px; }
  .cc-map-line { stroke-width: 5; }
  .cc-map-controls { position: static; flex-direction: row; justify-content: flex-end; padding: var(--cc-space-xs); border-top: var(--cc-line, 1px solid) var(--cc-border); }
}
.cc-map-table tr[data-selected="true"] { background: color-mix(in oklab, var(--cc-accent) 12%, transparent); }
.cc-map-feature-name { display: block; }
.cc-map-feature-kind { display: block; font-size: var(--cc-text-label); color: var(--cc-text-muted); }
.cc-map-table .cc-action[aria-pressed="true"] { border-color: var(--cc-accent); }

/* Status, progress and details cards. Tone is said in words and a symbol; the colour only repeats it. */
.cc-badge[data-tone="info"] { color: var(--cc-accent); border-color: color-mix(in oklab, var(--cc-accent) 45%, transparent); }
.cc-status-card { display: flex; align-items: flex-start; gap: var(--cc-space-sm); min-width: 0; }
.cc-status-card-mark {
  flex: none; display: inline-grid; place-items: center; width: 28px; height: 28px; border-radius: var(--cc-radius-pill);
  font-weight: 700; color: var(--cc-text-muted); border: var(--cc-line, 1px solid) var(--cc-border); background: var(--cc-elevated);
}
.cc-status-card[data-status-tone="info"] .cc-status-card-mark { color: var(--cc-accent); border-color: color-mix(in oklab, var(--cc-accent) 45%, transparent); }
.cc-status-card[data-status-tone="success"] .cc-status-card-mark { color: var(--cc-success); border-color: color-mix(in oklab, var(--cc-success) 45%, transparent); }
.cc-status-card[data-status-tone="warning"] .cc-status-card-mark { color: var(--cc-warning); border-color: color-mix(in oklab, var(--cc-warning) 45%, transparent); }
.cc-status-card[data-status-tone="danger"] .cc-status-card-mark { color: var(--cc-danger); border-color: color-mix(in oklab, var(--cc-danger) 45%, transparent); }
.cc-status-card-text { display: flex; flex-direction: column; gap: var(--cc-space-xs); min-width: 0; }
.cc-status-card-label { margin: 0; display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-xs) var(--cc-space-sm); }
.cc-status-card-value { font-weight: 600; color: var(--cc-text); overflow-wrap: anywhere; }
.cc-status-card-detail { margin: 0; font-size: var(--cc-text-body-sm); color: var(--cc-text-muted); overflow-wrap: anywhere; }
.cc-status-card-asof { margin: 0; }
.cc-progress-subject { margin: 0; font-size: var(--cc-text-body-sm); color: var(--cc-text); overflow-wrap: anywhere; }
.cc-progress-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-xs) var(--cc-space-sm); }
.cc-progress-track {
  flex: 1 1 160px; height: 8px; border-radius: var(--cc-radius-pill); overflow: hidden;
  background: color-mix(in oklab, var(--cc-text-muted) 22%, transparent);
}
.cc-progress-fill { display: block; height: 100%; background: var(--cc-accent); border-radius: inherit; }
.cc-progress-figure { font-size: var(--cc-text-label); color: var(--cc-text); font-variant-numeric: tabular-nums; }
/* Named apart from the composer's .cc-steps plan list, whose later layer would otherwise restyle these. */
.cc-progress-steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
.cc-progress-step {
  display: flex; align-items: flex-start; gap: var(--cc-space-sm); padding: var(--cc-space-xs) 0;
  border-bottom: var(--cc-line, 1px solid) var(--cc-border);
}
.cc-progress-step:last-child { border-bottom: none; }
.cc-progress-step-mark {
  flex: none; display: inline-grid; place-items: center; width: 22px; height: 22px; border-radius: var(--cc-radius-pill);
  font-size: var(--cc-text-label); font-weight: 700; color: var(--cc-text-muted); border: var(--cc-line, 1px solid) var(--cc-border);
}
.cc-progress-step[data-step-status="done"] .cc-progress-step-mark { color: var(--cc-success); border-color: color-mix(in oklab, var(--cc-success) 45%, transparent); }
.cc-progress-step[data-step-status="current"] .cc-progress-step-mark { color: var(--cc-accent); border-color: var(--cc-accent); }
.cc-progress-step[data-step-status="failed"] .cc-progress-step-mark { color: var(--cc-danger); border-color: color-mix(in oklab, var(--cc-danger) 45%, transparent); }
.cc-progress-step-text { flex: 1 1 auto; display: flex; flex-direction: column; min-width: 0; }
.cc-progress-step-label { font-size: var(--cc-text-body-sm); color: var(--cc-text); overflow-wrap: anywhere; }
.cc-progress-step[data-step-status="current"] .cc-progress-step-label { font-weight: 600; }
.cc-progress-step[data-step-status="skipped"] .cc-progress-step-label { color: var(--cc-text-muted); }
.cc-progress-step-detail { font-size: var(--cc-text-label); color: var(--cc-text-muted); overflow-wrap: anywhere; }
.cc-progress-step-status { flex: none; font-size: var(--cc-text-label); color: var(--cc-text-muted); }
.cc-progress-step[data-step-status="failed"] .cc-progress-step-status { color: var(--cc-danger); }
/* Its own grid rather than .cc-fields, whose columns the later panels layer sets and would win over these.
   Sized by the card's own width, not the window's: a details card in one column of a layout grid is narrow on a wide
   screen. Labels take at most 40% so a long one wraps instead of pushing the values into a sliver, and a card too
   narrow for two readable columns puts each value under its label. */
.cc-details-box { container-type: inline-size; min-width: 0; }
.cc-details { display: grid; grid-template-columns: fit-content(40%) minmax(0, 1fr); gap: var(--cc-space-xs) var(--cc-space-md); margin: 0; }
.cc-details dt { color: var(--cc-text-muted); min-width: 0; }
.cc-details dd { margin: 0; min-width: 0; }
/* Each pair is a row of the parent grid, so a label and its value line up whatever their lengths. */
.cc-details-row { display: contents; }
.cc-details dt, .cc-details dd { overflow-wrap: anywhere; font-size: var(--cc-text-body-sm); }
@container (max-width: 360px) {
  .cc-details { grid-template-columns: minmax(0, 1fr); row-gap: 0; }
  .cc-details dd { margin-bottom: var(--cc-space-sm); }
}

/* Pin shelf */
.cc-pins {
  max-width: var(--cc-conversation-max-width); margin: 0 auto; width: 100%;
  padding: 0 var(--cc-space-lg) var(--cc-space-sm);
  display: flex; gap: var(--cc-space-sm); flex-wrap: wrap;
}
.cc-pin {
  display: flex; align-items: center; gap: var(--cc-space-sm);
  border: var(--cc-line, 1px solid) var(--cc-border); background: var(--cc-card);
  border-radius: var(--cc-radius-pill); padding: var(--cc-space-xs) var(--cc-space-sm);
  font-size: var(--cc-text-label);
}
.cc-pin button { background: none; border: none; color: var(--cc-text-muted); cursor: pointer; font: inherit; padding: 0 2px; }
.cc-pin button:hover { color: var(--cc-text); }
/*
 * An open view can be taller than the window, and the shell does not scroll. So the view scrolls in the room that is
 * left, and the conversation above it and the composer below it stay on screen: they are how it is changed in words.
 */
.cc-pin-expanded {
  max-width: var(--cc-conversation-max-width); margin: 0 auto var(--cc-space-sm); width: 100%;
  padding: var(--cc-space-xxs) var(--cc-space-lg);
  border-block-start: var(--cc-line, 1px solid) var(--cc-border);
  flex: 0 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain;
}
.cc-body:has(> .cc-pin-expanded) > .cc-scroll { min-height: min(30%, 12rem); }
.cc-body:has(> .cc-pin-expanded) > .cc-composer-wrap { flex: none; }

/*
 * Terminal card. The xterm.js rules it needs are carried here rather than imported from the package's stylesheet,
 * so both hosts get them from the one stylesheet this package owns, and its durations are the motion tokens.
 */
.cc-terminal-heading { display: flex; align-items: baseline; gap: var(--cc-space-sm); min-width: 0; }
.cc-terminal-cwd { font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-mono-sm); color: var(--cc-text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.cc-terminal-line { margin: 0; }
.cc-terminal-line code { font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-mono-sm); overflow-wrap: anywhere; }
.cc-terminal-label { color: var(--cc-text-muted); font-size: var(--cc-text-label); }
.cc-terminal-viewing { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--cc-space-sm); margin: 0; padding: var(--cc-space-xs) var(--cc-space-md); font-size: var(--cc-text-label); color: var(--cc-warning); border-bottom: var(--cc-line, 1px solid) var(--cc-border); }
.cc-terminal-frame { position: relative; background: var(--cc-code); padding: var(--cc-space-xs) var(--cc-space-sm); }
.cc-terminal-frame:focus-within { outline: 2px solid var(--cc-focus); outline-offset: -2px; }
.cc-terminal-screen { height: 300px; overflow: hidden; }
.cc-terminal[data-expanded="true"] .cc-terminal-screen { height: 560px; }
@media (max-width: 640px) { .cc-terminal-screen { height: 240px; } .cc-terminal[data-expanded="true"] .cc-terminal-screen { height: 420px; } }
.cc-terminal-overlay { position: absolute; inset: 0; margin: 0; display: grid; place-items: center; color: var(--cc-text-muted); font-size: var(--cc-text-label); pointer-events: none; }
.cc-terminal-status { padding: 0 var(--cc-space-md); }
.cc-terminal-status p { margin: var(--cc-space-xs) 0 0; }
.cc-terminal-actions { padding: var(--cc-space-sm) var(--cc-space-md); align-items: center; }
.cc-terminal-hint { margin-left: auto; font-size: var(--cc-text-meta); color: var(--cc-text-tertiary); }
.cc-terminal-panel {
  border-top: var(--cc-line, 1px solid) var(--cc-border);
  padding: var(--cc-space-sm) var(--cc-space-md) var(--cc-space-md);
  display: flex; flex-direction: column; gap: var(--cc-space-sm);
  max-height: 360px; overflow-y: auto;
  animation: cc-enter var(--cc-motion-enter) var(--cc-motion-bounce) both;
}
.cc-terminal-panel-head { display: flex; align-items: center; justify-content: space-between; gap: var(--cc-space-sm); }
.cc-terminal-panel h3 { margin: 0; font-size: var(--cc-text-label); font-weight: 600; }
.cc-terminal-panel h3:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }
.cc-terminal-panel h4 { margin: 0 0 var(--cc-space-xs); font-size: var(--cc-text-label); font-weight: 500; color: var(--cc-text-muted); }
.cc-terminal-panel ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--cc-space-xs); }
.cc-terminal-panel li { display: flex; align-items: center; justify-content: space-between; gap: var(--cc-space-sm); padding: var(--cc-space-xs) 0; border-bottom: var(--cc-line, 1px solid) var(--cc-border); }
.cc-terminal-panel-main { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px var(--cc-space-sm); min-width: 0; }
.cc-terminal-panel-main code { font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-mono-sm); overflow-wrap: anywhere; }
.cc-terminal-panel-meta { font-size: var(--cc-text-meta); color: var(--cc-text-muted); overflow-wrap: anywhere; }
.cc-terminal-panel-actions { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; flex-shrink: 0; max-width: 45%; text-align: end; }

/* xterm.js core */
.xterm { cursor: text; position: relative; user-select: none; -webkit-user-select: none; }
.xterm.focus, .xterm:focus { outline: none; }
.xterm .xterm-helpers { position: absolute; top: 0; z-index: 5; }
.xterm .xterm-helper-textarea { padding: 0; border: 0; margin: 0; position: absolute; opacity: 0; left: -9999em; top: 0; width: 0; height: 0; z-index: -5; white-space: nowrap; overflow: hidden; resize: none; }
.xterm .composition-view { background: var(--cc-code); color: var(--cc-text); display: none; position: absolute; white-space: nowrap; z-index: 1; }
.xterm .composition-view.active { display: block; }
.xterm .xterm-viewport { background-color: var(--cc-code); overflow-y: scroll; cursor: default; position: absolute; right: 0; left: 0; top: 0; bottom: 0; }
.xterm .xterm-screen { position: relative; }
.xterm .xterm-screen canvas { position: absolute; left: 0; top: 0; }
.xterm-char-measure-element { display: inline-block; visibility: hidden; position: absolute; top: 0; left: -9999em; line-height: normal; }
.xterm.enable-mouse-events { cursor: default; }
.xterm.xterm-cursor-pointer, .xterm .xterm-cursor-pointer { cursor: pointer; }
.xterm.column-select.focus { cursor: crosshair; }
.xterm .xterm-accessibility:not(.debug), .xterm .xterm-message { position: absolute; left: 0; top: 0; bottom: 0; right: 0; z-index: 10; color: transparent; pointer-events: none; }
.xterm .xterm-accessibility-tree:not(.debug) *::selection { color: transparent; }
.xterm .xterm-accessibility-tree { font-family: monospace; user-select: text; white-space: pre; }
.xterm .xterm-accessibility-tree > div { transform-origin: left; width: fit-content; }
.xterm .live-region { position: absolute; left: -9999px; width: 1px; height: 1px; overflow: hidden; }
.xterm-dim { opacity: 1 !important; }
.xterm-underline-1 { text-decoration: underline; }
.xterm-underline-2 { text-decoration: double underline; }
.xterm-underline-3 { text-decoration: wavy underline; }
.xterm-underline-4 { text-decoration: dotted underline; }
.xterm-underline-5 { text-decoration: dashed underline; }
.xterm-overline { text-decoration: overline; }
.xterm-overline.xterm-underline-1 { text-decoration: overline underline; }
.xterm-overline.xterm-underline-2 { text-decoration: overline double underline; }
.xterm-overline.xterm-underline-3 { text-decoration: overline wavy underline; }
.xterm-overline.xterm-underline-4 { text-decoration: overline dotted underline; }
.xterm-overline.xterm-underline-5 { text-decoration: overline dashed underline; }
.xterm-strikethrough { text-decoration: line-through; }
.xterm-screen .xterm-decoration-container .xterm-decoration { z-index: 6; position: absolute; }
.xterm-screen .xterm-decoration-container .xterm-decoration.xterm-decoration-top-layer { z-index: 7; }
.xterm-decoration-overview-ruler { z-index: 8; position: absolute; top: 0; right: 0; pointer-events: none; }
.xterm-decoration-top { z-index: 2; position: relative; }
.xterm .xterm-scrollable-element > .scrollbar { cursor: default; }
.xterm .xterm-scrollable-element > .scrollbar > .slider { background: color-mix(in oklab, var(--cc-text-muted) 40%, transparent); border-radius: var(--cc-radius-pill); }
.xterm .xterm-scrollable-element > .visible { opacity: 1; background: transparent; transition: opacity var(--cc-motion-micro) var(--cc-motion-easing); z-index: 11; }
.xterm .xterm-scrollable-element > .invisible { opacity: 0; pointer-events: none; }
.xterm .xterm-scrollable-element > .invisible.fade { transition: opacity var(--cc-motion-exit) var(--cc-motion-easing); }
.xterm .xterm-scrollable-element > .shadow { position: absolute; display: none; }
}
`;
