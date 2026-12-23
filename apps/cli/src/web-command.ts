import { WEB_SIGN_IN_FRAGMENT, webSessionListSchema, webSignInCodeSchema } from "@clarkcant/contracts";

/**
 * `clarkcant web`: letting a browser into the node, seeing which ones are in, and shutting them out.
 *
 * The owner's side of browser access, and the only place a sign-in code comes from: it is asked for with the node's own
 * token, which stays on the machine the node runs on. The code is printed to stdout and nowhere else. It works once,
 * for ten minutes, so the terminal's scrollback is not a key.
 */

export interface WebCommandContext {
  /** The words after `web`. */
  rest: string[];
  label: string | undefined;
  /** Where the link should point, for a node reached at an address it cannot know, such as another published port. */
  origin: string | undefined;
  all: boolean;
  call: (method: string, path: string, body?: unknown) => Promise<{ status: number; body: unknown }>;
  expectOk: (result: { status: number; body: unknown }) => unknown;
  print: (value: unknown, text: () => string) => void;
  /** Raise the command's own kind of failure, which prints one line and exits 1. */
  refuse: (message: string) => never;
}

const WEB_USAGE = "web has three commands: web code [--label <name>] [--origin <url>], web sessions, web revoke <id>|--all";

export async function webCommand(context: WebCommandContext): Promise<number> {
  const { call, print, refuse } = context;
  const [action, target, extra] = context.rest;
  if (extra !== undefined) refuse(WEB_USAGE);

  /** A node from before browsers could sign in has no such route, which is worth saying plainly. */
  const answer = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    const result = await call(method, path, body);
    const code = (result.body as { code?: unknown } | null)?.code;
    if (result.status === 404 && code === "NOT_FOUND") refuse("this node is older than browser sign-in; upgrade it, then try again");
    return context.expectOk(result);
  };

  switch (action) {
    case "code": {
      if (target !== undefined) refuse(WEB_USAGE);
      const origin = context.origin === undefined ? undefined : readOrigin(context.origin, refuse);
      const issued = webSignInCodeSchema.parse(await answer("POST", "/web-sessions/codes", context.label === undefined ? {} : { label: context.label }));
      const links = origin === undefined ? issued.links : [`${origin}/#${WEB_SIGN_IN_FRAGMENT}=${issued.code}`];
      print({ ...issued, links }, () =>
        [
          ...(links.length === 0
            ? ["This node serves no page of its own, so there is no link to open. Type the code on the page you use it with."]
            : ["Open this in the browser you want to sign in:", ...links.map((link) => `  ${link}`), "", "Or open the page and type the code:"]),
          `  ${issued.code}`,
          "",
          `It works once, until ${issued.expiresAt}.`,
        ].join("\n"),
      );
      return 0;
    }
    case "sessions": {
      if (target !== undefined) refuse(WEB_USAGE);
      const { sessions } = webSessionListSchema.parse(await answer("GET", "/web-sessions"));
      print({ sessions }, () =>
        sessions.length === 0
          ? "No browser is signed in. Let one in with: clarkcant web code"
          : sessions
              .map((session) => `${session.sessionId}  ${session.label}\n  signed in ${session.createdAt}, last used ${session.lastSeenAt}, ends ${session.idleExpiresAt} if unused`)
              .join("\n"),
      );
      return 0;
    }
    case "revoke": {
      if (context.all === (target !== undefined)) refuse("say which browser, or every one: web revoke <id>, or web revoke --all");
      const result = (await answer("DELETE", target === undefined ? "/web-sessions" : `/web-sessions/${encodeURIComponent(target)}`)) as { ended: number };
      print(result, () =>
        result.ended === 0 ? "No browser was signed in." : `Signed out ${String(result.ended)} ${result.ended === 1 ? "browser" : "browsers"}. Anything they had open is closed.`,
      );
      return 0;
    }
    default:
      return refuse(WEB_USAGE);
  }
}

function readOrigin(value: string, refuse: (message: string) => never): string {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
  } catch {
    // Said below.
  }
  return refuse(`--origin must be the address the page is opened at, such as https://clark.example.com; got ${value}`);
}
