import {
  createServer,
  STATUS_CODES,
  validateHeaderName,
  validateHeaderValue,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";

import { DESKTOP_SHOT_MAX_BYTES, WORKSPACE_LIMITS } from "@clarkcant/contracts";

import { handleRequest, type GatewayRequest, type GatewayResponse } from "./gateway.ts";
import { UNKNOWN_CALLER_BODY_LIMIT, badRequestTarget, bodyTooLarge, refuseUnknownCaller, requestTarget } from "./request-bounds.ts";
import { answerUpgrades } from "./socket-upgrades.ts";
import type { NodeServices } from "./services.ts";

/**
 * The node's HTTP transport.
 *
 * Lifted out of `main.ts` so it can be started by a test. The body ceiling below lives in the
 * request listener rather than in `handleRequest`, and a limit that no test can reach is a limit
 * that quietly stops working: the previous arrangement collected chunks in the entry point, where
 * only a hand-run node could exercise it.
 *
 * What stays here is everything the handler cannot see: how a body is read, which headers the
 * transport owns, and the difference between a JSON answer, a streamed one and raw bytes.
 */

/**
 * How much of an upload the node is willing to hold in memory.
 *
 * 35 MiB for a 25 MiB file, which is the size base64 inflates it to. Scoped to `/attachments`
 * deliberately: a global ceiling would change the behaviour of every other route in a change about
 * attachments, and the routes that exist today have never been given a number.
 */
export const ATTACHMENT_UPLOAD_BODY_LIMIT = 36_700_160;

/**
 * 2 MiB for a GitHub delivery. The route answers before the token check, so anyone who can reach the node can send it
 * bytes; the ceiling is what bounds that. The deliveries it turns into signals are well under it.
 */
export const GITHUB_WEBHOOK_BODY_LIMIT = 2 * 1024 * 1024;

/**
 * 256 KiB for a signed webhook's delivery: the same reason as GitHub's, and smaller, because the sender writes the
 * body itself and a signal's payload is capped at 64 KiB anyway.
 */
export const SIGNED_WEBHOOK_BODY_LIMIT = 256 * 1024;

/**
 * 512 KiB for one chunk a widget writes: a 256 KiB chunk is about 342 KiB of base64, and the rest is the JSON around
 * it. Well under the attachment ceiling on purpose — a chunk route that took 35 MiB would make the chunk bound a
 * suggestion.
 */
export const ARTIFACT_CHUNK_BODY_LIMIT = 512 * 1024;

const ARTIFACT_PICK_PATH = /^\/conversations\/[^/]+\/widgets\/[^/]+\/artifacts\/pick$/;
const ARTIFACT_WIDGET_PATH = /^\/conversations\/[^/]+\/widgets\/[^/]+\/artifacts(\/|$)/;
/** Leading slashes are dropped before a route is chosen, so they may not lift the ceiling either. */
const WORKSPACE_PATH = /^\/+workspace(\/|$)/;

/**
 * 4 MiB for fitting data to a saved tool. The pasted tables are at most 2 MiB of characters together
 * (`MAX_SAVED_TOOL_SOURCES`), and Vietnamese text is close to two bytes a character once it is written as JSON.
 */
export const SAVED_TOOL_BODY_LIMIT = 4 * 1024 * 1024;
const SAVED_TOOLS_PATH = /^\/+saved-tools(\/|$)/;

/** One captured rectangle in base64, with the reference that describes it. */
export const DESKTOP_SHOT_BODY_LIMIT = Math.ceil((DESKTOP_SHOT_MAX_BYTES * 4) / 3) + 16 * 1024;
const DESKTOP_SHOT_PATH = /^\/+tasks\/+[^/]+\/+desktop-shot\/*$/;

/**
 * The paths with a body ceiling, and each ceiling. Everything else is read as it always was for a caller the node knows;
 * one it does not know is held to `UNKNOWN_CALLER_BODY_LIMIT` on every path.
 */
export function bodyLimitForPath(path: string): number | undefined {
  // An edited photo is sent as an attachment is: one picture in base64, with a little JSON around it.
  if (path === "/attachments" || path === "/image-edits") return ATTACHMENT_UPLOAD_BODY_LIMIT;
  // A picked file is the size of an attachment; every other widget artifact call is at most one chunk.
  if (ARTIFACT_PICK_PATH.test(path)) return ATTACHMENT_UPLOAD_BODY_LIMIT;
  if (ARTIFACT_WIDGET_PATH.test(path)) return ARTIFACT_CHUNK_BODY_LIMIT;
  if (path === "/signals/github") return GITHUB_WEBHOOK_BODY_LIMIT;
  if (path.startsWith("/signals/webhook/") || path.startsWith("/signals/package/")) return SIGNED_WEBHOOK_BODY_LIMIT;
  if (WORKSPACE_PATH.test(path)) return WORKSPACE_LIMITS.requestBytes;
  if (SAVED_TOOLS_PATH.test(path)) return SAVED_TOOL_BODY_LIMIT;
  if (DESKTOP_SHOT_PATH.test(path)) return DESKTOP_SHOT_BODY_LIMIT;
  return undefined;
}

/**
 * Headers the transport decides.
 *
 * A handler may add headers — the attachment route needs `nosniff` and a disposition — but it may
 * not take over the ones that describe the body it is being handed. Content type especially: a
 * route that could set its own would be able to serve bytes under a type the host never verified,
 * which is the property the image and attachment paths both depend on.
 */
export const HOST_OWNED_HEADERS: readonly string[] = [
  "content-type",
  "content-length",
  "cache-control",
  "access-control-allow-origin",
  "access-control-allow-headers",
  "access-control-allow-methods",
  "set-cookie",
];

export interface NodeServerOptions {
  services: NodeServices;
  /** Used only to build an absolute URL for the request line, so query parsing works. */
  origin: string;
  /** Where a refused extra header is reported. Defaults to stderr. */
  onWarning?: (line: string) => void;
  /**
   * The ceiling for a path.
   *
   * A seam rather than a constant, for two reasons: a node may need a different ceiling than the
   * built-in one, and a chain that can only be exercised by sending 35 MiB is a chain nobody tests.
   * The default is the deployed policy.
   */
  bodyLimitFor?: (path: string) => number | undefined;
  /**
   * What answers a request. A seam like the ceiling: the transport's own guard — an answer that cannot be written —
   * is reached only by a handler that returns one, which the node's routes are built never to do. The default is the
   * node's handler.
   */
  handle?: typeof handleRequest;
}

/**
 * How long the node keeps an idle connection open between requests.
 *
 * Node's default is 5 s, closed about 1 s later. A client that reuses the connection without honouring the
 * `Keep-Alive: timeout` hint — Node's `http.Agent` without a `timeout`, which Playwright's request client is — can
 * send its next request just as the node closes the socket, and gets `ECONNRESET` (measured on Windows: 25 of 240
 * requests after a 6 s idle gap with the default, none at 65 s). 65 s puts that race far beyond the pauses a person or
 * a script leaves between calls. The node closes connections that are idle when it stops.
 */
export const NODE_KEEP_ALIVE_TIMEOUT_MS = 65_000;

export function createNodeServer(options: NodeServerOptions): Server {
  const warn = options.onWarning ?? ((line: string) => process.stderr.write(`${line}\n`));

  const server = createServer((request, response) => {
    handleOne({ ...options, bodyLimitFor: options.bodyLimitFor ?? bodyLimitForPath }, request, response, warn);
  });
  server.keepAliveTimeout = NODE_KEEP_ALIVE_TIMEOUT_MS;
  answerUpgrades(server);
  return server;
}

function handleOne(
  options: NodeServerOptions & { bodyLimitFor: (path: string) => number | undefined },
  request: IncomingMessage,
  response: ServerResponse,
  warn: (line: string) => void,
): void {
  const url = requestTarget(request.url, options.origin);
  if (url === undefined) {
    request.resume();
    writeResult(response, badRequestTarget(), warn);
    return;
  }
  const limit = options.bodyLimitFor(url.pathname);
  const headers = request.headers as GatewayRequest["headers"];
  const chunks: Buffer[] = [];
  let received = 0;
  let refusal: GatewayResponse | undefined;
  /** Asked once, and only about a body large enough to matter: most requests are answered before it is needed. */
  let known = false;
  const refuse = (): GatewayResponse | undefined => {
    if (limit !== undefined && received > limit) return bodyTooLarge(url.pathname, limit);
    if (known || received <= UNKNOWN_CALLER_BODY_LIMIT) return undefined;
    try {
      const unknown = refuseUnknownCaller(options.services, { path: url.pathname, headers, ownCeiling: limit !== undefined });
      known = unknown === undefined;
      return unknown;
    } catch {
      // A node that is closing cannot look anybody up, so nobody is known to it.
      return bodyTooLarge(url.pathname, UNKNOWN_CALLER_BODY_LIMIT);
    }
  };

  request.on("data", (chunk: Buffer) => {
    if (refusal !== undefined) return;
    received += chunk.byteLength;
    refusal = refuse();
    if (refusal !== undefined) {
      /*
       * Stop holding bytes, and stop remembering the ones already held.
       *
       * The request is not destroyed: destroying it races the response, and the caller then sees a
       * broken connection instead of the reason. Memory is what the ceiling protects — the node
       * never holds more than the limit — and the wire cost of an oversized upload is the sender's.
       */
      chunks.length = 0;
      return;
    }
    chunks.push(chunk);
  });

  request.on("end", () => {
    void (async () => {
      if (refusal !== undefined) {
        writeResult(response, refusal, warn);
        return;
      }

      // The handler is guarded. A request that cannot be satisfied is the request's problem, and
      // answering it with a 500 is the whole job of this boundary — letting it reach the process
      // means one bad message takes the node down and every other conversation with it.
      const body = Buffer.concat(chunks);
      let result: GatewayResponse;
      try {
        result = await (options.handle ?? handleRequest)(
          { services: options.services },
          {
            method: request.method ?? "GET",
            path: url.pathname,
            query: Object.fromEntries(url.searchParams),
            headers,
            body: body.toString("utf8"),
            rawBody: body,
            ...(request.socket.remoteAddress === undefined ? {} : { remoteAddress: request.socket.remoteAddress }),
          },
        );
      } catch (cause) {
        // Reported rather than swallowed, because a caller that cannot see why a request failed
        // will retry it unchanged.
        warn(
          `request ${request.method ?? "GET"} ${url.pathname} failed: ${cause instanceof Error ? cause.stack ?? cause.message : String(cause)}`,
        );
        result = {
          status: 500,
          body: {
            error: {
              code: "INTERNAL_ERROR",
              message: cause instanceof Error ? cause.message : String(cause),
            },
          },
        };
      }

      /*
       * Guarded as well. Writing the answer can throw on its own — a header value Node refuses throws from `writeHead`
       * — and a throw here, outside the handler's guard, left the request with no response at all: the client waited
       * for good, and a page that waits on one request at a time waited with it.
       */
      try {
        writeResult(response, result, warn);
      } catch (cause) {
        warn(
          `response to ${request.method ?? "GET"} ${url.pathname} could not be written: ${cause instanceof Error ? cause.message : String(cause)}`,
        );
        if (!response.headersSent) {
          writeJson(response, 500, {
            error: { code: "RESPONSE_NOT_WRITTEN", message: "the node handled the request, but its answer could not be sent; ask again" },
          });
        } else {
          response.destroy();
        }
      }
    })();
  });
}

/** The three shapes a handler may answer with, and the headers each one owns. */
function writeResult(response: ServerResponse, result: GatewayResponse, warn: (line: string) => void): void {
  const headers = baseHeaders();

  // A body that is written over time: the status line and headers go out now, and the handler sends
  // the rest as it produces it. The turn keeps running even if the client leaves, because the answer
  // is stored either way — stopping it would discard work the user paid for because they closed a tab.
  if (result.stream !== undefined) {
    headers["content-type"] = result.stream.contentType;
    // `no-transform` as well as `no-cache`: the point of this response is its timing, so an
    // intermediary that may buffer and re-chunk it is being told not to.
    headers["cache-control"] = "no-cache, no-transform";
    response.writeHead(result.status, headers);
    response.flushHeaders();

    // `writableFinished` is what distinguishes a finished response from a client that hung up: the
    // 'close' event fires for both, and only the second one means there is nobody to write to.
    let clientGone = false;
    // For a stream that writes nothing until something happens, and so would never notice a reader that left.
    const closed = new AbortController();
    response.on("close", () => {
      if (!response.writableFinished) clientGone = true;
      closed.abort();
    });
    // A write to a socket the peer has dropped reports itself here rather than throwing, and an
    // unhandled 'error' on a response stream takes the process with it.
    response.on("error", () => {
      clientGone = true;
    });

    // A comment frame every fifteen seconds. A stream waiting on a model looks like an idle
    // connection to anything between here and the browser, and an idle connection is what gets
    // closed; a comment is valid SSE that the parser ignores.
    const keepAlive = setInterval(() => {
      if (!clientGone) response.write(": keep-alive\n\n");
    }, 15_000);
    keepAlive.unref();

    void (async () => {
      try {
        await result.stream?.run(
          (chunk) => {
            if (!clientGone) response.write(chunk);
          },
          () => clientGone,
          closed.signal,
        );
      } finally {
        clearInterval(keepAlive);
        response.end();
      }
    })();
    return;
  }

  // Stored bytes are served as themselves under the type the host verified from the file's magic
  // bytes, rather than wrapped in a JSON envelope the client would have to decode and re-type.
  if (result.binary !== undefined) {
    headers["content-type"] = result.binary.contentType;
    headers["content-length"] = String(result.binary.bytes.byteLength);
    // Private by default: these bytes are authorized by a token, and a shared cache in front of a node must not
    // hand one principal's file to another. A route that says `no-store` gets it, because the transport owns this
    // key and a route cannot set it itself.
    headers["cache-control"] = result.binary.cache === "no-store" ? "no-store" : "private, max-age=300";
    for (const [key, value] of Object.entries(result.binary.headers ?? {})) {
      const name = key.toLowerCase();
      if (HOST_OWNED_HEADERS.includes(name)) {
        warn(`refused handler-supplied header ${name}: the transport owns it`);
        continue;
      }
      headers[name] = value;
    }
    /*
     * Checked before the first `writeHead`, not left to it. `writeHead` throws part-way through storing the headers,
     * after it has kept this response's length and status text — so the refusal the guard then writes went out with
     * the file's `Content-Length` and was cut to its first bytes.
     */
    for (const [name, value] of Object.entries(headers)) {
      validateHeaderName(name);
      validateHeaderValue(name, value);
    }
    response.writeHead(result.status, headers);
    response.end(Buffer.from(result.binary.bytes));
    return;
  }

  // An acknowledgement with nothing to say is sent without a body, rather than as the JSON text `null`: MCP's
  // transport answers a notification with a bare 202, and a client may treat any body there as a malformed reply.
  if (result.body === null && (result.status === 202 || result.status === 204)) {
    response.writeHead(result.status, headers);
    response.end();
    return;
  }

  headers["content-type"] = "application/json";
  if (result.cache === "no-store") headers["cache-control"] = "no-store";
  if (result.setCookie !== undefined) headers["set-cookie"] = result.setCookie;
  response.writeHead(result.status, headers);
  response.end(`${JSON.stringify(result.body)}\n`);
}

function writeJson(response: ServerResponse, status: number, body: unknown): void {
  // Its own length and status text, so nothing an earlier failed attempt at this response kept can describe this body.
  const text = `${JSON.stringify(body)}\n`;
  response.writeHead(status, STATUS_CODES[status] ?? "", {
    ...baseHeaders(),
    "content-type": "application/json",
    "content-length": String(Buffer.byteLength(text)),
  });
  response.end(text);
}

function baseHeaders(): Record<string, string> {
  return {
    // The browser client is served from a different origin during development, and what authorizes a request is a
    // token it has to present, so a wildcard origin here grants nothing a caller does not already need that for. A
    // signed-in browser's cookie is not an exception: a browser refuses to pair a wildcard with credentials, and a
    // request with the cookie but not the page's proof is refused (`authorization.ts`).
    "access-control-allow-origin": "*",
    // The two MCP headers as well, so a browser-hosted MCP client's preflight is not refused before it starts, and the
    // composer's own mark on a message it posts (`COMPOSER_SURFACE_HEADER`), and the page's word that it runs a widget
    // perform (`WIDGET_PERFORM_HEADER`).
    "access-control-allow-headers":
      "authorization, content-type, last-event-id, mcp-protocol-version, mcp-session-id, x-clarkcant-surface, x-clarkcant-widget-perform",
    /*
     * Every method the gateway routes.
     *
     * `PUT` was missing, and that made the whole preferences surface unusable from a browser: a PUT with a
     * JSON body is not a simple request, so the preflight asked whether PUT was allowed, was told it was
     * not, and the write never happened. Every settings control — theme's siblings, execution policy, the
     * orb profile, personal instructions — returned "Failed to fetch" while the node-side tests passed,
     * because those call the handler directly and never cross an origin.
     *
     * Kept as one list in one place: a route added without its method being allowed here fails only in a
     * browser, which is the hardest place to notice it.
     */
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  };
}
