import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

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
  for (const name of which) {
    const program = join(bin, name);
    copyFileSync(join(here, `fake-${name}.mjs`), join(bin, `fake-${name}.mjs`));
    writeFileSync(program, `#!/bin/sh\nexec '${process.execPath}' '${join(bin, `fake-${name}.mjs`)}' "$@"\n`);
    chmodSync(program, 0o755);
  }
  return {
    homes,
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
    set(agent: Agent, flag: "signed-out" | "open-sandbox" | "deaf" | "refuses-to-start") { writeFileSync(kept(agent, flag), ""); },
    /** What it does with words that carry no script of their own, as a sentence a person speaks does not. */
    script(agent: Agent, steps: string) { writeFileSync(kept(agent, "script"), steps); },
    /** What it answers to `--version` from now on. */
    version(agent: "claude" | "agy", version: string) { writeFileSync(kept(agent, "version"), version); },
  };
}
