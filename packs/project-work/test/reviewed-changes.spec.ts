import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect } from "vitest";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { compareReviewedPatches } from "../src/index.ts";

const { it, settled } = trackedTests(60_000);
const signal = new AbortController().signal;
const unavailable = { status: "unavailable" };
let repo: string;

function git(...args: string[]) {
  return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], {
    cwd: repo, encoding: "utf8",
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
      GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
    },
  });
}

function fixture(base: string, format = "sha1") {
  repo = mkdtempSync(join(tmpdir(), "clarkcant-reviewed-"));
  git("init", "-q", "--initial-branch=main", "--object-format=" + format);
  const file = join(repo, "local file.txt");
  writeFileSync(file, base);
  git("add", ".");
  git("commit", "-qm", "Initial text");
  return (contents: string, context = 3) => {
    writeFileSync(file, contents);
    return git("diff", "--binary", "--full-index", "--unified=" + context, "HEAD", "--");
  };
}

afterEach(async () => {
  await settled();
  await removeTestDirectory(repo);
});

describe("changes since a selected patch review", () => {
  it("compares just the two drafts in memory across repeated lines and multiple hunks", async () => {
    const gap = "repeat\n".repeat(10);
    const patch = fixture("private heading\nold\n" + gap + "old\nprivate footer\n");
    const a = patch("private heading\nfirst\n" + gap + "second\nprivate footer\n");
    const b = patch("private heading\nfirst\ninserted\n" + gap + "updated\nprivate footer\n");
    const file = join(repo, "local file.txt");
    writeFileSync(file, "later unverified text\n");
    const index = readFileSync(join(repo, ".git/index"));
    const objects = () => readdirSync(join(repo, ".git/objects"), { recursive: true }).sort();
    const original = objects();
    expect(await compareReviewedPatches(repo, a, b, signal)).toEqual({
      status: "available",
      patch: "--- reviewed\n+++ current\n@@ -2,0 +3,1 @@\n+inserted\n@@ -13,1 +14,1 @@\n-second\n+updated\n",
    });
    expect(readFileSync(file, "utf8")).toBe("later unverified text\n");
    expect(readFileSync(join(repo, ".git/index"))).toEqual(index);
    expect(objects()).toEqual(original);
  });

  it("preserves the BOM, CRLF, UTF-8 and final newline changes with SHA-256 object IDs", async () => {
    const patch = fixture("\uFEFFprivate\r\noriginal", "sha256");
    const a = patch("\uFEFFprivate\r\nđã đọc");
    const b = patch("\uFEFFprivate\r\nmới 🪴\r\n");
    expect(await compareReviewedPatches(repo, a, b, signal)).toEqual({
      status: "available",
      patch: "--- reviewed\n+++ current\n@@ -2,1 +2,1 @@\n-đã đọc\n\\ No newline at end of file\n+mới 🪴\r\n",
    });
  });

  it("returns same for identical verified Git text even when patch context differs", async () => {
    const patch = fixture("unchanged\nbase\n");
    const a = patch("unchanged\nupdated\n");
    const b = patch("unchanged\nupdated\n", 0);
    expect(a).not.toBe(b);
    expect(await compareReviewedPatches(repo, a, b, signal)).toEqual({ status: "same" });
    expect(await compareReviewedPatches(repo, a.replace("+updated", "+forged"), b, signal)).toEqual(unavailable);
  });

  it("requires the physical file to match the Git base before returning a reversal", async () => {
    const patch = fixture("original\n");
    const a = patch("reviewed\n");
    expect(await compareReviewedPatches(repo, a, { sha256: "0".repeat(64) }, signal)).toEqual(unavailable);
  });

  it("shows restored lines when a reviewed draft had emptied the file", async () => {
    const patch = fixture("original\n");
    const a = patch("");
    const b = patch("original\naddition\n", 0);
    expect(await compareReviewedPatches(repo, a, b, signal)).toEqual({
      status: "available",
      patch: "--- reviewed\n+++ current\n@@ -0,0 +1,2 @@\n+original\n+addition\n",
    });
  });

  it("withholds unverified content, malformed ranges, mismatched bases and forged object IDs", async () => {
    const patch = fixture("base\n");
    const a = patch("reviewed\n");
    const b = patch("current\n");
    const unknown = "a".repeat(40);
    const missing = b.replace(/index \w+/, "index " + unknown);
    for (const invalid of [
      missing, b.replace(/index \w+/, "index 1234567"), b.replace(/index \w+/, "index HEAD:private"),
      b.replace(/\.\.\w+/, ".." + unknown), b.replace("-base", "-wrong"), b.replace("+current", "+bad\0text"),
      b + a, b.replace("@@ -1 +1 @@", "@@ -999999999,0 +1000000000 @@").replace("-base\n", ""),
    ]) {
      expect(await compareReviewedPatches(repo, a, invalid, signal)).toEqual(unavailable);
    }
    expect(await compareReviewedPatches(repo, missing, missing, signal)).toEqual(unavailable);
    expect(await compareReviewedPatches(repo, a, b, AbortSignal.abort())).toEqual(unavailable);
    const stop = new AbortController();
    const pending = compareReviewedPatches(repo, a, b, stop.signal);
    stop.abort();
    expect(await pending).toEqual(unavailable);
  });

  it("withholds an ambiguous alignment that would disclose an untouched line", async () => {
    const patch = fixture("private\n");
    const a = patch("one\ntwo\nprivate\n", 0);
    const b = patch("private\none\ntwo\n", 0);
    expect(await compareReviewedPatches(repo, a, b, signal)).toEqual(unavailable);
  });

  it("refuses oversized input, oversized output and excessive edit distance without truncation", async () => {
    const patch = fixture("base\n");
    const a = patch("文".repeat(6000));
    expect(await compareReviewedPatches(repo, a, patch("語".repeat(12000)), signal)).toEqual(unavailable);
    expect(await compareReviewedPatches(repo, a, patch("語".repeat(6000)), signal)).toEqual(unavailable);
    expect(await compareReviewedPatches(repo, patch("a\n".repeat(600)), patch("b\n".repeat(600)), signal)).toEqual(unavailable);
  });

  it("bounds base lines before applying even a small change", async () => {
    const base = "private\n".repeat(20_001);
    const patch = fixture(base);
    expect(await compareReviewedPatches(repo, patch(base + "a\n"), patch(base + "b\n"), signal)).toEqual(unavailable);
  });
});
