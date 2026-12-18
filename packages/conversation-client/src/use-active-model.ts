import { useEffect, useState } from "react";

import type { GatewayClient } from "./api.ts";

/** The model the next turn runs, as the node reports it. */
export interface ActiveModel {
  provider: string;
  id: string;
  /** Absent when the node names no thinking level, so sessions use pi's own default. */
  thinkingLevel?: string;
}

/**
 * The model the next turn runs, for the composer's statusline.
 *
 * Read from the node rather than remembered from Settings, because the node is what decides: a pick, the pool hotkey
 * and the environment all end there. Read again whenever this page changes the model and when the window comes back
 * into focus, since another surface (the CLI, a phone) may have changed it meanwhile. `undefined` is "not read yet".
 * A null model also leaves the statusline blank, but the node identity is available.
 */
export function useActiveModel(client: GatewayClient) {
  const [active, setActive] = useState<{ client: GatewayClient; nodeId: string; model: ActiveModel | null }>();

  useEffect(() => {
    let live = true;
    const read = (): void => {
      client
        .node()
        .then((node) => {
          if (!live) return;
          setActive({ client, nodeId: node.nodeId, model: node.model });
        })
        // A statusline that cannot be read keeps what it last showed; the conversation itself is unaffected.
        .catch(() => undefined);
    };
    read();
    const stop = client.onModelChange(read);
    window.addEventListener("focus", read);
    return () => {
      live = false;
      stop();
      window.removeEventListener("focus", read);
    };
  }, [client]);

  // Never reuse the previous gateway’s identity during a reconnect.
  return active?.client === client ? active : undefined;
}
