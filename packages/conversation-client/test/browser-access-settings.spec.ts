import { type ReactElement, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BROWSER_CAPABILITIES, type BrowserCapability, type BrowserCapabilityState, type NodeEnvironment, type WebSessionView } from "@clarkcant/contracts";

import { GatewayClient } from "../src/api.ts";
import { type BrowserSurroundings, browserCapabilities } from "../src/browser-capabilities.ts";
import { LocaleProvider } from "../src/i18n/locale-context.tsx";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";
import { qrModules, qrPath } from "../src/qr-code.ts";
import { AddPhone, PhoneLinkCard, type PhoneLinkCardProps } from "../src/settings/AddPhone.tsx";
import { BrowserList, type BrowserListProps, Places } from "../src/settings/BrowserAccessSettings.tsx";

/** What this browser offers, what the node offers, and which browsers are signed in. */

function draw(element: ReactElement, locale: "vi" | "en" = "en"): string {
  const t = (key: MessageKey) => CATALOGS[locale][key];
  return renderToStaticMarkup(createElement(LocaleProvider, { value: { locale, setLocale: () => undefined, t }, children: element }));
}

/** A sentence the way the markup spells it. */
const inMarkup = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("'", "&#x27;");

const LAPTOP: BrowserSurroundings = {
  isSecureContext: true,
  navigator: {
    mediaDevices: {
      getUserMedia: () => undefined,
      getDisplayMedia: () => undefined,
      enumerateDevices: async () => [{ kind: "audioinput" }, { kind: "videoinput" }],
    },
    clipboard: { writeText: () => undefined },
    permissions: { query: async ({ name }) => ({ state: name === "microphone" ? "granted" : "prompt" }) },
  },
  Notification: { permission: "default" },
};

describe("what this browser offers", () => {
  it("is read from the browser, without asking the person for anything", async () => {
    expect(await browserCapabilities(LAPTOP)).toEqual({
      microphone: "available",
      camera: "ask",
      clipboard: "available",
      "file-picker": "available",
      "screen-capture": "ask",
      notifications: "ask",
    });
  });

  it("knows a page opened over plain http from a browser that has no such thing", async () => {
    // What a browser gives a page at http://home-server:8765: the features are there, and are withheld from it.
    const insecure = await browserCapabilities({ isSecureContext: false, navigator: {} });
    expect(insecure).toMatchObject({ microphone: "insecure", camera: "insecure", "screen-capture": "insecure", clipboard: "insecure", notifications: "insecure" });
    expect(insecure["file-picker"]).toBe("available");

    const bare = await browserCapabilities({ isSecureContext: true, navigator: {} });
    expect(bare).toMatchObject({ microphone: "unsupported", clipboard: "unsupported", notifications: "unsupported" });
  });

  it("knows a machine with no microphone from one whose person said no", async () => {
    const noDevice = await browserCapabilities({
      ...LAPTOP,
      navigator: { ...LAPTOP.navigator, mediaDevices: { ...LAPTOP.navigator.mediaDevices, enumerateDevices: async () => [] } },
    });
    expect(noDevice.microphone).toBe("unsupported");
    const refused = await browserCapabilities({ ...LAPTOP, navigator: { ...LAPTOP.navigator, permissions: { query: async () => ({ state: "denied" }) } } });
    expect(refused.microphone).toBe("denied");
  });

  it("treats a permission the browser will not name as one it asks for on first use", async () => {
    const firefox = await browserCapabilities({
      ...LAPTOP,
      navigator: { ...LAPTOP.navigator, permissions: { query: async () => Promise.reject(new TypeError("not a member of PermissionName")) } },
    });
    expect(firefox.microphone).toBe("ask");
  });
});

const NODE: NodeEnvironment = {
  version: 1,
  node: { nodeId: "node_1", label: "home-server", platform: "linux" },
  workspaceId: "default",
  headless: true,
  resources: {
    projects: { available: true, count: 2 },
    commands: { available: true },
    terminals: { available: false, reason: "no pty here" },
    model: { available: true },
    voice: { available: false },
  },
  pairedNodes: [{ nodeId: "node_2", label: "máy ở bàn" }],
};
const everything = (state: BrowserCapabilityState) =>
  Object.fromEntries(BROWSER_CAPABILITIES.map((capability) => [capability, state])) as Record<BrowserCapability, BrowserCapabilityState>;

/** The part of the markup about one of the three places. */
function place(html: string, name: string): string {
  return html.split('<div class="cc-place"').find((part) => part.includes(`data-place="${name}"`)) ?? "";
}

describe("what is where", () => {
  it("keeps the browser, the node and the paired computers apart", () => {
    const html = draw(createElement(Places, { here: everything("available"), there: { kind: "known", environment: NODE } }));
    expect(place(html, "browser")).toContain('data-browser-capability="microphone"');
    expect(place(html, "browser")).not.toContain("data-node-resource");
    expect(place(html, "node")).toContain('data-node-resource="projects"');
    expect(place(html, "node")).toContain("home-server");
    expect(place(html, "node")).not.toContain("data-browser-capability");
    expect(place(html, "paired")).toContain("máy ở bàn");
    expect(html).toContain('data-node-headless="true"');
  });

  it.each(["en", "vi"] as const)("gives every missing thing a reason and something that works instead, in %s", (locale) => {
    const words = CATALOGS[locale];
    const html = draw(createElement(Places, { here: everything("insecure"), there: { kind: "known", environment: NODE } }), locale);
    for (const capability of BROWSER_CAPABILITIES) {
      expect(html, capability).toContain(inMarkup(`${words["webAccess.why.insecure"]} ${words[`webAccess.instead.${capability}`]}`));
    }
    expect(html).toContain(inMarkup(words["webAccess.missing.terminals"]));
    expect(html).toContain(inMarkup(words["webAccess.missing.voice"]));
  });

  it("does not claim that Clark uses a camera or a screen it does not use", () => {
    const html = draw(createElement(Places, { here: everything("available"), there: { kind: "loading" } }));
    const camera = html.slice(html.indexOf('data-browser-capability="camera"'), html.indexOf('data-browser-capability="clipboard"'));
    expect(camera).toContain(CATALOGS.en["webAccess.state.notUsed"]);
    expect(camera).toContain(CATALOGS.en["webAccess.instead.camera"]);
  });

  it.each(["en", "vi"] as const)("says how to take a photo where the message box has a camera button, whatever this page itself may open, in %s", (locale) => {
    const words = CATALOGS[locale];
    const camera = (state: BrowserCapabilityState): string => {
      const html = draw(createElement(Places, { here: { ...everything("available"), camera: state }, there: { kind: "loading" }, cameraButton: true }), locale);
      return html.slice(html.indexOf('data-browser-capability="camera"'), html.indexOf('data-browser-capability="clipboard"'));
    };
    // The system's camera takes the photo, so neither a blocked permission nor a page without HTTPS stands in the way.
    for (const state of ["available", "ask", "denied", "insecure"] as const) {
      expect(camera(state), state).toContain(words["webAccess.capability.cameraButton"]);
      expect(camera(state), state).toContain(words["webAccess.state.available"]);
      expect(camera(state), state).not.toContain(words["webAccess.state.notUsed"]);
    }
    expect(camera("unsupported")).toContain(words["webAccess.instead.camera"]);
  });

  it("still shows this browser's side when the node is older or newer than the page, and says which", () => {
    const older = draw(createElement(Places, { here: everything("available"), there: { kind: "older" } }));
    expect(older).toContain(inMarkup(CATALOGS.en["webAccess.places.nodeOlder"]));
    expect(older).toContain('data-browser-capability="microphone"');
    const newer = draw(createElement(Places, { here: everything("available"), there: { kind: "newer" } }));
    expect(newer).toContain(inMarkup(CATALOGS.en["webAccess.places.nodeNewer"]));
  });
});

describe("the list of signed-in browsers", () => {
  const session = (over: Partial<WebSessionView>): WebSessionView => ({
    sessionId: "wss_1",
    workspaceId: "default",
    label: "Firefox · Windows",
    createdAt: "2026-01-02T03:04:05.000Z",
    lastSeenAt: "2026-01-03T03:04:05.000Z",
    idleExpiresAt: "2026-01-10T03:04:05.000Z",
    expiresAt: "2026-02-01T03:04:05.000Z",
    current: false,
    ...over,
  });
  const list = (over: Partial<BrowserListProps>) => {
    const props: BrowserListProps = {
      reading: { kind: "known", sessions: [session({ current: true }), session({ sessionId: "wss_2", label: "điện thoại" })] },
      signedInHere: true,
      busy: false,
      onRevoke: () => undefined,
      onRevokeOthers: () => undefined,
      onSignOut: () => undefined,
      ...over,
    };
    return draw(createElement(BrowserList, props));
  };

  it("names each one with when it signed in and was last used, and marks this one", () => {
    const html = list({});
    expect(html).toContain("Firefox · Windows");
    expect(html).toContain("điện thoại");
    expect(html).toMatch(/Signed in .+, last used /u);
    // This one is signed out by its own button, not by the row's.
    expect(html).toContain('data-browser-revoke-one="wss_2"');
    expect(html).not.toContain('data-browser-revoke-one="wss_1"');
    expect(html).toContain("data-browser-sign-out");
    expect(html).toContain('aria-label="Sign out điện thoại"');
  });

  it("offers the owner's own app every browser and no way to sign itself out", () => {
    const html = list({ signedInHere: false, reading: { kind: "known", sessions: [session({})] } });
    expect(html).toContain(CATALOGS.en["webAccess.browsers.revokeAll"]);
    expect(html).not.toContain("data-browser-sign-out");
  });

  it("says how to add a browser, and that an older node cannot", () => {
    expect(list({ reading: { kind: "known", sessions: [] } })).toContain("clarkcant web code");
    expect(list({ reading: { kind: "older" } })).not.toContain("clarkcant web code");
  });
});

describe("adding a phone", () => {
  const LINK = "https://clark.example.com/#signin=ABCD-EFGH-JKMN-PQRS";
  const card = (over: Partial<PhoneLinkCardProps> = {}, locale: "vi" | "en" = "en"): string =>
    draw(
      createElement(PhoneLinkCard, { url: LINK, minutesLeft: 9.2, busy: false, copied: undefined, onCopy: () => undefined, onWithdraw: () => undefined, ...over }),
      locale,
    );
  /** The client over a node that answers with these, and what it was asked. */
  const nodeAnswering = (answers: { status: number; body: unknown }[]): { client: GatewayClient; asked: string[] } => {
    const asked: string[] = [];
    const client = new GatewayClient({
      baseUrl: "http://node.test",
      token: "owner",
      fetchImpl: async (url, init) => {
        asked.push(`${init?.method ?? "GET"} ${new URL(String(url)).pathname}`);
        const { status, body } = answers.shift() ?? { status: 500, body: {} };
        return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      },
    });
    return { client, asked };
  };
  const REF = "a".repeat(43);
  const made = (links: string[]): unknown => ({ code: "ABCD-EFGH-JKMN-PQRS", ref: REF, expiresAt: "2026-01-02T03:14:05.000Z", workspaceId: "default", links });

  it("shows the link as a picture and as text, with how long it lasts", () => {
    const html = card();
    expect(html).toContain(LINK);
    expect(html).toContain(qrPath(qrModules(LINK) ?? []));
    expect(html).toContain("works once, for 10 more minutes");
    expect(card({ minutesLeft: 0.4 })).toContain("less than a minute");
    expect(card({}, "vi")).toContain("còn 10 phút");
  });

  it("says a phone has to be on the private network only where that is what protects it", () => {
    expect(card()).not.toContain("data-phone-network");
    expect(card({ url: "http://100.64.0.9:4317/#signin=ABCD-EFGH-JKMN-PQRS" })).toContain("same private network");
  });

  it("shows the link alone when it is too long to draw", () => {
    const html = card({ url: `https://${"a".repeat(420)}.example/#signin=ABCD-EFGH-JKMN-PQRS` });
    expect(html).not.toContain("<svg");
    expect(html).toContain(CATALOGS.en["webAccess.phone.open"]);
  });

  it("says in one sentence what is missing when no phone could open it, and offers no button", () => {
    const { client } = nodeAnswering([]);
    const html = draw(createElement(AddPhone, { client, openAt: null, onUsed: () => undefined }));
    expect(html).toContain(inMarkup(CATALOGS.en["webAccess.phone.nowhere"]));
    expect(html).not.toContain("<button");
    expect(draw(createElement(AddPhone, { client, openAt: "https://clark.example.com", onUsed: () => undefined }))).toContain("data-phone-add");
  });

  it("hands over the link of the address a phone can reach, never this computer's own", async () => {
    const { client } = nodeAnswering([{ status: 201, body: made(["http://127.0.0.1:4317/#signin=ABCD-EFGH-JKMN-PQRS", LINK]) }]);
    expect(await client.makePhoneLink("https://clark.example.com")).toEqual({ url: LINK, ref: REF });
  });

  it("takes the code back when none of its links would open on a phone", async () => {
    const { client, asked } = nodeAnswering([
      { status: 201, body: made(["http://127.0.0.1:4317/#signin=ABCD-EFGH-JKMN-PQRS"]) },
      { status: 200, body: { state: "withdrawn" } },
    ]);
    await expect(client.makePhoneLink("https://clark.example.com")).rejects.toThrow();
    expect(asked).toEqual(["POST /web-sessions/codes", `DELETE /web-sessions/codes/${REF}`]);
  });

  it("counts a link the node no longer knows as over", async () => {
    const { client } = nodeAnswering([{ status: 404, body: { code: "CODE_NOT_FOUND", message: "x" } }]);
    expect(await client.phoneLinkState(REF)).toBe("expired");
  });
});
