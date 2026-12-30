import { execFileSync } from "node:child_process";
import { chmodSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** The command file `npm install -g` writes on Windows for a program that is a script. */
export const npmCommandFile = (script: string): string => [
  "@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0", "",
  'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ") ELSE (", '  SET "_prog=node"',
  "  SET PATHEXT=%PATHEXT:;.JS;=;%", ")", "",
  `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${script}" %*`, "",
].join("\r\n");

/** A stand-in runs its commands in the `sh` that comes with Git, which on Windows is not on any path of its own. */
function windowsShell(): { sh: string; path: string } {
  const root = resolve(execFileSync("git", ["--exec-path"], { encoding: "utf8", windowsHide: true }).trim(), "..", "..", "..");
  const tools = join(root, "usr", "bin");
  return { sh: join(tools, "sh.exe"), path: [tools, join(root, "mingw64", "bin"), join(root, "cmd")].join(delimiter) };
}

/** The stand-in agents, installed in a folder of their own, each with its own settings folder as a person's would be. */
export function installFakeAgents(dir: string, which: readonly ("claude" | "codex" | "agy")[] = ["claude", "codex"]) {
  const bin = join(dir, "bin");
  // `agy` has no variable that moves `~/.gemini`, and writes its own work in one folder of it.
  const homes = { claude: join(dir, "claude-home"), codex: join(dir, "codex-home"), agy: join(dir, ".gemini", "antigravity-cli") };
  type Agent = keyof typeof homes;
  // Its notes are kept where a real one keeps what it writes for itself: the rest of the folder is held away from it.
  const kept = (agent: Agent, name: string): string => join(homes[agent], "cache", name);
  for (const folder of [bin, ...Object.values(homes).map((home) => join(home, "cache"))]) mkdirSync(folder, { recursive: true });
  // Installed whole, because an agent that is held sees its own program and none of this repository.
  copyFileSync(join(here, "script.mjs"), join(bin, "script.mjs"));
  const shell = process.platform === "win32" ? windowsShell() : undefined;
  if (shell !== undefined) {
    writeFileSync(join(bin, "shell.json"), JSON.stringify(shell));
    // Keep real agents installed alongside Node off this PATH. npm's shim prefers a sibling node.exe.
    const executable = join(bin, "node.exe");
    try {
      symlinkSync(process.execPath, executable, "file");
    } catch {
      // Some Windows installations require elevated rights to create symbolic links.
      copyFileSync(process.execPath, executable, constants.COPYFILE_EXCL);
    }
  }
  for (const name of which) {
    copyFileSync(join(here, `fake-${name}.mjs`), join(bin, `fake-${name}.mjs`));
    // Installed the way each system installs a program that is a script.
    const program = join(bin, process.platform === "win32" ? `${name}.cmd` : name);
    writeFileSync(program, process.platform === "win32"
      ? npmCommandFile(`fake-${name}.mjs`)
      : `#!/bin/sh\nexec '${process.execPath}' '${join(bin, `fake-${name}.mjs`)}' "$@"\n`);
    chmodSync(program, 0o755);
  }
  return {
    homes,
    /** A separate node that runs the real Git commands itself also needs the system tools. */
    systemPath: shell === undefined ? ["/usr/bin", "/bin"].join(delimiter)
      : [shell.path, ...(process.env.SystemRoot ? [join(process.env.SystemRoot, "System32")] : [])].join(delimiter),
    /** What the node was started with, holding something of the node's own that must not travel to an agent. */
    source: (): NodeJS.ProcessEnv => ({
      PATH: bin, HOME: dir, CLAUDE_CONFIG_DIR: homes.claude, CODEX_HOME: homes.codex, NODE_OWN_SETTING: "not-for-agents",
    }),
    /** What an agent wrote down about how it was started, told or answered. */
    notes(agent: Agent, name: string): Record<string, unknown>[] {
      const file = kept(agent, `${name}.jsonl`);
      return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>) : [];
    },
    /** Whether the agent got as far as `[[wait name]]`, and letting it go on. */
    reached: (agent: Agent, name: string) => existsSync(kept(agent, `at-${name}`)),
    release(agent: Agent, name: string) { writeFileSync(kept(agent, `go-${name}`), ""); },
    /** `open-sandbox`: the sandbox Codex has of its own does not start where it runs. `deaf`: it hears a stop and goes on. */
    set(agent: Agent, flag: "signed-out" | "open-sandbox" | "deaf" | "refuses-to-start" | "mute" | "old-protocol") { writeFileSync(kept(agent, flag), ""); },
    unset(agent: Agent, flag: "mute" | "old-protocol" | "signed-out") { rmSync(kept(agent, flag), { force: true }); },
    /** What it does with words that carry no script of their own, as a sentence a person speaks does not. */
    script(agent: Agent, steps: string) { writeFileSync(kept(agent, "script"), steps); },
    /** What it answers to `--version` from now on. */
    version(agent: "claude" | "agy", version: string) { writeFileSync(kept(agent, "version"), version); },
  };
}
