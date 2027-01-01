import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runCli } from "../src/cli.ts";
import { packageSlug } from "../src/scaffold.ts";

/**
 * What `init` does to a folder somebody already works in: nothing it was not asked for. Asking for help writes
 * nothing, an existing file is never replaced, and the package id comes from the folder's real name.
 */

const created: string[] = [];

function temp(name = "clark-init-"): string {
  const root = mkdtempSync(join(tmpdir(), name));
  created.push(root);
  return root;
}

async function run(args: readonly string[]): Promise<{ code: number; out: string; err: string }> {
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

/** Runs a command with a given working directory, which is where a command without a directory works. */
async function runIn(cwd: string, args: readonly string[]): Promise<{ code: number; out: string; err: string }> {
  const spy = vi.spyOn(process, "cwd").mockReturnValue(cwd);
  try {
    return await run(args);
  } finally {
    spy.mockRestore();
  }
}

const OWN_FILES = { "package.json": '{ "name": "my-app" }\n', "README.md": "# My app\n", LICENSE: "Apache-2.0\n" };

function writeOwnFiles(root: string): void {
  for (const [name, text] of Object.entries(OWN_FILES)) writeFileSync(join(root, name), text);
}

function expectOwnFilesOnly(root: string): void {
  expect(readdirSync(root).sort()).toEqual(Object.keys(OWN_FILES).sort());
  for (const [name, text] of Object.entries(OWN_FILES)) expect(readFileSync(join(root, name), "utf8")).toBe(text);
}

afterEach(() => {
  for (const root of created.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("asking for help", () => {
  it.each([
    ["widget", "init", "--help"],
    ["widget", "init", "-h"],
    ["widget", "init", "--template", "form", "--help"],
    ["widget", "--help"],
    ["widget", "publish", "--help"],
    ["widget", "dev", "-h"],
    ["theme", "init", "--help"],
    ["theme", "--help"],
  ])("prints usage and writes nothing: %s %s %s %s %s", async (...args) => {
    const root = temp();

    const result = await runIn(root, args.filter((arg): arg is string => typeof arg === "string"));

    expect(result.code).toBe(0);
    expect(result.out).toContain("clark");
    expect(readdirSync(root)).toEqual([]);
  });
});

describe("an argument init does not know", () => {
  it.each([
    [["--tempalte", "form"], "unknown option --tempalte"],
    [["--template"], "--template needs a value"],
    [["--force"], "unknown option --force"],
    [["one", "two"], "expected one directory"],
  ])("is refused before anything is written: %j", async (extra, message) => {
    const root = temp();

    const result = await runIn(root, ["widget", "init", ...extra]);

    expect(result.code).toBe(2);
    expect(result.err).toContain(message);
    expect(readdirSync(root)).toEqual([]);
  });
});

describe("a folder that already has files", () => {
  it.each(["blank", "form", "dashboard", "pure-ui"])("keeps them and writes nothing with --template %s", async (template) => {
    const root = temp();
    writeOwnFiles(root);

    const result = await runIn(root, ["widget", "init", "--template", template]);

    expect(result.code).toBe(1);
    expect(result.err).toContain("nothing was written");
    expect(result.err).toContain("package.json");
    expect(result.err).toContain("never replaces a file");
    expectOwnFilesOnly(root);
  });

  it("keeps the author's edits when init is run a second time", async () => {
    const root = join(temp(), "widget");
    expect((await run(["widget", "init", root])).code).toBe(0);
    const entry = join(root, "widgets", "main", "main.js");
    writeFileSync(entry, "// my own work\n");

    const second = await run(["widget", "init", root]);

    expect(second.code).toBe(1);
    expect(readFileSync(entry, "utf8")).toBe("// my own work\n");
  });

  it("adds the package beside unrelated files, without listing them as part of what ships", async () => {
    const root = temp();
    writeFileSync(join(root, ".env"), "SECRET=1\n");
    mkdirSync(join(root, "notes"));
    writeFileSync(join(root, "notes", "todo.txt"), "x\n");

    const result = await run(["widget", "init", root, "--template", "pure-ui"]);

    expect(result.code, result.err).toBe(0);
    const files = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { files: string[] }).files;
    expect(files).not.toContain(".env");
    expect(files).not.toContain("notes/");
    expect(readFileSync(join(root, ".env"), "utf8")).toBe("SECRET=1\n");
  });

  it("refuses a file where the folder should be", async () => {
    const root = join(temp(), "afile");
    writeFileSync(root, "not a folder\n");

    const result = await run(["widget", "init", root]);

    expect(result.code).toBe(1);
    expect(result.err).toContain("is a file");
    expect(readFileSync(root, "utf8")).toBe("not a folder\n");
  });

  it("refuses a file where one of the package's folders should be", async () => {
    const root = temp();
    writeFileSync(join(root, "widgets"), "mine\n");

    const result = await run(["widget", "init", root]);

    expect(result.code).toBe(1);
    expect(result.err).toContain("widgets");
    expect(readdirSync(root)).toEqual(["widgets"]);
    expect(existsSync(join(root, "clarkcant.json"))).toBe(false);
  });
});

describe("the package id", () => {
  it.each([
    ["my-widget", "my-widget"],
    ["Ghi Chú", "ghi-chu"],
    ["Ứng dụng ghi chú", "ung-dung-ghi-chu"],
    ["Đồ thị", "do-thi"],
    ["2048", "widget-2048"],
    ["com.acme.notes", "com-acme-notes"],
    ["trailing---", "trailing"],
    ["日本", "widget"],
  ])("comes from the folder name %j", (folder, expected) => {
    expect(packageSlug(join("/somewhere", folder), "widget")).toBe(expected);
  });

  it("reads the folder's name through a trailing slash or a relative path", async () => {
    const parent = temp();

    expect((await runIn(parent, ["widget", "init", `${join(parent, "my-widget")}/`])).code).toBe(0);

    const manifest = JSON.parse(readFileSync(join(parent, "my-widget", "clarkcant.json"), "utf8")) as { id: string };
    expect(manifest.id).toBe("com.example.my-widget");
  });

  it("is the current folder's name when init is run with no directory", async () => {
    const root = join(temp(), "Lịch làm việc");
    mkdirSync(root);

    expect((await runIn(root, ["widget", "init"])).code).toBe(0);

    const manifest = JSON.parse(readFileSync(join(root, "clarkcant.json"), "utf8")) as { id: string };
    expect(manifest.id).toBe("com.example.lich-lam-viec");
  });
});

describe("the package's name", () => {
  const manifestName = (root: string): string =>
    (JSON.parse(readFileSync(join(root, "clarkcant.json"), "utf8")) as { displayName: string }).displayName;

  it.each(["blank", "form", "dashboard", "pure-ui"])("is the folder's, with --template %s", async (template) => {
    const root = join(temp(), "weather-board");

    expect((await run(["widget", "init", root, "--template", template])).code).toBe(0);

    expect(manifestName(root)).toBe("Weather board");
    expect(readFileSync(join(root, "README.md"), "utf8")).toContain("# Weather board\n");
  });

  it("keeps the folder name's own letters, and writes it safely into the page", async () => {
    const root = join(temp(), "lịch_làm & việc");

    expect((await run(["widget", "init", root])).code).toBe(0);

    expect(manifestName(root)).toBe("Lịch làm & việc");
    expect(readFileSync(join(root, "widgets", "main", "index.html"), "utf8")).toContain("<title>Lịch làm &amp; việc</title>");
  });
});
