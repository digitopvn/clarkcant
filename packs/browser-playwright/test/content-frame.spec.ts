import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { observationIdSchema, type AutomationAction } from "@clarkcant/contracts";
import { afterAll, beforeAll, expect } from "vitest";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { contentFrame, dashboardContentBounds } from "../src/content-frame.ts";
import { createDriver, type BrowserDriver, type BrowserCaptureRegion, type ObserveResult } from "../src/driver.ts";

const { it, settled } = trackedTests(60_000);
const server = createServer((request, response) => {
  const intro = `<p>Introduction</p><h1>Getting started</h1><p>More text</p>`;
  const content = `<h1>Welcome</h1><p>First paragraph</p><p>Second paragraph</p><h2>More</h2>`;
  const guide = `<div class="layout">
    <aside><h2>On this page</h2></aside>
    ${request.url === "/column" || request.url === "/dashboard" ? `<main class="column">${content}</main>` : `<main><article>${content}</article></main>`}
    <nav>Contents</nav>
  </div>`;
  const lead = `<div><h1>Welcome</h1><p>Read the guide</p></div>`;
  const split = `<div class="lead">${lead}
    <img width="160" height="174" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E">
  </div>`;
  const cards = `<article class="cards"><h2>More articles</h2></article>`;
  const controlPaint: Record<string, string> = {
    "/outline": "outline:6px solid red",
    "/outer-outline": "right:6.5px !important; outline:6px solid red",
    "/shadow": "box-shadow:0 0 0 6px red",
    "/filter": "filter:drop-shadow(-6px 0 0 red)",
  };
  const marginContent: Record<string, string> = {
    "/summary": '<details><summary>+</summary></details>',
    "/unmarked": '<span>+</span>',
    "/generated": '<style>.edge::after { content:"+"; position:absolute; left:16px; top:40px; pointer-events:none }</style>',
    "/paint": '<style>.edge::before { content:""; position:absolute; left:16px; top:40px; width:16px; height:8px; background:red }</style>',
    "/canvas": '<canvas width="16" height="8"></canvas>',
    "/video": '<video width="16" height="8"></video>',
    "/dialog": '<dialog open style="padding:0;border:none">+</dialog>',
  };
  const pages: Record<string, string> = {
    "/figure-guide": `<main><article><h1>Start here</h1><p>Read this first</p>
      <figure style="padding:12px;margin-top:20px"><img style="display:block;width:100%;height:120vh" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"></figure>
    </article></main>`,
    "/illustrated-guide": `<main><article><h1>Start here</h1><p>Read this first</p>
      <img style="display:block;width:100%;height:120vh;margin-top:20px" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E">
    </article></main>`,
    "/home": `<main>${intro}</main>`,
    "/hero": `<header>${intro}</header><main></main>`,
    "/caption": `<main><p style="margin-left:319px;width:160px">Image caption</p>
      <h1 style="width:320px">Welcome</h1><p>Read the guide</p></main>`,
    "/split": `<main>${split}</main>`,
    "/bleed": `<main class="bleed">${split}</main>`,
    "/standalone": `<div class="lead">${lead}</div>${cards}`,
    "/overlapping-cards": `${split}${cards}`,
    "/retake": `<main><nav><h1>Guide index</h1><p>Contents</p></nav>
      <aside><h1>Related</h1><p>More reading</p></aside><article>${content}</article></main>`,
    "/spaced-retake": `<style>nav::before { content:""; position:absolute; inset:0 }</style>
    <main><nav>Contents</nav><article style="position:relative;padding:32px">
      <p>Getting started</p><h1><em>Typography</em></h1><p style="height:100vh">Read the guide</p>
      <button aria-label="Menu" style="position:absolute;top:40px;right:16.5px;width:8px;height:8px;padding:0"></button>
    </article><aside>More reading</aside></main>`,
  };
  const paint = controlPaint[request.url ?? ""];
  const extra = marginContent[request.url ?? ""];
  const page = extra ? `<main><article class="edge" style="position:relative;padding:32px">
    ${lead}${extra}</article></main>` : pages[paint ? "/spaced-retake" : request.url ?? ""] ?? guide;
  response.writeHead(200, { "content-type": "text/html" });
  response.end(`<!doctype html><style>
    * { margin: 0 }
    button { ${paint ?? ""} }
    .layout, main { position: relative; height: ${request.url === "/dashboard" ? "520px" : "110vh"} }
    body > main > h1 + p { height: 100vh }
    header { height: 240px }
    .lead { display: flex; gap: 40px; height: ${request.url === "/overlapping-cards" ? 120 : 220}px }
    .bleed .lead img, .bleed .lead p { height: 100vh }
    .cards { margin: 0; display: flow-root; height: 100vh }
    article, .column { margin: 0 137px 0 179px; height: 100%; background: ivory }
    nav, aside { position: absolute; top: 0; height: 100%; background: coral }
    nav { left: 0; width: ${request.url === "/overlap" ? 180 : 179}px }
    aside { right: 0; width: ${request.url === "/right-overlap" ? 138 : 137}px }
    h1 { height: 60px }
    p { height: 32px }
    h1 + p { margin-top: 11px }
    p + p { margin-top: 12px }
    .edge > :is(details, span, canvas, video, dialog) { position:absolute; left:16px; top:40px; width:16px; font-size:8px }
    h2 { margin-top: 23px; height: 36px }
  </style><div style="height:48px">Site menu</div>${page}`);
});
let origin: string;
let profileDir: string;
let driver: BrowserDriver;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port assigned");
  origin = `http://127.0.0.1:${address.port}`;
  profileDir = mkdtempSync(join(tmpdir(), "clarkcant-framing-"));
  const result = createDriver({
    nodeId: "node_test", profileName: "framing", profileDir, allowedOrigins: [origin], deviceScaleFactor: 1.25,
  });
  if (!result.ok) throw new Error(result.refused);
  driver = result.driver;
  driver.startLease();
});

afterAll(async () => {
  await settled();
  await driver?.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (profileDir) await removeTestDirectory(profileDir);
}, 60_000);

function action(operation: "navigate" | "screenshot", args: Record<string, unknown>, id = "obs_none", browser = driver): AutomationAction {
  return {
    operation, arguments: args, actionId: `act_${operation}`, observationId: observationIdSchema.parse(id),
    targetId: browser.target.targetId, leaseEpoch: browser.leaseEpoch, expectedTargetVersion: browser.targetVersion,
    consequential: false,
  };
}

async function open(path: string) {
  const navigation = await driver.act(action("navigate", { url: origin + path }), { approvalGranted: false });
  if (navigation.status !== "applied") throw new Error(navigation.message);
  const observed = await driver.observe();
  if (!observed.captureRegions?.length || !observed.observation.viewport) throw new Error("no layout");
  return { observed, regions: observed.captureRegions, viewport: observed.observation.viewport };
}

it("suggests only complete content beside a sidebar and refuses ambiguous, overlapping or clipped landmarks", async () => {
  const { regions } = await open("/dashboard");
  const main = regions.find(({ role }) => role === "main")!;
  const left = regions.find(({ role }) => role === "navigation")!;
  const right = regions.find(({ role }) => role === "complementary")!;
  expect(dashboardContentBounds(regions)).toEqual(main.bounds);
  expect(dashboardContentBounds([main, left])).toEqual(main.bounds);
  expect(dashboardContentBounds([main, right])).toEqual(main.bounds);
  expect(dashboardContentBounds([main])).toBeUndefined();
  expect(dashboardContentBounds([left, right])).toBeUndefined();
  expect(dashboardContentBounds([...regions, main])).toBeUndefined();
  expect(dashboardContentBounds([...regions, { ...left, bounds: { ...left.bounds, width: left.bounds.width + 1 } }])).toBeUndefined();
  expect(dashboardContentBounds([main, { ...left, bounds: { ...left.bounds, y: 0, height: main.bounds.y } }])).toBeUndefined();
  expect(dashboardContentBounds((await open("/column")).regions)).toBeUndefined();
  expect(dashboardContentBounds([main, ...Array<BrowserCaptureRegion>(127).fill(left)])).toBeUndefined();
});

it("ends an overview before the next paragraph whether the headline is above or inside main", async () => {
  const { observed, viewport, regions } = await open("/home");
  expect(regions.at(-1)?.clipped).toBe(true);
  expect(contentFrame(observed, "overview")).toEqual({
    kind: "rectangle", space: "viewport-css", x: 0, y: 0, width: viewport.width, height: 48 + 32 + 60 + 5,
  });
  expect(contentFrame((await open("/hero")).observed, "overview")).toEqual(contentFrame(observed, "overview"));
});

it("keeps the complete illustration alongside the copy and refuses to cut it at the next article", async () => {
  const { observed, viewport, regions } = await open("/split");
  const main = regions.find(({ role }) => role === "main")!;
  const frame = (captureRegions: BrowserCaptureRegion[]) => contentFrame({ ...observed, captureRegions }, "overview");
  expect(frame(regions)?.height).toBe(Math.floor((48 + 174 + viewport.height) / 2));
  expect(frame(regions.filter((part) => part !== main))).toEqual(frame(regions));
  expect(frame([...regions, main])).toBeUndefined();
  expect(contentFrame((await open("/overlapping-cards")).observed, "overview")).toBeUndefined();
});

it("allows a side image extending below the viewport but refuses a cropped side edge", async () => {
  const { observed, viewport, regions } = await open("/bleed");
  const image = regions.find(({ role }) => role === "img")!;
  expect(image.clipped).toBe(true);
  expect(contentFrame(observed, "overview")?.height).toBe(48 + 60 + 5);
  const bounds = { ...image.bounds, width: viewport.width - image.bounds.x };
  const captureRegions = regions.map((part) => part === image ? { ...part, bounds } : part);
  expect(contentFrame({ ...observed, captureRegions }, "overview")).toBeUndefined();
});

it("frames an unambiguous headline and paragraph before the first article without a main landmark", async () => {
  const { observed, regions } = await open("/standalone");
  const frame = (captureRegions: BrowserCaptureRegion[]) => contentFrame({ ...observed, captureRegions }, "overview");
  const title = regions.find(({ role }) => role === "heading")!;
  const paragraph = regions.find(({ role }) => role === "paragraph")!;
  expect(frame(regions)?.height).toBe(48 + Math.floor((60 + 11 + 32 + 220) / 2));
  expect(frame([...regions, title])).toBeUndefined();
  expect(frame(regions.filter((part) => part !== paragraph))).toBeUndefined();
  expect(frame(regions.map((part) => part === paragraph ? { ...part, clipped: true } : part))).toBeUndefined();
  expect(contentFrame(observed, "section")).toBeUndefined();
});

it("retakes only the heading and introduction between navigation and complementary columns", async () => {
  const { observed, viewport } = await open("/retake");
  expect(contentFrame(observed, "overview")).toBeUndefined();
  const frame = contentFrame(observed, "overview", true);
  if (!frame) throw new Error("expected an introduction");
  expect(frame).toEqual({
    kind: "rectangle", space: "viewport-css", x: 179, y: 48, width: viewport.width - 179 - 137,
    height: 60 + 11 + 32,
  });
  const shot = await driver.captureArtifact(action("screenshot", frame, observed.observation.observationId), {
    approvalGranted: false, captureAllowed: true,
  });
  if (!shot.ok) throw new Error(shot.message);
  expect(shot.artifact.provenance.bounds).toEqual({ x: frame.x, y: frame.y, width: frame.width, height: frame.height });
});

async function withPublicPage(path: string, run: (view: ObserveResult, browser: BrowserDriver) => Promise<void>) {
  const url = origin + path;
  const created = createDriver({
    nodeId: "node_test", profileName: "retake", profileDir, allowedOrigins: [origin], publicDocument: url, deviceScaleFactor: 1.25,
  });
  if (!created.ok) throw new Error(created.refused);
  const browser = created.driver;
  try {
    browser.startLease();
    const navigation = await browser.act(action("navigate", { url }, "obs_none", browser), { approvalGranted: false });
    if (navigation.status !== "applied") throw new Error(navigation.message);
    await run(await browser.observe(), browser);
  } finally {
    await browser.close();
  }
}

it("leaves room around a public introduction without crossing nearby content or controls", async () => {
  await withPublicPage("/spaced-retake", async (view, browser) => {
    const { viewport, observationId } = view.observation;
    if (!viewport || !view.captureRegions) throw new Error("no layout");
    const tight = { x: 179 + 32, y: 48 + 32, width: viewport.width - 179 - 137 - 64, height: 32 + 60 };
    const frame = contentFrame(view, "overview", true);
    if (!frame) throw new Error("expected an introduction");
    // The button fits entirely in a 16px margin. Leave half the 7.5px gap to it and half
    // the 11px gap to the next paragraph, rounding towards the introduction.
    expect(view.captureControls).toMatchObject([{ x: tight.x + tight.width + 7.5, width: 8 }]);
    expect(frame).toMatchObject({
      x: tight.x - 16, y: tight.y - 16, width: tight.width + 16 + 3, height: tight.height + 16 + 5,
    });
    const shot = await browser.captureArtifact(action("screenshot", frame, observationId, browser), {
      approvalGranted: false, captureAllowed: true,
    });
    if (!shot.ok) throw new Error(shot.message);
    expect(shot.artifact).toMatchObject({ width: frame.width, height: frame.height });

    const unmeasured = { ...view };
    delete unmeasured.captureControls;
    expect(contentFrame(unmeasured, "overview", true)).toMatchObject(tight);
    const [button] = view.elements;
    if (!button) throw new Error("expected a control");
    const atLimit = { ...view, elements: Array<typeof button>(500).fill(button) };
    expect(contentFrame(atLimit, "overview", true)).toMatchObject(tight);
    expect(contentFrame({ ...view, elements: [{ ...button, tag: "input" }] }, "overview", true)).toMatchObject(tight);
    const corner = { x: tight.x - 2, y: tight.y - 2, width: 2, height: 2 };
    for (const role of ["complementary", "navigation", "img", "paragraph"] as const) {
      const captureRegions = [...view.captureRegions, { role, bounds: corner, clipped: false }];
      expect(contentFrame({ ...view, captureRegions }, "overview", true)).toMatchObject({ x: tight.x, y: tight.y });
    }
    for (const role of ["main", "article"] as const) {
      const captureRegions = view.captureRegions.map((part) => part.role === role ? { ...part, bounds: tight } : part);
      expect(contentFrame({ ...view, captureRegions }, "overview", true)).toMatchObject(tight);
    }
  });
});

it("keeps the exact crop when a nearby button paints outside its measured box", async () => {
  for (const path of ["/outline", "/outer-outline", "/shadow", "/filter"]) {
    await withPublicPage(path, async (view, browser) => {
      const title = view.captureRegions?.find(({ role }) => role === "heading");
      const frame = contentFrame(view, "overview", true);
      if (!title || !frame) throw new Error("expected an introduction");
      const edge = title.bounds.x + title.bounds.width;
      // Even a button outside the proposed 16px margin can paint into it.
      expect(view.captureControls).toMatchObject([{ x: edge + (path === "/outer-outline" ? 17.5 : 7.5) }]);
      const shot = await browser.captureArtifact(action("screenshot", frame, view.observation.observationId, browser), {
        approvalGranted: false, captureAllowed: true,
      });
      if (!shot.ok) throw new Error(shot.message);
      const { x, width } = shot.artifact.provenance.bounds;
      expect(x + width, path).toBe(edge);
    });
  }
});

it("keeps unreferenced content and generated paint outside a public retake", async () => {
  for (const path of ["/summary", "/unmarked", "/generated", "/paint", "/canvas", "/video", "/dialog"]) {
    await withPublicPage(path, async (view, browser) => {
      expect(view.captureControls).toEqual([]);
      const frame = contentFrame(view, "overview", true);
      if (!frame) throw new Error("expected an introduction");
      expect(frame.x, path).toBe(179 + 32);
      const shot = await browser.captureArtifact(action("screenshot", frame, view.observation.observationId, browser), {
        approvalGranted: false, captureAllowed: true,
      });
      if (!shot.ok) throw new Error(path + " " + shot.message);
      expect(shot.artifact.provenance.bounds.x).toBe(frame.x);
    });
  }
});

it("uses a complete introduction above the heading only when the following copy is unavailable", async () => {
  const { observed, viewport } = await open("/home");
  const frame = contentFrame(observed, "overview", true);
  if (!frame) throw new Error("expected the leading paragraph and heading");
  expect(frame).toEqual({
    kind: "rectangle", space: "viewport-css", x: 0, y: 48, width: viewport.width, height: 32 + 60,
  });
  const shot = await driver.captureArtifact(action("screenshot", frame, observed.observation.observationId), {
    approvalGranted: false, captureAllowed: true,
  });
  if (!shot.ok) throw new Error(shot.message);
  expect(shot.artifact).toMatchObject({ width: viewport.width, height: 32 + 60 });
  expect(contentFrame((await open("/hero")).observed, "overview", true)).toMatchObject({
    y: 48 + 32, height: 60 + 11 + 32,
  });
  expect(contentFrame((await open("/caption")).observed, "overview", true)).toBeUndefined();
});

it("refuses an explicit crop through either sidebar, clipped copy or another content block", async () => {
  for (const path of ["/overlap", "/right-overlap", "/bleed"]) {
    expect(contentFrame((await open(path)).observed, "overview", true)).toBeUndefined();
  }
  const { observed, regions } = await open("/standalone");
  const title = regions.find(({ role }) => role === "heading")!;
  expect(contentFrame(observed, "overview", true)).toMatchObject({ y: 48, height: 60 + 11 + 32 });
  expect(contentFrame({ ...observed, captureRegions: [...regions, title] }, "overview", true)).toBeUndefined();
  expect(contentFrame({ ...observed, captureRegions: regions.filter(({ role }) => role !== "paragraph") },
    "overview", true)).toBeUndefined();
});

it("captures the first complete article section in CSS pixels between adjacent sidebars", async () => {
  const { observed, viewport } = await open("/guide");
  const frame = contentFrame(observed, "section");
  if (!frame) throw new Error("expected an article");
  expect(contentFrame(observed, "section", true)).toEqual(frame);
  expect(frame).toEqual({
    kind: "rectangle", space: "viewport-css", x: 179, y: 48, width: viewport.width - 179 - 137,
    height: 60 + 11 + 32 + 12 + 32 + 11,
  });
  const result = await driver.captureArtifact(action("screenshot", frame, observed.observation.observationId), {
    approvalGranted: false, captureAllowed: true,
  });
  if (!result.ok) throw new Error(result.message);
  expect(result.artifact).toMatchObject({ width: frame.width, height: frame.height });
  expect(contentFrame((await open("/column")).observed, "section")).toEqual(frame);
  expect(contentFrame((await open("/overlap")).observed, "section")).toBeUndefined();
});

it("ends a guide introduction before a large illustration continuing below the viewport", async () => {
  const { observed, regions, viewport } = await open("/illustrated-guide");
  const image = regions.find(({ role }) => role === "img")!;
  expect(image.clipped).toBe(true);
  const frame = contentFrame(observed, "section");
  if (!frame) throw new Error("expected the complete text above the illustration");
  expect(frame).toEqual({
    kind: "rectangle", space: "viewport-css", x: 179, y: 48,
    width: viewport.width - 179 - 137, height: 60 + 11 + 32 + 10,
  });
  const shot = await driver.captureArtifact(action("screenshot", frame, observed.observation.observationId), {
    approvalGranted: false, captureAllowed: true,
  });
  expect(shot.ok).toBe(true);
  expect(contentFrame((await open("/figure-guide")).observed, "section")).toEqual(frame);
  const withoutImage = regions.filter((region) => region !== image);
  const changed = (part: BrowserCaptureRegion) => contentFrame({ ...observed, captureRegions: [...withoutImage, part] }, "section");
  expect(changed({ ...image, clipped: false })).toBeUndefined();
  expect(changed({ ...image, bounds: { ...image.bounds, height: 50 } })).toBeUndefined();
  const center = image.bounds.x + Math.floor(image.bounds.width / 2);
  expect(changed({ ...image, bounds: { ...image.bounds, x: center - 8, width: 16 } })).toBeUndefined();
  expect(changed({ ...image, role: "paragraph" })).toBeUndefined();
  const button = { x: frame.x + 10, y: frame.y + frame.height - 2, width: 100, height: 10 };
  expect(contentFrame({ ...observed, captureControls: [button] }, "section")).toBeUndefined();
});

it("requires a single complete chart in main, with no controls or other content over it", async () => {
  const { observed, regions } = await open("/split");
  const image = regions.find((part) => part.role === "img")!;
  const main = regions.find((part) => part.role === "main")!;
  const chart = { ...image, chart: true as const };
  const frame = (captureRegions: BrowserCaptureRegion[]) => contentFrame({ ...observed, captureRegions }, "chart", true);
  expect(frame(regions)).toBeUndefined();
  expect(frame([main, chart])).toEqual({ kind: "rectangle", space: "viewport-css", ...image.bounds });
  expect(frame([chart])).toBeUndefined();
  expect(frame([main, main, chart])).toBeUndefined();
  expect(frame([main, chart, chart])).toBeUndefined();
  expect(frame([main, { ...chart, clipped: true }])).toBeUndefined();
  expect(frame([main, { ...chart, role: "figure" }])).toBeUndefined();
  const corner = { ...image.bounds, width: 1, height: 1 };
  expect(frame([{ ...main, bounds: corner }, chart])).toBeUndefined();
  for (const role of ["navigation", "complementary", "heading", "paragraph", "figure", "article", "img"] as const) {
    expect(frame([main, chart, { role, bounds: corner, clipped: false }])).toBeUndefined();
  }
  expect(contentFrame({ ...observed, captureRegions: [main, chart], captureControls: [corner] }, "chart")).toBeUndefined();
});

it("refuses missing, ambiguous, and incomplete sections without skipping to another heading", async () => {
  const { observed, regions } = await open("/guide");
  const frame = (captureRegions: BrowserCaptureRegion[]) => contentFrame({ ...observed, captureRegions }, "section");
  const main = regions.find((region) => region.role === "main")!;
  const article = regions.find((region) => region.role === "article")!;
  const headings = regions.filter((region) => region.role === "heading" && region.bounds.x === article.bounds.x);
  const paragraph = regions.find((region) => region.role === "paragraph")!;
  expect(frame([...regions].reverse())).toEqual(contentFrame(observed, "section"));
  expect(headings).toHaveLength(2);
  for (const region of [main, article, headings[0]!]) {
    expect(frame([...regions, region])).toBeUndefined();
  }
  for (const region of [main, ...headings]) {
    expect(frame(regions.filter((part) => part !== region))).toBeUndefined();
  }
  expect(frame(regions.filter((part) => part.role !== "paragraph"))).toBeUndefined();
  for (const region of [...headings, paragraph]) {
    expect(frame(regions.map((part) => part === region ? { ...part, clipped: true } : part))).toBeUndefined();
  }
});

it("does not guess from absent, truncated or invalid layout hints", async () => {
  const { observed, regions, viewport } = await open("/home");
  const title = regions.find((region) => region.role === "heading")!;
  const frame = (captureRegions: BrowserCaptureRegion[]) => contentFrame({ ...observed, captureRegions }, "overview");
  expect(frame([])).toBeUndefined();
  expect(frame(regions.filter((part) => part.role !== "paragraph"))).toBeUndefined();
  expect(frame(regions.filter((part) => part !== title))).toBeUndefined();
  expect(frame([...regions, title])).toBeUndefined();
  expect(frame(regions.map((part) => part === title ? { ...part, clipped: true } : part))).toBeUndefined();
  expect(frame([...regions, ...Array<BrowserCaptureRegion>(128 - regions.length).fill(regions.at(-1)!)])).toBeUndefined();
  for (const change of [{ x: -1 }, { y: 2.5 }, { height: 0 }, { width: Infinity }, { x: viewport.width }]) {
    const invalid = { ...title, bounds: { ...title.bounds, ...change } };
    expect(frame(regions.map((part) => part === title ? invalid : part))).toBeUndefined();
  }
});
