import { handleRequestAs } from "./gateway.ts";
import { type NodeEventHub, nodeEventHub } from "./node-events.ts";
import type { NodeServices } from "./services.ts";

/** The node's hub, reading what only time changes through the same routes a person reads it by. */
export function openNodeEventHub(services: NodeServices): NodeEventHub {
  return nodeEventHub({
    services,
    read: async (path) => {
      const answer = await handleRequestAs({ services }, { kind: "owner-token" }, { method: "GET", path, query: {}, headers: {}, body: "" });
      return answer.status === 200 ? answer.body : undefined;
    },
  });
}
