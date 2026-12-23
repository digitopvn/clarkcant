import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium } from "playwright";
import { afterAll, beforeAll, expect } from "vitest";

import { observationIdSchema, type AutomationAction } from "@clarkcant/contracts";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { createDriver } from "../src/driver.ts";
import { captureFontScript, captureFontStyle } from "./capture-fixture-font.ts";

/**
 * Clark finds its way on a page by stamping references on what can be used. A picture of that page has to be the page
 * as anyone else sees it, so the fixture is the same page in a browser Clark never touched, compared pixel by pixel.
 */
const PAGE = `<!doctype html><html><head><title>Plain</title>${captureFontScript}<style>
  body, button, input { ${captureFontStyle} }
  body { margin: 0; background: #0f2742; color: white }
  .card { position: absolute; left: 40px; top: 60px; width: 320px; height: 180px; background: #f0b429; border: 4px solid #d64545 }
  button, input { position: absolute; left: 400px; width: 140px; height: 36px; border: 0; border-radius: 0; background: #1ec790; color: #111 }
</style></head><body><main><h1>Plain page</h1><div class="card" role="figure" aria-label="Chart"></div>
<button style="top: 80px">Continue</button><input style="top: 140px" aria-label="Search" value="harbour"><a href="/next" style="color: #9cf">Next</a></main></body></html>`;

const { it, settled } = trackedTests(60_000);
const server = createServer((_request, response) => response.writeHead(200, { "content-type": "text/html" }).end(PAGE));
let origin = "";
let dir = "";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "cc-untouched-"));
  await once(server.listen(0, "127.0.0.1"), "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No loopback port assigned");
  origin = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await settled();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await removeTestDirectory(dir);
}, 60_000);

it("takes the page as anyone else sees it, with nothing of the marks Clark reads it by", async () => {
  const created = createDriver({ profileName: "untouched", nodeId: "node_test", allowedOrigins: [origin], profileDir: join(dir, "profile") });
  if (!created.ok) throw new Error(created.refused);
  const { driver } = created;
  const step = (observationId: string, operation: AutomationAction["operation"], args: Record<string, unknown>): AutomationAction => ({
    actionId: "act_1", targetId: driver.target.targetId, leaseEpoch: driver.leaseEpoch, operation, arguments: args,
    expectedTargetVersion: driver.targetVersion, consequential: false, observationId: observationIdSchema.parse(observationId),
  });
  const browser = await chromium.launch();
  try {
    driver.startLease();
    expect((await driver.act(step("obs_none", "navigate", { url: `${origin}/` }), { approvalGranted: false })).status).toBe("applied");
    await driver.observe();
    const { observation, elements } = await driver.observe();
    expect(elements.length, "the button, the field and the link are marked").toBeGreaterThanOrEqual(3);
    const result = await driver.captureArtifact(step(observation.observationId, "screenshot", {}), { approvalGranted: false, captureAllowed: true });
    if (!result.ok) throw new Error(result.message);

    const { width, height } = observation.viewport!;
    const page = await browser.newPage({ viewport: { width, height } });
    await page.goto(`${origin}/`);
    const fixture = await page.screenshot({ caret: "initial" });
    const decoder = await browser.newPage();
    const compared = await decoder.evaluate(async (pictures) => {
      const [one, two] = await Promise.all(pictures.map(async (base64) => {
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: "image/png" }));
        const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
        context.drawImage(bitmap, 0, 0);
        return { width: bitmap.width, height: bitmap.height, pixels: new Uint32Array(context.getImageData(0, 0, bitmap.width, bitmap.height).data.buffer) };
      }));
      const size = [one!.width, one!.height, two!.width, two!.height];
      return { size, different: one!.pixels.filter((pixel, index) => pixel !== two!.pixels[index]).length, colours: new Set(one!.pixels).size };
    }, [Buffer.from(result.artifact.bytes).toString("base64"), fixture.toString("base64")]);
    expect(compared).toMatchObject({ size: [width, height, width, height], different: 0 });
    expect(compared.colours, "a page with something on it").toBeGreaterThan(4);
  } finally {
    await browser.close();
    await driver.close();
  }
});
