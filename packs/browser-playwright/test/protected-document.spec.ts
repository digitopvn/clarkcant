/// <reference lib="dom" />
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digestSchema, observationIdSchema } from "@clarkcant/contracts";
import { chromium, type Page } from "playwright";
import { afterAll, beforeAll, beforeEach, expect } from "vitest";
import { reviewDashboardCapture } from "../../../tools/probe-protected-view.mjs";
import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import * as pack from "../src/index.ts";
import { checkedReview } from "../src/dashboard-review.ts";
import { captureInProcess, checkedFrame, launchProtectedWorker, suggestedDashboardCrop } from "../src/protected-process.ts";
import {
  captureProtectedDocumentWithOperator as capture, type ProtectedDocumentInput,
} from "../src/protected-document.ts";

const { it, settled } = trackedTests(60_000);
const password = randomUUID();
const name = "Disposable reader";
const marker = `<strong id="account">${name}</strong>`;
// With some platform fonts the next form wins the hit test at the bottom edge of an inline label.
const markerBeforeForm = `<style>strong { display: block; line-height: 40px; padding: 8px; margin-bottom: 16px }</style>${marker}`;
const form = '<form method="post" action="/sign-in"><input type="password" name="password"><button>Sign in</button></form>';
const setup = '<form action="/setup"><input type="password" style="position:absolute;top:1500px"></form>';
let origin: string;
let other: string;
let token: string;
let reads: number;
let requests: string[];
let dashboard: (read: number) => string;
const foreign = createServer((_, response) => {
  requests.push("foreign");
  response.writeHead(204).end();
});
const site = createServer(async (request, response) => {
  requests.push(`${request.method} ${request.url}`);
  const authenticated = request.headers.cookie === "session=" + token;
  function html(content: string, status = 200) {
    response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "private, max-age=600" });
    response.end(`<!doctype html><title>Private title</title>${content}`);
  }
  if (request.url === "/sign-in?lang=en") {
    return html(authenticated ? marker : form);
  }
  if (request.url === "/sign-in?operator=test") return html(form + `<span id="challenge">${password}</span>`);
  if (request.url === "/setup") return html(marker + setup);
  if (request.url === "/sign-in" && request.method === "POST") {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (new URLSearchParams(body).get("password") !== password) return html(form, 403);
    token = randomUUID();
    return response.writeHead(303, { location: "/view", "set-cookie": `session=${token}; HttpOnly; Path=/` }).end();
  }
  if (request.url === "/view") {
    if (!authenticated) return html(form);
    const content = dashboard(++reads);
    if (content === "pending") return; // Closed by the browser when handback cancels this load.
    if (content === "redirect") return response.writeHead(302, { location: "/other" }).end();
    if (content === "error") return html(marker, 503);
    return html(content);
  }
  if (request.url === "/style.css") return response.writeHead(200, { "content-type": "text/css" }).end("strong { color: blue }");
  response.writeHead(404).end();
});

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no local port");
  return `http://127.0.0.1:${address.port}`;
}

beforeAll(async () => {
  origin = await listen(site);
  other = await listen(foreign);
});

beforeEach(() => {
  requests = [];
  reads = 0;
  token = randomUUID();
  dashboard = () => marker;
});

afterAll(async () => {
  await settled();
  for (const server of [site, foreign]) await new Promise<void>((resolve) => server.close(() => resolve()));
}, 60_000);

function input(overrides: Partial<ProtectedDocumentInput> = {}): ProtectedDocumentInput {
  return {
    nodeId: "node_test", signInUrl: origin + "/sign-in?lang=en", documentUrl: origin + "/view",
    accountSelector: "#account", expectedAccount: name, signedOutSelector: "#signed-out",
    signal: AbortSignal.timeout(30_000), captureAllowed: true, handback: async () => true, ...overrides,
  };
}

async function signIn(page: Page) {
  await page.locator("input").fill(password);
  await Promise.all([page.waitForURL(origin + "/view"), page.locator("button").click()]);
}

function expectRefused(result: pack.BrowserCaptureResult) {
  if (result.ok) throw new Error("A protected image was released unexpectedly.");
  expect(result).toMatchObject({ ok: false, status: "refused" });
  expect(result).not.toHaveProperty("artifact");
  for (const data of [password, token, origin, name, "Private title", "#account"]) {
    expect(JSON.stringify(result)).not.toContain(data);
  }
}

it("does not export the operator harness or begin without a grant and a canonical loopback pair", async () => {
  expect(pack).not.toHaveProperty("captureProtectedDocumentWithOperator");
  expect(pack).not.toHaveProperty("protectedPage");
  expect(pack).not.toHaveProperty("captureInProcess");
  expect(pack).not.toHaveProperty("launchProtectedWorker");
  expect(pack).not.toHaveProperty("maskProtectedPng");
  expect(pack).not.toHaveProperty("suggestedDashboardCrop");
  for (const overrides of [
    { captureAllowed: false }, { signal: AbortSignal.abort() }, { expectedAccount: " " },
    { documentUrl: "https://example.org/view" }, { signInUrl: other + "/sign-in" },
    { signInUrl: origin + "/sign-in#login" }, { documentUrl: origin + "/view?state=X" },
    { documentUrl: origin.replace("://", "://reader@") + "/view" },
    { documentUrl: origin + "/other/../view" },
  ]) expectRefused(await pack.captureProtectedDocument(input(overrides)));
  expect(requests).toEqual([]);
});

it("tells a test which check refused without quoting the page, the sign-in or the address", async () => {
  const checks: string[] = [];
  dashboard = () => marker + marker;
  const result = await capture(input(), signIn, (check) => checks.push(check));
  expectRefused(result);
  expect(checks).toEqual(["account-marker"]);
  dashboard = () => marker;
  const thrown: string[] = [];
  expectRefused(await capture(input(), async () => { throw new Error(password); }, (check) => thrown.push(check)));
  expect(thrown).toEqual(["threw-at-sign-in"]);
});

it("uses a fresh isolated session and two uncached reads after explicit handback", async () => {
  dashboard = () => `${markerBeforeForm}<link rel="stylesheet" href="/style.css"><script src="/active.js"></script>
    <link rel="stylesheet" href="${other}/remote.css"><form method="post" action="/write"><button>Write</button></form>`;
  let atHandback = 0;
  const result = await capture(input({ handback: async () => { atHandback = reads; return true; } }), signIn);
  expect(atHandback).toBe(1);
  expect(reads).toBe(3);
  expect(requests.filter((r) => r.startsWith("POST"))).toEqual(["POST /sign-in"]);
  expect(requests).toContain("GET /style.css");
  expect(requests).not.toContain("GET /active.js");
  expect(requests).not.toContain("foreign");
  if (!result.ok) throw new Error(result.message);
  expect(result.artifact.provenance).toMatchObject({ origin, source: "viewport", leaseEpoch: 3 });
  expect(Buffer.from(result.artifact.bytes).toString("hex", 0, 8)).toBe("89504e470d0a1a0a");
  expect(JSON.stringify(result.artifact.provenance)).not.toContain(name);
  expectRefused(await capture(input(), async () => undefined));
  expect(reads).toBe(3);
});

const operatorEntry = new URL("./protected-operator.ts", import.meta.url);
it("keeps the operator's form in a dedicated child and releases only an approved viewport", async () => {
  let handbacks = 0;
  const previous = process.env.CC_PROCESS_SENTINEL;
  process.env.CC_PROCESS_SENTINEL = randomUUID();
  try {
    const result = await captureInProcess(input({
      signInUrl: origin + "/sign-in?operator=test",
      handback: async () => { handbacks++; return true; },
    }), operatorEntry);
    expect(handbacks).toBe(1);
    expect(reads).toBe(3);
    if (!result.ok) throw new Error(result.message);
    expect(result.artifact.provenance).toMatchObject({ origin, source: "viewport", leaseEpoch: 3 });
    expect(Buffer.from(result.artifact.bytes).toString("hex", 0, 8)).toBe("89504e470d0a1a0a");
  } finally {
    if (previous === undefined) delete process.env.CC_PROCESS_SENTINEL;
    else process.env.CC_PROCESS_SENTINEL = previous;
  }
});

it("masks all three visible account labels and a blurred side panel before review", async () => {
  dashboard = () => `<style>
    body { margin: 0; background: white }
    header { position: absolute; width: 220px; height: 720px; background: #ddeeff99; backdrop-filter: blur(8px) saturate(1.1) }
    #account { position: absolute; left: 15px; top: 540px; line-height: 36px }
    em, p { position: absolute; left: 400px; margin: 0; line-height: 48px }
    em { top: 80px; font-size: 30px; letter-spacing: -0.4px }
    p { top: 320px }
  </style><header>${marker}</header><em>${name}</em><p>${name}</p>`;
  const result = await capture(input(), signIn);
  if (!result.ok) throw new Error(result.message);
  const browser = await chromium.launch({ chromiumSandbox: true });
  try {
    const page = await browser.newPage({ offline: true });
    await page.setContent(`<!doctype html>${dashboard(0)}`);
    const checked = await page.evaluate(async (png) => {
      const image = new Image();
      image.src = "data:image/png;base64," + png;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(image, 0, 0);
      const covered = Array.from(document.querySelectorAll("header, strong, em, p"), (el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const r = el.matches("header") ? el.getBoundingClientRect() : range.getBoundingClientRect();
        const x = Math.floor(r.left), y = Math.floor(r.top);
        const pixels = ctx.getImageData(x, y, Math.ceil(r.right) - x, Math.ceil(r.bottom) - y).data;
        return pixels.every((value, index) => value === (index % 4 === 3 ? 255 : 0));
      });
      return { covered, outside: ctx.getImageData(1100, 600, 1, 1).data[0] };
    }, Buffer.from(result.artifact.bytes).toString("base64"));
    expect(checked).toEqual({ covered: [true, true, true, true], outside: 255 });
    expect(JSON.stringify(result.artifact.provenance)).not.toContain(name);
  } finally {
    await browser.close();
  }
});

it("accepts only fully clipped assistive text beside a visible account name", async () => {
  for (const clipped of [true, false]) {
    dashboard = () => `<style>
      #account { display: block; line-height: 40px; }
      span { position:absolute; width:1px; height:1px; overflow:hidden; white-space:nowrap;
        top:22px; left:6px; pointer-events:none; clip:rect(0,${clipped ? "0,0" : "1px,1px"},0) }
    </style><span>Signed in as</span>${marker}`;
    const result = await capture(input(), signIn);
    if (clipped) expect(result.ok).toBe(true);
    else expectRefused(result);
  }
});

it("withholds a repeated account name with displaced or enlarged pseudo-element ink", async () => {
  for (const style of ["::first-line { text-shadow: 220px 0 #000 }", "::first-letter { font-size: 5em }"]) {
    dashboard = () => `<style>p${style}</style>${markerBeforeForm}<p>${name}</p>`;
    expectRefused(await capture(input(), signIn));
  }
});

it("refuses a closed settings panel that moves into view only under the password mask", async () => {
  dashboard = () => `<style>
    details { margin-top:1000px }
    body:not(:last-child) details { position:fixed; margin:0; top:160px }
  </style>${markerBeforeForm}<details><summary>Configuration</summary>
    <form method="post" action="/settings" autocomplete="off"><input type="password" required></form>
  </details>`;
  expectRefused(await capture(input(), signIn));
});

it("refuses a changed secondary label at the last account check", async () => {
  dashboard = (reads) => markerBeforeForm + (reads >= 3 ? "" : `<p>${name}</p>`);
  expectRefused(await capture(input(), signIn));
});

it("keeps the account covered across crop, mask, Undo and the final reviewed README image", async () => {
  dashboard = () => `<style>
    body { background: #369 }
    strong { position: absolute; left: 0; right: 0; top: 80.5px; line-height: 48px;
      text-indent: 100.25px; background: red; color: white }
    aside { position: absolute; left: 340px; top: 80px; width: 32px; height: 48px; background: #369 }
  </style>${marker}<aside></aside>`;
  const result = await captureInProcess(input({ signInUrl: origin + "/sign-in?operator=test" }), operatorEntry);
  if (!result.ok) throw new Error(result.message);
  const { artifact } = result;
  expect(artifact).toMatchObject({ width: 1280, height: 720 });
  expect(suggestedDashboardCrop(artifact)).toBeUndefined();
  const capturedRequests = requests.slice();
  expect(artifact.digest).toBe("sha256:" + createHash("sha256").update(artifact.bytes).digest("hex"));
  const browser = await chromium.launch({ chromiumSandbox: true });
  let release;
  try {
    const page = await browser.newPage({ offline: true, serviceWorkers: "block", deviceScaleFactor: 1.25 });
    page.setDefaultTimeout(8_000);
    // Measure the fixture independently. Every pixel touched by the fractional label must be
    // covered, without erasing a sibling drawn over the same full-width header.
    await page.setContent(`<!doctype html>${dashboard(0)}`);
    const label = await page.locator("strong").evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const rect = range.getBoundingClientRect();
      const x = Math.floor(rect.left), y = Math.floor(rect.top);
      return { x, y, width: Math.ceil(rect.right) - x, height: Math.ceil(rect.bottom) - y };
    });
    const pixels = (png?: string, offset = { x: 0, y: 0 }) => page.evaluate(async ({ png, label, offset }) => {
      const canvas = png ? document.createElement("canvas") : document.querySelector("canvas")!;
      const ctx = canvas.getContext("2d")!;
      if (png) {
        const image = new Image();
        image.src = "data:image/png;base64," + png;
        await image.decode();
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        ctx.drawImage(image, 0, 0);
      }
      const solid = (data: Uint8ClampedArray, color: number[]) => data.every((v, i) => v === color[i % 4]);
      const neighbor = ctx.getImageData(340 - offset.x, 80 - offset.y, 32, 48).data;
      return {
        covered: solid(ctx.getImageData(label.x - offset.x, label.y - offset.y, label.width, label.height).data, [0, 0, 0, 255]),
        unchanged: solid(neighbor, [51, 102, 153, 255]),
        edited: solid(neighbor, [0, 0, 0, 255]),
      };
    }, { png, label, offset });
    const expected = { covered: true, unchanged: true, edited: false };
    expect(await pixels(Buffer.from(artifact.bytes).toString("base64"))).toEqual(expected);
    const review = reviewDashboardCapture(page, artifact, {
      signal: AbortSignal.timeout(30_000), language: "en", destination: "Local review",
    });
    await page.getByText(/0 masks/).waitFor();
    expect(await page.locator("#share").count()).toBe(0);
    const crop = { x: 40, y: 16, width: 480, height: 180 };
    const apply = async (area: typeof crop) => {
      for (const [field, value] of Object.entries(area)) await page.locator("#" + field).fill(String(value));
      await page.locator("#apply").press("Enter");
    };
    const select = async () => {
      await page.locator("#crop").press("Enter");
      await apply(crop);
      await page.getByRole("button", { name: "Undo crop" }).waitFor();
      expect(await page.locator("#share, #crop").count()).toBe(0);
      expect(await pixels(undefined, crop)).toEqual(expected);
    };
    const manual = { x: 340 - crop.x, y: 80 - crop.y, width: 32, height: 48 };
    await select();
    await apply(manual);
    await page.locator("#share:enabled").waitFor();
    expect(await pixels(undefined, crop)).toEqual({ covered: true, unchanged: false, edited: true });
    await page.locator("#undo").press("Enter");
    await page.getByRole("button", { name: "Undo crop" }).waitFor();
    expect(await pixels(undefined, crop)).toEqual(expected);
    expect(await page.locator("#share").count()).toBe(0);
    await page.locator("#undo").press("Enter");
    await page.getByText(/1280 × 720 px.*0 masks/).waitFor();
    expect(await pixels()).toEqual(expected);
    expect(await page.locator("#share").count()).toBe(0);
    await select();
    // Painting inside the automatic account mask must not qualify as a manual redaction.
    await apply({ x: label.x - crop.x, y: label.y - crop.y, width: label.width, height: label.height });
    await page.getByText(/made no change/).waitFor();
    expect(await page.locator("#share").count()).toBe(0);
    await apply(manual);
    await page.locator("#share:enabled").waitFor();
    await page.locator("#share").press("Enter");
    release = await review;
    expect(release).toMatchObject({ width: crop.width, height: crop.height, maskCount: 1 });
    expect(await pixels(release!.png, crop)).toEqual({ covered: true, unchanged: false, edited: true });
  } finally {
    await browser.close();
  }
  const session = randomUUID();
  const reviewed = checkedReview({ ...release, type: "reviewed", session }, session);
  if (!reviewed) throw new Error("The reviewed crop failed verification.");
  const image = { path: "docs/chart.png", bytes: reviewed.bytes, digest: digestSchema.parse(reviewed.digest) };
  const verify = (bytes: Uint8Array) => pack.verifyReadmeImages("![Chart](docs/chart.png)", [{ ...image, bytes }], AbortSignal.timeout(15_000));
  expect(await verify(artifact.bytes)).toEqual({ ok: false, reason: "invalid" });
  expect(await verify(reviewed.bytes)).toEqual({ ok: true, widths: [390, 1280], count: 1 });
  expect(requests).toEqual(capturedRequests);
});

it("offers an editable crop without the sidebar only for the same masked dashboard frame", async () => {
  dashboard = () => `<style>
    body { margin: 0; background: #eee }
    strong { display: block; padding: 12px; line-height: 40px }
    nav { position: absolute; top: 80px; width: 224px; height: 560px; background: blue }
    main { position: absolute; left: 248px; top: 80px; width: 992px; height: 560px; background: white }
    figure { margin: 40px; height: 320px; background: #369 }
  </style>${marker}<nav>Tools</nav><main><h1>Weekly report</h1><figure></figure></main>`;
  const result = await captureInProcess(input({ signInUrl: origin + "/sign-in?operator=test" }), operatorEntry);
  if (!result.ok) throw new Error(result.message);
  const { artifact } = result;
  expect(suggestedDashboardCrop(artifact)).toEqual({ x: 248, y: 80, width: 992, height: 560 });
  expect(suggestedDashboardCrop({ ...artifact })).toBeUndefined();
  const capturedRequests = requests.slice();
  const browser = await chromium.launch({ chromiumSandbox: true });
  try {
    const page = await browser.newPage({ offline: true, serviceWorkers: "block", deviceScaleFactor: 1.25 });
    page.setDefaultTimeout(8_000);
    const options = { signal: AbortSignal.timeout(30_000), language: "vi", destination: "Local review" };
    const suggest = page.getByRole("button", { name: "Bỏ thanh bên", exact: true });
    const apply = page.getByRole("button", { name: "Áp dụng cắt ảnh" });
    const fields = () => page.locator("form input").evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));
    const preferred = reviewDashboardCapture(page, artifact, { ...options, preferWithoutSidebar: true });
    await suggest.waitFor();
    expect(await fields()).toEqual(["248", "80", "992", "560"]);
    expect(await page.locator("#selection").isVisible()).toBe(true);
    expect(await page.locator("#share, #save").count()).toBe(0);
    await page.locator("#width").fill("980");
    await apply.press("Enter");
    await page.getByText(/980 × 560 px.*x 248, y 80/).waitFor();
    expect(await page.locator("#share, #save").count()).toBe(0);
    await page.getByRole("button", { name: "Hoàn tác cắt ảnh" }).press("Enter");
    await suggest.waitFor();
    expect(await fields()).toEqual(["", "", "", ""]);
    expect(await suggest.isEnabled()).toBe(true);
    await page.keyboard.press("Escape");
    expect(await preferred).toBeUndefined();

    const review = reviewDashboardCapture(page, artifact, options);
    await suggest.waitFor();
    await suggest.evaluate((button) => (button as HTMLButtonElement).click());
    expect(await fields()).toEqual(["", "", "", ""]);
    await page.locator("#x").fill("1");
    expect(await suggest.isDisabled()).toBe(true);
    await page.locator("#clear").press("Enter");
    await suggest.press("Enter");
    expect(await fields()).toEqual(["248", "80", "992", "560"]);
    expect(await page.locator("#selection").isVisible()).toBe(true);
    await page.locator("#width").fill("980");
    await apply.press("Enter");
    await page.getByText(/980 × 560 px.*x 248, y 80/).waitFor();
    expect(await page.locator("#save, #share").count()).toBe(0);
    expect(await suggest.count()).toBe(0);
    await page.getByRole("button", { name: "Hoàn tác cắt ảnh" }).press("Enter");
    await page.getByText(/1280 × 720 px/).waitFor();
    await suggest.press("Enter");
    await apply.press("Enter");
    await page.getByText(/992 × 560 px.*x 248, y 80/).waitFor();
    for (const [field, value] of Object.entries({ x: 100, y: 140, width: 12, height: 10 })) {
      await page.locator("#" + field).fill(String(value));
    }
    await page.locator("#apply").press("Enter");
    await page.locator("#share:enabled").press("Enter");
    const released = await review;
    if (!released) throw new Error("The cropped dashboard was discarded.");
    expect(released).toMatchObject({ width: 992, height: 560, maskCount: 1 });
    expect(released.digest).toBe("sha256:" + createHash("sha256").update(released.png, "base64").digest("hex"));
    const exact = await page.evaluate(async ({ source, output }) => {
      const canvas = document.createElement("canvas");
      canvas.width = 992;
      canvas.height = 560;
      const context = canvas.getContext("2d")!;
      const image = new Image();
      image.src = "data:image/png;base64," + source;
      await image.decode();
      context.drawImage(image, -248, -80);
      context.fillRect(100, 140, 12, 10);
      const expected = context.getImageData(0, 0, 992, 560).data;
      image.src = "data:image/png;base64," + output;
      await image.decode();
      context.clearRect(0, 0, 992, 560);
      context.drawImage(image, 0, 0);
      return image.naturalWidth === 992 && image.naturalHeight === 560 &&
        context.getImageData(0, 0, 992, 560).data.every((value, index) => value === expected[index]);
    }, { source: Buffer.from(artifact.bytes).toString("base64"), output: released.png });
    expect(exact).toBe(true);
    expect(requests).toEqual(capturedRequests);
  } finally {
    await browser.close();
  }
});

it("sends only a one-shot handback request and a bounded verified frame across the child channel", async () => {
  const { signal, handback: _handback, captureAllowed: _grant, ...scope } = input({ signInUrl: origin + "/sign-in?operator=test" });
  const start = { type: "start" as const, scope, session: randomUUID() };
  const permit = randomUUID();
  const since = Date.now();
  const child = launchProtectedWorker(operatorEntry);
  const messages: Record<string, unknown>[] = [];
  const closed = once(child, "close", { signal });
  child.on("message", (message: Record<string, unknown>) => {
    messages.push(message);
    if (messages.length === 1) child.send({ type: "allow", session: start.session, permit });
  });
  try {
    child.send(start);
    await closed;
  } finally {
    if (child.connected) child.disconnect();
  }
  expect(child.stdout).toBeNull();
  expect(child.stderr).toBeNull();
  expect(messages).toHaveLength(2);
  expect(messages[0]).toEqual({ type: "handback", session: start.session });
  const frame = messages[1]!;
  expect(Object.keys(frame).sort()).toEqual([
    "capturedAt", "digest", "layoutRevision", "observationId", "permit", "png", "session", "type",
  ]);
  for (const secret of [password, token, "Private title", name, "password=", "session=", origin]) {
    expect(JSON.stringify(messages).includes(secret)).toBe(false);
  }
  expect(checkedFrame(frame, start, permit, since)?.width).toBe(1280);
  const rectangle = { x: 240, y: 80, width: 1040, height: 640 };
  const hint = { rectangle, sourceDigest: frame.digest };
  for (const withoutSidebar of [
    null, { ...hint, sourceDigest: "sha256:" + "0".repeat(64) }, { ...hint, label: name },
    ...[{ x: -1 }, { x: 1.25 }, { y: 81 }, { width: 1041 }, { height: 1 }, { x: 0, width: 1280 }, { extra: true }]
      .map((changed) => ({ ...hint, rectangle: { ...rectangle, ...changed } })),
  ]) expect(checkedFrame({ ...frame, withoutSidebar }, start, permit, since)).toBeUndefined();
  for (const changed of [
    { session: randomUUID() }, { permit: randomUUID() }, { capturedAt: new Date(since - 1000).toISOString() },
    { digest: "sha256:" + "0".repeat(64) }, { png: String(frame.png).slice(4) }, { request: {} },
  ]) expect(checkedFrame({ ...frame, ...changed }, start, permit, since)).toBeUndefined();
});

it("disconnects a signed-in child on refusal, callback failure or Stop during handback", async () => {
  const stop = new AbortController();
  for (const handback of [
    async () => false, async () => { throw new Error(password); },
    () => { stop.abort(); return new Promise<boolean>(() => undefined); },
  ]) {
    expectRefused(await captureInProcess(input({
      signInUrl: origin + "/sign-in?operator=test", signal: stop.signal, handback,
    }), operatorEntry));
  }
  expect(reads).toBe(3);
});

for (const fault of ["premature", "stale", "extended", "repeated"]) {
  it(`rejects ${fault} authorization without returning pixels`, async () => {
    const { signal, handback: _handback, captureAllowed: _grant, ...scope } = input({ signInUrl: origin + "/sign-in?operator=test" });
    const session = randomUUID();
    const allow = { type: "allow", session: fault === "stale" ? randomUUID() : session, permit: randomUUID() };
    const child = launchProtectedWorker(operatorEntry);
    const messages: unknown[] = [];
    const closed = once(child, "close", { signal });
    child.on("message", (message) => {
      messages.push(message);
      if (messages.length !== 1) return;
      child.send(fault === "extended" ? { ...allow, extra: true } : allow);
      if (fault === "repeated") child.send(allow);
    });
    try {
      child.send({ type: "start", session, scope });
      if (fault === "premature") child.send(allow);
      await closed;
    } finally {
      if (child.connected) child.disconnect();
      if (signal.aborted && child.exitCode === null && child.signalCode === null) child.kill();
    }
    expect(messages).toEqual(fault === "premature" ? [] : [{ type: "handback", session }]);
  });
}

for (const [reason, content] of [
  ["missing marker", "<p>Signed in</p>"],
  ["wrong account", marker.replace(name, name.toUpperCase())],
  ["duplicate marker", marker + marker],
  ["hidden marker", `<div style="opacity:0">${marker}</div>`],
  ["covered marker", marker + '<div style="position:fixed;inset:0;background:white"></div>'],
  ["noninteractive overlay", marker + '<div style="position:fixed;inset:0;background:linear-gradient(red,blue);pointer-events:none"></div>'],
  ["matching text and background", marker + '<style>strong { color:white; background:white }</style><p>Overview</p>'],
  ["blank text pixels", marker + '<style>strong { color:white; background:linear-gradient(white,white) }</style><p>Overview</p>'],
  ["backdrop filter", marker + '<div style="position:fixed;inset:0 0 0 220px;backdrop-filter:blur(150px)"></div>'],
  ["generated overlay", marker + `<style>body::after { content:""; position:fixed; inset:0; pointer-events:none; background:red }</style>`],
  ["partially covered marker", marker + '<div style="position:fixed;inset:0 auto 0 0;width:16px;background:white"></div>'],
  ["transparent text", marker + "<style>strong { color: transparent }</style>"],
  ["fragmented marker", marker + "<style>strong { display:block; width:6em; overflow-wrap:anywhere }</style>"],
  ["nested label", marker.replace(name, `<em>${name}</em>`)],
  ["displaced text shadow", marker + "<style>strong { text-shadow: 300px 0 red }</style>"],
  ["ancestor filter", `<header style="filter:drop-shadow(300px 0 red)">${marker}</header>`],
  ["generated paint", marker + `<style>strong::before { content:"${name}"; position:fixed; right:0 }</style>`],
  ["reflected marker", marker + "<style>strong { display:block; -webkit-box-reflect: below 150px }</style>"],
  ["signed-out marker", marker + '<p hidden id="signed-out">Sign in</p>'],
  ["password prompt", marker + '<input type="password">'],
  ["unmeasurable password", marker + '<input type="password" hidden>'],
  ["partially visible password", marker + '<input type="password" style="position:absolute;top:719px">'],
  ["offscreen login", markerBeforeForm + setup.replace("/setup", "/sign-in")],
  ["offscreen challenge", markerBeforeForm + setup.replace("<input", '<input autocomplete="current-password"')],
  ["verification challenge", marker + '<input autocomplete="one-time-code">'],
  ["login form", markerBeforeForm + '<form action="/sign-in"></form>'],
  ["open shadow login", marker + `<div><template shadowrootmode="open">
    <form action="/sign-in"><button>Sign in</button></form></template></div>`],
  ["closed shadow challenge", marker + `<div><template shadowrootmode="closed">
    <input autocomplete="one-time-code"></template></div>`],
  ["nested document", marker + '<iframe src="/embedded"></iframe>'],
  ["automatic navigation", marker + '<meta http-equiv="refresh" content="0;url=/other">'],
  ["server error", "error"],
  ["redirect", "redirect"],
] as const) {
  it("refuses a fresh dashboard with " + reason, async () => {
    dashboard = (read) => read === 1 ? marker : content;
    expectRefused(await capture(input(), signIn));
    expect(reads).toBe(2);
    expect(requests).not.toContain("GET /embedded");
    expect(requests).not.toContain("GET /other");
  });
}

it("allows only a private viewport with measurable setup fields entirely outside the frame", async () => {
  dashboard = () => markerBeforeForm + setup + `
    <input type="date"><select><option>Today</option></select>
    <svg width="16" height="16"><circle cx="8" cy="8" r="6"/></svg>
    <template><span>Inert template</span></template>
    <style>* { box-sizing: border-box }</style><script>if (a < b) c = a * b</script>
    <p>* :is(*) 2 &lt; 3</p>`;
  const checks: string[] = [];
  const result = await capture(input(), signIn, (check) => checks.push(check));
  if (!result.ok) throw new Error(`${result.message} Refused at: ${checks.join(", ")}`);
  expect(result.artifact.provenance.source).toBe("viewport");
  expect(reads).toBe(3);
});

it("refuses a label that would move only while the password overlay is present", async () => {
  dashboard = () => markerBeforeForm + setup + "<style>body:not(:last-child) strong { position:relative; left:400px; background:red }</style>";
  expectRefused(await capture(input(), signIn));
});

it("still blocks offscreen passwords in ordinary and public captures", async () => {
  const profileDir = mkdtempSync(join(tmpdir(), "clarkcant-setup-fields-"));
  const url = origin + "/setup";
  try {
    for (const mode of [{}, { publicDocument: url }]) {
      const created = pack.createDriver({
        profileName: "ordinary", nodeId: "node_test", profileDir, allowedOrigins: [origin], ...mode,
      });
      if (!created.ok) throw new Error(created.refused);
      const { driver } = created;
      try {
        const base = { targetId: driver.target.targetId, leaseEpoch: driver.startLease(), consequential: false };
        const loaded = await driver.act({
          ...base, actionId: "navigate", expectedTargetVersion: driver.targetVersion, observationId: observationIdSchema.parse("obs_none"),
          operation: "navigate", arguments: { url },
        }, { approvalGranted: false });
        expect(loaded.status).toBe("applied");
        const { observation } = await driver.observe();
        const result = await driver.captureArtifact({
          ...base, actionId: "capture", expectedTargetVersion: driver.targetVersion, observationId: observation.observationId,
          operation: "screenshot", arguments: { kind: "viewport" },
        }, { approvalGranted: false, captureAllowed: true });
        expect(result).toMatchObject({ ok: false, message: expect.stringContaining("sensitive input") });
      } finally {
        await driver.close();
      }
    }
  } finally {
    await removeTestDirectory(profileDir);
  }
});

it("refuses a mask that changes the PNG encoding but would change no pixels", async () => {
  dashboard = () => marker + "<style>body { color:black; background:black } aside { margin-top:120px; background:white }</style><aside>Chart</aside>";
  expectRefused(await capture(input(), signIn));
  expect(reads).toBe(2);
});

it("discards the frame if the server expires the session or changes, moves or hides the label", async () => {
  for (const stale of [
    form, marker.replace(name, "Other reader"), "error",
    marker + "<style>strong { position:relative; left:0.25px }</style>",
    marker + "<style>strong { color:white; background:white }</style>",
  ]) {
    reads = 0;
    dashboard = (read) => read === 3 ? stale : marker;
    expectRefused(await capture(input(), signIn));
    expect(reads).toBe(3);
  }
});

for (const pseudo of ["first-line", "first-letter"]) it(`refuses a label hidden by ::${pseudo} on the final read`, async () => {
  dashboard = (read) => marker + `<style>strong { display:block } ${read === 3 ? `strong::${pseudo} { color:transparent }` : ""}</style>`;
  expectRefused(await capture(input(), signIn));
  expect(reads).toBe(3);
});

it("withholds the child's masked frame when the grant is revoked on the final read", async () => {
  const request = input({ signInUrl: origin + "/sign-in?operator=test" });
  dashboard = (read) => {
    if (read === 3) request.captureAllowed = false;
    return marker;
  };
  expectRefused(await captureInProcess(request, operatorEntry));
  expect(reads).toBe(3);
});

it("requires explicit release and discards sensitive errors from callbacks", async () => {
  expectRefused(await capture(input({ handback: async () => false }), signIn));
  expect(reads).toBe(1);
  expectRefused(await capture(input({ handback: async () => { throw new Error(password); } }), signIn));
  expect(reads).toBe(2);
});

it("refuses handback with a pending document even when the previous login succeeded", async () => {
  const waiting = new Promise<void>((resolve) => {
    dashboard = (read) => {
      if (read !== 2) return marker;
      resolve();
      return "pending";
    };
  });
  expectRefused(await capture(input(), async (page) => {
    await signIn(page);
    void page.reload().catch(() => undefined);
    await waiting;
  }));
  expect(reads).toBe(2);
});

it("blocks a form submission racing the first read after handback", async () => {
  dashboard = () => markerBeforeForm + '<form method="post" action="/write"><button>Write</button></form>';
  let attempted = false;
  const result = await capture(input(), async (page) => {
    await signIn(page);
    // Force a native submit from the test browser as the next document loads. The host never
    // receives a Page or a submit action, and the server must see only the operator's sign-in.
    page.once("load", () => {
      void page.evaluate(() => document.forms[0]?.submit())
        .then(() => { attempted = true; }).catch(() => undefined);
    });
  });
  expectRefused(result);
  expect(attempted).toBe(true);
  expect(reads).toBe(2);
  expect(requests.filter((request) => request.startsWith("POST"))).toEqual(["POST /sign-in"]);
});

it("discards a captured image when Stop arrives during the final server check", async () => {
  const stop = new AbortController();
  dashboard = (read) => {
    if (read === 3) stop.abort();
    return marker;
  };
  expectRefused(await capture(input({ signal: stop.signal }), signIn));
  expect(reads).toBe(3);
});

it("ends a pending handback immediately on Stop or window close", async () => {
  for (const close of [false, true]) {
    const stop = new AbortController();
    let controlled: Page | undefined;
    const result = await capture(input({
      signal: stop.signal,
      handback: () => {
        if (close) void controlled?.close();
        else stop.abort();
        return new Promise(() => undefined);
      },
    }), async (page) => {
      controlled = page;
      await signIn(page);
    });
    expectRefused(result);
    expect(controlled?.isClosed()).toBe(true);
  }
  expect(reads).toBe(2);
});

it("prevents a foreign navigation or popup from reaching the network during sign-in", async () => {
  for (const target of ["_self", "_blank"]) {
    const before = reads;
    dashboard = () => marker + `<a href="${other}/new" target="${target}">Continue</a>`;
    expectRefused(await capture(input(), async (page) => {
      await signIn(page);
      await page.locator("a").click();
    }));
    expect(reads).toBe(before + 1);
    expect(requests).not.toContain("foreign");
  }
});
