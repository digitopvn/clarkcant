import { WEB_SESSION_ERRORS } from "@clarkcant/contracts";

import { type GatewayRequest, type GatewayResponse, fail } from "./routes/http.ts";

/**
 * A path a person writes in a browser is not a path on this node.
 *
 * Someone at a laptop, working on a home server through a page, writes `~/Desktop/plan.pdf` and means the laptop. This
 * node has a `~` of its own, so looking it up here would answer about a different file, or say a file that exists does
 * not. A browser can hand over a file only by picking it, so a path is refused before anything resolves it, with what
 * works instead. A program or the desktop app, holding the owner's token, runs where the paths are and is not asked.
 *
 * Two kinds of request carry one: a route whose body names a folder, and a message whose words do. In a message only the
 * unmistakable shapes count — a home folder, a drive, a mounted volume, a `file:` address — and only in a line somebody
 * typed: a log pasted over several lines is something to read, not somewhere to go. So this catches the common mistake
 * and is not a boundary: a path inside a longer message reaches the agent, which looks on this node. Saying the path is
 * on the server, by that word or the node's own name, is all it takes to mean this one.
 */

/** Routes that open a folder named in the body, and the field that names it. */
const FOLDER_ROUTES: readonly { path: string; field: string }[] = [
  { path: "/terminals", field: "cwd" },
  { path: "/widget-dev/sessions", field: "root" },
];

const MESSAGE_ROUTE = /^\/conversations\/[^/]+\/messages(?:\/stream)?$/;

const END = String.raw`[^\s"'“”‘’()<>\[\]]`;
const DEVICE_PATH = new RegExp(
  String.raw`(?:^|[\s"'“‘(<\[])(file:\/\/${END}+|[A-Za-z]:\\${END}*|~\/${END}+|\/(?:Users|home|Volumes)\/${END}+)`,
  "u",
);
/** Includes the words the page's own refusal asks for: someone who repeats them has to be let through. */
const ON_THIS_NODE =
  /\b(?:on|from|in) (?:the |this |that )?(?:server|node|host|remote|(?:computer|machine) (?:that is )?running Clark)\b|(?:trên|ở|của|từ) (?:máy chủ|server|node|máy (?:đang )?chạy Clark)/iu;

/** The first path in a message that reads as one on the person's own device, or `undefined`. */
export function devicePathIn(text: string, nodeLabel: string): string | undefined {
  const typed = text.trim();
  if (typed.includes("\n")) return undefined;
  const found = DEVICE_PATH.exec(typed)?.[1];
  if (found === undefined || ON_THIS_NODE.test(typed)) return undefined;
  const label = nodeLabel.trim().toLowerCase();
  return label !== "" && typed.toLowerCase().includes(label) ? undefined : found;
}

/** The refusal for a browser's request that names a path, or `undefined` when it names none this node would look up. */
export function refusedBrowserPath(nodeLabel: string, request: GatewayRequest): GatewayResponse | undefined {
  if (request.webSession === undefined || request.method !== "POST") return undefined;
  const folder = FOLDER_ROUTES.find((route) => route.path === request.path);
  const message = MESSAGE_ROUTE.test(request.path);
  if (folder === undefined && !message) return undefined;

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(request.body === "" ? "{}" : request.body) as Record<string, unknown>;
  } catch {
    // The route itself says what is wrong with a body that is not JSON.
    return undefined;
  }
  if (typeof body !== "object" || body === null) return undefined;

  const named = folder === undefined ? undefined : body[folder.field];
  const path =
    folder !== undefined
      ? typeof named === "string" && named.trim() !== "" ? named.trim() : undefined
      : // Files that came with the message are the person's answer to which file they mean.
        typeof body.text === "string" && !(Array.isArray(body.attachmentIds) && body.attachmentIds.length > 0)
        ? devicePathIn(body.text, nodeLabel)
        : undefined;
  if (path === undefined) return undefined;
  return fail(
    422,
    WEB_SESSION_ERRORS.localPath,
    `this page is connected to "${nodeLabel}", which cannot tell a path on your device from one of its own. Pick the file here to send it, ` +
      `open ClarkCant on the computer it is on, or say it is on the server if you mean a path on "${nodeLabel}".`,
    { nodeLabel },
  );
}
