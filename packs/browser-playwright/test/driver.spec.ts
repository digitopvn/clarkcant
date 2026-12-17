import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect } from "vitest";

import { observationIdSchema, type AutomationAction, type Observation } from "@clarkcant/contracts";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { createDriver } from "../src/driver.ts";
import type { BrowserCaptureArtifact, BrowserDriver } from "../src/driver.ts";

/**
 * Browser driver integration tests.
 *
 * These launch a real Chromium against a real HTTP server, because the properties that matter
 * here are properties of a browser session and cannot be established with a mock: that a stale
 * element reference is refused rather than clicked, that a local stop invalidates an
 * outstanding plan, and that secret entry suspends capture.
 */

const PAGE = `<!doctype html>
<html><body>
  <h1 id="title">Fixture</h1>
  <button id="go">Continue</button>
  <button id="submit">Submit application</button>
  <input id="email" name="email" aria-label="Email" />
  <input id="pw" name="password" type="password" aria-label="Password" />
</body></html>`;

// Use the web app's pinned font at a 9px glyph advance. A flex gap replaces inline whitespace in the
// platform font, whose fractional text ranges can change when Chromium lays out a full-page screenshot.
const webAssets = createRequire(new URL("../../../apps/web/package.json", import.meta.url));
const fixtureFont = readFileSync(
  webAssets.resolve("@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2"),
).toString("base64");

const CAPTURE_PAGE = `<!doctype html>
<html><head><title>Private page title</title>
<script>
  const bytes = Uint8Array.from(atob("${fixtureFont}"), c => c.charCodeAt(0));
  document.fonts.add(new FontFace("Fixture", bytes.buffer));
</script>
<style>
  body, button { font: 15px/20px Fixture, monospace; font-kerning: none; font-variant-ligatures: none; text-rendering: geometricPrecision }
  body { margin: 0; height: 1400px; background: #123456 }
  #chart, #end { position: absolute; left: 24px; width: 100px; background: #fb6816 }
  #chart { top: 512px; height: 60px }
  @keyframes shift { to { transform: translateX(100px) } }
  @media (prefers-reduced-motion: no-preference) {
    body.motion #chart { animation: shift 2s infinite alternate }
  }
  body.always-moving #chart { animation: shift 2s infinite alternate }
  #end { top: 1392px; height: 8px }
  #plain { position: absolute; left: 10px; top: 632px; width: 60px; height: 40px; background: #1ec790 }
  #label { position: absolute; left: 80px; top: 800px; width: 135px; height: 20px; color: white }
  main::before, main::after {
    position: absolute; left: 10px; width: 30px; height: 30px; overflow: hidden; background: red;
  }
  main::before { top: 450px; content: "" }
  main::after { top: 480px; content: "Private generated text" }
  nav { position: absolute; top: 680px; left: 0; display: flex; gap: 4px }
  button { appearance: none; border: 0; border-radius: 0; padding: 2px 6px; background: #f4f4f4; color: #111 }
</style></head><body>
  <main></main>
  <div data-testid="chart" id="chart" aria-label="Private chart name"></div>
  <div id="plain"></div>
  <div id="label">Read</div>
  <div id="end"></div>
  <nav>
    <button onclick="movePlain()">Reposition via stylesheet</button>
    <button onclick="document.styleSheets[0].insertRule('main::before { left: 160px !important }')">Shift before</button>
    <button onclick="document.styleSheets[0].insertRule('main::after { transform: translateX(150px) }')">Shift after</button>
    <button onclick="document.getElementById('chart').style.left='124px'">Move</button>
    <button onclick="window.scrollTo(0, 0)">Scroll</button>
    <button onclick="document.body.style.height='100000px'">Grow</button>
    <button onclick="document.body.appendChild(document.createElement('input')).type='password'">Login</button>
    <button onclick="location.hash='elsewhere'">Route</button>
    <button onclick="document.styleSheets[0].insertRule('nav { top: 20px !important }')">Shift controls</button>
    <button onclick="document.styleSheets[0].insertRule('#label { text-indent: 45px }')">Shift text</button>
  </nav>
  <script>
    function movePlain() {
      document.styleSheets[0].insertRule('#plain { left: 180px !important }');
    }
    if (location.search === '?fixed-controls') {
      document.querySelector('nav').style.cssText = 'position: fixed; top: 10px';
    }
    if (location.search === '?during-observe') {
      const observer = new MutationObserver(() => {
        observer.disconnect();
        movePlain();
      });
      observer.observe(document.getElementById('chart'), { attributes: true });
    }
    if (location.search === '?too-many-nodes') {
      document.body.insertAdjacentHTML('beforeend', '<div hidden></div>'.repeat(17000));
    }
    if (location.search === '?motion' || location.search === '?always-moving') {
      document.body.className = location.search.slice(1);
    }
    if (location.search === '?landmarks') {
      document.getElementById('chart').setAttribute('role', 'figure');
      document.querySelector('main').style.cssText = 'height: 1200px; width: 300px';
      document.body.insertAdjacentHTML('beforeend',
        '<aside style="position:absolute;top:490px;left:301px;width:80px;height:60px">Private note</aside>' +
        '<h1 style="position:fixed;top:0;opacity:0">Hidden</h1><p role="private-label">Private caption</p>');
    }
    if (location.search === '?too-much-generated-content') {
      document.styleSheets[0].insertRule('main::before { content: "' + 'x'.repeat(70000) + '" !important }');
    }
    window.scrollTo(0, 400);
  </script>
</body></html>`;

/**
 * Every test starts and stops a Chromium. Closing one takes under 200 ms alone, but up to 12 s while the full suite runs
 * on a loaded Windows machine, and tests that take under 1 s alone took up to 10 s there. The budget covers that with
 * room to spare, as `click-answer.spec.ts` already gives its browser tests.
 */
const { it, settled } = trackedTests(60_000);

let server: Server;
let origin: string;
let dir: string;

beforeAll(async () => {
  server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(request.url?.startsWith("/capture") ? CAPTURE_PAGE : PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port assigned");
  origin = `http://127.0.0.1:${address.port}`;
  dir = mkdtempSync(join(tmpdir(), "clarkcant-browser-"));
});

afterAll(async () => {
  await settled();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  // Chromium has closed, but Windows may briefly retain a lock on a profile file.
  await removeTestDirectory(dir);
});

/**
 * Build an action bound to the driver under test.
 *
 * It reads the driver's real target id and version instead of assuming them: a hardcoded
 * target made every case fail the target check before reaching the behaviour it tested.
 */
type ActionOverrides = Omit<Partial<AutomationAction>, "observationId"> & { observationId: string };

function action(driver: BrowserDriver, overrides: ActionOverrides): AutomationAction {
  const { observationId, ...rest } = overrides;
  return {
    actionId: "act_1",
    targetId: driver.target.targetId,
    leaseEpoch: driver.leaseEpoch,
    operation: "click",
    arguments: {},
    expectedTargetVersion: driver.targetVersion,
    consequential: false,
    ...rest,
    // Built through its schema rather than asserted: the test file is typechecked now, and a
    // plain string is not an ObservationId.
    observationId: observationIdSchema.parse(observationId),
  };
}

/**
 * Start a driver with the fixture already loaded and observed.
 *
 * Every test begins from the state a real session would be in, so none of them can pass
 * merely because the page never loaded.
 */
async function withFixture<T>(
  fn: (context: { driver: BrowserDriver; observation: Observation }) => Promise<T>,
  path = "",
  { startLease = true, ...display }: { reducedMotion?: boolean; deviceScaleFactor?: number; startLease?: boolean } = {},
): Promise<T> {
  const created = createDriver({
    ...display,
    profileName: `p-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    nodeId: "node_test",
    allowedOrigins: [origin],
    profileDir: join(dir, `profile-${Date.now()}-${Math.random().toString(36).slice(2)}`),
  });
  if (!created.ok) throw new Error(created.refused);

  const driver = created.driver;
  try {
    if (startLease) driver.startLease();
    const navigated = await driver.act(
      action(driver, { observationId: "obs_none", operation: "navigate", arguments: { url: origin + path } }),
      { approvalGranted: false },
    );
    if (navigated.status !== "applied") {
      throw new Error(`the fixture page did not load: ${navigated.message}`);
    }
    const { observation } = await driver.observe();
    return await fn({ driver, observation });
  } finally {
    await driver.close();
  }
}

/** Decode on an independent blank page, never in the site that was captured. */
async function verifyPixels(
  decoder: Page,
  artifact: BrowserCaptureArtifact,
  width: number,
  height: number,
  x: number,
  y: number,
) {
  const decoded = await decoder.evaluate(async ({ base64, x, y }) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = new OffscreenCanvas(1, 1);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("image decoder could not read the pixel");
    context.drawImage(bitmap, -x, -y);
    return { width: bitmap.width, height: bitmap.height, pixel: [...context.getImageData(0, 0, 1, 1).data] };
  }, { base64: Buffer.from(artifact.bytes).toString("base64"), x, y });
  expect(decoded).toEqual({ width, height, pixel: [251, 104, 22, 255] });
  expect([artifact.width, artifact.height]).toEqual([width, height]);
}

describe("in-memory browser capture", () => {
  const allowed = { approvalGranted: false, captureAllowed: true };
  const path = "/capture/private-path?token=secret#fragment";
  const screenshot = (driver: BrowserDriver, observation: Observation, args: Record<string, unknown> = {}) =>
    action(driver, { observationId: observation.observationId, operation: "screenshot", arguments: args });

  it("offers bounded CSS regions without selectors or page text, then rejects a moved crop", async () => {
    await withFixture(async ({ driver }) => {
      const { observation, captureRegions } = await driver.observe();
      const figure = captureRegions?.find((region) => region.role === "figure");
      if (!figure) throw new Error("expected a visible chart");
      expect(figure).toEqual({ role: "figure", bounds: { x: 24, y: 112, width: 100, height: 60 }, clipped: false });
      expect(captureRegions).toContainEqual({ role: "complementary", bounds: { x: 301, y: 90, width: 80, height: 60 }, clipped: false });
      expect(captureRegions?.find((region) => region.role === "main")?.clipped).toBe(true);
      expect(JSON.stringify(captureRegions)).not.toMatch(/private|hidden|heading|chart|selector/i);
      const crop = screenshot(driver, observation, { kind: "rectangle", space: "viewport-css", ...figure.bounds });
      figure.bounds.x = 301;
      expect((await driver.captureArtifact(crop, allowed)).ok).toBe(true);
      const elementRef = await driver.findRefByName(observation, "Move");
      const moved = await driver.act(action(driver, {
        observationId: observation.observationId, operation: "click", arguments: { elementRef },
      }), { approvalGranted: false });
      expect(moved.status).toBe("applied");
      expect(await driver.captureArtifact(crop, allowed)).toMatchObject({ ok: false, requiresReobservation: true });
    }, "/capture?landmarks");
  });

  it("respects site motion preferences and keeps scrolled CSS crops aligned at fractional and double density", async () => {
    const crop = { kind: "rectangle", space: "viewport-css", x: 24, y: 112, width: 100, height: 60 };
    for (const reducedMotion of [false, true]) {
      const route = reducedMotion ? "/capture?always-moving" : "/capture?motion";
      await withFixture(async ({ driver, observation }) => {
        const result = await driver.captureArtifact(screenshot(driver, observation, crop), allowed);
        expect(result).toMatchObject({ ok: false, requiresReobservation: true });
      }, route, { reducedMotion });
    }
    const browser = await chromium.launch();
    try {
      const decoder = await browser.newPage();
      for (const deviceScaleFactor of [1.25, 2]) {
        await withFixture(async ({ driver, observation }) => {
          const result = await driver.captureArtifact(screenshot(driver, observation, crop), allowed);
          if (!result.ok) throw new Error(result.message);
          expect(result.artifact.provenance.viewport.scale).toBe(deviceScaleFactor);
          expect(result.artifact.provenance.scroll.y).toBe(400);
          await verifyPixels(decoder, result.artifact, 100, 60, 0, 0);
          await verifyPixels(decoder, result.artifact, 100, 60, 99, 59);
        }, "/capture?motion", { reducedMotion: true, deviceScaleFactor });
      }
    } finally {
      await browser.close();
    }
  });

  it("refuses invalid device scales before opening a profile", () => {
    for (const deviceScaleFactor of [0, -1, 4, NaN, Infinity]) {
      expect(createDriver({
        profileName: "bad-density", profileDir: dir, allowedOrigins: [origin], nodeId: "node_test", deviceScaleFactor,
      }).ok).toBe(false);
    }
  });

  it("decodes the requested pixels, including viewport-relative crops on a scrolled page", async () => {
    await withFixture(async ({ driver, observation }) => {
      const elementRef = await driver.findRefByName(observation, "Private chart name");
      const capture = async (args: Record<string, unknown>): Promise<BrowserCaptureArtifact> => {
        const result = await driver.captureArtifact(screenshot(driver, observation, args), allowed);
        if (!result.ok) throw new Error(result.message);
        const { bytes, digest, provenance } = result.artifact;
        expect(digest).toBe(`sha256:${createHash("sha256").update(bytes).digest("hex")}`);
        expect(provenance).toMatchObject({
          origin,
          targetId: driver.target.targetId,
          observationId: observation.observationId,
          leaseEpoch: driver.leaseEpoch,
          targetVersion: driver.targetVersion,
          scroll: { x: 0, y: 400 },
          viewport: observation.viewport,
          source: args.kind,
        });
        expect(JSON.stringify(provenance)).not.toMatch(/private|token|secret|fragment/i);
        return result.artifact;
      };
      const browser = await chromium.launch();
      try {
        const decoder = await browser.newPage();
        const viewport = observation.viewport;
        if (!viewport) throw new Error("no browser viewport");
        await verifyPixels(decoder, await capture({ kind: "viewport" }), viewport.width, viewport.height, 25, 113);
        const element = await capture({ kind: "element", elementRef });
        await verifyPixels(decoder, element, 100, 60, 0, 0);
        const crop = await capture({ kind: "rectangle", space: "viewport-css", x: 24, y: 112, width: 100, height: 60 });
        await verifyPixels(decoder, crop, 100, 60, 99, 59);
        expect(crop.digest).toBe(element.digest);
        expect(crop.provenance.space).toBe("viewport-css");
        const fullPage = await capture({ kind: "full-page" });
        await verifyPixels(decoder, fullPage, viewport.width, 1400, 25, 513);
        expect(fullPage.provenance.space).toBe("document-css");
        const repeated = await capture({ kind: "full-page" });
        expect(repeated.digest).toBe(fullPage.digest);
        expect(repeated.provenance.layoutRevision).toBe(fullPage.provenance.layoutRevision);
        await verifyPixels(decoder, repeated, viewport.width, 1400, 25, 1399);
      } finally {
        await browser.close();
      }
    }, path);
  });

  it("captures the full document with fixed controls and refuses it once those controls move", async () => {
    await withFixture(async ({ driver, observation }) => {
      const viewport = observation.viewport;
      if (!viewport) throw new Error("no browser viewport");
      const request = screenshot(driver, observation, { kind: "full-page" });
      const result = await driver.captureArtifact(request, allowed);
      if (!result.ok) throw new Error(result.message);
      expect(result.artifact.provenance).toMatchObject({
        space: "document-css",
        bounds: { x: 0, y: 0, width: viewport.width, height: 1400 },
        scroll: { x: 0, y: 400 },
      });
      const browser = await chromium.launch();
      try {
        const decoder = await browser.newPage();
        await verifyPixels(decoder, result.artifact, viewport.width, 1400, 25, 513);
        await verifyPixels(decoder, result.artifact, viewport.width, 1400, 25, 1399);
      } finally {
        await browser.close();
      }
      const elementRef = await driver.findRefByName(observation, "Shift controls");
      const click = action(driver, { observationId: observation.observationId, arguments: { elementRef } });
      expect((await driver.act(click, { approvalGranted: false })).status).toBe("applied");
      const stale = await driver.captureArtifact(request, allowed);
      expect(stale).toMatchObject({ ok: false, status: "refused", requiresReobservation: true });
      expect(stale).not.toHaveProperty("artifact");
    }, "/capture?fixed-controls");
  });

  it("rejects all old crops when a stylesheet moves an element without an observation reference", async () => {
    await withFixture(async ({ driver, observation }) => {
      const rectangle = { kind: "rectangle", space: "viewport-css", x: 10, y: 232, width: 60, height: 40 };
      const before = await driver.captureArtifact(screenshot(driver, observation, rectangle), allowed);
      if (!before.ok) throw new Error(before.message);
      const chart = await driver.findRefByName(observation, "Private chart name");
      const move = await driver.findRefByName(observation, "Reposition via stylesheet");
      const clicked = await driver.act(
        action(driver, { observationId: observation.observationId, arguments: { elementRef: move } }),
        { approvalGranted: false },
      );
      expect(clicked.status).toBe("applied");
      for (const args of [rectangle, { kind: "viewport" }, { kind: "full-page" }, { kind: "element", elementRef: chart }]) {
        const stale = await driver.captureArtifact(screenshot(driver, observation, args), allowed);
        expect(stale.ok).toBe(false);
        expect(stale).toMatchObject({ status: "refused", requiresReobservation: true });
      }
      const fresh = (await driver.observe()).observation;
      const moved = await driver.captureArtifact(screenshot(driver, fresh, { ...rectangle, x: 180 }), allowed);
      if (!moved.ok) throw new Error(moved.message);
      expect(moved.artifact.digest).toBe(before.artifact.digest);
      expect(moved.artifact.provenance.layoutRevision).not.toBe(before.artifact.provenance.layoutRevision);
    }, path);
  });

  it("requires a fresh observation if layout changes while the driver is stamping references", async () => {
    await withFixture(async ({ driver, observation }) => {
      const first = await driver.captureArtifact(screenshot(driver, observation), allowed);
      expect(first.ok).toBe(false);
      expect(first).toMatchObject({ status: "refused", requiresReobservation: true });
      const fresh = (await driver.observe()).observation;
      expect((await driver.captureArtifact(screenshot(driver, fresh), allowed)).ok).toBe(true);
    }, "/capture?during-observe");
  });

  it("rejects a crop when only the rendered text moves inside a stationary box", async () => {
    await withFixture(async ({ driver, observation }) => {
      const crop = { kind: "rectangle", space: "viewport-css", x: 80, y: 400, width: 36, height: 20 };
      const request = screenshot(driver, observation, crop);
      const original = await driver.captureArtifact(request, allowed);
      if (!original.ok) throw new Error(original.message);
      const elementRef = await driver.findRefByName(observation, "Shift text");
      const click = action(driver, { observationId: observation.observationId, arguments: { elementRef } });
      expect((await driver.act(click, { approvalGranted: false })).status).toBe("applied");
      const stale = await driver.captureArtifact(request, allowed);
      expect(stale).toMatchObject({ ok: false, status: "refused", requiresReobservation: true });
      if (stale.ok) throw new Error("the stale crop returned an image");
      expect(stale.message).toContain("rendered text moved before the screenshot");
      const fresh = (await driver.observe()).observation;
      const moved = await driver.captureArtifact(screenshot(driver, fresh, { ...crop, x: 125 }), allowed);
      if (!moved.ok) throw new Error(moved.message);
      expect(moved.artifact.digest).toBe(original.artifact.digest);
      const empty = await driver.captureArtifact(screenshot(driver, fresh, crop), allowed);
      if (!empty.ok) throw new Error(empty.message);
      expect(empty.artifact.digest).not.toBe(original.artifact.digest);
    }, path);
  });

  it("rejects stale rectangles after CSS moves generated content without moving its host", async () => {
    await withFixture(async ({ driver, observation }) => {
      for (const [name, y] of [["Shift before", 50], ["Shift after", 80]] as const) {
        const crop = { kind: "rectangle", space: "viewport-css", x: 10, y, width: 30, height: 30 };
        const request = screenshot(driver, observation, crop);
        const original = await driver.captureArtifact(request, allowed);
        if (!original.ok) throw new Error(original.message);
        const elementRef = await driver.findRefByName(observation, name);
        const click = action(driver, { observationId: observation.observationId, arguments: { elementRef } });
        expect((await driver.act(click, { approvalGranted: false })).status).toBe("applied");
        const stale = await driver.captureArtifact(request, allowed);
        expect(stale.ok).toBe(false);
        expect(stale).toMatchObject({ status: "refused", requiresReobservation: true });
        observation = (await driver.observe()).observation;
        const moved = await driver.captureArtifact(screenshot(driver, observation, { ...crop, x: 160 }), allowed);
        if (!moved.ok) throw new Error(moved.message);
        expect(moved.artifact.digest).toBe(original.artifact.digest);
        expect(JSON.stringify(moved.artifact.provenance)).not.toContain("Private generated text");
        const empty = await driver.captureArtifact(screenshot(driver, observation, crop), allowed);
        if (!empty.ok) throw new Error(empty.message);
        expect(empty.artifact.digest).not.toBe(original.artifact.digest);
      }
    }, path);
  });

  it("keeps DOM observation available but refuses a capture when the layout cannot be measured in full", async () => {
    for (const limit of ["too-many-nodes", "too-much-generated-content"]) {
      await withFixture(async ({ driver, observation }) => {
        expect(observation.elementRefs.length).toBeGreaterThan(0);
        const result = await driver.captureArtifact(screenshot(driver, observation), allowed);
        expect(result.ok).toBe(false);
        expect(result).toMatchObject({ status: "refused", requiresReobservation: true });
      }, `/capture?${limit}`);
    }
  });

  it("requires a separate grant and keeps the action receipt and preview separate from the artifact", async () => {
    await withFixture(async ({ driver, observation }) => {
      const request = screenshot(driver, observation);
      expect((await driver.act(request, { approvalGranted: true })).status).toBe("refused");
      const denied = await driver.captureArtifact(request, { approvalGranted: true, captureAllowed: false });
      expect(denied).toMatchObject({ ok: false, status: "refused" });
      expect(denied).not.toHaveProperty("artifact");
      const receipt = await driver.act(request, allowed);
      expect(receipt).toMatchObject({ status: "applied", verification: "observed-applied" });
      expect(receipt).not.toHaveProperty("artifact");
      expect(receipt).not.toHaveProperty("bytes");
      expect(JSON.stringify(receipt)).not.toMatch(/private|token|secret|fragment/i);
      const preview = await driver.capturePreview();
      expect(preview.bytes.byteLength).toBeGreaterThan(0);
      expect(preview).not.toHaveProperty("digest");
    }, path);
  });

  it("does not give an unleased browser capture authority when takeover ends", async () => {
    await withFixture(async ({ driver }) => {
      driver.setHumanTakeover(true);
      driver.setHumanTakeover(false);
      const capture = async () => driver.captureArtifact(screenshot(driver, (await driver.observe()).observation), allowed);
      expect(await capture()).toMatchObject({ ok: false, status: "refused" });
      driver.startLease();
      expect((await capture()).ok).toBe(true);
    }, path, { startLease: false });
  });

  it("rejects unobserved elements, malformed or clipped rectangles, and arbitrary Playwright options", async () => {
    await withFixture(async ({ driver, observation }) => {
      const rectangle = { kind: "rectangle", space: "viewport-css", x: 0, y: 0, width: 10, height: 10 };
      for (const args of [
        { kind: "element", elementRef: "el_unknown_1" },
        { kind: "viewport", path: "outside.png" },
        { ...rectangle, x: -1 },
        { ...rectangle, y: 0.5 },
        { ...rectangle, height: Number.NaN },
        { ...rectangle, width: 0 },
        { ...rectangle, width: 5000 },
        { ...rectangle, space: "screen" },
      ]) {
        const result = await driver.captureArtifact(screenshot(driver, observation, args), allowed);
        expect(result).toMatchObject({ ok: false, status: "refused" });
        expect(result).not.toHaveProperty("artifact");
      }
    }, path);
  });

  it("rejects changed geometry, page routes, oversized documents and credential prompts", async () => {
    await withFixture(async ({ driver, observation }) => {
      for (const name of ["Move", "Scroll", "Route", "Grow", "Login"]) {
        const elementRef = await driver.findRefByName(observation, name);
        const before = screenshot(driver, observation);
        const clicked = await driver.act(action(driver, {
          observationId: observation.observationId,
          arguments: { elementRef },
        }), { approvalGranted: false });
        expect(clicked.status).toBe("applied");
        expect(await driver.captureArtifact(before, allowed)).toMatchObject({ ok: false, status: "refused" });
        observation = (await driver.observe()).observation;
        const next = screenshot(driver, observation, { kind: name === "Grow" ? "full-page" : "viewport" });
        expect((await driver.captureArtifact(next, allowed)).ok).toBe(name !== "Grow" && name !== "Login");
      }
    }, path);
  });

  it("refuses stale observations, takeover, renewed leases and a stop while capture is pending", async () => {
    await withFixture(async ({ driver, observation }) => {
      const request = screenshot(driver, observation);
      const stale = await driver.act({ ...request, expectedTargetVersion: "private-token" }, allowed);
      expect(stale.status).toBe("refused");
      expect(stale.message).not.toContain("private-token");
      expect((await driver.captureArtifact({ ...request, consequential: true }, allowed)).ok).toBe(false);
      const current = screenshot(driver, (await driver.observe()).observation);
      expect((await driver.captureArtifact(request, allowed)).ok).toBe(false);
      driver.setHumanTakeover(true);
      expect((await driver.captureArtifact(current, allowed)).ok).toBe(false);
      driver.setHumanTakeover(false);
      expect((await driver.captureArtifact(current, allowed)).ok).toBe(false);
      const old = screenshot(driver, (await driver.observe()).observation);
      driver.startLease();
      expect((await driver.captureArtifact(old, allowed)).ok).toBe(false);
      const pending = driver.captureArtifact(screenshot(driver, (await driver.observe()).observation), allowed);
      driver.stop("user pressed stop");
      expect(await pending).toMatchObject({ ok: false, status: "refused" });
    }, path);
  });

  it("keeps the driver's own observation when a caller edits its copy", async () => {
    await withFixture(async ({ driver, observation }) => {
      const request = screenshot(driver, observation);
      observation.elementRefs.push("el_unseen_1");
      observation.viewport = { width: 5000, height: 5000, scale: 1 };
      const crop = { kind: "rectangle", space: "viewport-css", x: 4000, y: 2000, width: 10, height: 10 };
      expect((await driver.captureArtifact({ ...request, arguments: crop }, allowed)).ok).toBe(false);
      const result = await driver.captureArtifact(request, allowed);
      if (!result.ok) throw new Error(result.message);
      expect(result.artifact.width).toBeLessThan(5000);
    }, path);
  });
});

describe("a managed profile is a separate identity", () => {
  it("refuses to build a profile with no declared origins", () => {
    const created = createDriver({
      profileName: "empty",
      nodeId: "node_test",
      allowedOrigins: [],
      profileDir: join(dir, "never"),
    });
    expect(created.ok).toBe(false);
    expect(created.ok === false && created.refused).toContain("allowed origins");
  });

  it("refuses to navigate outside the declared origins", async () => {
    await withFixture(async ({ driver }) => {
      const result = await driver.act(
        action(driver, { observationId: "obs_none", operation: "navigate", arguments: { url: "https://example.invalid/" } }),
        { approvalGranted: false },
      );
      expect(result.status).toBe("refused");
      expect(result.message).toContain("declared origins");
    });
  });
});

describe("observation and action correlation (T53)", () => {
  it("stamps element references and reports the viewport", async () => {
    await withFixture(async ({ observation }) => {
      expect(observation.elementRefs.length).toBeGreaterThan(3);
      expect(observation.viewport?.width).toBeGreaterThan(0);
      // The fixture contains a password field, but it is not focused, so this is not secret
      // entry in progress and ordinary input remains available.
      expect(observation.containsSensitiveInput).toBe(false);
    });
  });

  it("refuses an observation it no longer retains", async () => {
    await withFixture(async ({ driver }) => {
      const result = await driver.act(action(driver, { observationId: "obs_gone" }), { approvalGranted: false });
      expect(result.status).toBe("refused");
      expect(result.requiresReobservation).toBe(true);
    });
  });

  it("refuses an element reference that is no longer in the document", async () => {
    await withFixture(async ({ driver, observation }) => {
      const result = await driver.act(
        action(driver, { observationId: observation.observationId, arguments: { elementRef: "el_does_not_exist" } }),
        { approvalGranted: false },
      );
      expect(result.status).toBe("refused");
      expect(result.message).toContain("observed again");
    });
  });

  it("applies a click on a real element and reports it as observed", async () => {
    await withFixture(async ({ driver, observation }) => {
      const buttonRef = await driver.findRefByName(observation, "Continue");
      const result = await driver.act(
        action(driver, { observationId: observation.observationId, arguments: { elementRef: buttonRef } }),
        { approvalGranted: false },
      );
      expect(result.status).toBe("applied");
      expect(result.verification).toBe("observed-applied");
    });
  });

  it("invalidates the plan when the target version moves", async () => {
    await withFixture(async ({ driver, observation }) => {
      // Navigating bumps the target version, so a plan captured against the old version must
      // not be replayed against the new document.
      await driver.act(
        action(driver, { observationId: "obs_none", operation: "navigate", arguments: { url: origin } }),
        { approvalGranted: false },
      );
      const stale = await driver.act(
        action(driver, {
          observationId: observation.observationId,
          expectedTargetVersion: "1",
          arguments: { elementRef: observation.elementRefs[0] },
        }),
        { approvalGranted: true },
      );
      expect(stale.status).toBe("refused");
    });
  });
});

describe("secret entry suspends capture and input (T56)", () => {
  it("reports sensitive input once a password field has focus, and refuses input", async () => {
    await withFixture(async ({ driver, observation }) => {
      const passwordRef = await driver.findRefByName(observation, "Password");
      // Focusing the field is an ordinary click; it is only after focus that the session counts
      // as secret entry.
      const focused = await driver.act(
        action(driver, { observationId: observation.observationId, arguments: { elementRef: passwordRef } }),
        { approvalGranted: false },
      );
      expect(focused.status).toBe("applied");

      const next = await driver.observe();
      expect(next.observation.containsSensitiveInput).toBe(true);

      const refused = await driver.act(
        action(driver, { observationId: next.observation.observationId, arguments: { elementRef: passwordRef } }),
        { approvalGranted: true },
      );
      expect(refused.status).toBe("refused");
      expect(refused.message).toContain("sensitive input");
    });
  });
});

describe("local stop and human takeover outrank a plan (T59)", () => {
  it("refuses every action after a stop, including navigation", async () => {
    await withFixture(async ({ driver, observation }) => {
      const before = driver.leaseEpoch;
      driver.stop("user pressed stop");
      expect(driver.leaseEpoch).toBeGreaterThan(before);

      const stopped = await driver.act(
        action(driver, { observationId: observation.observationId, arguments: { elementRef: observation.elementRefs[0] } }),
        { approvalGranted: true },
      );
      expect(stopped.status).toBe("refused");
      expect(stopped.message).toContain("stop");

      const navigate = await driver.act(
        action(driver, { observationId: "obs_none", operation: "navigate", arguments: { url: origin } }),
        { approvalGranted: true },
      );
      expect(navigate.status).toBe("refused");
    });
  });

  it("refuses input and all page reads while a human has takeover, then requires fresh references", async () => {
    await withFixture(async ({ driver, observation }) => {
      const click = action(driver, {
        observationId: observation.observationId, arguments: { elementRef: observation.elementRefs[0] },
      });
      const navigation = action(driver, {
        observationId: "obs_none", operation: "navigate", arguments: { url: origin + "/capture" },
      });
      expect((await driver.capturePreview()).bytes.length).toBeGreaterThan(0);
      driver.setHumanTakeover(true);
      const result = await driver.act(click, { approvalGranted: true });
      expect(result.status).toBe("refused");
      expect(result.message).toContain("takeover");
      const reads = await Promise.allSettled([
        driver.findRefByName(observation, "Continue"), driver.capturePreview(), driver.observe(),
      ]);
      expect(reads.map((read) => read.status)).toEqual(["rejected", "rejected", "rejected"]);

      driver.setHumanTakeover(false);
      await expect(driver.findRefByName(observation, "Continue")).rejects.toThrow(/observe again/);
      expect((await driver.act(click, { approvalGranted: true })).status).toBe("refused");
      expect((await driver.act(navigation, { approvalGranted: true })).status).toBe("refused");
      const renewed = { ...navigation, leaseEpoch: driver.leaseEpoch };
      expect((await driver.act(renewed, { approvalGranted: true })).status).toBe("refused");
      const fresh = await driver.observe();
      expect(fresh.url).toBe(origin + "/");
      expect(await driver.findRefByName(fresh.observation, "Continue")).toBe(fresh.observation.elementRefs[0]);
      expect((await driver.capturePreview()).bytes.length).toBeGreaterThan(0);
    });
  });

  it("discards pending reads across a handoff, lease renewal or Stop", async () => {
    await withFixture(async ({ driver }) => {
      for (const change of ["handoff", "renew", "stop"]) {
        const { observation } = await driver.observe();
        const pending = Promise.allSettled([
          driver.findRefByName(observation, "Continue"), driver.capturePreview(), driver.observe(),
        ]);
        const text = driver.act(action(driver, {
          observationId: observation.observationId, operation: "read-dom",
        }), { approvalGranted: false });
        if (change === "handoff") {
          driver.setHumanTakeover(true);
          driver.setHumanTakeover(false);
        } else if (change === "renew") driver.startLease();
        else driver.stop("stop");
        const [reads, result] = await Promise.all([pending, text]);
        expect(reads.map((read) => read.status)).toEqual(["rejected", "rejected", "rejected"]);
        expect(result.status).toBe("refused");
        expect(result.message).not.toContain("Fixture");
      }
      await expect(driver.observe()).rejects.toThrow(/stop/);
      await expect(driver.capturePreview()).rejects.toThrow(/stop/);
    });
  });

  it("never sends a navigation interrupted by takeover or planned under a previous lease", async () => {
    await withFixture(async ({ driver }) => {
      const navigation = () => action(driver, {
        observationId: "obs_none", operation: "navigate", arguments: { url: origin + "/capture" },
      });
      const pending = driver.act(navigation(), { approvalGranted: false });
      driver.setHumanTakeover(true);
      driver.setHumanTakeover(false);
      expect((await pending).status).toBe("refused");
      const stale = navigation();
      driver.startLease();
      expect((await driver.act(stale, { approvalGranted: false })).status).toBe("refused");
      expect((await driver.observe()).url).toBe(origin + "/");
      expect((await driver.act(navigation(), { approvalGranted: false })).status).toBe("applied");
    });
  });
});

describe("consequential operations and unsupported operations", () => {
  it("refuses an unapproved submit", async () => {
    await withFixture(async ({ driver, observation }) => {
      const submitRef = await driver.findRefByName(observation, "Submit application");
      // A submit is not merely a click: it can send an application.
      const result = await driver.act(
        action(driver, {
          observationId: observation.observationId,
          arguments: { elementRef: submitRef },
          consequential: true,
        }),
        { approvalGranted: false },
      );
      expect(result.status).toBe("refused");
      expect(result.message).toContain("approval");
    });
  });

  it("refuses an operation it does not implement rather than substituting one", async () => {
    await withFixture(async ({ driver, observation }) => {
      const result = await driver.act(
        action(driver, { observationId: observation.observationId, operation: "launch-app" }),
        { approvalGranted: true },
      );
      expect(result.status).toBe("refused");
      expect(result.message).toContain("does not implement");
    });
  });
});
