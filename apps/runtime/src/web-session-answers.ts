import { sessionEnded } from "./authorization.ts";
import type { GatewayRequest, GatewayResponse } from "./routes/http.ts";
import type { WebAccess, WebSessionIdentity } from "./web-sessions.ts";

/**
 * What leaves this node for a browser session, held to that session's life.
 *
 * Being signed in is checked when a request arrives, and an answer can outlive that: a turn answers for minutes, and a
 * browser keeps what it was allowed to cache. So every answer passes here on its way out. Nothing is cached beyond the
 * request, an answer that finishes after the session ended is not given, and a stream stops the moment the session
 * does. The work behind a stopped stream is not stopped: the turn is the person's, and another browser they sign in
 * finds it where it is.
 */
export async function answerForWebSession(
  webAccess: WebAccess,
  session: WebSessionIdentity,
  request: GatewayRequest,
  answer: () => Promise<GatewayResponse>,
): Promise<GatewayResponse> {
  const response = await answer();
  // A browser that ended its own session from the list is told that it did, not that it is signed out.
  const aboutSessions = request.path.startsWith("/web-sessions");
  const over = webAccess.whyOver(session.sessionId);
  if (!aboutSessions && over !== undefined) return sessionEnded(over);

  if (response.stream !== undefined) {
    const { contentType, run } = response.stream;
    return { ...response, stream: { contentType, run: (send, gone, closed) => runWhileSignedIn(webAccess, session, run, send, gone, closed) } };
  }
  if (response.binary !== undefined) return { ...response, binary: { ...response.binary, cache: "no-store" } };
  return { ...response, cache: "no-store" };
}

async function runWhileSignedIn(
  webAccess: WebAccess,
  session: WebSessionIdentity,
  run: NonNullable<GatewayResponse["stream"]>["run"],
  send: (chunk: string) => void,
  gone: (() => boolean) | undefined,
  closed: AbortSignal | undefined,
): Promise<void> {
  let open = true;
  // Aborted when the reader leaves or the session ends, so a stream that only waits stops waiting either way.
  const stop = new AbortController();
  closed?.addEventListener("abort", () => stop.abort(), { once: true });
  if (closed?.aborted === true) stop.abort();
  let forget = (): void => undefined;
  const ended = new Promise<void>((resolve) => {
    forget = webAccess.watch(session.sessionId, (reason) => {
      if (open) send(`event: error\ndata: ${JSON.stringify(sessionEnded(reason === "none" ? "revoked" : reason).body)}\n\n`);
      open = false;
      stop.abort();
      resolve();
    });
  });
  const work = run((chunk) => {
    if (open) send(chunk);
  }, gone, closed === undefined ? undefined : stop.signal);
  // The turn goes on after its reader is cut off, and a failure then has nobody waiting for it.
  work.catch(() => undefined);
  try {
    await Promise.race([work, ended]);
  } finally {
    open = false;
    forget();
  }
}
