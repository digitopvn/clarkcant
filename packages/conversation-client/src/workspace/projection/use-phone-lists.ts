import { useCallback, useEffect, useRef, useState } from "react";

import type { WaitingItem, WorkEntry } from "@clarkcant/contracts";

import type { GatewayClient } from "../../api.ts";

/** How often the lists are read while the phone shows them. */
const READ_MS = 5_000;

export interface PhoneLists {
  /** `undefined` until the node has answered once. */
  read: { work: readonly WorkEntry[]; waiting: readonly WaitingItem[]; at: string } | undefined;
  /** The last try did not reach the node, so what is shown is what it said at `read.at`. */
  away: boolean;
}

/** What the node is working on and what waits for the person, read again while the page can be seen and when it comes back. */
export function usePhoneLists(client: GatewayClient): PhoneLists {
  const [lists, setLists] = useState<PhoneLists>({ read: undefined, away: false });
  const latest = useRef(client);
  latest.current = client;
  const turn = useRef(0);
  const look = useCallback((): void => {
    if (document.visibilityState !== "visible") return;
    const mine = ++turn.current;
    Promise.all([latest.current.work(), latest.current.inbox()]).then(
      ([work, { waiting }]) => {
        if (mine === turn.current) setLists({ read: { work, waiting, at: new Date().toISOString() }, away: false });
      },
      () => {
        if (mine === turn.current) setLists((current) => ({ ...current, away: true }));
      },
    );
  }, []);
  useEffect(() => {
    look();
    const timer = setInterval(look, READ_MS);
    const again = ["focus", "online", "offline"] as const;
    for (const name of again) window.addEventListener(name, look);
    document.addEventListener("visibilitychange", look);
    return () => {
      turn.current += 1;
      clearInterval(timer);
      for (const name of again) window.removeEventListener(name, look);
      document.removeEventListener("visibilitychange", look);
    };
  }, [client, look]);
  return lists;
}
