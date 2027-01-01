import { useCallback, useEffect, useRef, useState } from "react";

import type { WaitingItem, WorkEntry } from "@clarkcant/contracts";

import type { GatewayClient } from "../../api.ts";
import { useNodeEvents } from "../../use-node-events.ts";

export interface PhoneLists {
  /** `undefined` until the node has answered once. */
  read: { work: readonly WorkEntry[]; waiting: readonly WaitingItem[]; at: string } | undefined;
  /** The last try did not reach the node, so what is shown is what it said at `read.at`. */
  away: boolean;
}

/** What the node is working on and what waits for the person, read again while the page can be seen and when it comes back. */
export function usePhoneLists(client: GatewayClient): PhoneLists {
  const [lists, setLists] = useState<PhoneLists & { client: GatewayClient }>();
  const order = useRef({ started: 0, finished: 0 });
  const look = useCallback(
    async (live: () => boolean = () => true): Promise<void> => {
      if (document.visibilityState !== "visible") return;
      const mine = ++order.current.started;
      // A newer request may still be in flight when a slow one returns. Only a newer answer supersedes it.
      await Promise.all([client.work(), client.inbox()]).then(
        ([work, { waiting }]) => {
          if (!live() || mine <= order.current.finished) return;
          order.current.finished = mine;
          setLists({ client, read: { work, waiting, at: new Date().toISOString() }, away: false });
        },
        (cause: unknown) => {
          if (!live() || mine <= order.current.finished) return;
          order.current.finished = mine;
          setLists((current) => ({ client, read: current?.client === client ? current.read : undefined, away: true }));
          throw cause;
        },
      );
    },
    [client],
  );
  useNodeEvents(client, { topics: ["work.changed", "inbox.changed"], load: look });
  useEffect(() => {
    let here = true;
    const again = (): void => void look(() => here).catch(() => undefined);
    const names = ["focus", "online", "offline"] as const;
    for (const name of names) window.addEventListener(name, again);
    document.addEventListener("visibilitychange", again);
    return () => {
      here = false;
      for (const name of names) window.removeEventListener(name, again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [look]);
  return lists?.client === client ? lists : { read: undefined, away: false };
}
