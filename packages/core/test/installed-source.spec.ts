import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { cachedGitPath, digestOfDirectory, installedSource } from "../src/package-fetch.ts";
import { readPackageFile } from "../src/package-files.ts";

const URL = "https://example.com/p.git";
const listed = { kind: "git" as const, url: URL, ref: "v1.0.0" };
const SOURCE_REF = { id: "index", kind: "local-file" as const, label: "directory.json" };

let cacheRoot: string;
let checkout: string;
let digest: string;

beforeEach(() => {
  cacheRoot = mkdtempSync(join(tmpdir(), "clarkcant-installed-source-"));
  checkout = cachedGitPath(cacheRoot, URL, "v1.0.0");
  mkdirSync(join(checkout, ".git"), { recursive: true });
  writeFileSync(join(checkout, ".git", "config"), "[core]");
  writeFileSync(join(checkout, "index.html"), "<p>one</p>");
  const computed = digestOfDirectory(checkout, { exclude: [".git"] });
  if (!computed.ok) throw new Error(computed.message);
  digest = computed.digest;
});

afterEach(() => {
  rmSync(cacheRoot, { recursive: true, force: true });
});

describe("the folder an installed package is read from", () => {
  const entry = () => ({ source: listed, version: "1.0.0", digest });
  const installed = () => ({ version: "1.0.0", digest, directorySource: SOURCE_REF });

  it("is the git checkout while it holds what was installed", () => {
    expect(installedSource(entry(), cacheRoot, installed())).toEqual({ kind: "local", path: checkout });
    writeFileSync(join(checkout, "index.html"), "<p>two</p>");
    expect(installedSource(entry(), cacheRoot, installed())).toBeUndefined();
  });

  it("is nowhere after a rollback to a version the listing does not name", () => {
    expect(installedSource(entry(), cacheRoot, { ...installed(), version: "0.9.0" })).toBeUndefined();
  });

  it("is nowhere when a git install is now listed by a path", () => {
    const swapped = { ...entry(), source: { kind: "local" as const, path: checkout } };
    expect(installedSource(swapped, cacheRoot, installed())).toBeUndefined();
  });

  it("does not serve the checkout's own .git", () => {
    const file = readPackageFile({ entry: { source: { kind: "local", path: checkout } }, relativePath: ".git/config" });
    expect(file).toMatchObject({ ok: false, code: "FILE_NOT_FOUND" });
  });
});
