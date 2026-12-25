import { randomUUID } from "node:crypto";

import { runtimeIdSchema } from "@clarkcant/contracts";

import { claudeActivity } from "./claude-activity.ts";
import {
  atLeast, count, record, text, versionIn,
  type AgentChannel, type AgentLaunch, type AgentObserver, type AgentOutcome, type AgentSession, type AgentSettings, type AgentUsage,
  type CodingAgentAdapter, type SteerResult,
} from "./protocol.ts";

/**
 * Claude Code, in print mode with newline-delimited JSON both ways.
 *
 * The flags and messages used here were checked on 2026-12-23 against the official documentation:
 *   - https://code.claude.com/docs/en/cli-reference (the flags, and `claude auth status`: exit 0 signed in, 1 not)
 *   - https://code.claude.com/docs/en/headless (print mode; SIGTERM ends it with exit 143 and no result)
 *   - https://code.claude.com/docs/en/agent-sdk/typescript (the message shapes, `isReplay`, `queued_turn_count`)
 *
 * Restricted: `--restricted` takes away the tools that run commands or code, keeps the file tools to the working
 * directory, ignores the person's and the project's own settings and refuses bypassPermissions; `acceptEdits` lets it
 * write there. The tools are named one by one because the default set also holds ones that move the session, or a
 * subagent, to another worktree of the repository and ones that write to the person's other sessions.
 * `--permission-prompts none` denies whatever would otherwise ask, and takes away the tool that asks the person. The documentation describes two ways to put those
 * questions to a host, an MCP server and a `PermissionRequest` hook; neither is used here, so they are refused rather than
 * bridged, and the `host-approval-bridge` trait stays unknown.
 */

/** The first version with every flag used here: `--restricted` came in 2.1.248 and `--permission-prompts` in 2.1.259. */
export const CLAUDE_CODE_MINIMUM = "2.1.259";

/** What an agent held to its own copy may use. Nothing here runs a command or leaves the folder. */
const RESTRICTED_TOOLS = "Edit,Glob,Grep,NotebookEdit,Read,Write";

/**
 * `~/.claude`, by https://code.claude.com/docs/en/claude-directory (read on 2026-12-23): the files a person writes there,
 * and the data Claude Code writes as it works. `~/.claude.json` also holds the person's own MCP servers, which are programs.
 */
const SETTINGS: AgentSettings = {
  variable: "CLAUDE_CONFIG_DIR",
  folder: ".claude",
  beside: [".claude.json"],
  writes: /^(?:projects|sessions|file-history|agent-memory|todos|tasks|plans|debug|cache|paste-cache|image-cache|uploads|backups|logs|child-logs|statsig|telemetry|usage-data|feedback|feedback-bundles|history\.jsonl|stats-cache\.json|policy-limits\.json.*|\.credentials\.json|\.last-cleanup|.*-cache\.json|.*\.lock|.*\.tmp.*)$/u,
  decides: [
    { name: "settings.json", neutral: "{}\n" }, { name: "settings.local.json", neutral: "{}\n" },
    { name: "remote-settings.json", neutral: "{}\n" }, { name: "remote-settings-consent.json", neutral: "{}\n" },
    { name: "keybindings.json", neutral: "{}\n" }, { name: "CLAUDE.md", neutral: "" },
    ...["rules", "hooks", "commands", "agents", "skills", "plugins", "output-styles", "workflows", "themes", "local"].map((name) => ({ name })),
  ],
  outOfSight: ["ide", "daemon", "jobs", "session-env", "shell-snapshots"],
};

/**
 * Why it did not start, by the values of `startup_failure_reason` that are about the session it was to go back to. Any
 * other one stops a new session as well, so starting again from the files is no way out of it.
 */
const SESSION_LOST = new Set(["session_held_by_background", "worktree_resume_refused", "worktree_unverified"]);

/** How long a finished turn waits for guidance the agent has not taken up, before its input is closed. */
const UNREAD_GRACE_MS = 30_000;
/** How long a steer waits for the agent to confirm it before saying only that it was handed over. */
const CONFIRM_MS = 5_000;

export const claudeCode: CodingAgentAdapter = {
  runtimeId: runtimeIdSchema.parse("rt_claude_code"),
  displayName: "Claude Code",
  spokenNames: ["claude code", "claude"],
  heardAs: {
    sound: "(?:c[ờơ] ?l(?:ốt|ót|ốc|ộc|âu|ao)|cl(?:ốt|ót|âu|ao))(?: đờ)?(?: (?:code|cốt|cót|cột))?|" +
      "(?:cloude?|claude?|clode?|clawed|klaude?|cloth|clo) (?:code|cốt|cót|cột)|claud|klaude?",
    word: "cloud|clod|clawed",
  },
  command: "claude",
  integration: "structured-cli",
  traits: {
    spawn: "supported", observe: "supported", resume: "supported", steer: "supported", stop: "supported",
    "event-stream": "supported", usage: "supported",
  },
  settings: SETTINGS,
  // A refusal to start is then a structured result on stdout, not only words on stderr. By
  // https://code.claude.com/docs/en/env-vars that needs `explainsStartFrom`; an earlier version ignores the variable.
  // Work it would leave running past the end of its turn runs inside the turn, because the end of the turn ends the run.
  environment: { CLAUDE_CODE_STARTUP_FAILURE_RESULTS: "1", CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" },

  explainsStartFrom: "2.1.274",

  async probe(tools) {
    const version = versionIn((await tools.run(["--version"])).stdout);
    if (version === undefined) return { state: "unknown" };
    if (!atLeast(version, CLAUDE_CODE_MINIMUM)) return { state: "unsupported", version };
    // Only the exit code is read. The JSON also says where the sign-in is kept, which is nobody's business here.
    const { code } = await tools.run(["auth", "status"]);
    return { state: code === 0 ? "available" : code === 1 ? "not-signed-in" : "unknown", version };
  },

  argv(launch) {
    // Not asked about its commands: either the system keeps it in its copy, or the owner opened the machine to it.
    const free = launch.posture !== "restricted" && launch.mode === "write";
    return [
      "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--replay-user-messages",
      ...(launch.resume === undefined ? ["--session-id", launch.sessionId] : ["--resume", launch.resume]),
      ...(free
        // The servers the owner connected are part of full access only. Nobody answers in print mode: told so, it decides for
        // itself instead of asking the person something they never see.
        ? ["--permission-prompts", "none", "--permission-mode", "bypassPermissions", ...(launch.posture === "own-copy" ? ["--strict-mcp-config"] : [])]
        : [
            "--restricted", "--permission-prompts", "none", "--strict-mcp-config",
            ...(launch.mode === "review" ? ["--tools", "Read"] : ["--tools", RESTRICTED_TOOLS, "--permission-mode", "acceptEdits"]),
          ]),
    ];
  },

  open: (launch, channel, observer) => new ClaudeCodeSession(launch, channel, observer),
};

class ClaudeCodeSession implements AgentSession {
  readonly #launch: AgentLaunch;
  readonly #channel: AgentChannel;
  readonly #observer: AgentObserver;
  readonly #activity: ReturnType<typeof claudeActivity>;
  /** Messages handed over and not yet seen back on the stream, which is how the agent confirms it has them. */
  readonly #unread = new Map<string, ((read: boolean) => void) | undefined>();
  #settled: AgentOutcome | undefined;
  #signedOut = false;
  #opened = false;
  #closed = false;
  #grace: NodeJS.Timeout | undefined;

  constructor(launch: AgentLaunch, channel: AgentChannel, observer: AgentObserver) {
    this.#launch = launch;
    this.#channel = channel;
    this.#observer = observer;
    this.#activity = claudeActivity(observer);
  }

  begin(): void {
    this.#say(this.#launch.prompt);
  }

  receive(message: Record<string, unknown>): void {
    switch (message.type) {
      case "system":
        if (message.subtype === "init" && typeof message.session_id === "string") {
          this.#opened = true;
          this.#observer.session(message.session_id, text(message.claude_code_version, 80));
        } else if (message.subtype === "permission_denied") {
          this.#observer.refused();
          this.#activity.denied(message.tool_use_id);
        }
        return;
      case "user":
        if (message.isReplay !== true) {
          this.#activity.results(message);
        } else if (typeof message.uuid === "string" && this.#unread.has(message.uuid)) {
          this.#read(message.uuid);
          this.#anotherTurn();
        }
        return;
      case "assistant": {
        if (message.error === "authentication_failed") this.#signedOut = true;
        // A subagent's messages carry the call that started it; only the session's own words are the agent's answer. Its
        // tool calls are work all the same.
        const main = message.parent_tool_use_id === null || message.parent_tool_use_id === undefined;
        const { content } = record(message.message);
        // The text of a failed request is the program's, not the agent's.
        const said = main && message.error === undefined ? textBlocks(content) : undefined;
        if (said !== undefined) this.#observer.said(said);
        this.#activity.assistant(content, main);
        return;
      }
      case "result":
        this.#result(message);
        return;
      default:
        // An event this version does not know. It changes nothing the host believes about the run.
        return;
    }
  }

  async steer(words: string): Promise<SteerResult> {
    if (this.#closed || this.#settled?.kind === "failed") return "refused";
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        resolve("sent");
      }, CONFIRM_MS);
      timer.unref();
      this.#say(words, (read) => {
        clearTimeout(timer);
        resolve(read ? "accepted" : "refused");
      });
    });
  }

  ended(): void {
    this.#closed = true;
    clearTimeout(this.#grace);
    for (const heard of this.#unread.values()) heard?.(false);
    this.#unread.clear();
  }

  outcome(): AgentOutcome | undefined {
    return this.#settled;
  }

  #say(words: string, heard?: (read: boolean) => void): void {
    const uuid = randomUUID();
    this.#unread.set(uuid, heard);
    this.#channel.send({
      type: "user",
      message: { role: "user", content: [{ type: "text", text: words }] },
      parent_tool_use_id: null,
      uuid,
      // Counted by the agent while it waits in its queue, so a result can say another turn is still to come.
      origin: { kind: "human" },
      // Taken as written: a leading "/" is not a command, and "@path" does not pull a file in.
      client_composed: true,
    });
  }

  #read(uuid: string): void {
    const heard = this.#unread.get(uuid);
    this.#unread.delete(uuid);
    heard?.(true);
  }

  /** Guidance taken up after a turn's result starts another turn, and the earlier result says nothing about how it ends. */
  #anotherTurn(): void {
    if (this.#closed) return;
    clearTimeout(this.#grace);
    this.#settled = undefined;
  }

  #result(message: Record<string, unknown>): void {
    for (const uuid of Array.isArray(message.user_message_uuids) ? message.user_message_uuids : []) {
      if (typeof uuid === "string") this.#read(uuid);
    }
    const usage = this.#usage(message);
    // A turn that ended in an error can still have the subtype "success"; `is_error` is what says so.
    if (message.is_error !== false || message.subtype !== "success") {
      const errors = Array.isArray(message.errors) ? message.errors.filter((entry) => typeof entry === "string").join("\n") : "";
      const detail = text(errors, 600) ?? text(message.result, 600);
      this.#settled = {
        kind: "failed",
        reason: this.#whyItFailed(message.startup_failure_reason),
        ...(detail === undefined ? {} : { detail }),
        ...(usage === undefined ? {} : { usage }),
      };
      this.#finish();
      return;
    }
    this.#settled = { kind: "finished", text: text(message.result) ?? "", ...(usage === undefined ? {} : { usage }) };
    // Guidance that arrived too late for this turn starts another one, and only that turn's result ends the run.
    if ((count(message.queued_turn_count) ?? 0) > 0) {
      this.#anotherTurn();
      return;
    }
    if (this.#unread.size === 0) {
      this.#finish();
      return;
    }
    clearTimeout(this.#grace);
    this.#grace = setTimeout(() => {
      this.#finish();
    }, UNREAD_GRACE_MS);
    this.#grace.unref();
  }

  #whyItFailed(refusal: unknown): Extract<AgentOutcome, { kind: "failed" }>["reason"] {
    if (this.#signedOut) return "signed-out";
    if (refusal === "bypass_root") return "as-root";
    // Asked to go back to a session and failed before opening any: there is none to carry on in.
    const lost = refusal === undefined || (typeof refusal === "string" && SESSION_LOST.has(refusal));
    return this.#launch.resume !== undefined && !this.#opened && lost ? "no-session" : "error";
  }

  #finish(): void {
    if (this.#closed) return;
    this.#closed = true;
    clearTimeout(this.#grace);
    this.#channel.finish();
  }

  #usage(message: Record<string, unknown>): AgentUsage | undefined {
    // A resumed session reports the whole conversation's totals, which are not this run's.
    if (this.#launch.resume !== undefined) return undefined;
    let input = 0;
    let output = 0;
    for (const model of Object.values(record(message.modelUsage))) {
      const entry = record(model);
      input += (count(entry.inputTokens) ?? 0) + (count(entry.cacheReadInputTokens) ?? 0) + (count(entry.cacheCreationInputTokens) ?? 0);
      output += count(entry.outputTokens) ?? 0;
    }
    const cost = message.total_cost_usd;
    const usage: AgentUsage = {
      ...(input + output > 0 ? { tokens: input + output, inputTokens: input, outputTokens: output } : {}),
      ...(typeof cost === "number" && Number.isFinite(cost) && cost > 0 ? { estimatedCostUsd: cost } : {}),
    };
    return Object.keys(usage).length > 0 ? usage : undefined;
  }
}

function textBlocks(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const words = content.flatMap((block) => {
    const { type, text: value } = record(block);
    return type === "text" && typeof value === "string" ? [value] : [];
  });
  return text(words.join("\n\n"));
}
