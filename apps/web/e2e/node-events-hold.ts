import type { Page } from "@playwright/test";

/**
 * Keep the node's "this changed" from reaching the page for a moment, so a press lands on a screen that has not heard
 * yet. A page is told within a fraction of a second, which no real press can be relied on to beat. Call before the
 * page is loaded. What is held back is delivered, in order, on release.
 */
export async function holdNodeEvents(page: Page): Promise<{ hold(): void; release(): void }> {
  let held: (() => void)[] | undefined;
  await page.routeWebSocket(/\/ws$/u, (socket) => {
    socket.connectToServer().onMessage((message) => {
      const send = (): void => socket.send(message);
      if (held !== undefined && String(message).includes('"type":"node-event"')) held.push(send);
      else send();
    });
  });
  return {
    hold() {
      held ??= [];
    },
    release() {
      const waiting = held ?? [];
      held = undefined;
      for (const send of waiting) send();
    },
  };
}
