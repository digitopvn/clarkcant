import { useEffect, useState } from "react";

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
  const [lists, setLists] = useState<PhoneLists & { client: GatewayClient }>();
  useEffect(() => {
    let started = 0;
    let finished = 0;
    const look = (): void => {
      if (document.visibilityState !== "visible") return;
      const mine = ++started;
      // A newer request may still be in flight when a slow one returns. Only a newer answer supersedes it.
      Promise.all([client.work(), client.inbox()]).then(
        ([work, { waiting }]) => {
          if (mine <= finished) return;
          finished = mine;
          setLists({ client, read: { work, waiting, at: new Date().toISOString() }, away: false });
        },
        () => {
          if (mine <= finished) return;
          finished = mine;
          setLists((current) => ({ client, read: current?.client === client ? current.read : undefined, away: true }));
        },
      );
    };
    look();
    const timer = setInterval(look, READ_MS);
    const again = ["focus", "online", "offline"] as const;
    for (const name of again) window.addEventListener(name, look);
    document.addEventListener("visibilitychange", look);
    return () => {
      finished = started;
      clearInterval(timer);
      for (const name of again) window.removeEventListener(name, look);
      document.removeEventListener("visibilitychange", look);
    };
  }, [client]);
  return lists?.client === client ? lists : { read: undefined, away: false };
}
