import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { observationIdSchema, type AutomationAction } from "@clarkcant/contracts";
import { chromium } from "playwright";
import { afterAll, beforeAll, expect } from "vitest";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { contentFrame, createDriver, type BrowserDriver } from "../src/index.ts";

const { it, settled } = trackedTests(60_000);
let origin: string;
let foreignOrigin: string;
let profileDir: string;
const requests: string[] = [];
const foreignRequests: string[] = [];
const withProfileCookie: string[] = [];
const chart = `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Quarterly sales chart" width="320" height="160">
  <rect width="320" height="160" fill="#ffffff"/>
  <rect x="20" y="90" width="60" height="70" fill="#2468ac"/>
  <rect x="100" y="40" width="60" height="120" fill="#2468ac"/>
</svg>`;
const graphics: Record<string, string> = {
  "/chart": chart,
  "/chart-image": '<img alt="Biểu đồ hàng quý" src="/bars.svg">',
  "/two-charts": chart + chart,
  "/not-chart": chart.replace("sales chart", "sales charter"),
  "/labeled-figure": `<div role="figure" aria-label="Sales chart">${chart.replace("sales chart", "sales")}</div>`,
  "/clipped-chart": `<div style="height:125px;overflow:hidden">${chart}</div>`,
  "/partial-pixel": `<div style="padding-top:0.5px">${chart}</div>`,
  "/busy-chart": `<div aria-busy="true">${chart}</div>`,
  "/missing-chart": '<img alt="Sales chart" src="/missing.png" width="320" height="160">',
  "/offset-image": '<img alt="Sales chart" src="/bars.svg" style="width:320px;height:160px;object-fit:fill;object-position:80px 0">',
  "/intrinsic-clip": '<img alt="Sales chart" src="/bars.svg" style="width:200px;height:120px;object-fit:none">',
  "/generated-overlay": `<style>figure::after {content:"";position:absolute;inset:10px;background:red;pointer-events:none}</style>
    <figure style="position:relative;margin:0">${chart}</figure>`,
  "/linked-chart": `<a href="/other">${chart}</a>`,
  "/covered-chart": `${chart}<div style="position:absolute;top:80px;width:16px;height:16px;background:red"></div>`,
};

const foreign = createServer((request, response) => {
  foreignRequests.push(request.url ?? "");
  response.writeHead(204).end();
});
const site = createServer((request, response) => {
  const path = request.url ?? "";
  requests.push(path);
  if (request.headers.cookie?.includes("profileMarker=present")) withProfileCookie.push(path);
  if (path === "/site.css") {
    response.writeHead(200, { "content-type": "text/css" });
    response.end("* { margin: 0 } h1 { height: 60px } p { margin-top: 12px }");
  } else if (path === "/redirect") {
    response.writeHead(302, { location: "/other" }).end();
  } else if (path === "/image-redirect") {
    response.writeHead(302, { location: foreignOrigin + "/redirected.svg" }).end();
  } else if (path === "/local-image-redirect") {
    response.writeHead(302, { location: "/redirected.svg" }).end();
  } else if (path === "/with-frame") {
    response.writeHead(200, { "content-type": "text/html" });
    response.end('<!doctype html><iframe src="/embedded"></iframe>');
  } else if (path === "/controls") {
    response.writeHead(200, { "content-type": "text/html" });
    response.end('<!doctype html><link rel="stylesheet" href="/site.css"><main><h1>Title</h1><p>Text</p></main>' +
      '<button style="position:absolute;top:64px;height:40px">Open the guide</button>');
  } else if (path === "/canvas") {
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<!doctype html><main><canvas></canvas><h1>A graphic</h1><p>Introduction</p></main>");
  } else if (path === "/bars.svg") {
    response.writeHead(200, { "content-type": "image/svg+xml" }).end(chart);
  } else if (Object.hasOwn(graphics, path)) {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><style>* { margin: 0 } main { display: flex } svg, img { display: block }
      nav, aside { width: 120px; background: red } h1 { height: 64px }</style>
      <main><nav>Contents</nav><article><h1>Report</h1><figure>${graphics[path]}<figcaption>Caption</figcaption></figure>
      </article><aside>Related</aside></main>`);
  } else if (path === "/public") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><title>Static page</title>
      <link rel="stylesheet" href="/site.css">
      <script>document.title = "Script ran"</script><script src="/active.js"></script>
      <main><h1>Getting started</h1><p>Introduction</p></main>
      <img src="${foreignOrigin}/image.svg"><img src="/image-redirect"><img src="/local-image-redirect">
      <a href="/other">Open</a><input aria-label="Search">`);
  } else {
    response.writeHead(path === "/unavailable" ? 503 : 200, { "content-type": "text/html" });
    response.end("<!doctype html><main><h1>Unavailable</h1><p>Try again later</p></main>");
  }
});

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port assigned");
  return `http://127.0.0.1:${address.port}`;
}

beforeAll(async () => {
  foreignOrigin = await listen(foreign);
  origin = await listen(site);
  profileDir = mkdtempSync(join(tmpdir(), "clarkcant-public-document-"));
});

afterAll(async () => {
  await settled();
  for (const server of [site, foreign]) await new Promise<void>((resolve) => server.close(() => resolve()));
  if (profileDir) await removeTestDirectory(profileDir);
}, 60_000);

function create(publicDocument: string, allowedOrigins = [origin], deviceScaleFactor = 1) {
  return createDriver({ profileName: "public", nodeId: "node_test", publicDocument, allowedOrigins, profileDir, deviceScaleFactor });
}

async function withDocument(path: string, run: (driver: BrowserDriver) => Promise<void>, deviceScaleFactor = 1) {
  const created = create(origin + path, [origin], deviceScaleFactor);
  if (!created.ok) throw new Error(created.refused);
  const { driver } = created;
  try {
    driver.startLease();
    await run(driver);
  } finally {
    await driver.close();
  }
}

function action(driver: BrowserDriver, operation: AutomationAction["operation"], args: Record<string, unknown>,
  id = "obs_none"): AutomationAction {
  return {
    operation, arguments: args, actionId: `act_${operation}`, observationId: observationIdSchema.parse(id),
    targetId: driver.target.targetId, leaseEpoch: driver.leaseEpoch, expectedTargetVersion: driver.targetVersion,
    consequential: false,
  };
}

const navigate = (driver: BrowserDriver, url: string) =>
  driver.act(action(driver, "navigate", { url }), { approvalGranted: false });

it("requires a canonical public document on a single exact origin", () => {
  for (const url of [foreignOrigin + "/public", origin + "/public?x", origin + "/public#top",
    origin + "/other/../public", origin.replace("://", "://name@") + "/public", "file:///public"]) {
    expect(create(url).ok).toBe(false);
  }
  expect(create(origin + "/public", [origin, foreignOrigin]).ok).toBe(false);
});

it("loads one static page without profile cookies or foreign assets and captures only with a grant", async () => {
  // Seed a persistent cookie and prove a browser reopening this exact directory can read it.
  const prior = await chromium.launchPersistentContext(profileDir);
  try {
    await prior.addCookies([{
      url: origin, name: "profileMarker", value: "present", expires: Math.floor(Date.now() / 1000) + 3600,
    }]);
  } finally {
    await prior.close();
  }
  const reopened = await chromium.launchPersistentContext(profileDir);
  try {
    await (await reopened.newPage()).goto(origin + "/ordinary");
    expect(withProfileCookie).toContain("/ordinary");
  } finally {
    await reopened.close();
  }
  await withDocument("/public", async (driver) => {
    const url = origin + "/public";
    expect((await navigate(driver, origin + "/other")).status).toBe("refused");
    expect((await navigate(driver, url)).status).toBe("applied");
    const observed = await driver.observe();
    expect(observed).toMatchObject({ url, title: "Static page" });
    expect(requests).toEqual(expect.arrayContaining(["/site.css", "/image-redirect", "/local-image-redirect"]));
    expect(requests).not.toContain("/redirected.svg");
    expect(requests).not.toContain("/active.js");
    expect(withProfileCookie).not.toContain("/public");
    expect(foreignRequests).toEqual([]);

    const { observationId } = observed.observation;
    const link = await driver.findRefByName(observed.observation, "Open");
    const input = await driver.findRefByName(observed.observation, "Search");
    const click = action(driver, "click", { elementRef: link }, observationId);
    const fill = action(driver, "fill", { elementRef: input, value: "change" }, observationId);
    for (const request of [click, fill]) {
      expect((await driver.act(request, { approvalGranted: true })).status).toBe("refused");
    }
    const frame = contentFrame(observed, "overview");
    if (!frame) throw new Error("expected an overview");
    expect(frame.height).toBe(66);
    await expect(driver.capturePreview()).rejects.toThrow(/artifact grant/i);
    const shot = action(driver, "screenshot", frame, observationId);
    expect((await driver.captureArtifact(shot, { approvalGranted: true, captureAllowed: false })).ok).toBe(false);
    const result = await driver.captureArtifact(shot, { approvalGranted: false, captureAllowed: true });
    if (!result.ok) throw new Error(result.message);
    expect(result.artifact).toMatchObject({ width: frame.width, height: frame.height, provenance: { origin, observationId } });
    expect(Buffer.from(result.artifact.bytes).toString("hex", 0, 8)).toBe("89504e470d0a1a0a");
    expect((await navigate(driver, url)).status).toBe("refused");
    expect(requests.filter((path) => path === "/public")).toHaveLength(1);
    expect(requests).not.toContain("/other");
  });
});

it("blocks embedded documents and redirects even on the same origin", async () => {
  await withDocument("/with-frame", async (driver) => {
    expect((await navigate(driver, origin + "/with-frame")).status).toBe("applied");
    expect(requests).not.toContain("/embedded");
  });
  await withDocument("/redirect", async (driver) => {
    expect((await navigate(driver, origin + "/redirect")).status).toBe("refused");
    expect(requests).toContain("/redirect");
    expect(requests).not.toContain("/other");
  });
});

it("keeps a complete heading and stops above a row of controls crossing the normal crop", async () => {
  await withDocument("/controls", async (driver) => {
    expect((await navigate(driver, origin + "/controls")).status).toBe("applied");
    const view = await driver.observe();
    expect(view.captureControls).toMatchObject([{ y: 64, height: 40 }]);
    expect(contentFrame(view, "overview")?.height).toBe(62);
    expect(contentFrame(view, "overview", true)).toBeUndefined();
  });
});

it("rejects an unrendered canvas even when the page has enough text to pass the pixel check", async () => {
  await withDocument("/canvas", async (driver) => {
    expect((await navigate(driver, origin + "/canvas")).status).toBe("applied");
    const { observation } = await driver.observe();
    const shot = action(driver, "screenshot", { kind: "viewport" }, observation.observationId);
    const result = await driver.captureArtifact(shot, { approvalGranted: false, captureAllowed: true });
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("incomplete") });
  });
});

it("retakes only the labeled chart between sidebars under the current public capture grant", async () => {
  await withDocument("/chart", async (driver) => {
    expect((await navigate(driver, origin + "/chart")).status).toBe("applied");
    const view = await driver.observe();
    const frame = contentFrame(view, "chart", true);
    const bounds = { x: 120, y: 64, width: 320, height: 160 };
    expect(frame).toEqual({ kind: "rectangle", space: "viewport-css", ...bounds });
    expect(contentFrame(view, "chart")).toEqual(frame);
    expect(JSON.stringify(view.captureRegions)).not.toMatch(/quarterly|sales|selector|2468ac/i);
    if (!frame) throw new Error("expected a chart");
    const shot = action(driver, "screenshot", frame, view.observation.observationId);
    expect((await driver.captureArtifact(shot, { approvalGranted: true, captureAllowed: false })).ok).toBe(false);
    const granted = { approvalGranted: false, captureAllowed: true };
    const result = await driver.captureArtifact(shot, granted);
    if (!result.ok) throw new Error(result.message);
    expect(result.artifact).toMatchObject({ width: 320, height: 160, provenance: { bounds, viewport: { scale: 1.25 } } });
    await driver.observe();
    expect((await driver.captureArtifact(shot, granted)).ok).toBe(false);
  }, 1.25);
});

it("recognizes a loaded image with Vietnamese alt text without exposing the label in the hint", async () => {
  await withDocument("/chart-image", async (driver) => {
    expect((await navigate(driver, origin + "/chart-image")).status).toBe("applied");
    const view = await driver.observe();
    expect(view.captureRegions?.filter((part) => part.chart)).toEqual([{
      role: "img", bounds: { x: 120, y: 64, width: 320, height: 160 }, clipped: false, chart: true,
    }]);
    expect(contentFrame(view, "chart")).toMatchObject({ x: 120, y: 64, width: 320, height: 160 });
  });
});

for (const path of ["/two-charts", "/not-chart", "/labeled-figure", "/clipped-chart", "/partial-pixel", "/busy-chart",
  "/missing-chart", "/linked-chart", "/covered-chart", "/generated-overlay", "/intrinsic-clip", "/offset-image"]) {
  it(`leaves the chart unavailable for ${path}`, async () => {
    await withDocument(path, async (driver) => {
      expect((await navigate(driver, origin + path)).status).toBe("applied");
      const view = await driver.observe();
      expect(view.captureRegions?.some((part) => part.role === "img")).toBe(true);
      expect(contentFrame(view, "chart", true)).toBeUndefined();
    });
  });
}

it("refuses a non-200 HTML page and cannot capture its body after re-observation", async () => {
  await withDocument("/unavailable", async (driver) => {
    expect((await navigate(driver, origin + "/unavailable")).status).toBe("refused");
    expect(requests).toContain("/unavailable");
    const { observation, url, captureRegions } = await driver.observe();
    expect(url).toBe("about:blank");
    expect(captureRegions).toEqual([]);
    const shot = action(driver, "screenshot", { kind: "viewport" }, observation.observationId);
    const result = await driver.captureArtifact(shot, { approvalGranted: false, captureAllowed: true });
    expect(result.ok).toBe(false);
  });
});
