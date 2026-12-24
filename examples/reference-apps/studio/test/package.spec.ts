import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { packageManifestSchema } from "../../../../packages/contracts/src/index.ts";
import { runConformance } from "../../../../packages/widget-cli/src/conformance.ts";

/** The studio as a package: it passes the suite `clark widget test` runs, and asks for nothing. */

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const json = (path: string): unknown => JSON.parse(readFileSync(new URL(path, new URL("../", import.meta.url)), "utf8"));

describe("the studio package", () => {
  it("passes the conformance suite", () => {
    const result = runConformance(ROOT);
    expect(result.checks.filter((check) => check.status === "fail")).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("is isolated UI facets with no service and no permissions", () => {
    const manifest = packageManifestSchema.parse(json("clarkcant.json"));
    expect(manifest.facets.map((facet) => [facet.kind, facet.isolation])).toEqual(manifest.facets.map(() => ["ui", "isolated-ui"]));
    expect(manifest.requestedCapabilities).toEqual([]);
    expect(manifest.permissions).toEqual({ networkOrigins: [], filesystem: [], microphone: false, camera: false, lifecycleScripts: [] });
  });
});
