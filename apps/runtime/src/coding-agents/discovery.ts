import { accessSync, constants, mkdirSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

import {
  RUNTIME_FABRIC_VERSION, RUNTIME_INVENTORY_KINDS, RUNTIME_INVENTORY_LIST_MAX, nodeIdSchema, runtimeFeatures,
  runtimeInventoryEntrySchema, supportsFeature,
  type AgentRuntimeAdapter, type CodingAgentState, type CodingAgentStatus, type Instant, type RuntimeDescriptor,
  type RuntimeInventory, type RuntimeStatus,
} from "@clarkcant/contracts";

import { probeTools } from "./agent-process.ts";
import { agy } from "./agy.ts";
import { claudeCode } from "./claude-code.ts";
import { codex } from "./codex.ts";
import { whatStands, type Said } from "./corrections.ts";
import { heard, isAskedFor, plainWords, WORD_EDGE } from "./heard-names.ts";
import { holdAgent, type HoldAnswer } from "./hold.ts";
import { type AgentProgram, npmShim } from "./npm-shim.ts";
import type { AgentProbe, CodingAgentAdapter } from "./protocol.ts";

/** The agents this node knows how to run. Another one is an adapter added here; nothing that calls this changes. */
export const CODING_AGENTS: readonly CodingAgentAdapter[] = [claudeCode, codex, agy];

/** How long an answer is reused. A person who signs in or installs one and asks again gets a new answer. */
const FRESH_MS = 30_000;
/** How long a check of whether an agent works held to a folder is reused, for the same version of it. */
const HOLDS_MS = 10 * 60_000;

/**
 * What the operating system can hold this agent to here, found by running its own status commands held.
 *
 * `restricted`: it keeps to its limits and is held as well; for one with no limits of its own, the hold is all of them.
 * `ownCopy`: it can be let work freely, because the hold alone keeps it in its copy. `linked` names the settings of
 * its that are links, which is why it cannot.
 */
export interface AgentHolds {
  restricted: boolean;
  ownCopy: boolean;
  linked?: readonly string[];
}

const NO_HOLD: AgentHolds = { restricted: false, ownCopy: false };
/** A held look that got no answer says nothing either way, so it holds nothing now and is made again next time. */
const NOT_LEARNED: { holds: AgentHolds; learned: boolean } = { holds: NO_HOLD, learned: false };

/**
 * Where the command is on this node's PATH.
 *
 * Only absolute folders count, so a project a person works in cannot supply the program. On Windows a program is an
 * `.exe`, or what a command file of npm's starts. A `.cmd` file is never run itself: that takes a shell, which would
 * read an argument as syntax. One whose target cannot be read is reported as something this node cannot start.
 */
export function findExecutable(
  command: string, path: string | undefined, platform: NodeJS.Platform = process.platform,
): AgentProgram | "shim" | undefined {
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
      if (!name.endsWith(".cmd")) return { path: file };
      const program = npmShim(file, folder, path ?? "");
      if (program !== undefined) return program;
      shim = true;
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
  #executable: AgentProgram | undefined;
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
  get executable(): AgentProgram | undefined {
    return this.#state === "available" ? this.#executable : undefined;
  }

  /** What the last look found the system can hold it to. */
  get holds(): AgentHolds {
    return this.#holds;
  }

  /** Prepare to run it held to one folder. `strict` is for a run in which nobody is asked about its commands. */
  hold(input: { folder: string; mode: "write" | "review"; tempDir: string; caches: string; strict: boolean }): HoldAnswer {
    if (this.#executable === undefined) return { ok: false, why: "not-held" };
    return holdAgent({ ...input, adapter: this.adapter, executable: this.#executable.path, source: this.#source(), hidden: this.#hidden(input.folder) });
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
        ? {
            held: {
              restricted, ownCopy, ...(linked === undefined ? {} : { linkedSettings: linked.slice(0, 20) }),
              ...(this.adapter.needsHold === true ? { needsHold: true } : {}),
            },
          }
        : {}),
    };
  }

  /**
   * The skills, extensions and MCP servers it says it has, for those it has the trait for. Looks first, and asks only a
   * version the look found. Empty lists for an agent with no such trait; rejects when it was asked and did not answer.
   */
  async inventory(): Promise<RuntimeInventory> {
    const found: RuntimeInventory = { skills: [], extensions: [], mcpServers: [] };
    await this.probe();
    const features = this.features();
    const wanted = RUNTIME_INVENTORY_KINDS.filter(({ trait }) => supportsFeature(features, trait));
    if (wanted.length === 0 || this.#executable === undefined || this.adapter.inventory === undefined) return found;
    const said = await this.adapter.inventory(probeTools(this.adapter, this.#executable, this.#cwd, this.#source()));
    for (const { list } of wanted) {
      for (const entry of (said[list] ?? []).slice(0, RUNTIME_INVENTORY_LIST_MAX)) {
        const raw = entry !== null && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
        const parsed = runtimeInventoryEntrySchema.safeParse({
          name: typeof raw.name === "string" ? raw.name.trim().slice(0, 120) : raw.name,
          ...(typeof raw.description === "string" && raw.description.trim() !== "" ? { description: raw.description.trim().slice(0, 500) } : {}),
        });
        if (parsed.success) found[list].push(parsed.data);
      }
    }
    return found;
  }

  /** Look again, or reuse a look from moments ago. Two callers at once share one. */
  probe(fresh = false): Promise<RuntimeStatus> {
    const at = Date.now();
    if (!fresh && this.#checked !== undefined && at - this.#checked.at < FRESH_MS) return this.#checked.status;
    const status = this.#look(fresh);
    const checked = { at, status };
    this.#checked = checked;
    // No answer is not an answer to reuse: asking again has to look again. Callers already waiting share this one.
    const forget = (): void => {
      if (this.#state === "unknown" && this.#checked === checked) this.#checked = undefined;
    };
    void status.then(forget, forget);
    return status;
  }

  async #look(fresh: boolean): Promise<RuntimeStatus> {
    const source = this.#source();
    const found = findExecutable(this.adapter.command, source.PATH ?? source.Path);
    let probe: AgentProbe | undefined;
    if (found !== undefined && found !== "shim") {
      probe = await this.adapter.probe(probeTools(this.adapter, found, this.#cwd, source))
        .catch((): AgentProbe => ({ state: "unknown" }));
    }
    this.#executable = found === undefined || found === "shim" ? undefined : found;
    this.#version = probe?.version;
    this.#state = found === undefined ? "not-installed" : found === "shim" ? "unsupported" : (probe?.state ?? "unknown");
    const of = `${JSON.stringify(this.#executable)} ${String(this.#version)}`;
    if (this.#state !== "available") {
      this.#holds = NO_HOLD;
      this.#holdsChecked = undefined;
    } else if (fresh || this.#holdsChecked?.of !== of || Date.now() - this.#holdsChecked.at > HOLDS_MS) {
      const { holds, learned } = await this.#checkHolds(source).catch(() => NOT_LEARNED);
      this.#holds = holds;
      this.#holdsChecked = learned ? { of, at: Date.now() } : undefined;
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
  async #checkHolds(source: NodeJS.ProcessEnv): Promise<{ holds: AgentHolds; learned: boolean }> {
    const scratch = await mkdtemp(join(tmpdir(), "clarkcant-agent-check-"));
    try {
      const at = { folder: join(scratch, "copy"), tempDir: join(scratch, "temp"), caches: join(scratch, "caches"), mode: "write" } as const;
      for (const folder of [at.folder, at.tempDir]) mkdirSync(folder);
      const answer = this.hold({ ...at, strict: false });
      if (!answer.ok || this.#executable === undefined) return { holds: NO_HOLD, learned: true };
      let state: AgentProbe["state"];
      let nests = true;
      let learned = true;
      try {
        const tools = probeTools(this.adapter, this.#executable, at.folder, source, answer.hold);
        state = (await this.adapter.probe(tools)).state;
        if (state === "available" && this.adapter.ownSandboxHolds !== undefined) {
          nests = await this.adapter.ownSandboxHolds(tools).catch(() => {
            learned = false;
            return false;
          });
        }
      } finally {
        answer.hold.release();
      }
      if (state !== "available") return { holds: NO_HOLD, learned: state !== "unknown" };
      const strict = this.hold({ ...at, strict: true });
      if (strict.ok) strict.hold.release();
      const restricted = this.adapter.needsHold === true ? strict.ok : nests;
      return { holds: { restricted, ownCopy: strict.ok, ...(strict.ok || strict.names === undefined ? {} : { linked: strict.names }) }, learned };
    } finally {
      await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/** The agent a person named, when what they said names exactly one of them. */
export function agentNamed<T extends { adapter: CodingAgentAdapter }>(agents: readonly T[], name: string): T | undefined {
  const said = plainWords(name).trim();
  const matches = agents.filter(({ adapter }) => adapter.runtimeId === name || adapter.spokenNames.includes(said) || heard(adapter, "^(?:", ")$").test(said));
  return matches.length === 1 ? matches[0] : undefined;
}

/** Not after “sao” or “à”, as words of their own: “sao không cần Claude” asks for it, and “Codex mà không cần Claude” does not. */
const NOT_AFTER = (words: string): string => `(?<!(?:^|[^\\p{L}])(?:${words}) )`;
/** Right before an agent's name, this says not to use it: “đừng giao Claude”, “chưa cần Claude”, “neither Claude”. “Why not Claude” does not. */
const RULED_OUT_BEFORE = new RegExp("(?:^|[\\s,;:.!?…])(?:" +
  `(?:(?<!why )(?:not|don['’]?t|do not)|never|đừng|chớ|${NOT_AFTER("à|a|ủa")}không phải|instead of|rather than|thay vì|thay cho)(?! (?:quên|forget))(?: (?!without )[^\\s,;:.!?…]+){0,2}(?: to)?` +
  `|(?:${NOT_AFTER("sao(?: m[àa])?|à|a")}(?:(?:không|chưa|khỏi|chẳng) cần|(?:không|chưa|chẳng) muốn|(?:khong|chua|khoi|chang) can|(?:khong|chua|chang) muon)|no need (?:for|to)|neither|nor|` +
  // “Don't start without Claude” wants it there.
  "(?<!(?:^| )(?:not|never|cannot|(?:do|does|did|ca|could|wo|would|should)n['’]?t)(?: [^\\s,;:.!?…]+){0,12} )without)" +
  "(?: (?:dùng|giao|nhờ|gọi|hỏi|để|bảo|đến|tới|cho|cả|dung|nho|goi|hoi|de|bao|den|toi|ca|use|using|ask|asking|have|call|involve|get))*" +
  `|${NOT_AFTER("sao(?: m[àa])?|à|a")}(?:không|khỏi) (?:dùng|giao|nhờ|gọi|cho)` +
  // “Thôi khỏi Claude” does without it. “Ra khỏi Claude” does not.
  "|(?<=(?:^|[,;:.!?…]) ?(?:thôi,? |thoi,? )?)(?:khỏi|khoi)|" +
  // Typed without its marks, “dung” is as often “dùng”, and only the word after it tells. Said twice it is “đừng dùng”.
  "dung dung(?: [^\\s,;:.!?…]+){0,2}|" +
  `dung (?:giao|nho|goi|cho|de)(?: cho)?|${NOT_AFTER("sao(?: ma)?|a")}(?:khong (?:dung|giao|nho|goi|cho|phai(?: la)?)|khoi (?:dung|giao|nho|goi|cho))) $`, "u");
/** The same said right after the name, and of nothing it would do: “Claude chưa cần đâu”, but not “Claude không cần chạy test”. */
const RULED_OUT_AFTER = new RegExp("^(?: (?:thì|thi|cũng|cung|đều|deu))* (?:(?:(?:không|chưa|khỏi|chẳng) cần|(?:khong|chua|khoi|chang) can)(?: (?:làm|lam))?|(?:khỏi|khoi) (?:làm|lam)|(?<=(?:thì|thi|cũng|cung|đều|deu) )(?:khỏi|khoi)|(?:is|are)(?: not|n['’]?t) needed)" +
  "(?: (?:đâu|nữa|nhé|nha|đi|ạ|dau|nua|nhe|di|any ?more|now|for now))*\\s*(?:[,;:.!…]|$)", "u");

/**
 * The agents a person's words name, as whole words: “Claude’s changes” names one, “claudette” does not. One they took
 * back (“Claude, à không, Codex”) or ruled out (“Codex, not Claude”) is not named.
 */
export function agentsNamedIn<T extends { adapter: CodingAgentAdapter }>(agents: readonly T[], words: string): T[] {
  const { said, mentions } = agentMentions(agents, words);
  const { named, unclear } = whatStands(said, mentions, { before: RULED_OUT_BEFORE, after: RULED_OUT_AFTER });
  return agents.filter((agent) => named.has(agent) || unclear.has(agent));
}

/** Every place where these words say an agent's name, in the words as they are compared. */
export function agentMentions<T extends { adapter: CodingAgentAdapter }>(agents: readonly T[], words: string): { said: string; mentions: Said<T>[] } {
  const said = plainWords(words);
  const all = agents.flatMap((agent) => {
    const { spokenNames } = agent.adapter;
    const names = new RegExp(`${WORD_EDGE.before}(?:${[...spokenNames].sort((one, other) => other.length - one.length).join("|")})${WORD_EDGE.after}`, "gu");
    const at = (found: RegExpExecArray): Said<T> => ({ name: agent, from: found.index, to: found.index + found[0].length });
    return [
      ...[...said.matchAll(names)].map(at),
      ...[...said.matchAll(heard(agent.adapter, `${WORD_EDGE.before}(?:`, `)${WORD_EDGE.after}`))].map((found) => ({ ...at(found), word: found.groups?.["word"] !== undefined }))
        .filter(({ word, from, to }) => isAskedFor(said.slice(0, from), said.slice(to), word)),
    ];
  }).sort((one, other) => one.from - other.from || other.to - one.to);
  // “Claude cốt” is the name and also what a transcript makes of its longer form. It is said once.
  const mentions = all.filter((one, index) => !all.slice(0, index).some((other) => other.name === one.name && one.from < other.to));
  return { said, mentions: mentions.map(({ name, from, to }) => ({ name, from, to })) };
}
