import {
  WEB_SESSION_ERRORS,
  WEB_SESSION_PROTOCOL,
  WEB_SIGN_IN_FRAGMENT,
  type WebSessionEnd,
  type WebSessionView,
  webSessionProtocolFit,
  webSessionProtocolSchema,
  webSessionStateSchema,
} from "@clarkcant/contracts";

/**
 * This browser's own way in to the node that served the page.
 *
 * The page never holds the node's long-lived bearer. It asks the address it came from whether this browser is signed in
 * (`GET /web-session`); when it is, the node hands over a proof that lives in this page's memory and is useless without
 * the cookie the page's script cannot read. When it is not, the person types the single-use code the node's owner made
 * on the command line, or opens the link that carries it.
 *
 * Everything here is a function over a `fetch` and a URL, so what a browser is told in each case is a unit test. The
 * hook that keeps the answer on screen is `use-web-access.ts`.
 */

/** What the address this page came from answered about this browser. */
export type WebAccessPhase =
  | { kind: "checking" }
  /** Nothing here signs browsers in: a page served by a development server, or opened with a node's own token. */
  | { kind: "absent" }
  | { kind: "unreachable" }
  | { kind: "node-too-old" }
  | { kind: "page-too-old" }
  /** The node answers, but not to a browser at this address. Its own sentence says what to change. */
  | { kind: "address-refused"; reason: string }
  | { kind: "signed-out"; ended: WebSessionEnd; refusal?: SignInRefusal }
  | { kind: "signed-in"; proof: string; session: WebSessionView };

export type SignInRefusal =
  | { why: "unknown" | "used" | "expired" | "unreachable" | "failed" }
  | { why: "throttled"; retryAfterSeconds: number };

type Fetch = typeof fetch;

interface Answer {
  status: number;
  /** The JSON object the node answered with, or undefined for anything else. */
  body: Record<string, unknown> | undefined;
}

async function ask(fetchImpl: Fetch, origin: string, init: RequestInit = {}): Promise<Answer | undefined> {
  let response: Response;
  try {
    response = await fetchImpl(`${origin}/web-session`, { ...init, cache: "no-store", credentials: "same-origin" });
  } catch {
    return undefined;
  }
  // A development server answers every path with the page itself. That is an answer, and it is not a node's.
  const isJson = (response.headers.get("content-type") ?? "").includes("json");
  const parsed: unknown = isJson ? await response.json().catch(() => undefined) : undefined;
  const body = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  return { status: response.status, body };
}

/** What a node's answer means for this page. `undefined` is no answer at all. */
export function readWebAccess(answer: Answer | undefined): WebAccessPhase {
  // A gateway in front of a stopped node answers for it, and its page of HTML is not a sign that no node is meant to be here.
  if (answer === undefined || answer.status >= 500) return { kind: "unreachable" };
  const { status, body } = answer;
  if (body === undefined) return { kind: "absent" };
  // A node from before browsers could sign in asks every caller for its token, on this route as on any other.
  if (status === 401) return { kind: "node-too-old" };
  if (status === 403) return { kind: "address-refused", reason: typeof body.message === "string" ? body.message : "" };
  if (status !== 200 && status !== 201) return { kind: "absent" };

  // The versions are read on their own first, so a shape from a later node is a sentence about upgrading, not a failure.
  const spoken = webSessionProtocolSchema.safeParse(body.protocol);
  if (!spoken.success) return { kind: "absent" };
  const fit = webSessionProtocolFit(WEB_SESSION_PROTOCOL, spoken.data);
  if (fit !== "ok") return { kind: fit };
  const state = webSessionStateSchema.safeParse(body);
  if (!state.success) return { kind: "page-too-old" };
  return state.data.signedIn
    ? { kind: "signed-in", proof: state.data.proof, session: state.data.session }
    : { kind: "signed-out", ended: state.data.ended };
}

/** Ask the node this page came from whether this browser is signed in. */
export async function askWebAccess(input: { origin: string; fetchImpl?: Fetch }): Promise<WebAccessPhase> {
  return readWebAccess(await ask(input.fetchImpl ?? globalThis.fetch.bind(globalThis), input.origin));
}

/**
 * Trade a code for a session.
 *
 * A code spent by the same link opened twice is no reason to turn away a browser that is signed in, so a refusal asks
 * once more what this browser already has before it is shown.
 */
export async function signInWithCode(input: {
  origin: string;
  code: string;
  /** What this browser is called when the owner did not name it while making the code. */
  label: string;
  fetchImpl?: Fetch;
}): Promise<WebAccessPhase> {
  const fetchImpl = input.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const answer = await ask(fetchImpl, input.origin, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ version: WEB_SESSION_PROTOCOL.max, code: input.code, label: input.label }),
  });
  const code = answer?.body?.code;
  if (code === WEB_SESSION_ERRORS.versionUnsupported) {
    const spoken = webSessionProtocolSchema.safeParse(answer?.body?.protocol);
    const fit = spoken.success ? webSessionProtocolFit(WEB_SESSION_PROTOCOL, spoken.data) : "page-too-old";
    return { kind: fit === "node-too-old" ? "node-too-old" : "page-too-old" };
  }
  const refusal = refusalOf(answer);
  if (refusal === undefined) return readWebAccess(answer);
  if (refusal.why === "unreachable") return { kind: "signed-out", ended: "none", refusal };
  const now = readWebAccess(await ask(fetchImpl, input.origin));
  return now.kind === "signed-out" ? { ...now, refusal } : now;
}

function refusalOf(answer: Answer | undefined): SignInRefusal | undefined {
  if (answer === undefined || answer.status >= 500) return { why: "unreachable" };
  const { status, body } = answer;
  if (status === 200 || status === 201) return undefined;
  switch (body?.code) {
    case WEB_SESSION_ERRORS.codeUnknown:
      return { why: "unknown" };
    case WEB_SESSION_ERRORS.codeUsed:
      return { why: "used" };
    case WEB_SESSION_ERRORS.codeExpired:
      return { why: "expired" };
    case WEB_SESSION_ERRORS.tooManyAttempts:
      return { why: "throttled", retryAfterSeconds: typeof body.retryAfterSeconds === "number" ? body.retryAfterSeconds : 60 };
    default:
      return { why: "failed" };
  }
}

/** The parts of a page's address this module reads and rewrites. Injected, so taking a code out of a URL is a unit test. */
export interface PageAddress {
  href: string;
  /** Replaces the address without a request and without leaving the old one in history. */
  replace: (href: string) => void;
}

/**
 * Take the sign-in code out of the page's address.
 *
 * The address is rewritten before the code is used for anything, so it is not in history, in a bookmark made now or in
 * a screenshot of the page, whatever the exchange answers. Undefined when the address carries none.
 */
export function takeSignInCode(page: PageAddress): string | undefined {
  const url = new URL(page.href);
  const fragment = new URLSearchParams(url.hash.replace(/^#/, ""));
  const code = fragment.get(WEB_SIGN_IN_FRAGMENT);
  if (code === null) return undefined;
  fragment.delete(WEB_SIGN_IN_FRAGMENT);
  url.hash = fragment.toString();
  page.replace(url.href);
  return code === "" ? undefined : code;
}

/** Take a node's own token out of the page's address, for the same reason. The tab goes on holding it (`App.tsx`). */
export function takeQueryToken(page: PageAddress): string | undefined {
  const url = new URL(page.href);
  const token = url.searchParams.get("token");
  if (token === null) return undefined;
  url.searchParams.delete("token");
  page.replace(url.href);
  return token === "" ? undefined : token;
}

/** What to call this browser in the list of signed-in ones, from what it says it runs on: "Firefox · Windows". */
export function browserLabel(userAgent: string): string {
  const browser =
    [
      // The desktop app showing Clark on another computer.
      ["ClarkCant", /Electron\//],
      ["Edge", /Edg(?:e|A|iOS)?\//],
      ["Opera", /OPR\//],
      ["Samsung Internet", /SamsungBrowser\//],
      ["Firefox", /Firefox\/|FxiOS\//],
      ["Chrome", /Chrome\/|CriOS\//],
      ["Safari", /Safari\//],
    ].find(([, pattern]) => (pattern as RegExp).test(userAgent))?.[0] ?? "Browser";
  const system = [
    ["iPhone", /iPhone/],
    ["iPad", /iPad/],
    ["Android", /Android/],
    ["Windows", /Windows/],
    ["macOS", /Mac OS X|Macintosh/],
    ["ChromeOS", /CrOS/],
    ["Linux", /Linux/],
  ].find(([, pattern]) => (pattern as RegExp).test(userAgent))?.[0];
  return system === undefined ? String(browser) : `${String(browser)} · ${String(system)}`;
}
