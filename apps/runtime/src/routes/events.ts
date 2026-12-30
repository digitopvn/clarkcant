import { NODE_EVENTS_VERSION, type NodeEventsReady, machineSurfaceOf } from "@clarkcant/contracts";

import { MAX_NODE_EVENT_STREAMS, type NodeEventHub, type NodeEventRecord } from "../node-events.ts";
import { type GatewayRequest, type GatewayResponse, SURFACE_HEADER, fail } from "./http.ts";

/**
 *   GET /events   what changed on this node, as Server-Sent Events, until the reader leaves
 *
 * The first frame is `ready`; every later one is named after its `type` and carries a cursor in `id`, which a reconnect
 * sends back as `Last-Event-ID`.
 */
export function handleEventsRoute(input: { request: GatewayRequest; hub: () => NodeEventHub }): GatewayResponse | undefined {
  const { request } = input;
  if (request.path !== "/events") return undefined;
  if (request.method !== "GET") return fail(405, "METHOD_NOT_ALLOWED", "events are read with GET");
  // `clarkcant api` waits for an answer that would never end; a program subscribes over `/ws`.
  if (machineSurfaceOf(request.headers[SURFACE_HEADER]) !== undefined) {
    return fail(403, "EVENT_STREAM_NOT_RELAYED", "a relayed request cannot hold the event stream; send a subscribe frame on /ws");
  }
  const header = request.headers["last-event-id"];
  const after = typeof header === "string" ? header : request.query["after"];

  return {
    status: 200,
    body: null,
    stream: {
      contentType: "text/event-stream",
      run: (send, _gone, closed) =>
        new Promise<void>((resolve) => {
          // A reader that can never be seen to leave would hold its place for good.
          if (closed === undefined) {
            send(frame("error", undefined, { code: "STREAM_UNSUPPORTED", message: "this surface cannot hold an event stream" }));
            resolve();
            return;
          }
          if (closed.aborted) {
            resolve();
            return;
          }
          const tell = ({ cursor, event }: NodeEventRecord): void => send(frame(event.type, cursor, event));
          const subscription = input.hub().subscribe(tell, after, resolve);
          if (subscription === undefined) {
            send(frame("error", undefined, {
              code: "TOO_MANY_EVENT_STREAMS",
              message: `this node holds at most ${String(MAX_NODE_EVENT_STREAMS)} event streams at once`,
            }));
            resolve();
            return;
          }
          const ready: NodeEventsReady = { v: NODE_EVENTS_VERSION, resumed: subscription.resumed, cursor: subscription.cursor };
          send(frame("ready", subscription.cursor, ready));
          for (const record of subscription.missed) tell(record);
          closed.addEventListener("abort", () => {
            subscription.unsubscribe();
            resolve();
          }, { once: true });
        }),
    },
  };
}

function frame(event: string, id: string | undefined, data: unknown): string {
  return `${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}
