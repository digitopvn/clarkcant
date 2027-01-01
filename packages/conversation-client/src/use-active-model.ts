import { useEffect, useState } from "react";

import { FIRST_RESPONSE_TIMEOUT_MS, type GatewayClient } from "./api.ts";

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
  const [active, setActive] = useState<{ client: GatewayClient; nodeId: string | undefined; label?: string; model: ActiveModel | null }>();

  useEffect(() => {
    let live = true;
    const unavailable = () => {
      if (!live) return;
      setActive((previous) => previous?.client === client ? previous : { client, nodeId: undefined, model: null });
    };
    // A failed or stalled initial read still leaves in-memory screenshot editing available.
    const timer = window.setTimeout(unavailable, FIRST_RESPONSE_TIMEOUT_MS);
    const read = (): void => {
      client
        .node()
        .then((node) => {
          if (!live) return;
          window.clearTimeout(timer);
          setActive({ client, nodeId: node.nodeId, label: node.label, model: node.model });
        })
        // A statusline that cannot be read keeps what it last showed; the conversation itself is unaffected.
        .catch(unavailable);
    };
    read();
    const stop = client.onModelChange(read);
    // A model chosen on another surface, such as the command line.
    const stopEvents = client.events.subscribe({ topics: ["model.changed"], onChange: read });
    window.addEventListener("focus", read);
    return () => {
      live = false;
      window.clearTimeout(timer);
      stop();
      stopEvents();
      window.removeEventListener("focus", read);
    };
  }, [client]);

  // Never reuse the previous gateway’s identity during a reconnect.
  return active?.client === client ? active : undefined;
}
