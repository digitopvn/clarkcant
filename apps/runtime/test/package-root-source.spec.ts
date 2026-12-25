import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DirectoryEntry } from "@clarkcant/contracts";
import { cachedNpmPath, digestOfDirectory } from "@clarkcant/core";

import { packageRootFrom } from "../src/service-host.ts";

let cacheRoot: string;
let digest: string;

function fetched(name: string, body: string): string {
  const path = cachedNpmPath(cacheRoot, name, "1.0.0");
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "service.mjs"), body);
  return path;
}

beforeEach(() => {
  cacheRoot = mkdtempSync(join(tmpdir(), "clarkcant-package-root-"));
  const computed = digestOfDirectory(fetched("agreed", "// agreed"));
  if (!computed.ok) throw new Error(computed.message);
  digest = computed.digest;
  fetched("other", "// never agreed to");
});

afterEach(() => {
  rmSync(cacheRoot, { recursive: true, force: true });
});

describe("where an installed package's service is run from", () => {
  const rootFor = (name: string) => {
    const listing = { packageId: "com.example.svc", version: "1.0.0", digest, source: { kind: "npm", name, version: "1.0.0" } };
    // SAFETY: only the fields the join reads.
    const entry = listing as unknown as DirectoryEntry;
    return packageRootFrom([entry], cacheRoot)({ packageId: "com.example.svc", version: "1.0.0", digest });
  };

  it("is the fetched copy that was installed, and nowhere when the listing names another", () => {
    expect(rootFor("agreed")).toBe(cachedNpmPath(cacheRoot, "agreed", "1.0.0"));
    expect(rootFor("other")).toBeUndefined();
  });
});
