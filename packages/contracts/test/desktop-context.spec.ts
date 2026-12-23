import { describe, expect, it } from "vitest";

import {
  DESKTOP_CAPABILITIES,
  desktopCapabilityReportsSchema,
  desktopContextRefSchema,
  desktopGrantsSchema,
  desktopRefExpired,
  regionCaptureRequestSchema,
  withoutDesktopContext,
} from "../src/desktop-context.ts";

/** What a desktop client may say about itself and about what it brought in, and what it may not. */

const reference = {
  version: 1, clientId: "desktop-1", handle: `dc_${"a".repeat(32)}`, kind: "file", label: "report.pdf", source: { via: "selection", app: "explorer" },
  sizeBytes: 5, revision: "file:5:1:-", observedAt: "2026-01-02T03:04:05.000Z", ttlMs: 1_000, sensitivity: "confidential", allowedOperations: ["preview"],
};
const region = {
  rect: { x: 1, y: 2, width: 3, height: 4 }, unit: "px", origin: "top-left", scale: 1.5, width: 3, height: 4, digest: `sha256:${"0".repeat(64)}`,
  display: { displayId: "1", bounds: { x: -10, y: 0, width: 100, height: 100 }, scaleFactor: 1.5, rotation: 90 }, displaysRead: 2,
};

describe("a host's capabilities", () => {
  it("are none in a browser page, on a server without a display and in an older shell, each with that reason", () => {
    for (const reason of ["browser-page", "headless", "older-shell"] as const) {
      const reports = desktopCapabilityReportsSchema.parse(withoutDesktopContext(reason));
      expect(reports.map((report) => report.capability)).toEqual([...DESKTOP_CAPABILITIES]);
      expect(reports.every((report) => report.state === "unsupported" && report.reason === reason)).toBe(true);
    }
  });

  it("are reported each exactly once, and never as missing without a reason", () => {
    const reports = withoutDesktopContext("headless");
    expect(desktopCapabilityReportsSchema.safeParse(reports.slice(1)).success).toBe(false);
    expect(desktopCapabilityReportsSchema.safeParse([...reports.slice(1), reports[1]]).success).toBe(false);
    expect(desktopCapabilityReportsSchema.safeParse([{ ...reports[0], reason: "ready" }, ...reports.slice(1)]).success).toBe(false);
  });
});

it("a host's grants name all five, so one left out is an error and not a guess", () => {
  const grants = { read: true, capture: false, input: false, storage: false, export: false };
  expect(desktopGrantsSchema.safeParse(grants).success).toBe(true);
  const { export: _left, ...without } = grants;
  expect(desktopGrantsSchema.safeParse(without).success).toBe(false);
  expect(desktopGrantsSchema.safeParse({ ...grants, all: true }).success).toBe(false);
});

describe("a reference", () => {
  it("has no place for a path", () => {
    expect(desktopContextRefSchema.safeParse(reference).success).toBe(true);
    for (const label of ["/home/a/report.pdf", "C:\\Users\\a\\report.pdf", ""]) expect(desktopContextRefSchema.safeParse({ ...reference, label }).success).toBe(false);
    expect(desktopContextRefSchema.safeParse({ ...reference, path: "/home/a/report.pdf" }).success).toBe(false);
    expect(desktopContextRefSchema.safeParse({ ...reference, handle: "/home/a/report.pdf" }).success).toBe(false);
  });

  it("to a captured region says where its pixels came from, and no other does", () => {
    expect(desktopContextRefSchema.safeParse({ ...reference, kind: "region", region }).success).toBe(true);
    expect(desktopContextRefSchema.safeParse({ ...reference, kind: "region" }).success).toBe(false);
    expect(desktopContextRefSchema.safeParse({ ...reference, region }).success).toBe(false);
  });

  it("is past its life at the moment its time is up", () => {
    const from = Date.parse(reference.observedAt);
    expect([999, 1_000].map((after) => desktopRefExpired(reference, from + after))).toEqual([false, true]);
  });
});

it("a rectangle always names its space, unit, origin and scale", () => {
  const request = {
    space: { kind: "display", displayId: "1" }, unit: "dip", origin: "top-left", scale: 1, rect: { x: 0, y: 0, width: 1, height: 1 }, geometryRevision: "r",
  };
  expect(regionCaptureRequestSchema.safeParse(request).success).toBe(true);
  for (const field of Object.keys(request)) {
    expect([field, regionCaptureRequestSchema.safeParse({ ...request, [field]: undefined }).success]).toEqual([field, false]);
  }
});
