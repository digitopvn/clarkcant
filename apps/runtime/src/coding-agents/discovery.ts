import { accessSync, constants, mkdirSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

import {
  RUNTIME_FABRIC_VERSION, nodeIdSchema, runtimeFeatures,
  type AgentRuntimeAdapter, type CodingAgentState, type CodingAgentStatus, type Instant, type RuntimeDescriptor,
  type RuntimeStatus,
} from "@clarkcant/contracts";

import { probeTools } from "./agent-process.ts";
import { claudeCode } from "./claude-code.ts";
import { codex } from "./codex.ts";
import { holdAgent, type HoldAnswer } from "./hold.ts";
import { correctionIn } from "./named-branch.ts";
import type { AgentProbe, CodingAgentAdapter } from "./protocol.ts";

/** The agents this node knows how to run. Another one is an adapter added here; nothing that calls this changes. */
export const CODING_AGENTS: readonly CodingAgentAdapter[] = [claudeCode, codex];

/** How long an answer is reused. A person who signs in or installs one and asks again gets a new answer. */
const FRESH_MS = 30_000;
/** How long a check of whether an agent works held to a folder is reused, for the same version of it. */
const HOLDS_MS = 10 * 60_000;

/**
 * What the operating system can hold this agent to here, found by running its own status commands held.
 *
 * `restricted`: it keeps to its limits and is held as well. `ownCopy`: it can be let work freely, because the hold alone
 * keeps it in its copy. `linked` names the settings of its that are links, which is why it cannot.
 */
export interface AgentHolds {
  restricted: boolean;
  ownCopy: boolean;
  linked?: readonly string[];
}

const NO_HOLD: AgentHolds = { restricted: false, ownCopy: false };

/**
 * Where the command is on this node's PATH.
 *
 * Only absolute folders count, so a project a person works in cannot supply the program. On Windows a program is an
 * `.exe`: a `.cmd` shim runs only through a shell, which would read an argument as syntax, so it is reported as
 * something this node cannot start rather than started that way.
 */
export function findExecutable(
  command: string, path: string | undefined, platform: NodeJS.Platform = process.platform,
): { path: string } | "shim" | undefined {
  let shim = false;
  for (const folder of (path ?? "").split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    for (const name of platform === "win32" ? [`${command}.exe`, `${command}.cmd`] : [command]) {
      const file = join(folder, name);
      try {
        if (!statSync(file).isFile()) continue;
        accessSync(file, constants.X_OK);
      } catch {
        continue;
      }
      if (name.endsWith(".cmd")) shim = true;
      else return { path: file };
    }
  }
  return shim ? "shim" : undefined;
}

/**
 * One installed agent as the runtime fabric describes any runtime.
 *
 * Its traits are claimed only after a look found a version that has them. Before that, and when the look could not
 * tell, every one of them is `unknown`, and nothing offers them.
 */
export class InstalledAgent implements AgentRuntimeAdapter {
  readonly adapter: CodingAgentAdapter;
  readonly #nodeId: string;
  readonly #cwd: string;
  readonly #source: () => NodeJS.ProcessEnv;
  readonly #now: () => Instant;
  readonly #hidden: (folder: string) => readonly string[];
  #holds: AgentHolds = NO_HOLD;
  #holdsChecked: { of: string; at: number } | undefined;
  #state: CodingAgentState = "unknown";
  #version: string | undefined;
  #executable: string | undefined;
  #checked: { at: number; status: Promise<RuntimeStatus> } | undefined;

  constructor(input: {
    adapter: CodingAgentAdapter; nodeId: string; cwd: string; source: () => NodeJS.ProcessEnv; now: () => Instant;
    /** What stays out of sight of an agent held to a folder: this node's data and the person's other projects. */
    hidden?: (folder: string) => readonly string[];
  }) {
    this.adapter = input.adapter;
    this.#nodeId = input.nodeId;
    this.#cwd = input.cwd;
    this.#source = input.source;
    this.#now = input.now;
    this.#hidden = input.hidden ?? (() => [input.cwd]);
  }

  get state(): CodingAgentState {
    return this.#state;
  }

  /** The program the last look found, only while it is one work can be handed to. */
  get executable(): string | undefined {
    return this.#state === "available" ? this.#executable : undefined;
  }

  /** What the last look found the system can hold it to. */
  get holds(): AgentHolds {
    return this.#holds;
  }

  /** Prepare to run it held to one folder. `strict` is for a run in which nobody is asked about its commands. */
  hold(input: { folder: string; mode: "write" | "review"; tempDir: string; caches: string; strict: boolean }): HoldAnswer {
    if (this.#executable === undefined) return { ok: false, why: "not-held" };
    return holdAgent({ ...input, adapter: this.adapter, executable: this.#executable, source: this.#source(), hidden: this.#hidden(input.folder) });
  }

  descriptor(): RuntimeDescriptor {
    return {
      version: RUNTIME_FABRIC_VERSION,
      runtimeId: this.adapter.runtimeId,
      displayName: this.adapter.displayName,
      nodeId: nodeIdSchema.parse(this.#nodeId),
      integration: this.adapter.integration,
      ...(this.#version === undefined ? {} : { runtimeVersion: this.#version }),
      features: this.features(),
    };
  }

  features() {
    // Being signed out changes whether it can work now, not what it is able to do.
    const established = this.#state === "available" || this.#state === "not-signed-in";
    return runtimeFeatures(established ? this.adapter.traits : {});
  }

  status(): CodingAgentStatus {
    const { restricted, ownCopy, linked } = this.#holds;
    return {
      descriptor: this.descriptor(), state: this.#state,
      ...(this.#state === "available"
        ? { held: { restricted, ownCopy, ...(linked === undefined ? {} : { linkedSettings: linked.slice(0, 20) }) } } : {}),
    };
  }

  /** Look again, or reuse a look from moments ago. Two callers at once share one. */
  probe(fresh = false): Promise<RuntimeStatus> {
    const at = Date.now();
    if (!fresh && this.#checked !== undefined && at - this.#checked.at < FRESH_MS) return this.#checked.status;
    const status = this.#look(fresh);
    this.#checked = { at, status };
    return status;
  }

  async #look(fresh: boolean): Promise<RuntimeStatus> {
    const source = this.#source();
    const found = findExecutable(this.adapter.command, source.PATH ?? source.Path);
    let probe: AgentProbe | undefined;
    if (found !== undefined && found !== "shim") {
      probe = await this.adapter.probe(probeTools(this.adapter, found.path, this.#cwd, source))
        .catch((): AgentProbe => ({ state: "unknown" }));
    }
    this.#executable = found === undefined || found === "shim" ? undefined : found.path;
    this.#version = probe?.version;
    this.#state = found === undefined ? "not-installed" : found === "shim" ? "unsupported" : (probe?.state ?? "unknown");
    const of = `${String(this.#executable)} ${String(this.#version)}`;
    if (this.#state !== "available") {
      this.#holds = NO_HOLD;
      this.#holdsChecked = undefined;
    } else if (fresh || this.#holdsChecked?.of !== of || Date.now() - this.#holdsChecked.at > HOLDS_MS) {
      this.#holds = await this.#checkHolds(source).catch(() => NO_HOLD);
      this.#holdsChecked = { of, at: Date.now() };
    }
    return {
      state: this.#state === "available" ? "available" : this.#state === "unknown" ? "unknown" : "unavailable",
      checkedAt: this.#now(),
    };
  }

  /**
   * Run the agent's own status commands held to a throwaway folder: whether it starts there, still finds its sign-in, and
   * can start the sandbox it has of its own. No session, and nothing that is sent anywhere.
   */
  async #checkHolds(source: NodeJS.ProcessEnv): Promise<AgentHolds> {
    const scratch = await mkdtemp(join(tmpdir(), "clarkcant-agent-check-"));
    try {
      const at = { folder: join(scratch, "copy"), tempDir: join(scratch, "temp"), caches: join(scratch, "caches"), mode: "write" } as const;
      for (const folder of [at.folder, at.tempDir]) mkdirSync(folder);
      const answer = this.hold({ ...at, strict: false });
      if (!answer.ok || this.#executable === undefined) return NO_HOLD;
      let works = false;
      let nests = true;
      try {
        const tools = probeTools(this.adapter, this.#executable, at.folder, source, answer.hold);
        works = (await this.adapter.probe(tools)).state === "available";
        if (works && this.adapter.ownSandboxHolds !== undefined) nests = await this.adapter.ownSandboxHolds(tools).catch(() => false);
      } finally {
        answer.hold.release();
      }
      if (!works) return NO_HOLD;
      const strict = this.hold({ ...at, strict: true });
      if (strict.ok) strict.hold.release();
      return { restricted: nests, ownCopy: strict.ok, ...(strict.ok || strict.names === undefined ? {} : { linked: strict.names }) };
    } finally {
      await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/** The agent a person named, when what they said names exactly one of them. */
export function agentNamed<T extends { adapter: CodingAgentAdapter }>(agents: readonly T[], name: string): T | undefined {
  const said = name.normalize("NFKC").trim().toLowerCase().replace(/[\s_-]+/gu, " ");
  const matches = agents.filter(({ adapter }) => adapter.runtimeId === name || adapter.spokenNames.includes(said));
  return matches.length === 1 ? matches[0] : undefined;
}

/** Right before an agent's name, this says not to use it: “đừng giao Claude”, “instead of Claude”. “Why not Claude” does not. */
const RULED_OUT = new RegExp("(?:^|[\\s,;:.!?…])(?:" +
  "(?:(?<!why )(?:not|don['’]?t|do not)|never|đừng|chớ|(?<!(?:à|a|ủa) )không phải|instead of|rather than|thay vì|thay cho)(?! (?:quên|forget))(?: [^\\s,;:.!?…]+){0,2}" +
  "|(?<!(?:sao|à|a) )không (?:dùng|giao|nhờ|gọi|cho)) $", "u");
/** What was asked of the agent named before this goes to the one named after it: “…, à không, giao Codex”. */
const TAKEN_BACK = new RegExp("(?:^|[\\s,;:.!?…])" +
  "(?:(?:à|ủa) không|không[,.…]|no(?:[,.…]| wait| sorry)|i mean|scratch that|nhầm(?: rồi)?|ý (?:tôi|mình|em|anh) là)[\\s,.…]*(?:wait[\\s,.…]*)?" +
  "(?:(?:thôi|hãy|để|giao|nhờ|bảo|cho|gọi|dùng|have|ask|let|get|use|give it to|hand it to) ){0,2}$", "u");

/**
 * The agents a person's words name, as whole words: “Claude’s changes” names one, “claudette” does not. One they took
 * back (“Claude, à không, Codex”) or ruled out (“Codex, not Claude”) is not named.
 */
export function agentsNamedIn<T extends { adapter: CodingAgentAdapter }>(agents: readonly T[], words: string): T[] {
  const said = words.normalize("NFKC").toLowerCase().replace(/[\s_-]+/gu, " ");
  const mentions = agents.flatMap((agent) => {
    const names = [...agent.adapter.spokenNames].sort((one, other) => other.length - one.length).join("|");
    return [...said.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])(?:${names})(?![\\p{L}\\p{N}])`, "gu"))]
      .map((found) => ({ agent, from: found.index, to: found.index + found[0].length }));
  }).sort((one, other) => one.from - other.from);
  const kept = new Set(mentions);
  mentions.forEach((mention, index) => {
    const before = mentions[index - 1];
    if (RULED_OUT.test(said.slice(before?.to ?? 0, mention.from))) kept.delete(mention);
    if (before === undefined || before.agent === mention.agent) return;
    const between = said.slice(before.to, mention.from);
    const spoken = between.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
    const change = correctionIn(spoken, /[,;:.!?…]\s*$/u.test(between));
    if (change === "takes-back" || TAKEN_BACK.test(between)) {
      for (const earlier of mentions.slice(0, index)) if (earlier.agent === before.agent) kept.delete(earlier);
    }
    else if (change === "rules-out" || (spoken.length === 1 && spoken[0] === "not")) kept.delete(mention);
  });
  return agents.filter((agent) => [...kept].some((mention) => mention.agent === agent));
}
