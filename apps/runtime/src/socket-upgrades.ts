import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";

import { requestTarget } from "./request-bounds.ts";

/**
 * Which sockets a node's server offers, by path, and what happens to a request for one it does not.
 *
 * Node hands an upgrade request to its listeners and then forgets the connection: no timeout, no answer, no error
 * listener. While each gateway listened for itself and left the paths of the others alone, a path that was nobody's was
 * left open for as long as the caller liked. One table and one listener is what makes "nobody's" something the server
 * knows, so it is refused and closed.
 */
type OpenSocket = (request: IncomingMessage, socket: Duplex, head: Buffer) => void;

const SOCKETS = new WeakMap<Server, Map<string, OpenSocket>>();

/** Offer a socket at one path of this server. */
export function offerSocket(server: Server, path: string, open: OpenSocket): void {
  offeredBy(server).set(path, open);
}

/** Answer every upgrade request this server gets, also before the first socket is offered on it. */
export function answerUpgrades(server: Server): void {
  offeredBy(server);
}

function offeredBy(server: Server): Map<string, OpenSocket> {
  const known = SOCKETS.get(server);
  if (known !== undefined) return known;
  const offered = new Map<string, OpenSocket>();
  SOCKETS.set(server, offered);
  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const target = requestTarget(request.url);
    if (target === undefined) return refuse(socket, "400 Bad Request", "BAD_REQUEST_TARGET", "the request line names no path on this node");
    const open = offered.get(target.pathname);
    if (open === undefined) return refuse(socket, "404 Not Found", "NO_SOCKET_HERE", "this node offers no socket at this path");
    open(request, socket, head);
  });
  return offered;
}

/**
 * Answer in the shape of any other refusal, then drop the connection without waiting for the caller to close its side.
 *
 * The error listener is not a nicety: a caller that resets the connection while the answer is being written raises an
 * `error` on a socket nobody else listens to any more, and an unheard one is an uncaught exception.
 */
function refuse(socket: Duplex, status: string, code: string, message: string): void {
  const body = JSON.stringify({ code, message });
  socket.on("error", () => { socket.destroy(); });
  socket.once("finish", () => { socket.destroy(); });
  socket.end([
    `HTTP/1.1 ${status}`,
    "Connection: close",
    "Content-Type: application/json; charset=utf-8",
    `Content-Length: ${String(Buffer.byteLength(body))}`,
    "",
    body,
  ].join("\r\n"));
}
