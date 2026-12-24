/**
 * The computer was locked or put to sleep, as the desktop shell reports it.
 *
 * A page cannot see either, so in a browser and in an older shell nothing here ever happens, and nothing is claimed.
 * What listens stops the microphone and the sound. Nothing here starts them again: the person does.
 */

import { desktopAwaySchema } from "@clarkcant/contracts";

import { desktopBridge } from "./desktop-compact.ts";

interface Watch {
  away: boolean;
  stops: Set<() => void>;
}

/** One subscription for each shell, kept for as long as the page: whether it is locked now is asked at any moment. */
const watches = new WeakMap<object, Watch>();

function watchOf(scope: unknown): Watch | undefined {
  const bridge = desktopBridge(scope) as { onAway?: (callback: (payload: unknown) => void) => unknown } | undefined;
  if (bridge?.onAway === undefined) return undefined;
  const known = watches.get(bridge);
  if (known !== undefined) return known;
  const watch: Watch = { away: false, stops: new Set() };
  watches.set(bridge, watch);
  bridge.onAway((payload) => {
    const message = desktopAwaySchema.safeParse(payload);
    const was = watch.away;
    watch.away = message.success && message.data.away;
    // A message this page cannot read is from another version of the shell. Stopping is the side to be wrong on.
    if (!message.success || (watch.away && !was)) for (const stop of [...watch.stops]) stop();
  });
  return watch;
}

/** Hear once each time the person leaves the computer. Returns the unsubscribe. */
export function onDesktopAway(stop: () => void, scope: unknown = globalThis): () => void {
  const watch = watchOf(scope);
  watch?.stops.add(stop);
  return () => void watch?.stops.delete(stop);
}

/** Whether the computer is locked or asleep now, as far as the shell said. Always false in a browser. */
export const desktopIsAway = (scope: unknown = globalThis): boolean => watchOf(scope)?.away === true;
