import type { PinRefreshAnswer } from "@clarkcant/contracts";

/** How long to wait before asking again after the node could not be reached. */
const RETRY_MS = 60_000;
/** The shortest wait between two asks, whatever the node answers. */
const MIN_WAIT_MS = 1_000;

export interface PinnedRefreshDeps {
  /** Ask the node whether the view may be read again now. */
  ask: () => Promise<PinRefreshAnswer>;
  /** Read the view again; answers whether that worked. */
  read: () => Promise<boolean>;
  /** Whether the page is being looked at. A hidden page asks for nothing. */
  visible: () => boolean;
  /** Called when the page is shown again. Returns how to stop listening. */
  onShown: (callback: () => void) => () => void;
  schedule: (callback: () => void, delayMs: number) => () => void;
}

/**
 * Keep one on-screen pinned view up to date, at the pace the node allows. Returns how to stop.
 *
 * Every read is asked for first, so the bound is the node's and not this timer's. While the page is hidden nothing is
 * scheduled; showing it again asks once.
 */
export function startPinnedRefresh(deps: PinnedRefreshDeps): () => void {
  let stopped = false;
  let asking = false;
  let cancel: (() => void) | undefined;

  const later = (delayMs: number): void => {
    cancel?.();
    cancel = deps.schedule(() => void turn(), Math.max(delayMs, MIN_WAIT_MS));
  };

  const turn = async (): Promise<void> => {
    if (stopped || asking || !deps.visible()) return;
    asking = true;
    cancel?.();
    cancel = undefined;
    try {
      const answer = await deps.ask();
      if (stopped) return;
      if (answer.allowed) await deps.read();
      // No wait given means the grant is gone: there is nothing left to ask.
      if (!stopped && answer.nextInMs !== undefined) later(answer.nextInMs);
    } catch {
      if (!stopped) later(RETRY_MS);
    } finally {
      asking = false;
    }
  };

  const unlisten = deps.onShown(() => void turn());
  void turn();
  return () => {
    stopped = true;
    cancel?.();
    unlisten();
  };
}

/** The page's own visibility and timers. */
export function pagePinnedRefresh(ask: PinnedRefreshDeps["ask"], read: PinnedRefreshDeps["read"]): () => void {
  return startPinnedRefresh({
    ask,
    read,
    visible: () => document.visibilityState === "visible",
    onShown: (callback) => {
      const listener = (): void => {
        if (document.visibilityState === "visible") callback();
      };
      document.addEventListener("visibilitychange", listener);
      return () => document.removeEventListener("visibilitychange", listener);
    },
    schedule: (callback, delayMs) => {
      const timer = setTimeout(callback, delayMs);
      return () => clearTimeout(timer);
    },
  });
}
