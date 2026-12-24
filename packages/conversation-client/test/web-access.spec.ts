import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { WEB_SESSION_PROTOCOL, type WebSessionView } from "@clarkcant/contracts";

import { SIGN_IN_COMMAND, WebSignIn, type WebSignInProps } from "../src/WebSignIn.tsx";
import { LocaleProvider } from "../src/i18n/locale-context.tsx";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";
import { askWebAccess, browserLabel, signInWithCode, takeQueryToken, takeSignInCode } from "../src/web-access.ts";

/** What a browser is told on its way in to a node, and what is left in its address afterwards. */

const ORIGIN = "https://clark.example.test";
const SESSION: WebSessionView = {
  sessionId: "wss_1",
  workspaceId: "default",
  label: "Firefox · Windows",
  createdAt: "2026-01-02T03:04:05.000Z",
  lastSeenAt: "2026-01-02T03:04:05.000Z",
  idleExpiresAt: "2026-01-09T03:04:05.000Z",
  expiresAt: "2026-02-01T03:04:05.000Z",
  current: true,
};
const SIGNED_IN = { signedIn: true, protocol: WEB_SESSION_PROTOCOL, proof: `wsp_${"a".repeat(43)}`, session: SESSION };
const SIGNED_OUT = { signedIn: false, protocol: WEB_SESSION_PROTOCOL, ended: "none" };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** A node that answers each request in turn. */
function node(...answers: (Response | "down")[]) {
  const asked: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    asked.push({ url, init });
    const answer = answers.shift();
    if (answer === undefined || answer === "down") throw new TypeError("Failed to fetch");
    return answer;
  }) as unknown as typeof fetch;
  return { asked, fetchImpl };
}

describe("asking whether this browser is signed in", () => {
  it("takes the proof the node hands a signed-in browser, and asks nothing of any cache", async () => {
    const { asked, fetchImpl } = node(json(200, SIGNED_IN));
    expect(await askWebAccess({ origin: ORIGIN, fetchImpl })).toEqual({ kind: "signed-in", proof: SIGNED_IN.proof, session: SESSION });
    expect(asked[0]).toMatchObject({ url: `${ORIGIN}/web-session`, init: { cache: "no-store", credentials: "same-origin" } });
  });

  it.each([
    ["a browser that never signed in", json(200, SIGNED_OUT), { kind: "signed-out", ended: "none" }],
    ["a browser the owner signed out", json(200, { ...SIGNED_OUT, ended: "revoked" }), { kind: "signed-out", ended: "revoked" }],
    // A development server answers every path with the page.
    ["a server that is no node", new Response("<!doctype html>", { headers: { "content-type": "text/html" } }), { kind: "absent" }],
    ["a node that is not there", "down" as const, { kind: "unreachable" }],
    ["a gateway in front of a stopped node", new Response("<h1>Bad gateway</h1>", { status: 502, headers: { "content-type": "text/html" } }), { kind: "unreachable" }],
    ["an address the node does not take browsers at", json(403, { code: "HOST_REFUSED", message: "say --public-origin" }), { kind: "address-refused", reason: "say --public-origin" }],
  ])("reads %s", async (_what, answer, phase) => {
    const { fetchImpl } = node(answer);
    expect(await askWebAccess({ origin: ORIGIN, fetchImpl })).toEqual(phase);
  });

  it("says which side is behind when a page and a node do not share a version", async () => {
    // A node from before browsers could sign in wants its token on this route, as on any other.
    const before = node(json(401, { code: "UNAUTHENTICATED", message: "a valid token is required" }));
    expect(await askWebAccess({ origin: ORIGIN, fetchImpl: before.fetchImpl })).toEqual({ kind: "node-too-old" });

    // The next version of the exchange, whose body this page cannot know.
    const later = node(json(200, { signedIn: "maybe", protocol: { min: WEB_SESSION_PROTOCOL.max + 1, max: WEB_SESSION_PROTOCOL.max + 1 } }));
    expect(await askWebAccess({ origin: ORIGIN, fetchImpl: later.fetchImpl })).toEqual({ kind: "page-too-old" });
  });
});

describe("trading a code", () => {
  const trade = (fetchImpl: typeof fetch) => signInWithCode({ origin: ORIGIN, code: "ABCD-EFGH-JKMN-PQRS", label: "Chrome · Linux", fetchImpl });

  it("signs the browser in and sends the code in the body, not in the address", async () => {
    const { asked, fetchImpl } = node(json(201, SIGNED_IN));
    expect(await trade(fetchImpl)).toMatchObject({ kind: "signed-in", proof: SIGNED_IN.proof });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.url).toBe(`${ORIGIN}/web-session`);
    expect(JSON.parse(String(asked[0]?.init.body))).toEqual({ version: WEB_SESSION_PROTOCOL.max, code: "ABCD-EFGH-JKMN-PQRS", label: "Chrome · Linux" });
  });

  it.each([
    ["WEB_CODE_UNKNOWN", 401, { why: "unknown" }],
    ["WEB_CODE_USED", 409, { why: "used" }],
    ["WEB_CODE_EXPIRED", 410, { why: "expired" }],
    ["SOMETHING_NEW", 400, { why: "failed" }],
  ])("says why %s was refused", async (code, status, refusal) => {
    const { fetchImpl } = node(json(status, { code, message: "no" }), json(200, SIGNED_OUT));
    expect(await trade(fetchImpl)).toEqual({ kind: "signed-out", ended: "none", refusal });
  });

  it("says how long to wait after too many wrong codes", async () => {
    const { fetchImpl } = node(json(429, { code: "WEB_SIGN_IN_THROTTLED", message: "wait", retryAfterSeconds: 42 }), json(200, SIGNED_OUT));
    expect(await trade(fetchImpl)).toMatchObject({ refusal: { why: "throttled", retryAfterSeconds: 42 } });
  });

  it("lets in a browser that is signed in already, whatever became of the link it opened again", async () => {
    const { fetchImpl } = node(json(409, { code: "WEB_CODE_USED", message: "used" }), json(200, SIGNED_IN));
    expect(await trade(fetchImpl)).toMatchObject({ kind: "signed-in" });
  });

  it("does not call a code wrong when nobody answered", async () => {
    const { asked, fetchImpl } = node("down");
    expect(await trade(fetchImpl)).toEqual({ kind: "signed-out", ended: "none", refusal: { why: "unreachable" } });
    expect(asked).toHaveLength(1);
  });

  it("says which side is behind when the node does not speak this page's version", async () => {
    const newer = node(json(400, { code: "WEB_SESSION_VERSION_UNSUPPORTED", message: "no", protocol: { min: 7, max: 9 } }));
    expect(await trade(newer.fetchImpl)).toEqual({ kind: "page-too-old" });
  });
});

describe("what is left in the page's address", () => {
  const page = (href: string) => {
    const replaced: string[] = [];
    return { replaced, address: { href, replace: (next: string) => void replaced.push(next) } };
  };

  it("takes the sign-in code out before it is used", () => {
    const { replaced, address } = page(`${ORIGIN}/#signin=ABCDEFGHJKMNPQRS`);
    expect(takeSignInCode(address)).toBe("ABCDEFGHJKMNPQRS");
    expect(replaced).toEqual([`${ORIGIN}/`]);
  });

  it("leaves an address without a code alone", () => {
    const { replaced, address } = page(`${ORIGIN}/?detached=1#section`);
    expect(takeSignInCode(address)).toBeUndefined();
    expect(replaced).toEqual([]);
  });

  it("takes a node's token out and keeps where the node is", () => {
    const { replaced, address } = page("http://127.0.0.1:4273/?token=secret-value&gateway=http%3A%2F%2F127.0.0.1%3A8876");
    expect(takeQueryToken(address)).toBe("secret-value");
    expect(replaced).toHaveLength(1);
    expect(replaced[0]).not.toContain("secret-value");
    expect(new URL(replaced[0] ?? "").searchParams.get("gateway")).toBe("http://127.0.0.1:8876");
  });
});

it.each([
  ["Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0", "Firefox · Windows"],
  ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15", "Safari · macOS"],
  ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1", "Chrome · iPhone"],
  ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0", "Edge · Windows"],
  ["Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) clarkcant/0.1.0 Chrome/148.0 Electron/44.3.0 Safari/537.36", "ClarkCant · Linux"],
  ["something else", "Browser"],
])("calls %s “%s”", (userAgent, label) => {
  expect(browserLabel(userAgent)).toBe(label);
});

describe("the screen before a browser is let in", () => {
  const draw = (phase: WebSignInProps["phase"], locale: "vi" | "en" = "en"): string => {
    const t = (key: MessageKey) => CATALOGS[locale][key];
    const props: WebSignInProps = { phase, onSignIn: async () => undefined, onRetry: () => undefined, onReload: () => undefined };
    return renderToStaticMarkup(
      createElement(LocaleProvider, { value: { locale, setLocale: () => undefined, t }, children: createElement(WebSignIn, props) }),
    );
  };

  it("asks for a code and says the command that makes one, in the person's language", () => {
    for (const locale of ["en", "vi"] as const) {
      const html = draw({ kind: "signed-out", ended: "none" }, locale);
      expect(html).toContain(SIGN_IN_COMMAND);
      expect(html).toContain(CATALOGS[locale]["webAccess.signIn.title"]);
      expect(html).toContain('autoComplete="one-time-code"');
      expect(html).not.toContain("data-web-session-ended");
    }
  });

  it.each(["expired", "revoked", "signed-out", "wrong-workspace"] as const)("says why a session that was %s is over", (ended) => {
    expect(draw({ kind: "signed-out", ended })).toContain(`data-web-session-ended="${ended}"`);
  });

  it("puts a refused code's reason on the field it is about", () => {
    const html = draw({ kind: "signed-out", ended: "none", refusal: { why: "throttled", retryAfterSeconds: 42 } });
    expect(html).toContain('data-sign-in-refused="throttled"');
    expect(html).toContain("42 seconds");
    expect(html).toContain('aria-invalid="true"');
  });

  it("gives each mismatch its own next step", () => {
    expect(draw({ kind: "node-too-old" })).toContain("Upgrade Clark on that computer");
    expect(draw({ kind: "page-too-old" })).toContain("data-web-access-reload");
    expect(draw({ kind: "unreachable" })).toContain("data-web-access-retry");
    expect(draw({ kind: "address-refused", reason: "start with --public-origin" })).toContain("start with --public-origin");
  });
});
