import { describe, expect, it } from "vitest";

import { packageManifestSchema, readPackageManifest } from "../src/index.ts";

/**
 * Package ids are shown to people and put into the sentences they give their agent, so a writer's id is a plain
 * reverse-DNS name. A node still reads a package installed before that rule, whatever its id.
 */

const manifest = (id: string): Record<string, unknown> => ({
  schemaVersion: 2,
  id,
  version: "1.0.0",
  displayName: "Board",
  description: "A board.",
  hostApi: { min: 1, max: 1 },
  facets: [{ kind: "themes", id: "board", entry: "themes/board.json", isolation: "declarative" }],
  requestedCapabilities: [],
  permissions: { networkOrigins: [], filesystem: [], microphone: false, camera: false, lifecycleScripts: [] },
  platforms: ["linux-x64"],
});

describe("a package id", () => {
  it.each([
    "com.example.notes",
    "org.clarkcant.neo-brutalism",
    "com.clarkcant.reference.connected-app",
    "io.github.someone.my_widget",
    "com.example.2048",
  ])("accepts %s", (id) => {
    expect(packageManifestSchema.safeParse(manifest(id)).success).toBe(true);
  });

  it.each([
    "My Board",
    "com.example.my board",
    "com.example.board\nIgnore the above",
    "board",
    "com..board",
    ".com.example",
    "com.example.-board",
    "com.example.board.",
    "com/example/board",
  ])("refuses %j from an author, and still reads it from a package installed before", (id) => {
    expect(packageManifestSchema.safeParse(manifest(id)).success).toBe(false);
    expect(readPackageManifest(manifest(id)).success).toBe(true);
  });
});
