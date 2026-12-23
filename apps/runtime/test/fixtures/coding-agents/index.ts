import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** The stand-in agents, installed in a folder of their own, each with its own settings folder as a person's would be. */
export function installFakeAgents(dir: string, which: readonly ("claude" | "codex")[] = ["claude", "codex"]) {
  const bin = join(dir, "bin");
  const homes = { claude: join(dir, "claude-home"), codex: join(dir, "codex-home") };
  type Agent = keyof typeof homes;
  for (const folder of [bin, homes.claude, homes.codex]) mkdirSync(folder, { recursive: true });
  for (const name of which) {
    const program = join(bin, name);
    writeFileSync(program, `#!/bin/sh\nexec '${process.execPath}' '${join(here, `fake-${name}.mjs`)}' "$@"\n`);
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
      const file = join(homes[agent], `${name}.jsonl`);
      return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>) : [];
    },
    /** Whether the agent got as far as `[[wait name]]`, and letting it go on. */
    reached: (agent: Agent, name: string) => existsSync(join(homes[agent], `at-${name}`)),
    release(agent: Agent, name: string) { writeFileSync(join(homes[agent], `go-${name}`), ""); },
    set(agent: Agent, flag: "signed-out" | "old") { writeFileSync(join(homes[agent], flag), ""); },
  };
}
