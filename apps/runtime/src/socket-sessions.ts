import type { WebSocket } from "ws";

import type { Caller } from "./authorization.ts";
import type { WebAccess } from "./web-sessions.ts";

/** How long a browser has to answer the close before its connection is dropped. */
const CLOSE_GRACE_MS = 1_000;

/**
 * Close a socket when the browser session behind it ends. Answers the function that stops watching, to be called when
 * the socket closes by itself. A socket the owner's token opened is not tied to any session.
 *
 * Nothing more is read from it from that moment: a close is a request, and a client that ignored it could otherwise go
 * on typing into a terminal for as long as the closing handshake is allowed to take.
 */
export function closeWithSession(webAccess: WebAccess, caller: Caller, ws: WebSocket): () => void {
  if (caller.kind !== "web-session") return () => undefined;
  return webAccess.watch(caller.session.sessionId, () => {
    ws.removeAllListeners("message");
    ws.close(4401, "session ended");
    setTimeout(() => ws.terminate(), CLOSE_GRACE_MS).unref();
  });
}
