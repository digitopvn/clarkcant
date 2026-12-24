import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { findExecutable } from "../src/coding-agents/discovery.ts";
import { npmCommandFile } from "./fixtures/coding-agents/index.ts";

/** An agent installed on Windows with a package manager is started without a shell reading any of its arguments. */
describe("an agent's command file on Windows", () => {
  let dir: string;
  beforeEach(() => { dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-shim-"))); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  const put = (path: string, text = ""): string => {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    chmodSync(file, 0o755);
    return file;
  };
  const find = (...folders: string[]) => findExecutable("codex", folders.map((folder) => join(dir, folder)).join(delimiter), "win32");

  it("starts the script it names with Node, from npm's folder or from the path", () => {
    const script = put("npm/node_modules/@openai/codex/bin/codex.js");
    put("npm/codex.cmd", npmCommandFile("node_modules\\@openai\\codex\\bin\\codex.js"));
    expect(find("npm")).toBe("shim");
    const onPath = put("nodejs/node.exe");
    expect(find("npm", "nodejs")).toEqual({ path: onPath, args: [script] });
    const beside = put("npm/node.exe");
    expect(find("npm", "nodejs")).toEqual({ path: beside, args: [script] });
  });

  it("starts the program it names, as pnpm and npm write it", () => {
    const program = put("npm/node_modules/agent/bin/codex.exe");
    put("npm/codex.cmd", '@ECHO off\r\n"%dp0%\\node_modules\\agent\\bin\\codex.exe"   %*\r\n');
    expect(find("npm")).toEqual({ path: program });
    put("pnpm/codex.cmd", '@SETLOCAL\r\n@"%~dp0\\..\\npm\\node_modules\\agent\\bin\\codex.exe"   %*\r\n');
    expect(find("pnpm")).toEqual({ path: program });
    const script = put("pnpm/cli.mjs");
    const node = put("pnpm/node.exe");
    put("pnpm/codex.cmd", '@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\cli.mjs" %*\r\n)\r\n');
    expect(find("pnpm")).toEqual({ path: node, args: [script] });
  });

  it("guesses nothing from any other command file, or from one whose target is gone", () => {
    put("own/codex.cmd", "@echo off\r\ncall somewhere\\codex %*\r\n");
    expect(find("own")).toBe("shim");
    put("gone/codex.cmd", npmCommandFile("node_modules\\gone.js"));
    put("gone/node.exe");
    expect(find("gone")).toBe("shim");
  });
});
