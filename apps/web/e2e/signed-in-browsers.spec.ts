import { mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { type Browser, type BrowserContext, type Page, expect } from "@playwright/test";
import { test } from "./layout-journeys.ts";

import { readHomeAddress } from "../../desktop/src/other-homes.mjs";
import { gateVoice, openOrb, rows, said } from "./orb-harness.ts";
import { type OwnNode, startOwnNode } from "./own-node.ts";

/**
 * Browsers signed in to a node that runs somewhere else.
 *
 * The node is its own process with no screen, sound or graphics, started the way a server starts one, and it serves the
 * page itself. Each browser is a context of its own: nothing is shared between two of them but the node. Codes come from
 * the command-line client, which is the only place a person gets one.
 */

const EVIDENCE = join(process.cwd(), "plans", "reports", "evidence");
const LABEL = "home-server";
/** Answered by the scripted model with a real command, run by the node on the node's own machine. */
const TASK = "chạy lệnh tự động";
/** Answered slowly, for about a minute. */
const LONG_REPLY = "viết một câu trả lời thật dài";
/** Answered with plain text at once. */
const SHORT = "thử audio giả lập";
const SHORT_REPLY = "Fixture đã nhận câu bạn nói";

let node: OwnNode;
const contexts: BrowserContext[] = [];

test.beforeAll(async () => {
  mkdirSync(EVIDENCE, { recursive: true });
  node = await startOwnNode(LABEL);
});
test.afterEach(async () => {
  for (const context of contexts.splice(0)) await context.close();
  await node.cli("web", "revoke", "--all");
});
test.afterAll(async () => {
  await node.stop();
});

interface Client {
  context: BrowserContext;
  page: Page;
  /** Every address this browser asked for. */
  urls: string[];
  /** What the page sends to show that a page of this node wrote the request. */
  proof: () => string;
}

async function newBrowser(browser: Browser): Promise<Client> {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  contexts.push(context);
  const urls: string[] = [];
  let proof = "";
  context.on("request", (request) => {
    urls.push(request.url());
    const bearer = request.headers()["authorization"];
    if (request.url().startsWith(node.origin) && bearer !== undefined) proof = bearer.replace(/^Bearer /u, "");
  });
  return { context, page: await context.newPage(), urls, proof: () => proof };
}

async function newCode(label?: string): Promise<{ code: string; link: string }> {
  const issued = (await node.cli("web", "code", ...(label === undefined ? [] : ["--label", label]))) as { code: string; links: string[] };
  const link = issued.links[0];
  if (link === undefined) throw new Error("the node serves no page");
  return { code: issued.code, link };
}

/** Sign a browser in through the link, past the first-run screen when this node has not been used yet. */
async function signIn(browser: Browser, label: string): Promise<Client & { code: string }> {
  const client = await newBrowser(browser);
  const { code, link } = await newCode(label);
  await client.page.goto(link);
  const start = client.page.locator("[data-onboarding-start]");
  await expect(start.or(client.page.locator("[data-composer]"))).toBeVisible({ timeout: 20_000 });
  if (await start.isVisible()) await start.click();
  await expect(client.page.locator("[data-composer]")).toBeVisible();
  return { ...client, code };
}

/** The same page as a person sees it on a desk and on a phone, in both themes. Kept for looking at, not compared. */
async function photograph(page: Page, name: string, what: string): Promise<void> {
  const before = page.viewportSize() ?? { width: 1280, height: 800 };
  for (const [size, viewport] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 844 }]] as const) {
    await page.setViewportSize(viewport);
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.locator(what).evaluate((element) => element.scrollIntoView({ block: "start" }));
      await page.screenshot({ path: join(EVIDENCE, `${name}-${size}-${colorScheme}.png`) });
    }
  }
  await page.emulateMedia({ colorScheme: null });
  await page.setViewportSize(before);
}

async function send(page: Page, text: string): Promise<void> {
  await page.locator("[data-composer]").fill(text);
  await page.locator("[data-send]").click();
}

async function sessionId(label: string): Promise<string> {
  const { sessions } = (await node.cli("web", "sessions")) as { sessions: { sessionId: string; label: string }[] };
  const found = sessions.find((session) => session.label === label);
  if (found === undefined) throw new Error(`no browser called ${label} is signed in`);
  return found.sessionId;
}

/** What the page answers when it asks the node itself, with everything a signed-in page has. */
async function asPage(client: Client, path: string): Promise<{ status: number; code: string | undefined }> {
  return client.page.evaluate(
    async ([to, proof]) => {
      const response = await fetch(to ?? "", { headers: { authorization: `Bearer ${proof ?? ""}` } });
      const body = (await response.json().catch(() => ({}))) as { code?: string };
      return { status: response.status, code: body.code };
    },
    [path, client.proof()],
  );
}

/** Files the node stores for messages: the rows it keeps and the bytes on its disk. */
function storedFiles(): { rows: number; bytes: number } {
  const db = new DatabaseSync(join(node.dataDir, "node.sqlite"), { readOnly: true });
  try {
    const { rows } = db.prepare("SELECT COUNT(*) AS rows FROM attachments").get() as { rows: number };
    const folder = join(node.dataDir, "blobs");
    let bytes = 0;
    for (const entry of readdirSync(folder, { recursive: true, encoding: "utf8" })) {
      const stat = statSync(join(folder, entry));
      if (stat.isFile()) bytes += stat.size;
    }
    return { rows, bytes };
  } catch (cause) {
    // No folder yet is no bytes; anything else is a broken test.
    if ((cause as { code?: string }).code !== "ENOENT") throw cause;
    return { rows: 0, bytes: 0 };
  } finally {
    db.close();
  }
}

test("the first browser signed in to a new node sees the Orb, and is told when it was signed out there", async ({ browser }) => {
  const fresh = await startOwnNode("first-visit");
  try {
    const { links } = (await fresh.cli("web", "code", "--label", "laptop")) as { links: string[] };
    const { page } = await newBrowser(browser);
    await page.goto(links[0] ?? "");
    await expect(page.locator("[data-onboarding-start]")).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("[data-onboarding] .cc-hero-orb canvas"), "the first screen has its Orb").toBeVisible();

    // The node closes the page's event stream with the session, so it is told there and then, with nothing pressed.
    await fresh.cli("web", "revoke", "--all");
    await expect(page.locator('[data-web-session-ended="revoked"]')).toBeVisible();
  } finally {
    await fresh.stop();
  }
});

test("work asked for in one browser goes on without it, and a second browser carries it on", async ({ browser }) => {
  test.setTimeout(180_000);
  const laptop = await signIn(browser, "laptop");
  await send(laptop.page, TASK);
  const receipt = laptop.page.locator('[data-tool-name="run_command"]').first();
  await expect(receipt).toContainText("fixture ran", { timeout: 30_000 });

  await send(laptop.page, LONG_REPLY);
  await expect(laptop.page.locator(".cc-scroll")).toContainText("Đoạn 5.", { timeout: 20_000 });
  // The laptop lid closes. Nobody pressed Stop.
  await laptop.context.close();
  contexts.splice(contexts.indexOf(laptop.context), 1);

  const phone = await signIn(browser, "phone");
  // The same conversation, the finished work in it, and the answer that is still being written.
  await expect(phone.page.locator('[data-tool-name="run_command"]').first()).toContainText("fixture ran");
  await expect(phone.page.locator('[data-role="user"]')).toHaveCount(2);
  await expect(phone.page.locator("[data-reply-elsewhere]")).toBeVisible();

  // It arrives here, whole, without anybody asking again.
  await expect(phone.page.locator('[data-role="assistant"]').last()).toContainText("Đoạn 400.", { timeout: 120_000 });
  await expect(phone.page.locator("[data-reply-elsewhere]")).toHaveCount(0);
  await expect(phone.page.locator('[data-role="user"]')).toHaveCount(2);
  await expect(phone.page.locator('[data-tool-name="run_command"]')).toHaveCount(1);

  // And the conversation carries on from here.
  await send(phone.page, SHORT);
  await expect(phone.page.locator('[data-role="assistant"]').last()).toContainText(SHORT_REPLY, { timeout: 20_000 });
});

test("a browser the owner signs out loses its open answer and everything it could read, and the work stays", async ({ browser }) => {
  const laptop = await signIn(browser, "laptop");
  const phone = await signIn(browser, "phone");
  const started = laptop.page.waitForResponse((response) => response.url().endsWith("/messages/stream"));
  await send(laptop.page, LONG_REPLY);
  const stream = await started;
  await expect(laptop.page.locator(".cc-scroll")).toContainText("Đoạn 5.", { timeout: 20_000 });
  const conversation = /\/conversations\/([^/]+)\/messages/u.exec(stream.url())?.[1] ?? "";
  expect((await asPage(laptop, `/conversations/${conversation}/timeline`)).status).toBe(200);

  await node.cli("web", "revoke", await sessionId("laptop"));

  // The stream ends now, not when its answer would have: the reply has most of a minute left.
  expect(await stream.finished()).toBeNull();
  await expect(laptop.page.locator('[data-web-session-ended="revoked"]')).toBeVisible();
  await expect(laptop.page.locator("[data-composer]")).toHaveCount(0);
  for (const path of [`/conversations/${conversation}/timeline`, "/conversations", "/environment", "/artifacts/anything", "/attachments/anything"]) {
    expect(await asPage(laptop, path), path).toEqual({ status: 401, code: "SESSION_ENDED" });
  }
  // Nothing the person was reading or writing is left in the tab.
  expect(await laptop.page.evaluate(() => Object.keys(sessionStorage))).not.toContain("cc_draft");
  await laptop.page.reload();
  await expect(laptop.page.locator("[data-sign-in-code]")).toBeVisible();

  // The other browser is untouched, and still has the answer to stop.
  await phone.page.reload();
  await expect(phone.page.locator("[data-reply-elsewhere]")).toBeVisible();
  // A refused file beside the composer is nothing to send, so Stop stays where Send would be.
  await phone.page.locator("[data-attachment-input]").setInputFiles({ name: "chay.exe", mimeType: "application/x-msdownload", buffer: Buffer.from("MZ") });
  await expect(phone.page.locator('[data-attachment-chip][data-attachment-state="failed"]')).toBeVisible();
  await phone.page.locator("[data-stop]").click();
  await expect(phone.page.locator("[data-reply-elsewhere]")).toHaveCount(0, { timeout: 20_000 });
});

test("a code works once and for ten minutes, and says so when it no longer does", async ({ browser }) => {
  const first = await signIn(browser, "laptop");
  const second = await newBrowser(browser);
  await second.page.goto(`${node.origin}/#signin=${first.code}`);
  await expect(second.page.locator('[data-sign-in-refused="used"]')).toBeVisible();
  expect(second.page.url()).toBe(`${node.origin}/`);

  const late = await newCode();
  await node.advance(10 * 60_000 + 1_000);
  await second.page.locator("[data-sign-in-code]").fill(late.code);
  await second.page.locator("[data-sign-in-submit]").click();
  await expect(second.page.locator('[data-sign-in-refused="expired"]')).toBeVisible();
  // It never got in, and it is told nothing.
  expect((await asPage(second, "/conversations")).status).toBe(401);

  // One that is typed the way people type them, in lower case and with spaces, is good.
  const { code } = await newCode("typed");
  await second.page.locator("[data-sign-in-code]").fill(code.toLowerCase().replaceAll("-", " "));
  await second.page.locator("[data-sign-in-submit]").click();
  await expect(second.page.locator("[data-composer], [data-onboarding-start]").first()).toBeVisible();
  await sessionId("typed");
});

test("a page of another site cannot act through a browser that is signed in", async ({ browser, baseURL }) => {
  const laptop = await signIn(browser, "laptop");
  await send(laptop.page, SHORT);
  await expect(laptop.page.locator('[data-role="assistant"]').last()).toContainText(SHORT_REPLY, { timeout: 20_000 });
  const conversations = async () => ((await node.cli("conversations")) as { conversations: unknown[] }).conversations.length;
  const before = await conversations();

  // Another port of the same host is another site's page as far as this node is concerned, and to a browser it is the
  // same site: the cookie goes with the request, which is what makes this the hard case.
  const elsewhere = await laptop.context.newPage();
  await elsewhere.goto(baseURL ?? "");
  const network = await laptop.context.newCDPSession(elsewhere);
  await network.send("Network.enable");
  // The two halves of what was sent arrive in either order, and this page asks its own server for things too.
  const asked = new Map<string, string>();
  const cookiesOn = new Map<string, string[]>();
  network.on("Network.requestWillBeSent", ({ requestId, request }) => asked.set(requestId, request.url));
  network.on("Network.requestWillBeSentExtraInfo", ({ requestId, associatedCookies }) => {
    cookiesOn.set(requestId, associatedCookies.filter(({ blockedReasons }) => blockedReasons.length === 0).map(({ cookie }) => cookie.name));
  });
  const sentTo = (path: string): string[] => [...asked].filter(([, url]) => url === `${node.origin}${path}`).flatMap(([id]) => cookiesOn.get(id) ?? []);
  const post = async (path: string, body: object): Promise<number> => {
    const answered = elsewhere.waitForResponse((response) => response.url() === `${node.origin}${path}`);
    await elsewhere.evaluate(
      async ([url, text]) => void (await fetch(url, { method: "POST", mode: "no-cors", credentials: "include", body: text })),
      [`${node.origin}${path}`, JSON.stringify(body)] as const,
    );
    return (await answered).status();
  };
  // Work: the cookie arrives without the page's own half, so nobody is asking.
  expect(await post("/conversations", { title: "planted" })).toBe(401);
  // Signing the browser in as somebody else: refused for where it came from, and the code is still good afterwards.
  const { code, link } = await newCode();
  expect(await post("/web-session", { version: 1, code })).toBe(403);
  for (const path of ["/conversations", "/web-session"]) expect(sentTo(path), path).toEqual([expect.stringMatching(/^clarkcant_web_/u)]);
  expect(await conversations()).toBe(before);
  const { page } = await newBrowser(browser);
  await page.goto(link);
  await expect(page.locator("[data-composer], [data-onboarding-start]").first()).toBeVisible();
});

test("neither a token, a code nor a session is left in the page, its address, its storage or the node's log", async ({ browser }) => {
  const laptop = await signIn(browser, "laptop");
  await send(laptop.page, SHORT);
  await expect(laptop.page.locator('[data-role="assistant"]').last()).toContainText(SHORT_REPLY, { timeout: 20_000 });

  const [cookie, ...others] = await laptop.context.cookies(node.origin);
  expect(others).toEqual([]);
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Strict", path: "/" });
  const proof = laptop.proof();
  expect(proof).toMatch(/^wsp_/u);
  const secrets = {
    "the owner's token": node.localToken,
    "the code": laptop.code,
    "the code without its dashes": laptop.code.replaceAll("-", ""),
    "the page proof": proof,
    "the cookie": cookie?.value ?? "",
  };

  expect(laptop.page.url()).toBe(`${node.origin}/`);
  const seen = await laptop.page.evaluate(async () => ({
    html: document.documentElement.outerHTML,
    source: await (await fetch("/")).text(),
    cookie: document.cookie,
    stored: JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]),
  }));
  expect(seen.cookie).toBe("");
  const places = { ...seen, urls: laptop.urls.join("\n"), "the node's log": node.output() };
  for (const [what, value] of Object.entries(secrets)) {
    expect(value.length, what).toBeGreaterThan(8);
    for (const [where, text] of Object.entries(places)) expect(text.includes(value), `${what} in ${where}`).toBe(false);
  }

  // The proof alone opens nothing, so a copy of it from this page's memory is no way in.
  const stranger = await newBrowser(browser);
  await stranger.page.goto(node.origin);
  expect((await asPage({ ...stranger, proof: laptop.proof }, "/conversations")).status).toBe(401);
});

test("a file on this computer is looked at here, sent only when asked to, and can be called back half way", async ({ browser }) => {
  test.setTimeout(90_000);
  const laptop = await signIn(browser, "laptop");
  const { page } = laptop;
  const before = storedFiles();
  const uploads = () => laptop.urls.filter((url) => url.endsWith("/attachments")).length;

  await page.locator("[data-attachment-input]").setInputFiles({ name: "rieng.txt", mimeType: "text/plain", buffer: Buffer.from("nội dung chỉ ở máy này") });
  const chip = page.locator('[data-attachment-chip="rieng.txt"]');
  await expect(chip).toHaveAttribute("data-attachment-state", "local");
  await expect(chip.locator("[data-attachment-peek]")).toContainText("nội dung chỉ ở máy này");
  // Where it would go and how much of it, before any of it does.
  await expect(page.locator("[data-transfer-destination]")).toContainText(LABEL);
  await expect(page.locator("[data-transfer-pending]")).toContainText("B");
  expect(uploads()).toBe(0);
  expect(storedFiles()).toEqual(before);

  // Half way through a slow upload, it is called back.
  await chip.locator("[data-attachment-remove]").click();
  await page.locator("[data-attachment-input]").setInputFiles({ name: "lon.txt", mimeType: "text/plain", buffer: Buffer.alloc(600_000, "x") });
  const network = await laptop.context.newCDPSession(page);
  await network.send("Network.enable");
  await network.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: 60_000 });
  await page.locator("[data-transfer-upload]").click();
  const large = page.locator('[data-attachment-chip="lon.txt"]');
  await expect(large).toHaveAttribute("data-attachment-state", "checking");
  await expect.poll(uploads).toBe(1);
  await page.waitForTimeout(1_500);
  await expect(large).toHaveAttribute("data-attachment-state", "checking");
  await large.locator("[data-attachment-remove]").click();
  await expect(large).toHaveCount(0);
  await network.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await page.waitForTimeout(1_000);
  expect(storedFiles()).toEqual(before);

  // A reload keeps the message and says that the file has to be picked again; the node is never asked to find it.
  await page.locator("[data-attachment-input]").setInputFiles({ name: "rieng.txt", mimeType: "text/plain", buffer: Buffer.from("nội dung chỉ ở máy này") });
  await page.locator("[data-composer]").fill(SHORT);
  await expect(chip).toHaveAttribute("data-attachment-state", "local");
  await page.reload();
  await expect(page.locator("[data-composer]")).toHaveValue(SHORT, { timeout: 20_000 });
  await expect(chip).toHaveAttribute("data-attachment-state", "again");
  await expect(page.locator("[data-send]")).toBeDisabled();
  expect(uploads()).toBe(1);

  const picker = page.waitForEvent("filechooser");
  await chip.locator("[data-attachment-pick-again]").click();
  await (await picker).setFiles({ name: "rieng.txt", mimeType: "text/plain", buffer: Buffer.from("nội dung chỉ ở máy này") });
  await expect(chip).toHaveAttribute("data-attachment-state", "local");

  // Sending says that it uploads first, and does both.
  await expect(page.locator("[data-send]")).toHaveAccessibleName(new RegExp(LABEL, "u"));
  await page.locator("[data-send]").click();
  // The model answers with what it read, so the file itself arrived and not only its name.
  await expect(page.locator('[data-role="assistant"]').last()).toContainText("nội dung chỉ ở máy này", { timeout: 20_000 });
  await expect(page.locator('[data-role="user"]').last()).toContainText("rieng.txt");
  expect(uploads()).toBe(2);
  expect(storedFiles().rows).toBe(before.rows + 1);
});

test("a file dropped on the Orb stays on this computer until one press says where it goes and talks about it", async ({ browser }) => {
  const laptop = await signIn(browser, "laptop");
  const { page } = laptop;
  const uploads = () => laptop.urls.filter((url) => url.endsWith("/attachments")).length;
  await page.locator('button[data-voice-open="true"]').click();
  await expect(page.locator('[data-voice-state="listening"]')).toBeVisible({ timeout: 15_000 });
  await page.locator(".cc-voice").evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["nội dung chỉ ở máy này"], "rieng.txt", { type: "text/plain" }));
    // No page can send this one, and it does not keep the other from being talked about.
    transfer.items.add(new File(["MZ"], "la.exe", { type: "application/x-msdownload" }));
    element.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
  });
  await expect(page.locator("[data-tray-row]")).toHaveCount(2);
  await expect(page.locator("[data-tray-row]").filter({ hasText: "la.exe" })).toContainText(/loại tệp này không được nhận|this type of file is not accepted/u);
  expect(uploads()).toBe(0);
  const talk = page.locator("[data-tray-talk]");
  await expect(talk).toContainText(LABEL);
  await talk.click();
  await expect(page.locator("[data-tray-talking]")).toBeVisible({ timeout: 15_000 });
  expect(uploads()).toBe(1);
  await page.locator("[data-voice-end]").click();
});

test("a file picked after the Orb opened goes to the node when the person says so", async ({ browser }) => {
  const laptop = await signIn(browser, "laptop");
  const { page } = laptop;
  const voice = await gateVoice(page, () => ({ origin: node.origin, token: node.localToken }));
  await page.reload();
  await expect(page.locator("[data-composer]")).toBeVisible({ timeout: 20_000 });
  const uploads = () => laptop.urls.filter((url) => url.endsWith("/attachments")).length;
  await voice.script("đính kèm hết");
  await openOrb(page);
  await page.locator("[data-attachment-input]").setInputFiles({ name: "rieng.txt", mimeType: "text/plain", buffer: Buffer.from("nội dung chỉ ở máy này") });
  await expect(rows(page, "attached")).toHaveCount(1);
  expect(uploads()).toBe(0);
  voice.speak();
  await expect(said(page)).toContainText("rieng.txt", { timeout: 20_000 });
  expect(uploads()).toBe(1);
  await expect(page.locator("[data-tray-talking]")).toBeVisible({ timeout: 15_000 });
  await page.locator("[data-voice-end]").click();
});

test("a path typed in the browser is not looked for on the node", async ({ browser }) => {
  const { page } = await signIn(browser, "laptop");
  const typed = "C:\\Users\\an\\Documents\\bao-cao.docx";
  await send(page, typed);
  await expect(page.locator(".cc-composer-wrap")).toContainText(/đính kèm|Attach/u);
  await expect(page.locator("[data-composer]")).toHaveValue(typed);
  await expect(page.locator('[data-role="user"]').filter({ hasText: "bao-cao.docx" })).toHaveCount(0);
});

test("settings say what is on which computer, and sign other browsers out", async ({ browser }) => {
  const laptop = await signIn(browser, "laptop");
  const phone = await signIn(browser, "phone");
  await send(laptop.page, "/settings devices");
  const settings = laptop.page.locator("[data-places]");
  await expect(settings.locator('[data-place="node"]')).toContainText(LABEL);
  await expect(settings.locator("[data-node-headless]")).toBeVisible();
  await expect(settings.locator('[data-node-resource="commands"]')).toBeVisible();
  await expect(settings.locator('[data-browser-capability="microphone"]')).toHaveAttribute("data-capability-state", /available|ask/u);
  await expect(settings.locator('[data-place="paired"]')).toBeVisible();

  const row = laptop.page.locator("[data-browser-session]").filter({ hasText: "phone" });
  await expect(row).toBeVisible();
  await expect(laptop.page.locator('[data-browser-current="true"]')).toContainText("laptop");
  await row.locator("[data-browser-revoke-one]").click();
  await expect(row).toHaveCount(0);
  await expect(phone.page.locator('[data-web-session-ended="revoked"]')).toBeVisible({ timeout: 15_000 });

  // This one leaves by itself, and is asked for a code again.
  await laptop.page.locator("[data-browser-sign-out]").click();
  await expect(laptop.page.locator('[data-web-session-ended="signed-out"]')).toBeVisible();
  expect(((await node.cli("web", "sessions")) as { sessions: unknown[] }).sessions).toEqual([]);
});

/** The page of the person whose computer it is, opened with the node's own token as the desktop app's window is. */
async function openOwnersDevices(browser: Browser | BrowserContext, at: OwnNode): Promise<Page> {
  const context = "newContext" in browser ? await browser.newContext({ storageState: { cookies: [], origins: [] } }) : browser;
  contexts.push(context);
  const page = await context.newPage();
  await page.goto(`${at.origin}/?token=${at.localToken}&gateway=${encodeURIComponent(at.origin)}`);
  const start = page.locator("[data-onboarding-start]");
  await expect(start.or(page.locator("[data-composer]"))).toBeVisible({ timeout: 20_000 });
  if (await start.isVisible()) await start.click();
  await send(page, "/settings devices");
  await expect(page.locator("[data-browser-access='known']")).toBeVisible();
  return page;
}

test("a phone comes in with the link the owner's Settings show it, and the link is gone once it did", async ({ browser }) => {
  // Every address of 127.0.0.0/8 is this computer; to the node this one is a private address other devices may open.
  const reachable = await startOwnNode(LABEL, {}, undefined, undefined, "127.0.0.9");
  try {
    const owner = await openOwnersDevices(browser, reachable);
    const link = owner.locator("[data-phone-link]");
    await owner.locator("[data-phone-add]").click();
    await expect(link).toHaveText(/^http:\/\/127\.0\.0\.9:\d+\/#signin=[0-9A-Z-]{19}$/u);
    await expect(owner.locator(".cc-phone-code")).toBeVisible();
    await expect(owner.locator("[data-phone-left]")).toHaveAttribute("data-phone-left", /^(9|10)$/u);
    await expect(owner.locator("[data-phone-network]")).toBeVisible();
    await photograph(owner, "add-a-phone", "[data-phone='showing']");
    const secret = (await link.textContent()) ?? "";

    const phone = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: { width: 390, height: 844 }, hasTouch: true });
    contexts.push(phone);
    const there = await phone.newPage();
    await there.goto(secret);
    await expect(there.locator("[data-composer]")).toBeVisible({ timeout: 20_000 });

    await expect(owner.locator("[data-phone-outcome='used']")).toBeVisible();
    await expect(link).toHaveCount(0);
    await expect(owner.locator("[data-browser-session]")).toHaveCount(1);
    const code = secret.split("=")[1] ?? "missing";
    expect(await owner.content()).not.toContain(code);
    expect(await owner.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href]))).not.toContain(code);
    expect(reachable.output()).not.toContain(code);

    // A phone that was let in cannot let in another.
    await send(there, "/settings devices");
    await expect(there.locator("[data-browser-access='known']")).toBeVisible();
    await expect(there.locator("[data-phone]")).toHaveCount(0);

    // Taken back, the link opens nothing; and one nobody used leaves the screen when its ten minutes are over.
    await owner.locator("[data-phone-add]").click();
    const taken = (await link.textContent()) ?? "";
    await owner.locator("[data-phone-withdraw]").click();
    await expect(owner.locator("[data-phone-outcome='withdrawn']")).toBeVisible();
    await expect(owner.locator("[data-phone-add]")).toBeFocused();
    const late = await (await browser.newContext({ storageState: { cookies: [], origins: [] } })).newPage();
    contexts.push(late.context());
    await late.goto(taken);
    await expect(late.locator("[data-web-access]")).toBeVisible();
    await expect(late.locator("[data-composer]")).toHaveCount(0);
    await owner.locator("[data-phone-add]").click();
    await expect(link).toBeVisible();
    await reachable.advance(10 * 60_000);
    await expect(owner.locator("[data-phone-outcome='expired']")).toBeVisible();
    await expect(link).toHaveCount(0);
  } finally {
    await reachable.stop();
  }
});

test("a computer nothing else can open says what a phone would need, and offers no link", async ({ browser }) => {
  const owner = await openOwnersDevices(browser, node);
  await expect(owner.locator("[data-phone='nowhere']")).toBeVisible();
  await expect(owner.locator("[data-phone-add]")).toHaveCount(0);
});

test("the desktop app opens Clark on another computer by its address, and forgets it when told to", async ({ browser }) => {
  // The app's side is played with the module's own reading of addresses; the window it opens is the desktop smoke's to prove.
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  let homes: { origin: string; open: boolean }[] = [];
  const list = (): object => ({ ok: true, homes });
  await context.exposeFunction("playOtherHomes", (name: string, input: unknown): object => {
    if (name === "forget") homes = homes.filter(({ origin }) => origin !== input);
    if (name !== "open") return list();
    const read = readHomeAddress((input as { address: string }).address);
    if (!read.ok) return read;
    homes = [{ origin: read.origin, open: true }, ...homes.filter(({ origin }) => origin !== read.origin)];
    return list();
  });
  await context.addInitScript(() => {
    const play = (name: string) => (input?: unknown): unknown => (window as unknown as { playOtherHomes: (name: string, input: unknown) => unknown }).playOtherHomes(name, input);
    Object.assign(window, { clarkcant: { otherHomes: { list: play("list"), open: play("open"), forget: play("forget") } } });
  });
  const page = await openOwnersDevices(context, node);
  const section = page.locator("[data-other-homes]");
  const field = section.locator("[data-other-home-address]");
  await field.fill("http://clark.example.com");
  await field.press("Enter");
  await expect(section.locator("[data-other-homes-said='failed']")).toContainText("https://");
  await expect(field, "what was typed is kept to be put right").toHaveValue("http://clark.example.com");
  await field.fill("https://clark.example.com/#signin=0000-0000-0000-0000");
  await section.locator("[data-other-home-submit]").click();
  await expect(section.locator("[data-other-homes-said='done']")).toContainText("clark.example.com");
  await expect(field, "a link that was used is not left on the screen").toHaveValue("");
  await field.fill("100.64.0.9:8765");
  await field.press("Enter");
  await expect(section.locator("[data-other-home]")).toHaveCount(2);
  await photograph(page, "other-homes", "[data-other-homes]");
  const row = section.locator("[data-other-home='https://clark.example.com']");
  await row.locator("[data-other-home-forget]").click();
  await expect(row).toHaveCount(0);
  await expect(section.locator("[data-other-home]")).toHaveCount(1);
});

test("a page and a node that do not speak the same version say which one to bring up to date", async ({ browser }) => {
  const { page } = await newBrowser(browser);
  let answer = { status: 401, body: { code: "UNAUTHENTICATED", message: "a valid token is required" } as object };
  await page.route(`${node.origin}/web-session`, (route) =>
    route.fulfill({ status: answer.status, contentType: "application/json", body: JSON.stringify(answer.body) }),
  );
  // What a node from before browsers could sign in answers.
  await page.goto(node.origin);
  await expect(page.locator('[data-web-access="node-too-old"]')).toBeVisible();
  // What a node from a later version of the exchange answers.
  answer = { status: 200, body: { signedIn: "in a way this page does not know", protocol: { min: 2, max: 2 } } };
  await page.locator("[data-web-access-retry]").click();
  await expect(page.locator('[data-web-access="page-too-old"]')).toBeVisible();
});
