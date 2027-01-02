/**
 * A widget opened to be worked in takes the stage.
 *
 * Editors such as a design canvas, a deck or a document need the room, and the Orb's hero would leave them a strip a few
 * lines high. So while a framed widget or a dashboard is open and the chat is closed, the hero steps aside (the header
 * keeps the Orb's mark), the turn's own words stay above in a short scrolling strip, and the open surface gets the rest.
 * A card waiting for the person is the exception: it is read in full first.
 */
const OPENED = '.cc-shell[data-experience="stage"][data-stage-chat="closed"] .cc-body:has(> .cc-pin-expanded :is(.cc-widget-frame, [data-dashboard-host]))';
/** The same while a card waits for the person: the card has the room first, and the open surface what is left. */
const HELD = OPENED.replace('[data-stage-chat="closed"]', '[data-stage-chat="closed"][data-stage-card]');

export const EDITOR_WINDOW_CSS = `
${OPENED} > .cc-onstage-top { display: none; }
${OPENED} > .cc-scroll { flex: 0 1 auto; min-height: 0; max-height: 14vh; margin-top: 0; }
${OPENED} > .cc-pin-expanded {
  flex: 1 1 auto; width: calc(100% - 32px); max-width: 1376px; box-sizing: border-box; margin: 8px auto 0; padding: 12px;
  border: 1px solid var(--cc-border); border-radius: 26px; background: var(--cc-stage-surface); box-shadow: var(--cc-stage-shadow);
  min-height: 0; overflow: auto;
}
${OPENED} > .cc-composer-wrap { margin-top: 0; padding-top: 8px; }
${HELD} > .cc-scroll { flex: 0 1 auto; max-height: none; }
${HELD} > .cc-pin-expanded { flex: 1 1 0; }
`;
