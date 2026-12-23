import { describe, expect, it } from "vitest";

import { imageEditAllowanceSchema, imageEditRequestSchema, isPersonOnlyRoute, listedImageEditPrice } from "../src/index.ts";

const digest = `sha256:${"a".repeat(64)}`;
const request = {
  version: 1,
  requestId: "0b0e7a54-7c1c-4a51-9d4f-0a8f3c1f3d11",
  conversationId: "conv_one",
  provider: "an-image-service",
  source: { attachmentId: "att_one", digest, revisionId: "rev-1", pixelSha256: "b".repeat(64) },
  input: { mimeType: "image/png", digest, contentBase64: "AAAA" },
  region: { x: 1, y: 1, width: 2, height: 2 },
  instruction: { action: "remove-object" },
  transformations: [{ kind: "adjust", revisionId: "rev-1", brightness: 10, contrast: 0 }],
  output: { width: 8, height: 6, mimeType: "image/png" },
};

describe("a photo edit request", () => {
  it("names the source, the edited input, the region, the steps and the output, and nothing it does not know", () => {
    expect(imageEditRequestSchema.safeParse(request).success).toBe(true);
    expect(imageEditRequestSchema.safeParse({ ...request, confirmed: true }).success).toBe(false);
    expect(imageEditRequestSchema.safeParse({ ...request, source: { ...request.source, path: "/a/file" } }).success).toBe(false);
  });

  it.each([
    ["outside the picture", { x: 7, y: 0, width: 2, height: 1 }],
    ["empty", { x: 0, y: 0, width: 0, height: 1 }],
    ["the whole picture", { x: 0, y: 0, width: 8, height: 6 }],
    ["between pixels", { x: 0.5, y: 0, width: 1, height: 1 }],
  ])("refuses a region that is %s", (_name, region) => {
    expect(imageEditRequestSchema.safeParse({ ...request, region }).success).toBe(false);
  });

  it("ties the owner's allowance to one service and one disclosure", () => {
    expect(imageEditAllowanceSchema.safeParse({ provider: "an-image-service", boundary: "a/1" }).success).toBe(true);
    expect(imageEditAllowanceSchema.safeParse(null).success).toBe(true);
    for (const value of [{ provider: "an-image-service" }, { provider: "an-image-service", boundary: "a/1", always: true }, true]) {
      expect(imageEditAllowanceSchema.safeParse(value).success).toBe(false);
    }
  });

  it("leaves reading to any surface and every write to the person", () => {
    for (const path of ["/image-edits", "/image-edits/key", "/image-edits/x/check", "/image-edits/x/decision", "//image-edits//"]) {
      expect(isPersonOnlyRoute("POST", path), path).toBe(true);
      expect(isPersonOnlyRoute("GET", path), path).toBe(false);
    }
  });

  it("works out a listed price by started megapixel and never guesses one that is not listed", () => {
    const price = { kind: "listed", currency: "USD", firstMegapixel: 0.03, nextMegapixel: 0.004, asOf: "2026-12-23" } as const;
    expect(listedImageEditPrice(price, 1024, 1024)).toBeCloseTo(0.034);
    expect(listedImageEditPrice(price, 100, 100)).toBeCloseTo(0.03);
    expect(listedImageEditPrice({ kind: "unknown" }, 100, 100)).toBeUndefined();
  });
});
