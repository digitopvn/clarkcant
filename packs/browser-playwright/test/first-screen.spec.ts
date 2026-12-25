import { createServer } from "node:http";

import { observationIdSchema } from "@clarkcant/contracts";
import { afterAll, beforeAll, expect } from "vitest";

import { trackedTests } from "../../../tools/test-cleanup.ts";
import { contentFrame } from "../src/content-frame.ts";
import { createDriver, type ObserveResult } from "../src/driver.ts";

const { it, settled } = trackedTests(60_000);
const nav = `<header style="padding:20px 48px"><nav><a href="/pricing">Pricing</a></nav></header>`;
const page = (title: string, body: string, css = "") => `<!doctype html><html><meta charset="utf-8"><title>${title}</title>
  <style>*{box-sizing:border-box}body{margin:0;font:18px/1.5 sans-serif}main{padding:48px}h1,h2,p{margin:0 0 24px}${css}</style>${body}</html>`;
const plan = (name: string) => `<div style="border:1px solid #ccd;padding:24px"><h2>${name}</h2><ul>${"<li>One thing in it</li>".repeat(40)}</ul></div>`;
const pages: Record<string, string> = {
  "/plain-boxes": page("Acme", `<div style="padding:48px"><h1>Ship faster</h1><div>One place for your team.</div><a href="/">Start</a></div>`),
  "/cookie-bar": page("Acme", `${nav}<main><h1>Ship faster</h1><p>One place.</p></main><div style="height:900px"></div>
    <div style="position:fixed;left:0;right:0;bottom:0;height:100px;background:#222;color:#fff">We use cookies <button>Accept</button></div>`),
  "/covered": page("Acme", `${nav}<main><h1>Ship faster</h1><p>One place.</p></main>
    <div role="dialog" style="position:fixed;inset:0;background:#000a">Join our newsletter</div>`),
  "/plans": page("Pricing", `<main><h1>Pricing</h1><p>Plans for every team.</p>
    <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:24px">${plan("Free")}${plan("Team")}${plan("Company")}</div></main>`),
  "/missing-picture": page("Acme", `<main><h1>Ship faster</h1><p>One place.</p><img src="/nowhere.png" alt="Product" width="800" height="300"></main>`),
  "/not-found": page("Acme", `${nav}<main><h1>404</h1><p>Page not found.</p></main>`),
  "/khong-thay": page("Quán Sớm", `<main><h1>Không tìm thấy trang</h1><p>Quay về trang chủ.</p></main>`),
  "/failed": page("Acme", `<main><h1>Something went wrong</h1><p>Please try again later.</p></main>`),
  "/challenge": page("Just a moment...", `<main><h1>shop.example</h1><p>Verifying you are human.</p></main>`),
  "/closed": page("Acme", `<main><h1>We'll be back soon</h1><p>Down for maintenance.</p></main>`),
  "/drawn-by-script": `<!doctype html><title>App</title><div id="root"></div><script>document.title = "x"</script>`,
  "/asks-for-script": page("App", `<noscript><main><h1>Please enable JavaScript</h1><p>This app does not work without it.</p></main></noscript><div id="root"></div><script>1</script>`),
  "/faded-in-by-script": page("Acme", `<main><h1 class="in">Ship faster</h1><p class="in">One place.</p></main><script>1</script>`, ".in{opacity:0}"),
  "/styles-elsewhere": `<!doctype html><title>Acme</title><link rel="stylesheet" href="http://127.0.0.1:9/site.css"><main><h1>Ship faster</h1><p>One place.</p></main>`,
  "/font-elsewhere": page("Acme", `<link rel="stylesheet" href="https://fonts.example/inter.css"><main><h1>Ship faster</h1><p>One place.</p></main>`),
  "/not-found-with-footer": page("Page not found | Acme", `${nav}<main><h1>Page not found</h1><p>Sorry.</p></main><footer>${"<p>Products, prices, guides, partners, careers, press, terms and privacy.</p>".repeat(12)}</footer>`),
  "/article-about-errors": page("How to fix 404 errors", `<main><h1>Page not found: how to fix it</h1>${"<p>What a missing page means for the person who runs the site, and what they can do about it.</p>".repeat(8)}</main>`),
  "/guide-to-an-error": page("429 Too Many Requests | Acme Docs", `<main><h1>429 and how to wait</h1>${"<p>What the limit is, how to read it, and how long to wait before the next request.</p>".repeat(9)}</main>`),
  "/names-with-numbers": page("503 Studio", `<main><h1>Maintenance planning for factories</h1><p>Plan the work of every machine.</p></main>`),
};
const server = createServer((request, response) => {
  const html = pages[request.url ?? ""];
  response.writeHead(html ? 200 : 404, { "content-type": "text/html; charset=utf-8" }).end(html ?? "");
});
let origin: string;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port assigned");
  origin = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await settled();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}, 60_000);

/** What one public page shows on its first screen, and the picture of it when there is one. */
async function look(path: string): Promise<{ view: ObserveResult; height: number | undefined; captured: string }> {
  const url = origin + path;
  const made = createDriver({ nodeId: "node_test", profileName: "first-screen", profileDir: "", allowedOrigins: [origin], publicDocument: url });
  if (!made.ok) throw new Error(made.refused);
  const { driver } = made;
  try {
    const leaseEpoch = driver.startLease();
    const act = (operation: "navigate" | "screenshot", args: Record<string, unknown>, id = "obs_none") => ({
      operation, arguments: args, actionId: `act_${operation}`, observationId: observationIdSchema.parse(id),
      targetId: driver.target.targetId, leaseEpoch, expectedTargetVersion: driver.targetVersion, consequential: false,
    });
    const opened = await driver.act(act("navigate", { url }), { approvalGranted: false });
    if (opened.status !== "applied") throw new Error(opened.message);
    let view = await driver.observe();
    for (let turn = 0; turn < 5 && (!view.firstScreen || view.firstScreen.loading); turn++) view = await driver.observe();
    const frame = contentFrame(view, "screen");
    if (!frame) return { view, height: undefined, captured: "" };
    const shot = await driver.captureArtifact(act("screenshot", { ...frame }, view.observation.observationId), { approvalGranted: false, captureAllowed: true });
    return { view, height: frame.height, captured: shot.ok ? `${shot.artifact.width}x${shot.artifact.height}` : shot.message };
  } finally {
    await driver.close();
  }
}

it("takes the first screen of a page that is built from plain boxes, down to a line that cuts nothing", async () => {
  const { height, captured, view } = await look("/plain-boxes");
  expect(height).toBeGreaterThanOrEqual(160);
  expect(captured).toBe(`${view.observation.viewport?.width}x${height}`);
});

it("ends above a cookie bar, and has no picture of a page that is covered", async () => {
  const { height, view } = await look("/cookie-bar");
  expect(height).toBeLessThanOrEqual((view.observation.viewport?.height ?? 0) - 100);
  expect(height).toBeGreaterThan(200);
  expect((await look("/covered")).height).toBeUndefined();
});

it("shows the plans of a pricing page even when every card is longer than the screen", async () => {
  const { height, view } = await look("/plans");
  expect(height).toBeGreaterThan((view.observation.viewport?.height ?? 0) * 0.8);
});

it("ends above a picture that the page did not get", async () => {
  const { height, captured, view } = await look("/missing-picture");
  expect(height).toBeLessThan(300);
  expect(captured).toBe(`${view.observation.viewport?.width}x${height}`);
});

for (const [path, trouble] of [["/not-found", "error"], ["/not-found-with-footer", "error"], ["/khong-thay", "error"], ["/failed", "error"], ["/challenge", "challenge"], ["/closed", "maintenance"],
  ["/drawn-by-script", "scripts"], ["/asks-for-script", "scripts"], ["/faded-in-by-script", "scripts"], ["/styles-elsewhere", "unstyled"]] as const) {
  it(`knows that ${path}, answered with status 200, is not the page that was asked for`, async () => {
    expect((await look(path)).view.firstScreen?.trouble).toBe(trouble);
  });
}

it("leaves a real page alone when its words or its fonts only look like trouble", async () => {
  for (const path of ["/article-about-errors", "/guide-to-an-error", "/names-with-numbers", "/font-elsewhere"]) {
    const { view, height } = await look(path);
    expect(view.firstScreen?.trouble, path).toBeUndefined();
    expect(height, path).toBeGreaterThan(0);
  }
});
