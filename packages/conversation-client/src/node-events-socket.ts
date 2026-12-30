/**
 * The node's event stream carried over the API socket (`/ws`), for pages.
 *
 * A browser allows six HTTP/1.1 connections to one origin, shared by every tab and window on it, so a `GET /events`
 * held by each page leaves no connection for anything else once six are open. A WebSocket does not count against that
 * limit. What the socket says is handed on as the same Server-Sent Events text `GET /events` writes, so
 * `createNodeEvents` reads one format and keeps its cursor, silence and retry rules.
 */

export interface NodeEventsSocketInput {
  nodeBaseUrl: string;
  token: string;
  cursor: string | undefined;
  signal: AbortSignal;
  /** The node refused the credential: a browser session that ended. */
  onUnauthenticated?: (() => void) | undefined;
  /** The socket failed without the node ever answering. */
  onUnreachable?: (() => void) | undefined;
  createSocket?: ((url: string) => WebSocket) | undefined;
}

/** The close code the node uses for a credential it does not accept. */
const UNAUTHENTICATED_CLOSE = 4401;

export function apiSocketUrl(nodeBaseUrl: string): string {
  const url = new URL("/ws", nodeBaseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

export function openNodeEventsSocket(input: NodeEventsSocketInput): Promise<Response> {
  return new Promise((resolve) => {
    input.signal.throwIfAborted();
    const socket = (input.createSocket ?? ((url: string) => new WebSocket(url)))(apiSocketUrl(input.nodeBaseUrl));
    const encoder = new TextEncoder();
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    let answered = false;
    let ended = false;
    const end = (): void => {
      if (ended) return;
      ended = true;
      input.signal.removeEventListener("abort", end);
      controller?.close();
      socket.close();
    };
    const write = (text: string): void => {
      if (!ended) controller?.enqueue(encoder.encode(text));
    };
    const event = (name: string, id: string | undefined, data: unknown): void =>
      write(`${id === undefined ? "" : `id: ${id}\n`}event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    const body = new ReadableStream<Uint8Array>({
      start: (mine) => void (controller = mine),
      cancel: () => {
        ended = true;
        socket.close();
      },
    });
    input.signal.addEventListener("abort", end, { once: true });

    socket.onopen = () => socket.send(JSON.stringify({ type: "auth", token: input.token }));
    socket.onmessage = ({ data }: MessageEvent<unknown>) => {
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(String(data)) as Record<string, unknown>;
      } catch {
        return end();
      }
      answered = true;
      if (frame["type"] === "ready") {
        socket.send(JSON.stringify({ type: "subscribe", ...(input.cursor === undefined ? {} : { after: input.cursor }) }));
      } else if (frame["type"] === "subscribed") {
        const cursor = String(frame["cursor"]);
        event("ready", cursor, { v: frame["v"], resumed: frame["resumed"], cursor });
      } else if (frame["type"] === "node-event") {
        const changed = frame["data"] as { type?: unknown } | undefined;
        event(String(changed?.type), String(frame["cursor"]), changed);
      } else if (frame["type"] === "keepalive") {
        write(": keep-alive\n\n");
      } else if (frame["type"] === "error") {
        event("error", undefined, frame);
      }
    };
    socket.onclose = ({ code }: CloseEvent) => {
      if (input.signal.aborted) return end();
      if (code === UNAUTHENTICATED_CLOSE) input.onUnauthenticated?.();
      else if (!answered) input.onUnreachable?.();
      end();
    };
    resolve(new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }));
  });
}
