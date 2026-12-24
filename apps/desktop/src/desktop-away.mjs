/**
 * Whether anybody is at this computer: its screen is locked, it sleeps, or another person's session is in front.
 *
 * The page is told because it holds the microphone and plays Clark's voice, and a page cannot see any of the three. Not
 * every system reports each one: Electron has no lock signal on Linux, where only sleep is told.
 */

const DESKTOP_AWAY_VERSION = 1;

/** What the system says when the person leaves, and when that is over. */
const SIGNALS = Object.freeze([
  ["lock-screen", "unlock-screen"],
  ["suspend", "resume"],
  ["user-did-resign-active", "user-did-become-active"],
]);

/**
 * Tell each change. Awake is not enough while the screen is still locked, so each reason ends on its own.
 *
 * @param {{ on: (event: string, listener: () => void) => unknown, off: (event: string, listener: () => void) => unknown }} monitor
 * @param {(message: { version: number, away: boolean }) => void} tell the shape is `desktopAwaySchema` in the contracts
 * @returns {() => void} stops watching
 */
export function watchAway(monitor, tell) {
  const reasons = new Set();
  const listeners = SIGNALS.flatMap(([left, back]) => {
    const say = (change) => () => {
      change();
      tell({ version: DESKTOP_AWAY_VERSION, away: reasons.size > 0 });
    };
    return [[left, say(() => reasons.add(left))], [back, say(() => reasons.delete(left))]];
  });
  for (const [event, listener] of listeners) monitor.on(event, listener);
  return () => {
    for (const [event, listener] of listeners) monitor.off(event, listener);
  };
}
