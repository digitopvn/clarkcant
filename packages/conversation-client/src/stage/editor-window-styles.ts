/**
 * A widget opened to be worked in takes the stage.
 *
 * Editors such as a design canvas, a deck or a document need the room, and the Orb's hero would leave them a strip a few
 * lines high. So while a framed widget or a dashboard is open and the chat is closed, the hero steps aside (the Orb stays
 * in the command bar), the turn's own words and any approval stay above in a short scrolling strip, and the open surface
 * gets the rest.
 */
const OPENED = '.cc-shell[data-experience="stage"][data-stage-chat="closed"] .cc-body:has(> .cc-pin-expanded :is(.cc-widget-frame, [data-dashboard-host]))';

export const EDITOR_WINDOW_CSS = `
${OPENED} > .cc-onstage-top { display: none; }
${OPENED} > .cc-scroll { flex: 0 1 auto; min-height: 0; max-height: 14vh; margin-top: 0; }
${OPENED} > .cc-pin-expanded {
  flex: 1 1 auto; width: calc(100% - 32px); max-width: 1376px; box-sizing: border-box; margin: 8px auto 0; padding: 12px;
  border: 1px solid var(--cc-border); border-radius: 26px; background: var(--cc-stage-surface); box-shadow: var(--cc-stage-shadow);
  min-height: 0; overflow: auto;
}
${OPENED} > .cc-composer-wrap { margin-top: 0; padding-top: 8px; }
`;
