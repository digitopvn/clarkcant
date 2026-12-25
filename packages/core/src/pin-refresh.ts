import type { Instant } from "@clarkcant/contracts";
import { transaction } from "@clarkcant/storage";

import { BOUNDED_INTERVAL_MS, decidePoll, type PollPolicy } from "./consent.ts";
import type { WidgetDeps } from "./widget-service.ts";

/**
 * Turn a pinned view's standing refresh on or off.
 *
 * `bounded-interval` is the person's standing grant to read the view again while it is on screen; `on-open` takes it
 * back, and the view is then read only when it is opened. Neither starts a task or a subscription of its own.
 */
export function setPinRefreshPolicy(
  deps: WidgetDeps,
  input: { conversationId: string; pinId: string; refreshPolicy: "on-open" | "bounded-interval" },
): boolean {
  const result = deps.db
    .prepare("UPDATE pins SET refresh_policy = ? WHERE pin_id = ? AND conversation_id = ?")
    .run(input.refreshPolicy, input.pinId, input.conversationId);
  return Number(result.changes) > 0;
}

/**
 * Ask whether a pinned view may be read again on its own, and count it if so. `undefined` when there is no such pin.
 *
 * The decision is `decidePoll`'s. The time of the last allowed read is kept on the pin, so reloading the page or
 * opening a second window does not earn an extra one. `nextInMs` is relative, so a client whose clock differs from
 * this machine's still waits the right time; it is absent when the view is not to ask again at all.
 */
export function pollPinnedView(
  deps: WidgetDeps,
  input: { conversationId: string; pinId: string; offscreen: boolean },
): { allowed: boolean; nextInMs?: number } | undefined {
  return transaction(deps.db, () => {
    const row = deps.db
      .prepare("SELECT refresh_policy, last_polled_at FROM pins WHERE pin_id = ? AND conversation_id = ?")
      .get(input.pinId, input.conversationId) as { refresh_policy: string; last_polled_at: string | null } | undefined;
    if (row === undefined) return undefined;
    // Without the standing grant nothing is refreshed on a timer, however the view asks.
    if (row.refresh_policy !== "bounded-interval") return { allowed: false };
    const now = deps.now();
    const decision = decidePoll(
      { now: () => now },
      {
        policy: row.refresh_policy satisfies PollPolicy,
        offscreen: input.offscreen,
        ...(row.last_polled_at === null ? {} : { lastPolledAt: row.last_polled_at as Instant }),
      },
    );
    if (!decision.allowed) return { allowed: false, nextInMs: Math.max(0, Date.parse(decision.retryAfter) - Date.parse(now)) };
    deps.db.prepare("UPDATE pins SET last_polled_at = ? WHERE pin_id = ?").run(now, input.pinId);
    return { allowed: true, nextInMs: BOUNDED_INTERVAL_MS };
  });
}
