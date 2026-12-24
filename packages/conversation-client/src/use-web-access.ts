import { useCallback, useEffect, useRef, useState } from "react";

import { type WebAccessPhase, askWebAccess, browserLabel, signInWithCode } from "./web-access.ts";

export interface WebAccess {
  phase: WebAccessPhase;
  /** Trade a code the person typed. The answer, a refusal included, is the next `phase`. */
  signIn: (code: string) => Promise<void>;
  /** Ask the node again: the person pressed "try again". */
  recheck: () => void;
  /** This browser's session is over: signed out from here, or refused by the node, which is then asked why. */
  ended: (why?: "signed-out") => void;
}

const RETRY_FIRST_MS = 2_000;
const RETRY_MAX_MS = 30_000;
/** Where a tab tells this browser's others that its owner left. */
const LEFT_CHANNEL = "clarkcant.web-session.left";

/**
 * Whether this browser is signed in to the node that served this page, kept current.
 *
 * `enabled` is false for a page that has another way in (a desktop window's bridge, a node token): nothing is asked, and
 * the answer stays `absent`. `code` is the one the page was opened with; it is traded once, whatever else re-renders.
 *
 * A signed-in page keeps its phase, the same object, for as long as the node agrees: the client is built from it, and a
 * new one would mount the conversation again. A node that stops answering does not sign anybody out.
 */
export function useWebAccess(input: { enabled: boolean; code: string | undefined }): WebAccess {
  const { enabled, code } = input;
  const [phase, setPhase] = useState<WebAccessPhase>(enabled ? { kind: "checking" } : { kind: "absent" });
  const asking = useRef(false);
  const opened = useRef(false);

  const settle = useCallback((next: WebAccessPhase): void => {
    setPhase((current) => {
      // Signing out takes the cookie away, so the node no longer knows why; this page does.
      if (current.kind === "signed-out" && next.kind === "signed-out" && next.ended === "none") return current;
      if (current.kind !== "signed-in") return next;
      if (next.kind === "unreachable") return current;
      return next.kind === "signed-in" && next.proof === current.proof ? current : next;
    });
  }, []);

  const recheck = useCallback((): void => {
    // Every request a page has open is refused at once when its session ends. One question answers for all of them.
    if (asking.current) return;
    asking.current = true;
    void askWebAccess({ origin: window.location.origin })
      .then(settle)
      .finally(() => {
        asking.current = false;
      });
  }, [settle]);

  const signIn = useCallback(async (typed: string): Promise<void> => {
    setPhase(
      await signInWithCode({ origin: window.location.origin, code: typed, label: browserLabel(window.navigator.userAgent) }),
    );
  }, []);

  useEffect(() => {
    // Once, however many times this effect runs: a code answers the first time only.
    if (!enabled || opened.current) return;
    opened.current = true;
    if (code === undefined) recheck();
    else void signIn(code);
  }, [code, enabled, recheck, signIn]);

  /* A node that is still starting, or a connection that dropped, is asked again until it answers. */
  const unreachable = phase.kind === "unreachable";
  useEffect(() => {
    if (!unreachable) return;
    let delay = RETRY_FIRST_MS;
    let timer: ReturnType<typeof setTimeout>;
    const again = (): void => {
      if (!document.hidden) recheck();
      delay = Math.min(delay * 2, RETRY_MAX_MS);
      timer = setTimeout(again, delay);
    };
    timer = setTimeout(again, delay);
    return () => clearTimeout(timer);
  }, [recheck, unreachable]);

  /*
   * The cookie goes for every tab at once, and to a page without one the node cannot say why. So the tab where the person
   * left says it to the others: what they hold is let go of as well, and not kept as after a session that ran out.
   */
  const left = useRef<BroadcastChannel>(undefined);
  useEffect(() => {
    if (!enabled || typeof BroadcastChannel !== "function") return;
    const channel = new BroadcastChannel(LEFT_CHANNEL);
    channel.onmessage = () => setPhase((current) => (current.kind === "signed-in" || current.kind === "signed-out" ? { kind: "signed-out", ended: "signed-out" } : current));
    left.current = channel;
    return () => {
      left.current = undefined;
      channel.close();
    };
  }, [enabled]);

  const ended = useCallback(
    (why?: "signed-out"): void => {
      if (why === undefined) return recheck();
      left.current?.postMessage(why);
      setPhase({ kind: "signed-out", ended: why });
    },
    [recheck],
  );

  return { phase, signIn, recheck, ended };
}
