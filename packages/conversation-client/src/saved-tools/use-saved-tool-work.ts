import { useCallback, useEffect, useRef, useState } from "react";

import { savedToolRefusal, type Translate } from "./saved-tool-text.ts";

/**
 * One request at a time for a panel, and what became of the last one.
 *
 * A panel that is gone, or that has since been asked for something else, drops the answer. A failure is a sentence about
 * what did not happen; the caller may handle the refusals it can do something about and leave the rest to this.
 */
export interface SavedToolWork {
  busy: boolean;
  error: string | undefined;
  /** Answers the result, or `undefined` when it failed or nobody is waiting for it any more. */
  run<T>(task: () => Promise<T>, onRefused?: (cause: unknown) => boolean): Promise<T | undefined>;
  clearError(): void;
}

export function useSavedToolWork(t: Translate): SavedToolWork {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const turn = useRef(0);
  const said = useRef(t);
  said.current = t;
  useEffect(() => () => { turn.current += 1; }, []);

  const run = useCallback(async <T,>(task: () => Promise<T>, onRefused?: (cause: unknown) => boolean): Promise<T | undefined> => {
    const mine = ++turn.current;
    setBusy(true);
    setError(undefined);
    try {
      const result = await task();
      return turn.current === mine ? result : undefined;
    } catch (cause) {
      if (turn.current === mine && onRefused?.(cause) !== true) setError(savedToolRefusal(said.current, cause));
      return undefined;
    } finally {
      if (turn.current === mine) setBusy(false);
    }
  }, []);
  const clearError = useCallback(() => setError(undefined), []);
  return { busy, error, run, clearError };
}
