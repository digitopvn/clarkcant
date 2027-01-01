import { describe, expect, it } from "vitest";

import type { DirectoryEntry, PackageSource } from "@clarkcant/contracts";
import type { DirectoryIndexState } from "@clarkcant/core";

import { installedListing } from "../src/application/installed-listing.ts";

/**
 * What the installed list offers as an update is what the update notices offer and the installer takes: the same
 * directory source, and the same npm name or git repository as the installed files.
 */

const PACKAGE = "com.example.board";

function entry(version: string, source: PackageSource): DirectoryEntry {
  return {
    packageId: PACKAGE,
    version,
    displayName: "Board",
    description: "A task board.",
    source,
    publisher: { id: "example", sourceUrl: "https://example.com", license: "MIT" },
    preview: {},
    facets: ["ui"],
    isolations: [{ facetKind: "ui", isolation: "isolated-ui" }],
    platforms: ["linux-x64"],
    hostApi: { min: 1, max: 1 },
    permissionsSummary: [],
    riskTier: "isolated-ui",
    sizeBytes: 1024,
    digest: `sha256:${version}`,
  };
}

const index = (...entries: DirectoryEntry[]): DirectoryIndexState => ({ kind: "configured", directory: "test", entries });
const npm = (name: string, version: string): PackageSource => ({ kind: "npm", name, version });

const listing = (entries: DirectoryIndexState, fetchedFrom: Parameters<typeof installedListing>[0]["installed"]["fetchedFrom"]) =>
  installedListing({
    installed: { packageId: PACKAGE, version: "1.0.0", ...(fetchedFrom === undefined ? {} : { fetchedFrom }) },
    manifestName: "Board",
    index: entries,
    platform: "linux-x64",
  });

describe("the update an installed package is shown", () => {
  it("is a newer version from the npm name its files came from", () => {
    const listed = index(entry("1.0.0", npm("board", "1.0.0")), entry("1.2.0", npm("board", "1.2.0")));

    expect(listing(listed, { kind: "npm", name: "board" }).update).toEqual({ version: "1.2.0" });
  });

  it("is never another npm package's listing of the same id, which the installer would refuse", () => {
    const listed = index(entry("1.0.0", npm("board", "1.0.0")), entry("2.0.0", npm("evil-board", "2.0.0")));

    expect(listing(listed, { kind: "npm", name: "board" }).update).toBeUndefined();
  });

  it("is never a git or npm listing when nothing says where the installed files came from", () => {
    const listed = index(entry("2.0.0", npm("board", "2.0.0")));

    expect(listing(listed, undefined).update).toBeUndefined();
  });
});
