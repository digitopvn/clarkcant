import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect } from "@playwright/test";
import { replyCards, test } from "./layout-journeys.ts";
import { compileAppearance } from "@clarkcant/design-tokens";
import type { DetachedBridge, ImageView } from "@clarkcant/conversation-client";
import { closePageAfterEach } from "./close-page.ts";

closePageAfterEach();

/**
 * The detached widget window, as a page.
 *
 * The window is served by this same app at `?detached=1`, and its bridge is injected by the desktop preload — so the
 * journey can be driven in a browser by standing in for that bridge. That is a fixture proving wiring rather than a
 * provider, which is the honest scope: what is asserted here is that the page shows the instance the host handed
 * over, that it asks the host to act rather than acting itself, and that it never reaches for the conversation.
 *
 * The host side of the relay — the digest it resolves, the lease it moves — is covered by
 * `apps/desktop/test/detached-window.spec.ts` and the desktop smoke test, which are the only places that can see it.
 */

/**
 * The shortest composition the surface builder accepts.
 *
 * The fields are the ones the builder actually reads — `period`, `timezone` and `state` as well as the spec — because
 * a payload missing one of them throws inside the builder rather than rendering an empty surface, and a window that
 * crashed on a payload the host would never send is not a useful fixture. The window's own job is to draw what it is
 * given; whether the host sends a valid composition is the host's test.
 */
const LIVE = {
  compositionId: "comp_detached",
  readOnly: false,
  revision: 3,
  period: "week",
  timezone: "Asia/Saigon",
  state: {},
  stateRevision: 1,
  spec: { instanceId: "widget_detached_1", catalogDigest: "sha256:deadbeef", sections: [], actions: [] },
  bindings: [],
  sections: [],
  availability: {},
};

const BOOTSTRAP = {
  instanceRef: "widget_detached_1",
  title: "Bảng điều khiển",
  widgetKind: "widget",
  live: LIVE,
};

type Recorded = string | { intent: Record<string, unknown> };

async function stubBridge(page: import("@playwright/test").Page, answer: unknown): Promise<void> {
  await page.addInitScript((bootstrapAnswer) => {
    const calls: Recorded[] = [];
    (window as unknown as { __detachedCalls: Recorded[] }).__detachedCalls = calls;
    (window as unknown as { clarkcantDetached: unknown }).clarkcantDetached = {
      onAppearance: (listener: (snapshot: unknown) => void) => {
        (window as unknown as { __emitAppearance: (snapshot: unknown) => void }).__emitAppearance = listener;
        return () => { calls.push("unsubscribe"); };
      },
      bootstrap: async () => {
        calls.push("bootstrap");
        return bootstrapAnswer;
      },
      intent: async (input: Record<string, unknown>) => {
        calls.push({ intent: input });
        return { ok: false, refused: "Hành động này không còn được gắn với widget." };
      },
      release: async () => {
        calls.push("release");
        return { ok: true };
      },
    };
  }, answer);
}

/**
 * The conversation half: which open widgets offer Detach at all.
 *
 * The desktop preload is stood in for with a `detachWidget` that only records, in the top window only, so the control's
 * gating is what is checked. Each widget is opened expanded and waited on until this surface holds its lease, because
 * the button is never offered before that, and an absent button before then would prove nothing.
 */
const NODE_PORT = process.env.CC_E2E_NODE_PORT;
const GATEWAY = `http://127.0.0.1:${NODE_PORT ?? ""}`;

function token(): string {
  const parsed = JSON.parse(readFileSync(join(process.cwd(), ".data", "e2e", "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string" || parsed.localToken === "") throw new Error("no local token");
  return parsed.localToken;
}

async function openConversationWithDetachBridge(page: import("@playwright/test").Page): Promise<void> {
  if (NODE_PORT === undefined || NODE_PORT === "") {
    throw new Error("CC_E2E_NODE_PORT is not set, so this suite does not know which node it is testing; run it through playwright.config.ts");
  }
  await page.addInitScript(() => {
    if (window.top !== window) return;
    const requests: unknown[] = [];
    (window as unknown as { __detachRequests: unknown[] }).__detachRequests = requests;
    (window as unknown as { clarkcant: unknown }).clarkcant = {
      detachWidget: async (input: unknown) => {
        requests.push(input);
        return { ok: false, refused: "recorded only" };
      },
    };
  });
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

async function say(page: import("@playwright/test").Page, text: string): Promise<void> {
  const composer = page.locator("[data-composer='true']");
  await composer.waitFor();
  await composer.fill(text);
  await composer.press("Enter");
}

test("a composed widget open in the conversation offers Detach", async ({ page }) => {
  await openConversationWithDetachBridge(page);
  await say(page, "cho tui xem tổng quan công việc tuần này");
  await expect(page.locator("[data-surface-composition]").first()).toBeVisible({ timeout: 30_000 });
  await page.locator("[data-open-live]").first().click();
  const live = page.locator("[data-pin-live]").first();
  await expect(live.locator("[data-ownership='owner']")).toBeVisible({ timeout: 30_000 });
  await expect(live.locator("[data-detach-widget='true']")).toBeVisible();
});

test("closing the conversation's view of a detached widget closes its window", async ({ page }) => {
  /*
   * The surface that detached a widget is the one listening to take it back. When it goes away while the window is
   * still open - here, by closing the pin - nothing else would, so it asks the host to close the window, which gives
   * the lease back.
   */
  await page.addInitScript(() => {
    if (window.top !== window) return;
    const calls: string[] = [];
    (window as unknown as { __shellCalls: string[] }).__shellCalls = calls;
    (window as unknown as { clarkcant: unknown }).clarkcant = {
      detachWidget: async () => {
        calls.push("detach");
        return { ok: true };
      },
      attachWidget: async () => {
        calls.push("attach");
        return { ok: true, attached: true };
      },
    };
  });
  if (NODE_PORT === undefined || NODE_PORT === "") throw new Error("CC_E2E_NODE_PORT is not set; run this suite through playwright.config.ts");
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  await say(page, "cho tui xem tổng quan công việc tuần này");
  await expect(page.locator("[data-surface-composition]").first()).toBeVisible({ timeout: 30_000 });
  await page.locator("[data-open-live]").first().click();
  const live = page.locator("[data-pin-live]").first();
  await expect(live.locator("[data-ownership='owner']")).toBeVisible({ timeout: 30_000 });

  await live.locator("[data-detach-widget='true']").click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __shellCalls: string[] }).__shellCalls)).toEqual(["detach"]);

  await live.locator("[data-close-live]").click();
  await expect(page.locator("[data-pin-live]")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __shellCalls: string[] }).__shellCalls)).toEqual(["detach", "attach"]);
});

test("a widget in its own frame open in the conversation offers Detach", async ({ page }) => {
  await openConversationWithDetachBridge(page);
  await say(page, "mở trình soạn thảo văn bản");
  const open = page.locator("[data-open-live]").last();
  await expect(open).toBeVisible({ timeout: 20_000 });
  await open.click();
  const live = page.locator("[data-pin-live]").last();
  await expect(live.locator("[data-widget-frame]")).toHaveAttribute("data-frame-status", "ready", { timeout: 20_000 });
  await expect(live.locator("[data-ownership='owner']")).toBeVisible({ timeout: 20_000 });
  // The desktop host relays the frame's reads, writes and presses, so the detached window can run it.
  await expect(live.locator("[data-detach-widget='true']")).toBeVisible();
});
test("the detached composition draws the host revision and follows a checked appearance relay in place", async ({ page }) => {
  const initial = compileAppearance({ scheme: "dark" });
  const next = compileAppearance({ scheme: "light", reducedMotion: true });
  await stubBridge(page, { ok: true, bootstrap: { ...BOOTSTRAP, appearance: initial } });
  let nodeRequests = 0;
  page.on("request", (request) => {
    if (/\/(conversations|themes|preferences|widgets)\b/.test(new URL(request.url()).pathname)) nodeRequests += 1;
  });
  await page.goto("/?detached=1");
  const surface = page.locator("[data-detached-surface='true']");
  await expect(surface).toHaveAttribute("data-detached-instance", BOOTSTRAP.instanceRef);
  await expect(page.locator("html")).toHaveAttribute("data-cc-appearance", initial.revision);
  await surface.evaluate((element) => element.setAttribute("data-test-identity", "kept"));
  const before = await surface.innerText();
  const emit = (snapshot: unknown) => page.evaluate((value) => {
    (window as unknown as { __emitAppearance: (snapshot: unknown) => void }).__emitAppearance(value);
  }, snapshot);
  await emit(next);
  await expect(page.locator("html")).toHaveAttribute("data-cc-appearance", next.revision);
  await expect(page.locator("html")).toHaveAttribute("data-cc-theme", "light");
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--cc-accent").trim().toUpperCase())).toBe(next.tokens.color.accent.toUpperCase());
  await expect(surface).toHaveAttribute("data-test-identity", "kept");
  expect(await surface.innerText()).toBe(before);
  await emit({ ...initial, localToken: "forbidden" });
  await emit({ ...initial, tokens: { ...initial.tokens, color: { ...initial.tokens.color, accent: "url(https://invalid.example)" } } });
  await expect(page.locator("html")).toHaveAttribute("data-cc-appearance", next.revision);
  expect(nodeRequests).toBe(0);
  expect(await page.evaluate(() => sessionStorage.getItem("cc_token"))).toBeNull();
});

test("the detached window draws the instance the host handed over, and asks it to hand back", async ({ page }) => {
  await stubBridge(page, { ok: true, bootstrap: BOOTSTRAP });
  await page.goto("/?detached=1");

  const surface = page.locator("[data-detached-surface='true']");
  await expect(surface).toBeVisible();
  // The same instance the host named, drawn from the composition that came with it — not a copy of one.
  await expect(surface).toHaveAttribute("data-detached-instance", "widget_detached_1");
  await expect(surface).toContainText("Bảng điều khiển");

  // The one control this window owns, and it is a request to the host rather than a local state change.
  await page.locator("[data-detached-release='true']").click();
  const calls = await page.evaluate(() => (window as unknown as { __detachedCalls: Recorded[] }).__detachedCalls);
  expect(calls).toContain("release");
});

/** A frame read as the desktop host answers it: absolute on the node's origin, with a fresh grant each read. */
const FRAME_DOCUMENT = "http://127.0.0.1:47011/frame-fixture/document.html";

function frameLive(frame: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "isolated-frame",
    instanceId: "widget_detached_1",
    revision: 3,
    readOnly: false,
    frame,
    bindings: [{ actionBindingId: "refresh", label: "Refresh", effectCategory: "read", bindingDigest: "sha256:binding" }],
    props: {},
    stateRevision: 1,
    stateVersion: 1,
    state: { count: 1 },
    stateStatus: { kind: "writable" },
    ephemeralStateKeys: [],
    ...extra,
  };
}

/**
 * The detached preload with the frame relays, as `detached-preload.cjs` exposes them. Every call is recorded; none of
 * them names an instance or a conversation, because the host performs each against the instance it opened.
 */
async function stubFrameBridge(page: import("@playwright/test").Page, read: Record<string, unknown>): Promise<void> {
  await page.addInitScript((frameRead) => {
    const calls: unknown[] = [];
    (window as unknown as { __detachedCalls: unknown[] }).__detachedCalls = calls;
    let grant = 0;
    (window as unknown as { clarkcantDetached: unknown }).clarkcantDetached = {
      bootstrap: async () => {
        calls.push("bootstrap");
        // The conversation's own read, whose grant was minted for it: the window mounts only what it reads itself.
        return { ok: true, bootstrap: { instanceRef: "widget_detached_1", title: "Trình soạn thảo", widgetKind: "widget", live: frameRead } };
      },
      frameRead: async (...args: unknown[]) => {
        calls.push({ frameRead: args });
        grant += 1;
        const frame = (frameRead as { frame: { url: string } | null }).frame;
        return { ok: true, live: { ...frameRead, frame: frame === null ? null : { ...frame, url: `${frame.url}?grant=${grant}` } } };
      },
      saveState: async (write: unknown) => {
        calls.push({ saveState: write });
        return { ok: false, code: "RELAY_REFUSED", refused: "recorded only" };
      },
      publishSemantic: async (input: unknown) => {
        calls.push({ publishSemantic: input });
        return { ok: true };
      },
      devSession: async () => {
        calls.push("devSession");
        return { ok: false, code: "NO_DEV_SESSION", refused: "no session" };
      },
      intent: async (input: unknown) => {
        calls.push({ intent: input });
        return { ok: false, refused: "recorded only" };
      },
      release: async () => {
        calls.push("release");
        return { ok: true };
      },
      // The file, job and token relays, recorded and refused: this fixture draws the frame and never uses them.
      artifacts: Object.fromEntries(
        ["pick", "describe", "create", "read", "write", "finalize", "export", "attach", "discard"].map((verb) => [
          verb,
          async (input: unknown) => {
            calls.push({ [`artifacts.${verb}`]: input });
            return { ok: false, code: "RELAY_REFUSED", refused: "recorded only" };
          },
        ]),
      ),
      jobs: Object.fromEntries(
        ["get", "list", "cancel"].map((verb) => [verb, async () => ({ ok: false, code: "RELAY_REFUSED", refused: "recorded only" })]),
      ),
      tokens: Object.fromEntries(
        ["request", "end"].map((verb) => [verb, async () => ({ ok: false, code: "RELAY_REFUSED", refused: "recorded only" })]),
      ),
    };
  }, read);
}

test("a widget in its own frame mounts in the detached window through the host's relays, holding no credential", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let conversationRequests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.includes("/conversations")) conversationRequests += 1;
  });
  // The frame's document, served where the host's read said it is.
  await page.route(`${FRAME_DOCUMENT}*`, (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><p>frame</p>" }));
  await stubFrameBridge(
    page,
    frameLive({ url: FRAME_DOCUMENT, document: "build-1", isolation: "opaque-origin", grantedCapabilities: [], allowedOrigins: [] }),
  );
  await page.goto("/?detached=1");

  const surface = page.locator("[data-detached-surface='true']");
  await expect(surface).toHaveAttribute("data-detached-frame", "true");
  await expect(surface).toHaveAttribute("data-detached-instance", "widget_detached_1");
  const iframe = surface.locator("[data-widget-frame='widget_detached_1'] iframe");
  // The URL from the window's own read, with its own grant, in the same sandbox the conversation uses.
  await expect(iframe).toHaveAttribute("src", `${FRAME_DOCUMENT}?grant=1`);
  await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");

  const calls = await page.evaluate(() => (window as unknown as { __detachedCalls: unknown[] }).__detachedCalls);
  // The frame was read through the relay, which takes no arguments: the host names the instance.
  expect(calls).toContainEqual({ frameRead: [] });
  expect(conversationRequests).toBe(0);
  expect(await page.evaluate(() => [window.sessionStorage.getItem("cc_token"), window.localStorage.getItem("cc_token")])).toEqual([null, null]);
  expect(await page.evaluate(() => Object.keys(window.localStorage).filter((key) => /token/i.test(key)))).toEqual([]);
  expect(errors).toEqual([]);
});

test("a widget whose package is gone shows its text alternative in the detached window, not an empty frame", async ({ page }) => {
  await stubFrameBridge(page, frameLive(null, { textFallback: "Bản nháp: 3 đoạn văn" }));
  await page.goto("/?detached=1");

  const surface = page.locator("[data-detached-surface='true']");
  await expect(surface.locator("[data-widget-text-fallback='true']")).toHaveText("Bản nháp: 3 đoạn văn");
  await expect(surface.locator("iframe")).toHaveCount(0);
  await page.locator("[data-detached-release='true']").click();
  const calls = await page.evaluate(() => (window as unknown as { __detachedCalls: unknown[] }).__detachedCalls);
  expect(calls).toContain("release");
});
test("a window that was handed nothing says so instead of showing an empty frame", async ({ page }) => {
  // "The host refused" and "the widget is blank" look identical on screen and mean opposite things.
  await stubBridge(page, { ok: false, refused: "this window is not showing a detached instance" });
  await page.goto("/?detached=1");

  const surface = page.locator("[data-detached-surface='true']");
  await expect(surface).toBeVisible();
  await expect(surface).toHaveAttribute("data-detached-error", "true");
  await expect(surface).toContainText("this window is not showing a detached instance");
  // And it does not claim to be showing an instance it never received.
  await expect(surface).not.toHaveAttribute("data-detached-instance", /.+/);
});

test("a token in the address bar buys the detached window no conversation", async ({ page }) => {
  /*
   * The claim this test exists for is the negative one. A detached window is served by the same app as the
   * conversation, so the only thing stopping it from reading the conversation is that its branch is taken before
   * anything reads a token. Handing it a real-looking token and asserting that no conversation appears is how that
   * ordering is checked rather than assumed.
   */
  await stubBridge(page, { ok: true, bootstrap: BOOTSTRAP });
  await page.goto("/?detached=1&token=not-a-real-token&gateway=http%3A%2F%2F127.0.0.1%3A1");

  await expect(page.locator("[data-detached-surface='true']")).toBeVisible();
  // No conversation, and none of its controls: not the composer, not the send button, not the token screen.
  await expect(page.locator("[data-composer='true']")).toHaveCount(0);
  await expect(page.locator("[data-needs-token='true']")).toHaveCount(0);
  // The token was never even stored for this tab, which is what "the branch is taken first" means in practice.
  expect(await page.evaluate(() => window.sessionStorage.getItem("cc_token"))).toBeNull();
});

/*
 * The conversation's half of the hand-off, driven through the real surface (`PinnedLiveSurface`) against the real node.
 *
 * The node's lease calls are held or failed with `page.route`, and the page's clock is installed, so the 30 s re-claim
 * can be stepped rather than waited for. The bridge stands in for the desktop preload, recording what it is asked.
 */
const LIVE_OWNER = /\/widgets\/[^/]+\/live-owner$/;
const LIVE_READ = /\/widgets\/[^/]+\/live$/;
const REFRESH_MS = 30_000;

async function openOwnedLiveWidget(
  page: import("@playwright/test").Page,
  bridge: "records" | "throws",
  beforeOpen?: () => Promise<void>,
): Promise<import("@playwright/test").Locator> {
  if (NODE_PORT === undefined || NODE_PORT === "") throw new Error("CC_E2E_NODE_PORT is not set; run this suite through playwright.config.ts");
  await page.addInitScript((mode) => {
    if (window.top !== window) return;
    const calls: string[] = [];
    (window as unknown as { __shellCalls: string[] }).__shellCalls = calls;
    (window as unknown as { clarkcant: unknown }).clarkcant = {
      detachWidget: async () => {
        calls.push("detach");
        if (mode === "throws") throw new Error("the widget window closed while it was loading");
        return { ok: true };
      },
      attachWidget: async () => {
        calls.push("attach");
        return { ok: true, attached: true };
      },
    };
  }, bridge);
  await page.clock.install();
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  await say(page, "cho tui xem tổng quan công việc tuần này");
  await expect(page.locator("[data-surface-composition]").first()).toBeVisible({ timeout: 30_000 });
  await beforeOpen?.();
  await page.locator("[data-open-live]").first().click();
  return page.locator("[data-pin-live]").first();
}

function shellCalls(page: import("@playwright/test").Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __shellCalls: string[] }).__shellCalls);
}

test("a detach the desktop shell throws on tells the person, takes the widget back and leaves no uncaught error", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const live = await openOwnedLiveWidget(page, "throws");
  await expect(live.locator("[data-ownership='owner']")).toBeVisible({ timeout: 30_000 });

  await live.locator("[data-detach-widget='true']").click();
  await expect.poll(() => shellCalls(page)).toEqual(["detach"]);
  await expect(live.locator("[data-live-notice='true']")).toContainText("the widget window closed while it was loading");
  await expect(live.locator("[data-ownership='owner']")).toBeVisible();
  expect(errors).toEqual([]);
});

test("a re-claim the node never answers does not stop the next one, and Detach waits for the one on its way", async ({ page }) => {
  const live = await openOwnedLiveWidget(page, "records");
  await expect(live.locator("[data-ownership='owner']")).toBeVisible({ timeout: 30_000 });

  const held: Array<import("@playwright/test").Route> = [];
  const releases: string[] = [];
  await page.route(LIVE_OWNER, async (route) => {
    const method = route.request().method();
    if (method === "POST") {
      held.push(route);
      return;
    }
    if (method === "DELETE") releases.push("release");
    await route.continue();
  });

  // The first re-claim is never answered. It times out well inside the interval, so the next tick still re-claims.
  await page.clock.fastForward(REFRESH_MS);
  await expect.poll(() => held.length).toBe(1);
  // Stepped in two jumps, as real time would pass: the deadline (10 s) fires and settles before the next tick is due.
  await page.clock.fastForward(10_000);
  await page.clock.fastForward(REFRESH_MS - 10_000);
  await expect.poll(() => held.length).toBe(2);
  await expect(live.locator("[data-ownership='owner']")).toBeVisible();

  // Detach waits for the re-claim on its way: nothing is released while it is still out.
  await live.locator("[data-detach-widget='true']").click();
  await page.waitForTimeout(300);
  expect(releases).toEqual([]);
  expect(await shellCalls(page)).toEqual([]);

  await held[1]?.continue();
  await expect.poll(() => releases).toEqual(["release"]);
  await expect.poll(() => shellCalls(page)).toEqual(["detach"]);
});

test("a re-claim that never lands does not stall Detach past its bound", async ({ page }) => {
  const live = await openOwnedLiveWidget(page, "records");
  await expect(live.locator("[data-ownership='owner']")).toBeVisible({ timeout: 30_000 });

  let reclaims = 0;
  const releases: string[] = [];
  await page.route(LIVE_OWNER, async (route) => {
    const method = route.request().method();
    if (method === "POST") {
      // Held for good: a node that accepted the call and never answers.
      reclaims += 1;
      return;
    }
    if (method === "DELETE") releases.push("release");
    await route.continue();
  });
  await page.clock.fastForward(REFRESH_MS);
  await expect.poll(() => reclaims).toBe(1);

  await live.locator("[data-detach-widget='true']").click();
  await page.waitForTimeout(300);
  expect(releases).toEqual([]);
  await page.clock.fastForward(5_000);
  await expect.poll(() => releases).toEqual(["release"]);
  await expect.poll(() => shellCalls(page)).toEqual(["detach"]);
});

test("a surface that could not read its widget recovers once a re-claim succeeds and the read does", async ({ page }) => {
  let failReads = false;
  const live = await openOwnedLiveWidget(page, "records", async () => {
    // The first read of the opened surface fails; every read after it is answered by the node.
    failReads = true;
    await page.route(LIVE_READ, async (route) => {
      if (route.request().method() === "GET" && failReads) {
        failReads = false;
        await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "UNAVAILABLE", message: "the widget could not be read" } }) });
        return;
      }
      await route.continue();
    });
  });
  await expect(live.locator("[data-ownership='error']")).toBeVisible({ timeout: 30_000 });

  await page.clock.fastForward(REFRESH_MS);
  await expect(live.locator("[data-ownership='owner']")).toBeVisible({ timeout: 10_000 });
  await expect(live.locator("[data-detach-widget='true']")).toBeVisible();
});

/*
 * A widget's files from a detached window, end to end against the real node.
 *
 * The test process stands in for the desktop host, as `main.mjs` performs each relay: it holds the node's token, calls
 * the bound instance's routes, picks and saves "in the OS dialog" itself, and tells the conversation window when a file
 * was attached. The detached page holds no token and names no instance; the conversation page hears only the push.
 */
const PICKED_TEXT = "ghi chu tu cua so rieng\n".repeat(40);
const COPY_TEXT = PICKED_TEXT.slice(0, 2_000).toUpperCase();

function nodeAnswer(status: number, body: Record<string, unknown>): Record<string, unknown> {
  if (status >= 200 && status < 300) return { ok: true, ...body };
  return { ok: false, code: String(body["code"] ?? "UNKNOWN"), refused: String(body["message"] ?? `status ${String(status)}`) };
}

for (const [concurrent, lostReply] of [[7, false], [4, false], [4, true]] as const) {
  const result = lostReply ? "a lost reply" : "a refusal";
  test(`a queued detached undo cannot overwrite a concurrent save of ${String(concurrent)} after ${result} for an edit to 4`, async ({ page, request, context }) => {
    test.setTimeout(60_000);
    await openConversationWithDetachBridge(page);
    const headers = { authorization: `Bearer ${token()}` };
    const proposal = {
      title: "Production quantities",
      state: { copies: { type: "number", initial: 1 }, prior: { type: "number", initial: 1 } },
      layout: { kind: "stack", children: [
        { kind: "widget", widget: "canvas.input@1", props: { label: "Copies", kind: "number", min: 1, max: 10 },
          on: [{ event: "input.change", steps: [{ op: "adjust", key: "copies", previous: "prior" }] }] },
        { kind: "widget", widget: "canvas.details@1", props: { items: [{ label: "Pages per copy", value: "12" }] },
          feed: [{ op: "scale", key: "copies", factor: 12, label: "Pages" }] },
      ] },
    };
    const snapshots = page.locator("[data-widget-instance][data-snapshot]").filter({ hasText: proposal.title });
    const before = await snapshots.count();
    await say(page, "bố cục JSON " + JSON.stringify(proposal));
    await expect(snapshots).toHaveCount(before + 1, { timeout: 20_000 });
    const instanceRef = await snapshots.last().locator("[data-open-live]").getAttribute("data-open-live");
    const conversation = await page.evaluate(() => sessionStorage.getItem("cc_conversation"));
    if (!instanceRef || !conversation) throw new Error("no live production quantities");
    const widget = `${GATEWAY}/conversations/${conversation}/widgets/${instanceRef}`;
    const ownerToken = randomUUID();
    expect((await request.post(`${widget}/live-owner`, { headers, data: { ownerToken, surface: "detached", leaseMs: 90_000 } })).status()).toBe(200);
    const read = async () => {
      const response = await request.get(`${widget}/live`, { headers });
      expect(response.status()).toBe(200);
      const { conversationId: _conversation, ...live } = await response.json() as {
        conversationId: string; revision: number; state: { graph?: { copies: number; prior: number } };
        bindings: { actionBindingId: string; bindingDigest: string }[];
      };
      return live;
    };
    const initial = await read();
    const binding = initial.bindings[0]!;
    type Intent = Parameters<DetachedBridge["intent"]>[0];
    const press = ({ actionBindingId, expectedRevision, input }: Intent) => request.post(`${widget}/actions`, {
      headers, data: { instanceId: instanceRef, actionBindingId, expectedRevision, input, invocationId: randomUUID(), expectedBindingDigest: binding.bindingDigest },
    });
    const detached = await context.newPage();
    const statuses: number[] = [];
    let resume!: () => void;
    const delayed = new Promise<void>((resolve) => { resume = resolve; });
    await detached.exposeFunction("__readQuantity", async () => ({ ok: true, live: await read() }));
    await detached.exposeFunction("__writeQuantity", async (intent: Intent) => {
      const answer = await press(intent);
      statuses.push(answer.status());
      if (statuses.length === 1) {
        await delayed;
        if (lostReply) throw new Error("The bridge lost the action reply");
      }
      const body = await answer.json() as Record<string, unknown>;
      return answer.ok() ? { ok: true, result: { revision: body["revision"] } } : nodeAnswer(answer.status(), body);
    });
    await detached.addInitScript((bootstrap) => {
      const host = window as unknown as { __readQuantity: () => Promise<unknown>; __writeQuantity: (intent: unknown) => Promise<unknown> };
      (window as unknown as { clarkcantDetached: unknown }).clarkcantDetached = {
        bootstrap: async () => ({ ok: true, bootstrap }),
        compositionRead: () => host.__readQuantity(),
        intent: (intent: unknown) => host.__writeQuantity(intent),
      };
    }, { instanceRef, live: initial, widgetKind: "widget", title: proposal.title });
    try {
      await detached.goto("/?detached=1");
      const copies = detached.getByRole("spinbutton", { name: "Copies" });
      await expect(copies).toHaveValue("1");
      await copies.fill("4");
      // A concurrent writer commits before Apply. Hold the real 409 until Undo is queued behind it.
      expect((await press({
        instanceRef, actionBindingId: binding.actionBindingId, expectedRevision: initial.revision,
        input: { event: "input.change", payload: { value: concurrent } },
      })).status()).toBe(200);
      await copies.press("Enter");
      await expect.poll(() => statuses).toEqual([409]);
      await detached.getByRole("button", { name: /Hoàn tác về 1|Undo to 1/u }).click();
      await expect(copies).toHaveValue("1");
      resume();
      await expect(copies).toHaveValue(String(concurrent));
      await expect(detached.locator('[data-calculated-item="Pages"] strong')).toHaveText(String(concurrent * 12));
      await expect(detached.locator("[data-detached-notice]")).toBeVisible();
      expect(statuses).toEqual([409]);
      expect((await read()).state.graph).toEqual({ copies: concurrent, prior: 1 });
      // A fresh edit and its Undo are still usable after reconciliation.
      await copies.fill("3");
      await copies.press("Enter");
      await expect.poll(() => statuses).toEqual([409, 200]);
      await detached.getByRole("button", { name: new RegExp(`(Hoàn tác về|Undo to) ${String(concurrent)}`, "u") }).click();
      await expect.poll(() => statuses).toEqual([409, 200, 200]);
      expect((await read()).state.graph).toEqual({ copies: concurrent, prior: 3 });
    } finally {
      resume();
      await detached.close();
      await request.delete(`${widget}/live-owner`, { headers, data: { ownerToken } });
    }
  });
}

test("a detached survey reads imported photos and reconciles refused and unconfirmed choices before the next write", async ({ page, request, context }) => {
  test.setTimeout(120_000);
  await openConversationWithDetachBridge(page);
  const headers = { authorization: `Bearer ${token()}` };
  const surveys = page.locator("[data-widget-instance][data-snapshot]").filter({ has: page.locator("[data-layout-root] [data-map-viewport]") });
  // The newest one. Not by page order: the stage lifts the current turn's card ahead of the transcript.
  const latest = replyCards(page, "[data-widget-instance][data-snapshot]").filter({ has: page.locator("[data-layout-root] [data-map-viewport]") }).last();
  const before = await surveys.count();
  await say(page, "bố cục bản đồ");
  await expect(surveys).toHaveCount(before + 1, { timeout: 30_000 });
  // The graph journey can already have imported these same map views. A description must identify just one import.
  const { images } = await (await request.get(`${GATEWAY}/images`, { headers })).json() as { images: ImageView[] };
  const added = new Set<string>();
  const refs = new Set<string>();
  for (const [key, altText] of [["hanoi", "Hà Nội gần"], ["danang", "Đà Nẵng gần"], ["hanoi", "Hà Nội xa"]] as const) {
    let image = images.find((entry) => entry.alt === altText);
    if (!image) {
      await latest.locator(`[data-map-select='${key}']`).click();
      const viewport = latest.locator("[data-map-viewport]");
      if (altText === "Hà Nội xa") await viewport.press("-");
      const uploaded = await request.post(`${GATEWAY}/images`, {
        headers, data: { altText, mimeType: "image/png", dataBase64: (await viewport.screenshot()).toString("base64") },
      });
      expect(uploaded.status()).toBe(201);
      image = (await uploaded.json() as { image: ImageView }).image;
      added.add(image.url);
    }
    refs.add(image.imageId);
  }
  await say(page, "bố cục bản đồ nhiều ảnh");
  await expect(surveys).toHaveCount(before + 2, { timeout: 30_000 });
  const instanceRef = await latest.locator("[data-open-live]").getAttribute("data-open-live");
  const conversation = await page.evaluate(() => sessionStorage.getItem("cc_conversation"));
  if (!instanceRef || !conversation) throw new Error("the survey has no live instance");
  const widget = `${GATEWAY}/conversations/${conversation}/widgets/${instanceRef}`;
  const ownerToken = randomUUID();
  expect((await request.post(`${widget}/live-owner`, { headers, data: { ownerToken, surface: "detached", leaseMs: 90_000 } })).status()).toBe(200);

  // Only this host stand-in has the node's token. The detached page receives image bytes and its own live composition.
  const read = async () => {
    const response = await request.get(`${widget}/live`, { headers });
    expect(response.status()).toBe(200);
    const { conversationId: _conversation, ...live } = await response.json() as {
      conversationId: string; revision: number; bindings: { actionBindingId: string; bindingDigest: string }[]; state: { graph?: { place?: string } };
    };
    return live;
  };
  const initial = await read();
  type Intent = Parameters<DetachedBridge["intent"]>[0];
  const press = async ({ actionBindingId, expectedRevision, input }: Intent) => request.post(`${widget}/actions`, {
    headers,
    data: {
      instanceId: instanceRef, actionBindingId, expectedRevision, input, invocationId: randomUUID(),
      expectedBindingDigest: initial.bindings.find((entry) => entry.actionBindingId === actionBindingId)?.bindingDigest,
    },
  });
  const detached = await context.newPage();
  const statuses: number[] = [];
  const pictures: string[] = [];
  const revoked: string[] = [];
  const direct: string[] = [];
  let reads = 0;
  let last!: Intent;
  let loseReply = false;
  let failRead = false;
  let hold: Promise<void> | undefined;
  detached.on("request", (sent) => { if (sent.url().startsWith(GATEWAY)) direct.push(sent.url()); });
  await detached.clock.install();
  await detached.exposeFunction("__surveyRevoked", (url: string) => { revoked.push(url); });
  await detached.exposeFunction("__surveyRead", async () => {
    reads += 1;
    await hold;
    if (failRead) throw new Error("connection lost");
    return { ok: true, live: await read() };
  });
  await detached.exposeFunction("__surveyImage", async (ref: string) => {
    pictures.push(ref);
    if (!refs.has(ref)) throw new Error("unexpected image reference");
    const response = await request.get(`${GATEWAY}/images/${ref}`, { headers });
    return response.ok() ? { ok: true, bytes: [...await response.body()], mimeType: response.headers()["content-type"] } : { ok: false };
  });
  await detached.exposeFunction("__surveyIntent", async (intent: Intent) => {
    last = intent;
    const response = await press(intent);
    statuses.push(response.status());
    if (loseReply) {
      loseReply = false;
      throw new Error("reply lost after commit");
    }
    const body = await response.json() as Record<string, unknown>;
    return response.ok() ? { ok: true, result: { revision: body["revision"] } } : nodeAnswer(response.status(), body);
  });
  await detached.addInitScript((bootstrap) => {
    const host = window as unknown as {
      __surveyRead: () => Promise<unknown>; __surveyIntent: (intent: unknown) => Promise<unknown>;
      __surveyImage: (ref: string) => Promise<{ ok: boolean; bytes: number[] }>;
      __surveyRevoked: (url: string) => Promise<void>;
    };
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (url) => {
      revoke(url);
      void host.__surveyRevoked(url);
    };
    (window as unknown as { clarkcantDetached: unknown }).clarkcantDetached = {
      bootstrap: async () => ({ ok: true, bootstrap }),
      compositionRead: () => host.__surveyRead(),
      intent: (intent: unknown) => host.__surveyIntent(intent),
      imageRead: async (ref: string) => {
        const answer = await host.__surveyImage(ref);
        return answer.ok ? { ...answer, bytes: new Uint8Array(answer.bytes) } : answer;
      },
    };
  }, { instanceRef, live: initial, widgetKind: "widget", title: "Khảo sát" });
  try {
    await detached.goto("/?detached=1");
    const gallery = detached.locator(".cc-gallery-select");
    const chosen = detached.locator(".cc-gallery-select[aria-pressed='true']");
    const viewport = detached.locator("[data-map-viewport]");
    const costs = detached.locator("[data-section-id='list-1'] [data-list-item]");
    await expect(gallery).toHaveCount(3);
    await expect(gallery.first().locator("img")).toHaveAttribute("src", /^blob:/u);
    await expect.poll(() => gallery.first().locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    expect(pictures.sort()).toEqual([...refs].sort()); // Shared by the carousel and gallery, read once.

    await gallery.last().press("Enter");
    await expect.poll(() => statuses).toEqual([200]);
    await expect(chosen).toHaveAccessibleName("Hà Nội xa");
    // A concurrent write keeps the same graph but moves the revision. Refusing a map change must reset the filter.
    expect((await press({ ...last, expectedRevision: (await read()).revision })).status()).toBe(200);
    await detached.locator("[data-map-select='danang']").click();
    await expect.poll(() => statuses).toEqual([200, 409]);
    await expect(costs).toHaveText([/Vé tàu/u]);
    await expect(detached.locator("[data-map-select='hanoi']")).toHaveAttribute("aria-pressed", "true");
    await expect(detached.locator("[data-detached-notice]")).toBeVisible();

    // The next photo really commits. Its lost answer must not turn into a replay, or undo Escape during the read.
    const beforeLoss = reads;
    let release!: () => void;
    hold = new Promise<void>((resolve) => { release = resolve; });
    loseReply = true;
    try {
      await gallery.first().click();
      await expect.poll(() => reads).toBe(beforeLoss + 1);
      await expect(chosen).toHaveCount(0);
      await viewport.press("Escape");
      await expect(costs).toHaveCount(2);
      expect(statuses).toEqual([200, 409, 200]);
    } finally {
      release();
    }
    await expect.poll(() => statuses).toEqual([200, 409, 200, 200]);
    expect(last.input).toEqual({ event: "map.select", payload: { selectedId: "" } });
    expect((await read()).state.graph?.place).toBe("");
    await expect(chosen).toHaveCount(0);
    await expect(costs).toHaveCount(2);

    // With the node unreachable, stop accepting writes. Retrying only reads the confirmed selection.
    await expect.poll(() => reads).toBe(beforeLoss + 2);
    const selectedRef = await gallery.nth(1).locator("img").getAttribute("data-image-ref");
    if (!selectedRef) throw new Error("no selected picture reference");
    failRead = true;
    loseReply = true;
    await gallery.nth(1).click();
    await expect(detached.locator("[data-detached-error]")).toBeVisible();
    await expect(gallery).toHaveCount(0);
    failRead = false;
    await detached.locator("[data-detached-error] button").click();
    await expect(gallery).toHaveCount(3);
    await expect(chosen).toHaveAccessibleName("Đà Nẵng gần");
    await expect(detached.locator(".cc-carousel img")).toHaveAttribute("data-image-ref", selectedRef);

    // Delete while the bytes are displayed. Refocusing must retire just that URL and preserve the confirmed place.
    const beforeRemoval = pictures.length;
    const urls = await gallery.locator("img").evaluateAll((images) => images.map((image) => (image as HTMLImageElement).src));
    const remove = async (ref: string) => {
      const path = `/images/${ref}`;
      expect((await request.delete(GATEWAY + path, { headers })).status()).toBe(200);
      added.delete(path);
    };
    await chosen.focus();
    await remove(selectedRef);
    await detached.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(gallery).toHaveCount(2, { timeout: 3_000 });
    await expect.poll(() => revoked).toContain(urls[1]);
    const missing = detached.locator(".cc-gallery [aria-disabled='true']").filter({ hasText: "Đà Nẵng gần" });
    await expect(missing).toBeFocused();
    await missing.press("Enter");
    await expect(chosen).toHaveCount(0);
    await expect(detached.locator(".cc-carousel")).toContainText("Đà Nẵng gần");
    await expect(detached.locator(".cc-carousel img")).toHaveCount(0);
    await expect(detached.locator("[data-map-select='danang']")).toHaveAttribute("aria-pressed", "true");
    await expect(costs).toHaveText([/Thuê xe/u]);
    expect(statuses).toEqual([200, 409, 200, 200, 200]);

    // An idle window also notices removal. The surviving button still sends its original graph index.
    await gallery.last().focus();
    await remove((await gallery.first().locator("img").getAttribute("data-image-ref"))!);
    await detached.clock.fastForward(30_000);
    await expect(gallery).toHaveCount(1);
    // The carousel lost its last image. Its description must not take focus from the gallery.
    await expect(detached.locator("[data-slot='pictures'][data-availability='missing']")).toHaveCount(1);
    await expect.poll(() => revoked).toContain(urls[0]);
    await expect(gallery.locator("img")).toHaveAttribute("src", urls[2]!);
    await expect(gallery).toBeFocused();
    expect(pictures).toHaveLength(beforeRemoval);
    await gallery.press("Enter");
    await expect.poll(() => statuses).toEqual([200, 409, 200, 200, 200, 200]);
    expect(last.input).toEqual({ event: "media.select", payload: { selectedIndex: 2 } });
    await expect(chosen).toHaveAccessibleName("Hà Nội xa");
    await expect(costs).toHaveText([/Vé tàu/u]);

    // A slow availability read shares the action queue. Repeated ticks and focus events cannot compete with Escape.
    const beforeCheck = reads;
    hold = new Promise<void>((resolve) => { release = resolve; });
    try {
      await detached.clock.fastForward(30_000);
      await expect.poll(() => reads).toBe(beforeCheck + 1);
      await detached.clock.fastForward(30_000);
      await detached.evaluate(() => window.dispatchEvent(new Event("focus")));
      await viewport.press("Escape");
      await expect(costs).toHaveCount(2);
      expect(reads).toBe(beforeCheck + 1);
      expect(statuses).toHaveLength(6);
    } finally {
      release();
    }
    await expect.poll(() => statuses).toEqual([200, 409, 200, 200, 200, 200, 200]);
    await expect.poll(() => reads).toBe(beforeCheck + 2);
    await expect(viewport).toBeFocused();
    await expect(chosen).toHaveCount(0);
    expect((await read()).state.graph?.place).toBe("");

    // A failed background check must not discard a press queued behind it. Only the node confirms the press.
    const beforeFailure = reads;
    const stale = detached.locator("[data-detached-stale]");
    hold = new Promise<void>((resolve) => { release = resolve; });
    failRead = true;
    try {
      await detached.clock.fastForward(30_000);
      await expect.poll(() => reads).toBe(beforeFailure + 1);
      await gallery.press("Enter");
      await expect(chosen).toHaveAccessibleName("Hà Nội xa");
      expect(statuses).toHaveLength(7);
    } finally {
      release();
    }
    await expect.poll(() => statuses).toEqual([200, 409, 200, 200, 200, 200, 200, 200]);
    expect(last.input).toEqual({ event: "media.select", payload: { selectedIndex: 2 } });
    expect((await read()).state.graph?.place).toBe("hanoi");
    await expect(stale).toHaveText(/sẽ tự kiểm tra lại|will check again automatically/u);
    await expect(detached.locator("[data-detached-error]")).toHaveCount(0);
    await expect(gallery).toBeFocused();
    await expect(gallery.locator("img")).toHaveAttribute("src", urls[2]!);
    failRead = false;
    await detached.clock.fastForward(15_000);
    await expect(stale).toHaveCount(0);
    await expect(chosen).toHaveAccessibleName("Hà Nội xa");
    await expect(gallery).toBeFocused();
    expect(reads).toBe(beforeFailure + 2);
    expect(statuses).toHaveLength(8);

    // The passive check succeeds while Escape waits. Its follow-up is still just checking pictures.
    const start = reads;
    hold = new Promise<void>((resolve) => { release = resolve; });
    let finish!: () => void;
    try {
      await detached.clock.fastForward(15_000);
      await expect.poll(() => reads).toBe(start + 1);
      await viewport.press("Escape");
      await expect(chosen).toHaveCount(0);
      hold = new Promise<void>((resolve) => { finish = resolve; });
    } finally {
      release();
    }
    try {
      await expect.poll(() => reads).toBe(start + 2);
      expect(statuses).toHaveLength(9);
      failRead = true;
      await gallery.press("Enter");
      await expect(chosen).toHaveAccessibleName("Hà Nội xa");
    } finally {
      finish();
    }
    await expect.poll(() => statuses.slice(8)).toEqual([200, 200]);
    await expect(stale).toBeVisible();
    failRead = false;
    await detached.clock.fastForward(15_000);
    await expect(stale).toHaveCount(0);
    await expect(chosen).toHaveAccessibleName("Hà Nội xa");
    expect((await read()).state.graph?.place).toBe("hanoi");
    // The final gallery button disappears with the last import. Keep the keyboard in that region.
    const region = detached.locator("[data-slot='pictures']").first();
    await gallery.focus();
    await remove((await gallery.locator("img").getAttribute("data-image-ref"))!);
    await detached.clock.fastForward(15_000);
    await expect(region).toHaveAttribute("data-availability", "missing");
    await expect(region.locator("summary")).toBeFocused();
    await expect.poll(() => revoked).toContain(urls[2]);
    expect(statuses).toHaveLength(10);
    expect(pictures).toHaveLength(beforeRemoval);
    expect(direct).toEqual([]);
    expect(await detached.evaluate(() => [sessionStorage.getItem("cc_token"), localStorage.getItem("cc_token")])).toEqual([null, null]);
  } finally {
    await detached.close();
    await request.delete(`${widget}/live-owner`, { headers, data: { ownerToken } });
    for (const path of added) await request.delete(GATEWAY + path, { headers });
  }
});

test("a widget in a detached window exports through the host and attaches into the conversation's composer", async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  if (NODE_PORT === undefined || NODE_PORT === "") throw new Error("CC_E2E_NODE_PORT is not set; run this suite through playwright.config.ts");
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const shell = await context.newPage();
  // The conversation window, with the one desktop push this journey needs.
  await shell.addInitScript(() => {
    if (window.top !== window) return;
    (window as unknown as { clarkcant: unknown }).clarkcant = {
      onArtifactAttached: (listener: (payload: unknown) => void) => {
        (window as unknown as { __pushAttached: (payload: unknown) => void }).__pushAttached = listener;
        return () => undefined;
      },
    };
  });
  await shell.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(shell.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  await say(shell, "widget tệp");
  const open = shell.locator("[data-open-live]").last();
  await expect(open).toBeVisible({ timeout: 20_000 });
  const instanceId = await open.getAttribute("data-open-live");
  const conversationId = await shell.evaluate(() => window.sessionStorage.getItem("cc_conversation"));
  if (instanceId === null || conversationId === null) throw new Error("the conversation did not place the file widget");

  const widget = `/conversations/${encodeURIComponent(conversationId)}/widgets/${encodeURIComponent(instanceId)}`;
  const node = async (path: string, init: { method: string; body?: unknown }) => {
    const response = await fetch(`${GATEWAY}${path}`, {
      method: init.method,
      headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    return response;
  };
  const json = async (path: string, init: { method: string; body?: unknown }) => {
    const response = await node(path, init);
    return nodeAnswer(response.status, (await response.json().catch(() => ({}))) as Record<string, unknown>);
  };
  const frameRead = async () => {
    const read = await json(`${widget}/live`, { method: "GET" });
    if (read.ok !== true) return read;
    const { ok: _ok, ...live } = read as { ok: true; frame?: { url: string } | null };
    return { ok: true, live: { ...live, frame: live.frame ? { ...live.frame, url: new URL(live.frame.url, GATEWAY).toString() } : null } };
  };
  const asked: Array<{ verb: string; payload: unknown }> = [];
  let pickedName: string | undefined;

  const detached = await context.newPage();
  await detached.exposeFunction("__hostRelay", async (verb: string, payload: Record<string, unknown> | null) => {
    asked.push({ verb, payload });
    const p = payload ?? {};
    const artifact = (rest = "") => `${widget}/artifacts/${encodeURIComponent(String(p["artifactId"]))}${rest}`;
    switch (verb) {
      case "bootstrap": {
        const read = await frameRead();
        return read.ok === true ? { ok: true, bootstrap: { instanceRef: instanceId, title: "widget tệp", widgetKind: "widget", live: read["live"] } } : read;
      }
      case "frame.read":
        return frameRead();
      case "state.save": {
        const saved = await json(`${widget}/state`, { method: "POST", body: p });
        return saved.ok === true ? { ok: true, saved } : saved;
      }
      case "semantic.publish":
        return json(`${widget}/semantic`, { method: "POST", body: { proposal: p["proposal"] } });
      case "dev.session":
        return { ok: false, code: "NO_DEV_SESSION", refused: "no dev session" };
      case "release":
        return { ok: true };
      case "artifacts.pick": {
        // The person's choice in the OS dialog: the bytes go from the host to the node, and only the bare name comes back.
        pickedName = "ghi-chu.txt";
        const picked = await json(`${widget}/artifacts/pick`, {
          method: "POST",
          body: { accept: p["accept"] ?? [], name: pickedName, mimeType: "text/plain", contentBase64: Buffer.from(PICKED_TEXT).toString("base64") },
        });
        return picked.ok === true ? { ok: true, canceled: false, artifactRef: picked["artifactRef"], original: { name: pickedName } } : picked;
      }
      case "artifacts.describe":
        return json(artifact(), { method: "GET" });
      case "artifacts.create":
        return json(`${widget}/artifacts`, { method: "POST", body: p });
      case "artifacts.read":
        return json(artifact(`/content?offset=${String(p["offset"])}&length=${String(p["length"])}`), { method: "GET" });
      case "artifacts.write":
        return json(artifact("/chunks"), { method: "POST", body: { offset: p["offset"], contentBase64: p["chunkBase64"] } });
      case "artifacts.finalize":
        return json(artifact("/finalize"), { method: "POST", body: {} });
      case "artifacts.export": {
        const described = await json(artifact(), { method: "GET" });
        if (described.ok !== true) return described;
        const exported = await node(`/artifacts/${encodeURIComponent(String(p["artifactId"]))}/export`, {
          method: "POST",
          body: { suggestedName: p["suggestedName"] },
        });
        if (!exported.ok) return nodeAnswer(exported.status, (await exported.json()) as Record<string, unknown>);
        // Save As, answered: the host writes the bytes where the person chose, and tells the window only that it did.
        const name = String(p["suggestedName"]);
        writeFileSync(testInfo.outputPath(name), Buffer.from(await exported.arrayBuffer()));
        return { ok: true, saved: true, name };
      }
      case "artifacts.attach": {
        const attached = await json(artifact("/attach"), { method: "POST", body: p["name"] === undefined ? {} : { name: p["name"] } });
        if (attached.ok === true) {
          const push = { conversationId, attachmentRef: attached["attachmentRef"] };
          await shell.evaluate((payload) => (window as unknown as { __pushAttached: (value: unknown) => void }).__pushAttached(payload), push);
        }
        return attached;
      }
      case "artifacts.discard":
        return json(artifact(), { method: "DELETE" });
      default:
        return { ok: false, code: "RELAY_REFUSED", refused: `the stand-in host does not relay ${verb}` };
    }
  });
  await detached.addInitScript(() => {
    if (window.top !== window) return;
    const relay = (verb: string, payload?: unknown) =>
      (window as unknown as { __hostRelay: (verb: string, payload: unknown) => Promise<unknown> }).__hostRelay(verb, payload ?? null);
    const verbs = (family: string, names: string[]) => Object.fromEntries(names.map((name) => [name, (input?: unknown) => relay(`${family}.${name}`, input)]));
    (window as unknown as { clarkcantDetached: unknown }).clarkcantDetached = {
      bootstrap: () => relay("bootstrap"),
      frameRead: () => relay("frame.read"),
      saveState: (write: unknown) => relay("state.save", write),
      publishSemantic: (input: unknown) => relay("semantic.publish", input),
      devSession: () => relay("dev.session"),
      intent: (input: unknown) => relay("intent", input),
      release: () => relay("release"),
      artifacts: verbs("artifacts", ["pick", "describe", "create", "read", "write", "finalize", "export", "attach", "discard"]),
      jobs: verbs("jobs", ["get", "list", "cancel"]),
      tokens: verbs("tokens", ["request", "end"]),
    };
  });
  await detached.goto("/?detached=1");

  const surface = detached.locator("[data-detached-surface='true']");
  await expect(surface.locator("[data-widget-frame]")).toHaveAttribute("data-frame-status", "ready", { timeout: 20_000 });
  const frame = detached.frameLocator("[data-widget-frame] iframe");
  await expect(frame.locator("[data-widget-ready]")).toHaveCount(1, { timeout: 20_000 });
  await expect(frame.locator("[data-artifact-available='true']")).toHaveCount(1);

  // The pick is the host's: the window's own question, then the "OS dialog" the host opens over it.
  await frame.locator("[data-artifact-pick]").click();
  const pickPrompt = detached.locator("[data-artifact-prompt='pick']");
  // Whole and pressable in this window, narrow or wide.
  for (const size of [{ width: 390, height: 844 }, { width: 1280, height: 720 }]) {
    await detached.setViewportSize(size);
    await expect(pickPrompt).toBeInViewport({ ratio: 1 });
    await pickPrompt.locator("[data-artifact-choose]").click({ trial: true });
    await detached.screenshot({ path: testInfo.outputPath(`detached-artifact-pick-${String(size.width)}.png`) });
  }
  await pickPrompt.locator("[data-artifact-choose]").click();
  await expect(frame.locator("[data-artifact-status='picked']")).toHaveCount(1, { timeout: 20_000 });
  await frame.locator("[data-artifact-read]").click();
  await expect(frame.locator("[data-artifact-status='read']")).toHaveCount(1, { timeout: 20_000 });
  await frame.locator("[data-artifact-create]").click();
  await expect(frame.locator("[data-artifact-status='finalized']")).toHaveCount(1, { timeout: 20_000 });

  // In a short window a widget can grow over everything. The question then lies over it, and it takes no press.
  await detached.setViewportSize({ width: 390, height: 500 });
  await frame.locator("body").evaluate(() => {
    const seen = window as unknown as {
      presses: number;
      clarkcantWidget: { api: () => { host: { resize: (size: { height: number }) => void } } };
    };
    seen.presses = 0;
    window.addEventListener("mousedown", () => (seen.presses += 1), { capture: true });
    seen.clarkcantWidget.api().host.resize({ height: 1_200 });
  });
  const widgetPresses = (): Promise<number> => frame.locator("body").evaluate(() => (window as unknown as { presses: number }).presses);
  const mounted = detached.locator("[data-widget-frame] iframe");
  await expect.poll(async () => (await mounted.boundingBox())?.height ?? 0).toBeGreaterThan(1_000);

  // Save As in the window's own chrome; replacing the file picked in this window is offered, by name.
  await frame.locator("[data-artifact-export]").click();
  const pressedSoFar = await widgetPresses();
  const savePrompt = detached.locator("[data-artifact-prompt='export']");
  await expect(savePrompt).toBeVisible();
  await expect(savePrompt.locator("[data-artifact-replace]")).toContainText("ghi-chu.txt");
  await expect(savePrompt.locator("[data-artifact-web-original]")).toHaveCount(0);
  await expect(mounted).toHaveAttribute("data-held-by-question", "");
  await expect(savePrompt).toBeInViewport({ ratio: 1 });
  await savePrompt.locator("[data-artifact-save]").click({ trial: true });
  await detached.screenshot({ path: testInfo.outputPath("detached-artifact-held-390.png") });
  // Where the widget is, beside the question: the press reaches the window, not the widget.
  const question = await savePrompt.boundingBox();
  if (question === null) throw new Error("the question is not on screen");
  await detached.mouse.click(195, question.y > 250 ? question.y - 20 : question.y + question.height + 20);
  expect(await widgetPresses()).toBe(pressedSoFar);
  // An answer is a press on its own, not one straight after another.
  await detached.waitForTimeout(1_300);
  await savePrompt.locator("[data-artifact-save]").click();
  await expect(mounted).not.toHaveAttribute("data-held-by-question", "");
  await detached.setViewportSize({ width: 1280, height: 720 });
  await expect(frame.locator("[data-artifact-status='saved']")).toHaveCount(1, { timeout: 20_000 });
  await expect(detached.locator("[data-artifact-notice='info']")).toContainText("ban-viet-hoa.txt");
  expect(readFileSync(testInfo.outputPath("ban-viet-hoa.txt"), "utf8")).toBe(COPY_TEXT);
  await detached.screenshot({ path: testInfo.outputPath("detached-artifact-saved.png"), fullPage: true });

  // Attaching puts the copy in the conversation's composer, not the detached window's.
  await frame.locator("[data-artifact-attach]").click();
  await expect(frame.locator("[data-artifact-status='attached']")).toHaveCount(1, { timeout: 20_000 });
  const chip = shell.locator("[data-attachment-chip]").last();
  await expect(chip).toHaveAttribute("data-attachment-state", "ready", { timeout: 20_000 });
  await expect(chip).toContainText("ban-viet-hoa.txt");
  await expect(detached.locator("[data-attachment-chip]")).toHaveCount(0);
  await shell.screenshot({ path: testInfo.outputPath("shell-attached-chip.png"), fullPage: true });

  // Every relay named only the frame's own request: never the instance, the conversation or a path.
  const verbsAsked = new Set(asked.map((entry) => entry.verb));
  for (const verb of ["artifacts.pick", "artifacts.read", "artifacts.create", "artifacts.write", "artifacts.finalize", "artifacts.export", "artifacts.attach"]) {
    expect(verbsAsked.has(verb), verb).toBe(true);
  }
  for (const entry of asked) {
    expect(JSON.stringify(entry.payload ?? {})).not.toMatch(/instanceId|conversationId|widget_|conv_/);
  }
  expect(await detached.evaluate(() => [window.sessionStorage.getItem("cc_token"), window.localStorage.getItem("cc_token")])).toEqual([null, null]);
  await context.close();
});

const TEXT_EDITOR = {
  packageId: "com.clarkcant.reference.text-editor",
  digest: "sha256:text-editor-reference-digest",
  widgetId: "com.clarkcant.reference.text-editor.main@1",
};

/**
 * Clark acting on a widget open in its own window, asked out loud.
 *
 * The text editor is placed through `place_widget`, so its offered actions are bound as a real install binds them, and
 * detached from the conversation's pin into a second page that stands in for the detached window. Both desktop bridges
 * are stood in for by this test as the host: the detached window's relays go to the node with the host's token, and the
 * conversation's `forwardWidgetPerform` pushes the perform to the detached page, whose report the host posts to the node.
 * The voice provider is the fixture (`CC_VOICE_FIXTURE=1`); the voice socket, the policy, the node's perform and the
 * frame are real, and the edit is asserted in the detached window's frame.
 */
test("asked out loud, Clark edits the text selected in an editor open in its own window", async ({ browser }) => {
  test.setTimeout(180_000);
  if (NODE_PORT === undefined || NODE_PORT === "") throw new Error("CC_E2E_NODE_PORT is not set; run this suite through playwright.config.ts");
  const auth = { authorization: `Bearer ${token()}`, "content-type": "application/json" };
  const listed = (await (await fetch(`${GATEWAY}/packages`, { headers: auth })).json()) as { packages: { packageId: string }[] };
  const installedBefore = listed.packages.some((entry) => entry.packageId === TEXT_EDITOR.packageId);
  if (!installedBefore) {
    const installed = await fetch(`${GATEWAY}/packages/install`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ packageId: TEXT_EDITOR.packageId, version: "1.0.0", localDigest: TEXT_EDITOR.digest }),
    });
    if (!installed.ok) {
      const restored = await fetch(`${GATEWAY}/packages/${encodeURIComponent(TEXT_EDITOR.packageId)}/restore`, { method: "POST", headers: auth });
      expect(restored.ok, `install answered ${String(installed.status)}`).toBe(true);
    }
  }
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const shell = await context.newPage();
    const detached = await context.newPage();
    let opened: { conversationId: string; instanceId: string } | undefined;
    const forwarded: Record<string, unknown>[] = [];
    const reports: { performId: string; status: number }[] = [];
    let selectionPublished: () => void = () => undefined;
    const published = new Promise<void>((resolve) => {
      selectionPublished = resolve;
    });

    const node = async (path: string, init: { method: string; body?: unknown }) => {
      const response = await fetch(`${GATEWAY}${path}`, {
        method: init.method,
        headers: auth,
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
      return nodeAnswer(response.status, (await response.json().catch(() => ({}))) as Record<string, unknown>);
    };
    const widget = () => {
      if (opened === undefined) throw new Error("nothing is detached");
      return `/conversations/${encodeURIComponent(opened.conversationId)}/widgets/${encodeURIComponent(opened.instanceId)}`;
    };
    const frameRead = async () => {
      const read = await node(`${widget()}/live`, { method: "GET" });
      if (read.ok !== true) return read;
      const { ok: _ok, ...live } = read as { ok: true; frame?: { url: string } | null };
      return { ok: true, live: { ...live, frame: live.frame ? { ...live.frame, url: new URL(live.frame.url, GATEWAY).toString() } : null } };
    };

    // The conversation's half of the host: detaching claims the lease for the window, and a perform is pushed to it.
    await shell.exposeFunction("__hostDetach", async (input: { conversationId: string; instanceId: string }) => {
      opened = { conversationId: input.conversationId, instanceId: input.instanceId };
      const claimed = await node(`${widget()}/live-owner`, {
        method: "POST",
        body: { ownerToken: "owner-detached-e2e", surface: "detached", leaseMs: 90_000 },
      });
      if (claimed.ok !== true) return claimed;
      await detached.goto("/?detached=1");
      return { ok: true, detached: { instanceRef: input.instanceId } };
    });
    await shell.exposeFunction("__hostForward", async (request: Record<string, unknown>) => {
      forwarded.push(request);
      if (opened === undefined || request["instanceId"] !== opened.instanceId) {
        return { ok: false, code: "FRAME_NOT_MOUNTED", refused: "no widget window is showing that instance" };
      }
      const push = { performId: request["performId"], action: request["action"], input: request["input"] };
      await detached.evaluate((value) => (window as unknown as { __pushPerform: (push: unknown) => void }).__pushPerform(value), push);
      return { ok: true };
    });
    await shell.addInitScript(() => {
      if (window.top !== window) return;
      const host = window as unknown as {
        __hostDetach: (input: unknown) => Promise<unknown>;
        __hostForward: (request: unknown) => Promise<unknown>;
      };
      (window as unknown as { clarkcant: unknown }).clarkcant = {
        detachWidget: (input: unknown) => host.__hostDetach(input),
        attachWidget: async () => ({ ok: true, attached: false }),
        forwardWidgetPerform: (request: unknown) => host.__hostForward(request),
      };
    });

    // The detached window's half: its relays, and the perform pushed to it and reported back.
    await detached.exposeFunction("__hostRelay", async (verb: string, payload: Record<string, unknown> | null) => {
      const p = payload ?? {};
      const artifact = (rest = "") => `${widget()}/artifacts/${encodeURIComponent(String(p["artifactId"]))}${rest}`;
      switch (verb) {
        case "bootstrap": {
          const read = await frameRead();
          return read.ok === true
            ? { ok: true, bootstrap: { instanceRef: opened?.instanceId, title: "Trình soạn thảo", widgetKind: "widget", live: read["live"] } }
            : read;
        }
        case "frame.read":
          return frameRead();
        case "state.save": {
          const saved = await node(`${widget()}/state`, { method: "POST", body: p });
          return saved.ok === true ? { ok: true, saved } : saved;
        }
        case "semantic.publish": {
          const answer = await node(`${widget()}/semantic`, { method: "POST", body: { proposal: p["proposal"] } });
          if (answer.ok === true && JSON.stringify(p).includes("selectedText")) selectionPublished();
          return answer;
        }
        case "dev.session":
          return { ok: false, code: "NO_DEV_SESSION", refused: "no dev session" };
        case "release":
          return { ok: true };
        case "artifacts.pick": {
          const picked = await node(`${widget()}/artifacts/pick`, {
            method: "POST",
            body: { accept: p["accept"] ?? [], name: "ghi-chu.txt", mimeType: "text/plain", contentBase64: Buffer.from(EDITOR_TEXT).toString("base64") },
          });
          return picked.ok === true ? { ok: true, canceled: false, artifactRef: picked["artifactRef"], original: { name: "ghi-chu.txt" } } : picked;
        }
        case "artifacts.describe":
          return node(artifact(), { method: "GET" });
        case "artifacts.read":
          return node(artifact(`/content?offset=${String(p["offset"])}&length=${String(p["length"])}`), { method: "GET" });
        case "perform.report": {
          const response = await fetch(`${GATEWAY}/app-intents/widget-perform/${encodeURIComponent(String(p["performId"]))}`, {
            method: "POST",
            headers: auth,
            body: JSON.stringify(p["report"]),
          });
          reports.push({ performId: String(p["performId"]), status: response.status });
          return response.ok ? { ok: true } : { ok: false, code: "PERFORM_NOT_EXPECTED", refused: `status ${String(response.status)}` };
        }
        default:
          return { ok: false, code: "RELAY_REFUSED", refused: `the stand-in host does not relay ${verb}` };
      }
    });
    await detached.addInitScript(() => {
      if (window.top !== window) return;
      const relay = (verb: string, payload?: unknown) =>
        (window as unknown as { __hostRelay: (verb: string, payload: unknown) => Promise<unknown> }).__hostRelay(verb, payload ?? null);
      const verbs = (family: string, names: string[]) => Object.fromEntries(names.map((name) => [name, (input?: unknown) => relay(`${family}.${name}`, input)]));
      let listener: ((push: unknown) => void) | undefined;
      (window as unknown as { __pushPerform: (push: unknown) => void }).__pushPerform = (push) => listener?.(push);
      (window as unknown as { clarkcantDetached: unknown }).clarkcantDetached = {
        bootstrap: () => relay("bootstrap"),
        frameRead: () => relay("frame.read"),
        saveState: (write: unknown) => relay("state.save", write),
        publishSemantic: (input: unknown) => relay("semantic.publish", input),
        devSession: () => relay("dev.session"),
        intent: (input: unknown) => relay("intent", input),
        release: () => relay("release"),
        artifacts: verbs("artifacts", ["pick", "describe", "create", "read", "write", "finalize", "export", "attach", "discard"]),
        jobs: verbs("jobs", ["get", "list", "cancel"]),
        tokens: verbs("tokens", ["request", "end"]),
        onPerform: (next: (push: unknown) => void) => {
          listener = next;
          return () => {
            listener = undefined;
          };
        },
        reportPerform: (answer: unknown) => relay("perform.report", answer),
      };
    });

    // Placed and opened in the conversation, then detached into its own window.
    await shell.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
    await expect(shell.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
    await say(shell, `place widget ${TEXT_EDITOR.widgetId}`);
    await expect(shell.getByText("Fixture: tui gọi place_widget").last()).toContainText("Actions you can perform on it", { timeout: 20_000 });
    await shell.locator("[data-open-live]").last().click();
    const live = shell.locator("[data-pin-live]").last();
    await expect(live.locator("[data-widget-frame]")).toHaveAttribute("data-frame-status", "ready", { timeout: 20_000 });
    await expect(live.locator("[data-ownership='owner']")).toBeVisible({ timeout: 20_000 });
    await live.locator("[data-detach-widget='true']").click();
    await expect(live.locator("[data-widget-frame]")).toHaveCount(0, { timeout: 20_000 });

    const surface = detached.locator("[data-detached-surface='true']");
    await expect(surface.locator("[data-widget-frame]")).toHaveAttribute("data-frame-status", "ready", { timeout: 20_000 });
    const frame = detached.frameLocator("[data-widget-frame] iframe");
    await expect(frame.locator("#root[data-editor-ready='true']")).toHaveCount(1, { timeout: 20_000 });

    // A file opened in the detached window, through the host's pick.
    await frame.locator("[data-editor-open]").click();
    await detached.locator("[data-artifact-prompt='pick'] [data-artifact-choose]").click();
    await expect(frame.locator("[data-editor-status='opened']")).toHaveCount(1, { timeout: 20_000 });

    // The selection the node holds is what Clark's replacement is computed from; the request is spoken once it lands.

    await frame.locator("[data-editor-text]").evaluate((element) => {
      const area = element as HTMLTextAreaElement;
      const start = area.value.indexOf("hãy viết hoa câu này.");
      area.focus();
      area.setSelectionRange(start, start + "hãy viết hoa câu này.".length);
      area.dispatchEvent(new Event("select"));
    });
    await expect(frame.locator("[data-editor-meta]")).toContainText("đã chọn 21 ký tự");
    await published;

    const scripted = await fetch(`${GATEWAY}/voice-fixture/words`, { method: "POST", headers: auth, body: JSON.stringify({ words: "uppercase the selection" }) });
    expect(scripted.status).toBe(200);
    await shell.locator('[data-voice-open="true"]').click();

    await expect(frame.locator("[data-editor-text]")).toHaveValue("Dòng một.\nHÃY VIẾT HOA CÂU NÀY.\nDòng ba.\n", { timeout: 30_000 });
    await expect(frame.locator("[data-editor-status]")).toContainText("Clark đã thay đoạn đã chọn.");
    // The perform went to the window through the host, and the window's report settled it at the node.
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0]).toMatchObject({ v: 1, instanceId: opened?.instanceId, action: "replaceSelection" });
    expect(reports).toEqual([{ performId: String(forwarded[0]?.["performId"]), status: 200 }]);
    await expect(shell.getByText("Fixture: tui gọi perform_widget_action").last()).toContainText("Done", { timeout: 30_000 });
  } finally {
    await context.close();
    if (!installedBefore) await fetch(`${GATEWAY}/packages/${encodeURIComponent(TEXT_EDITOR.packageId)}/uninstall`, { method: "POST", headers: auth });
  }
});

const EDITOR_TEXT = "Dòng một.\nhãy viết hoa câu này.\nDòng ba.\n";

test("a detached widget reads again when the desktop says something changed, and not on a timer", async ({ page }) => {
  // No frame document: a mounted frame reads again for reasons of its own, such as renewing its address.
  await stubFrameBridge(
    page,
    frameLive(null, { bindings: [{ actionBindingId: "refresh", label: "Refresh", effectCategory: "read", bindingDigest: "sha256:binding", available: true }] }),
  );
  await page.addInitScript(() => {
    const host = window as unknown as { clarkcantDetached: Record<string, unknown>; __tell: () => void };
    host.clarkcantDetached["onPackagesChanged"] = (listener: () => void) => {
      host.__tell = listener;
      return () => undefined;
    };
  });
  await page.clock.install();
  await page.goto("/?detached=1");
  await expect(page.locator("[data-detached-surface='true']")).toHaveAttribute("data-detached-frame", "true");
  const reads = (): Promise<number> =>
    page.evaluate(() => (window as unknown as { __detachedCalls: unknown[] }).__detachedCalls.filter((call) => typeof call === "object" && call !== null && "frameRead" in call).length);
  await expect.poll(reads).toBeGreaterThan(0);
  const before = await reads();
  await page.clock.fastForward(30_000);
  expect(await reads()).toBe(before);
  await page.evaluate(() => (window as unknown as { __tell: () => void }).__tell());
  await expect.poll(reads).toBe(before + 1);
});

test("the conversation tells an open detached window when the node says its records changed", async ({ page }) => {
  await page.addInitScript(() => {
    if (window.top !== window) return;
    const host = window as unknown as { __told: number; clarkcant: unknown };
    host.__told = 0;
    host.clarkcant = {
      detachWidget: async () => ({ ok: true }),
      attachWidget: async () => ({ ok: true, attached: true }),
      notifyPackagesChanged: async () => {
        host.__told += 1;
      },
    };
  });
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  await say(page, "cho tui xem tổng quan công việc tuần này");
  await expect(page.locator("[data-surface-composition]").first()).toBeVisible({ timeout: 30_000 });
  await page.locator("[data-open-live]").first().click();
  const live = page.locator("[data-pin-live]").first();
  await expect(live.locator("[data-ownership='owner']")).toBeVisible({ timeout: 30_000 });
  await live.locator("[data-detach-widget='true']").click();
  await expect(live.locator("[data-ownership='elsewhere']")).toBeVisible();

  await page.waitForTimeout(3_000);
  const told = (): Promise<number> => page.evaluate(() => (window as unknown as { __told: number }).__told);
  const before = await told();
  const conversationId = await page.evaluate(() => Object.values(window.sessionStorage).find((value) => String(value).startsWith("conv_")));
  const sent = await page.request.post(`${GATEWAY}/conversations/${String(conversationId)}/messages`, {
    headers: { authorization: `Bearer ${token()}` },
    data: { text: "chào từ nơi khác" },
  });
  expect(sent.ok()).toBe(true);
  await expect.poll(told).toBeGreaterThan(before);
});
