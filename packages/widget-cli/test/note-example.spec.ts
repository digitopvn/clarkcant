import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runConformance } from "../src/conformance.ts";

describe("the note example package", () => {
  it("passes the suite a publisher runs", () => {
    const report = runConformance(join(import.meta.dirname, "../../../examples/note-widget"));
    expect(report.checks.filter((check) => check.status === "fail")).toEqual([]);
    expect(report.ok).toBe(true);
  });
});
