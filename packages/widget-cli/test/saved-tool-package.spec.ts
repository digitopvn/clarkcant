import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { installedSavedTools } from "@clarkcant/core";

import { runCli } from "../src/cli.ts";
import { publicWords } from "../src/saved-tool-package.ts";

/**
 * `clark widget init --from-tool` makes a package out of a tool the person exported: the file goes in byte for byte, the
 * words that would become public are printed, and the package packs and prepares its directory entry with no widget.
 */

const EXPORTED = fileURLToPath(new URL("./fixtures/site-survey.clark-tool.json", import.meta.url));
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function quietly(args: readonly string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const stdout = vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
    out.push(String(chunk));
    return true;
  });
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
    err.push(String(chunk));
    return true;
  });
  try {
    return { code: await runCli(args), out: out.join(""), err: err.join("") };
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
  }
}

function folder(): string {
  const parent = mkdtempSync(join(tmpdir(), "clark-tool-package-"));
  roots.push(parent);
  return parent;
}

describe("a saved tool as a package", () => {
  it("is made from the exported file, prints its words, and packs and publishes with no widget", async () => {
    const root = join(folder(), "site-survey");
    const made = await quietly(["widget", "init", root, "--from-tool", EXPORTED]);
    expect(made.err).toBe("");
    expect(made.code).toBe(0);
    expect(made.out).toContain('"Khảo sát hiện trường"');
    expect(made.out).toContain('"Điểm khảo sát"');
    expect(readFileSync(join(root, "tools/tool.clark-tool.json"))).toEqual(readFileSync(EXPORTED));
    expect(JSON.parse(readFileSync(join(root, "package.json"), "utf8"))).toMatchObject({ keywords: ["clarkcant", "clarkcant-saved-tool"] });

    const tested = await quietly(["widget", "test", root]);
    expect(tested.code).toBe(0);
    expect(tested.out).toContain("can be offered");

    const published = await quietly(["widget", "publish", root]);
    expect(published.err).toBe("");
    expect(published.code).toBe(0);
    const entry = JSON.parse(readFileSync(join(root, "dist/directory-entry.json"), "utf8")) as { facets: string[]; riskTier: string };
    expect(entry).toMatchObject({ facets: ["saved-tools"], riskTier: "declarative" });
    const read = installedSavedTools({ source: { kind: "local", path: root } });
    expect(read).toMatchObject({ ok: true, tools: [{ recipe: { name: "Khảo sát hiện trường" } }], problems: [] });
  });

  it("writes nothing from a file that was changed, and refuses a package whose tool was", async () => {
    const parent = folder();
    const edited = join(parent, "edited.clark-tool.json");
    const file = JSON.parse(readFileSync(EXPORTED, "utf8")) as { tool: { name: string } };
    file.tool.name = "Something else";
    writeFileSync(edited, JSON.stringify(file));
    const refused = await quietly(["widget", "init", join(parent, "refused"), "--from-tool", edited]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("changed after it was exported");
    expect(existsSync(join(parent, "refused"))).toBe(false);

    const root = join(parent, "made");
    expect((await quietly(["widget", "init", root, "--from-tool", EXPORTED])).code).toBe(0);
    writeFileSync(join(root, "tools/tool.clark-tool.json"), JSON.stringify(file));
    expect((await quietly(["widget", "test", root])).code).toBe(1);
    expect((await quietly(["widget", "pack", root])).code).toBe(1);
  });

  it("still checks every other part of a package that carries a tool beside them", async () => {
    const parent = folder();
    const root = join(parent, "mixed");
    expect((await quietly(["widget", "init", root, "--from-tool", EXPORTED])).code).toBe(0);
    const path = join(root, "clarkcant.json");
    const manifest = JSON.parse(readFileSync(path, "utf8")) as { id: string; facets: unknown[] };
    manifest.facets.push({
      kind: "tools", id: `${manifest.id}.service`, entry: "service/missing.mjs", isolation: "service", protocol: "mcp-stdio",
      capabilities: [{ tool: "read", ref: `${manifest.id}.read@1`, summary: "Read", effectCategory: "read" }],
    });
    writeFileSync(path, JSON.stringify(manifest));
    expect((await quietly(["widget", "test", root])).code).toBe(1);
    expect((await quietly(["widget", "pack", root])).code).toBe(1);

    const theme = join(parent, "theme");
    expect((await quietly(["theme", "init", theme])).code).toBe(0);
    const themePath = join(theme, "clarkcant.json");
    const themed = JSON.parse(readFileSync(themePath, "utf8")) as { id: string; facets: unknown[] };
    themed.facets.push({ kind: "saved-tools", id: `${themed.id}.tool`, entry: "tool.json", isolation: "declarative" });
    writeFileSync(themePath, JSON.stringify(themed));
    writeFileSync(join(theme, "tool.json"), "{}");
    const tested = await quietly(["theme", "test", theme]);
    expect(tested.code).toBe(1);
    expect(tested.out).toContain("the file is not an exported tool");
  });

  it("lists the names an author chose as keys, and a part that is not built in", () => {
    const recipe = {
      name: "Stock", components: [{ id: "canvas.table@1" }, { id: "com.private.gauge@1" }],
      composition: { state: { "chosen warehouse": { type: "text" } }, bindings: [{ map: { "Warehouse of Minh Phat": "K1" } }] },
    };
    expect(publicWords(recipe as never)).toEqual(expect.arrayContaining(["chosen warehouse", "Warehouse of Minh Phat", "K1", "com.private.gauge@1"]));
    expect(publicWords(recipe as never)).not.toContain("canvas.table@1");
  });

  it("shows both forms of init when a value is missing", async () => {
    const answered = await quietly(["widget", "init", "somewhere", "--from-tool"]);
    expect(answered.code).toBe(2);
    expect(answered.err).toContain("--from-tool <file>");
  });
});
