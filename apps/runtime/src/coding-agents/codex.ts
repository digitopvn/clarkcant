import { runtimeIdSchema } from "@clarkcant/contracts";

import { codexActivity } from "./codex-activity.ts";
import {
  NOBODY_ANSWERS, UNREADABLE_REQUEST, count, record, text, versionIn, whole,
  type AgentChannel, type AgentLaunch, type AgentObserver, type AgentOutcome, type AgentSession, type AgentSettings, type AgentUsage,
  type CodingAgentAdapter, type SteerResult,
} from "./protocol.ts";

/**
 * Codex, through `codex app-server`: JSON-RPC over stdio, one object per line, without the `jsonrpc` field.
 *
 * Checked on 2026-12-23 against the official documentation:
 *   - https://learn.chatgpt.com/docs/app-server (the handshake, threads, turns, `turn/steer`, `turn/interrupt`, approvals,
 *     errors)
 *   - https://learn.chatgpt.com/docs/developer-commands?surface=cli (`codex --version`)
 *   - the JSON schemas published with release 0.180.0 (`codex-rs/app-server-protocol/schema/json`), read on 2026-12-24:
 *     every message sent here, and the fields of `thread/tokenUsage/updated` and `item/tool/requestUserInput`
 *
 * `codex exec --json` streams events but takes no guidance and hands no question to a host, which is why the app server
 * is used. Restricted: commands run in the workspace-write sandbox, which writes in the working copy and in the run's own
 * temporary folder and has no network, with `on-request` approvals, so whatever would go past that is put to the person.
 * They are named as the reviewer because Codex otherwise lets a model answer in their place. The sandbox does not limit
 * what is read, and it does not hold the MCP servers and apps the person set up in Codex. What a thread used is
 * recorded when its server counts it; from which version on it does is not documented, so that trait stays unknown.
 */

/**
 * `~/.codex`, by https://learn.chatgpt.com/docs/config-file/config-advanced and the Codex sources (read on 2026-12-23).
 * Its environment file there is read into every Codex as it starts. The two app-server folders hold the socket of a Codex
 * that runs in the background, `tmp` the helper programs of each one that is open, and `worktrees` the Codex app's copies
 * of other projects.
 */
const SETTINGS: AgentSettings = {
  variable: "CODEX_HOME",
  folder: ".codex",
  beside: [],
  writes: /^(?:auth\.json|sessions|archived_sessions|session_index\.jsonl|history\.jsonl|memories|attachments|log|logs|cache|version\.json|installation_id|\.personality_migration|.*_cache\.json|.*\.sqlite(?:-.*)?|.*\.lock|.*\.tmp.*)$/u,
  decides: [
    { name: "config.toml", neutral: "" }, { name: "hooks.json", neutral: "{}\n" }, { name: ".env", neutral: "" },
    { name: "AGENTS.md", neutral: "" }, { name: "AGENTS.override.md", neutral: "" },
    ...["rules", "hooks", "prompts", "skills", "plugins", "agents", "packages"].map((name) => ({ name })),
  ],
  outOfSight: ["app-server-control", "app-server-daemon", "shell_snapshots", "tmp", ".tmp", "worktrees"],
};

/** What Codex's own sandbox is asked to stop, in a folder the process could write to without it. */
const SANDBOX_CHECK = "if echo x > clark-check; then echo open; else echo held; fi";

/** A request past this without an answer means the server is not going to give one. */
const ANSWER_MS = 60_000;

const CLIENT = { name: "clarkcant", title: "ClarkCant", version: "1" } as const;

/** A JSON-RPC refusal, by code. The server's own sentence is kept apart, as something it said. */
class Refused extends Error {
  readonly detail: string | undefined;
  readonly code: number | undefined;
  constructor(detail: string | undefined, code?: number) {
    super("the agent refused the request");
    this.detail = detail;
    this.code = code;
  }
}

/** Requests sent, matched to their answers by id. */
class Requests {
  readonly #channel: AgentChannel;
  readonly #waiting = new Map<number, { resolve(value: Record<string, unknown>): void; reject(cause: Error): void; timer: NodeJS.Timeout }>();
  #next = 1;

  constructor(channel: AgentChannel) {
    this.#channel = channel;
  }

  ask(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        reject(new Refused(undefined));
      }, ANSWER_MS);
      timer.unref();
      this.#waiting.set(id, { resolve, reject, timer });
      this.#channel.send({ method, id, params });
    });
  }

  /** Whether the message was an answer to something asked here. */
  answered(message: Record<string, unknown>): boolean {
    if ("method" in message || typeof message.id !== "number") return false;
    const waiting = this.#waiting.get(message.id);
    if (waiting === undefined) return true;
    this.#waiting.delete(message.id);
    clearTimeout(waiting.timer);
    if ("error" in message) {
      const { code, message: said } = record(message.error);
      waiting.reject(new Refused(text(said, 600), typeof code === "number" ? code : undefined));
    }
    else waiting.resolve(record(message.result));
    return true;
  }

  end(): void {
    for (const { reject, timer } of this.#waiting.values()) {
      clearTimeout(timer);
      reject(new Refused(undefined));
    }
    this.#waiting.clear();
  }
}

async function greet(requests: Requests, channel: AgentChannel): Promise<{ signedIn: boolean }> {
  await requests.ask("initialize", { clientInfo: CLIENT });
  channel.send({ method: "initialized", params: {} });
  const { account, requiresOpenaiAuth } = await requests.ask("account/read", { refreshToken: false });
  // A provider that needs no OpenAI sign-in answers without an account, and that is not "signed out".
  return { signedIn: !((account === null || account === undefined) && requiresOpenaiAuth === true) };
}

export const codex: CodingAgentAdapter = {
  runtimeId: runtimeIdSchema.parse("rt_codex"),
  displayName: "Codex",
  spokenNames: ["codex"],
  heardAs: {
    sound: "(?:cô|cố|cốt|cót|côt|co|cô ?đờ) ?(?:đéc|đếc|đéch|đếch|đét|đết|đéx|đếx|đẹc|dex)(?: ?(?:xờ?|sờ?))?|kodex|codax|cordex|code ?dex",
    word: "codecs?|code (?:x|ex)",
  },
  command: "codex",
  integration: "native-protocol",
  traits: {
    spawn: "supported", observe: "supported", resume: "supported", steer: "supported", stop: "supported",
    "event-stream": "supported", "host-approval-bridge": "supported",
  },
  settings: SETTINGS,

  async probe(tools) {
    const version = versionIn((await tools.run(["--version"])).stdout);
    if (version === undefined) return { state: "unknown" };
    try {
      // The handshake itself is the proof that this version speaks the protocol. Reading the account sends nothing
      // to a model and says only whether there is one.
      const answer = await tools.exchange<{ signedIn: boolean } | "unreadable">(["app-server"], (channel, done) => {
        const requests = new Requests(channel);
        void greet(requests, channel).then(done, (cause: unknown) => {
          if (cause instanceof Refused && cause.code !== undefined && UNREADABLE_REQUEST.has(cause.code)) done("unreadable");
          else channel.finish();
        });
        return (message) => { requests.answered(message); };
      });
      if (answer === "unreadable") return { state: "unsupported", version };
      return { state: answer.signedIn ? "available" : "not-signed-in", version };
    } catch {
      // Too slow, or gone before it answered. Nothing about the version was learned.
      return { state: "unknown", version };
    }
  },

  async ownSandboxHolds(tools) {
    // `codex sandbox` runs one command the way a session would, with no session, sign-in or model behind it.
    const { code, stdout } = await tools.run(["sandbox", "-c", 'sandbox_mode="read-only"', "--", "/bin/sh", "-c", SANDBOX_CHECK]);
    return code === 0 && stdout.trim() === "held";
  },

  argv: () => ["app-server"],
  open: (launch, channel, observer) => new CodexSession(launch, channel, observer),
};

class CodexSession implements AgentSession {
  readonly #launch: AgentLaunch;
  readonly #channel: AgentChannel;
  readonly #observer: AgentObserver;
  readonly #requests: Requests;
  readonly #activity: ReturnType<typeof codexActivity>;
  /** The system keeps it in its copy, and the owner chose not to be asked about what it does there. */
  readonly #free: boolean;
  #threadId: string | undefined;
  #turnId: string | undefined;
  #lastMessage = "";
  /** The files each proposed change is about, by item. The question about a change carries only the item's id. */
  readonly #changes = new Map<string, string>();
  #settled: AgentOutcome | undefined;
  /** What this thread has used so far, as its server last counted it. */
  #usage: AgentUsage | undefined;
  #closed = false;
  /** Set once a stop was asked for, and called when the turn it ends is over. */
  #interrupted: (() => void) | undefined;

  constructor(launch: AgentLaunch, channel: AgentChannel, observer: AgentObserver) {
    this.#launch = launch;
    this.#channel = channel;
    this.#observer = observer;
    this.#requests = new Requests(channel);
    this.#activity = codexActivity(observer);
    this.#free = launch.posture === "own-copy" && launch.mode === "write";
  }

  begin(): void {
    void this.#start().catch((cause: unknown) => {
      const detail = cause instanceof Refused ? cause.detail : undefined;
      this.#end({ kind: "failed", reason: "error", ...(detail === undefined ? {} : { detail }) });
    });
  }

  receive(message: Record<string, unknown>): void {
    if (this.#requests.answered(message)) return;
    if (typeof message.method !== "string") return;
    const params = record(message.params);
    if (typeof message.id === "number" || typeof message.id === "string") {
      void this.#question(message.id, message.method, params);
      return;
    }
    // A server can speak for several threads, and only this run's own says anything about this run. The page shows turn
    // events both with and without a thread id, so one that names no thread is matched by its turn instead.
    if (this.#threadId === undefined || (params.threadId !== undefined && params.threadId !== this.#threadId)) return;
    switch (message.method) {
      case "turn/started": {
        const { id } = record(params.turn);
        if (typeof id === "string") this.#turnId ??= id;
        return;
      }
      case "item/started": {
        const item = record(params.item);
        const paths = (Array.isArray(item.changes) ? item.changes : []).flatMap((change) => {
          const { path, kind } = record(change);
          // A file that is moved is written where it goes, which is the part a person has to see.
          const { move_path: moved } = record(kind);
          return moved === null || moved === undefined ? [path] : [path, moved];
        });
        if (item.type === "fileChange" && typeof item.id === "string" && paths.length > 0 && paths.every((path) => typeof path === "string")) {
          this.#changes.set(item.id, paths.join(", "));
        }
        if (this.#thisTurn(params)) this.#activity.item(item, "started");
        return;
      }
      case "item/commandExecution/outputDelta":
        if (this.#thisTurn(params)) this.#activity.outputDelta(params);
        return;
      case "turn/plan/updated":
        if (this.#thisTurn(params)) this.#activity.plan(params);
        return;
      case "item/completed": {
        if (!this.#thisTurn(params)) return;
        const item = record(params.item);
        if (item.type !== "agentMessage") {
          this.#activity.item(item, "completed");
          return;
        }
        const said = text(item.text);
        if (said === undefined) return;
        this.#lastMessage = said;
        this.#observer.said(said);
        return;
      }
      case "thread/tokenUsage/updated": {
        // The totals are the thread's. In one that was gone back to they hold the earlier runs too, which are not this one's.
        if (this.#launch.resume !== undefined) return;
        const total = record(record(params.tokenUsage).total);
        const [tokens, inputTokens, outputTokens] = [count(total.totalTokens), count(total.inputTokens), count(total.outputTokens)];
        if (tokens !== undefined && tokens > 0 && inputTokens !== undefined && outputTokens !== undefined) this.#usage = { tokens, inputTokens, outputTokens };
        return;
      }
      case "turn/completed":
        this.#turnEnded(record(params.turn));
        return;
      default:
        return;
    }
  }

  /** Whether a notification is about the turn this run is in, or says nothing about which. */
  #thisTurn(params: Record<string, unknown>): boolean {
    return params.turnId === undefined || this.#turnId === undefined || params.turnId === this.#turnId;
  }

  async steer(words: string): Promise<SteerResult> {
    const { threadId, turnId } = { threadId: this.#threadId, turnId: this.#turnId };
    if (this.#closed || this.#settled !== undefined || threadId === undefined || turnId === undefined) return "refused";
    try {
      // The turn named here has to be the one still running, so guidance never lands on a later one.
      const answer = await this.#requests.ask("turn/steer", {
        threadId, expectedTurnId: turnId, input: [{ type: "text", text: words }],
      });
      return answer.turnId === turnId ? "accepted" : "refused";
    } catch (cause) {
      // Only an error it answered with refuses. With no answer it may still have the guidance.
      return cause instanceof Refused && cause.code !== undefined ? "refused" : "sent";
    }
  }

  async interrupt(): Promise<void> {
    const { threadId, turnId } = { threadId: this.#threadId, turnId: this.#turnId };
    if (this.#closed || this.#settled !== undefined || threadId === undefined || turnId === undefined) return;
    const over = new Promise<void>((resolve) => { this.#interrupted = resolve; });
    // The answer comes before the turn has ended. Only the turn's own end says that its commands were seen to.
    void this.#requests.ask("turn/interrupt", { threadId, turnId }).catch(() => { this.#interrupted?.(); });
    await over;
  }

  ended(): void {
    this.#closed = true;
    this.#requests.end();
    this.#interrupted?.();
  }

  outcome(): AgentOutcome | undefined {
    return this.#settled;
  }

  async #start(): Promise<void> {
    const { cwd, prompt, posture, mode, resume } = this.#launch;
    if (!(await greet(this.#requests, this.#channel)).signedIn) {
      this.#end({ kind: "failed", reason: "signed-out" });
      return;
    }
    const review = mode === "review";
    const full = posture === "full-access" && !review;
    const approvalPolicy = review || full ? "never" : "on-request";
    // Opened able to write, Codex marks the project as trusted in the person's own settings, for good, and loads what the
    // repository configures, which it runs outside the sandbox. So a thread opens reading, and its turn says what it may do.
    const access = { cwd, approvalPolicy, approvalsReviewer: "user", sandbox: "read-only" };
    let opened: Record<string, unknown>;
    try {
      opened = resume === undefined
        ? await this.#requests.ask("thread/start", { ...access, serviceName: CLIENT.name })
        : await this.#requests.ask("thread/resume", { ...access, threadId: resume, excludeTurns: true });
    } catch (cause) {
      if (resume === undefined || this.#closed) throw cause;
      const detail = cause instanceof Refused ? cause.detail : undefined;
      this.#end({ kind: "failed", reason: "no-session", ...(detail === undefined ? {} : { detail }) });
      return;
    }
    const threadId = record(opened.thread).id;
    // A different thread than the one asked for is not the session this run was given.
    if (typeof threadId !== "string" || (resume !== undefined && threadId !== resume)) {
      this.#end({ kind: "failed", reason: resume === undefined ? "error" : "no-session" });
      return;
    }
    this.#threadId = threadId;
    this.#observer.session(threadId);
    const { turn } = await this.#requests.ask("turn/start", {
      threadId, cwd, approvalPolicy, approvalsReviewer: "user",
      input: [{ type: "text", text: prompt }],
      sandboxPolicy: review
        ? { type: "readOnly" }
        : full
          ? { type: "dangerFullAccess" }
          // Codex leaves limiting its commands to what holds the whole process, and with that its own network block goes.
          : this.#free
            ? { type: "externalSandbox", networkAccess: "enabled" }
            // The shared temporary folder is out; TMPDIR is this run's own (see `runAgentProcess`).
            : { type: "workspaceWrite", writableRoots: [cwd], networkAccess: false, excludeSlashTmp: true, excludeTmpdirEnvVar: false },
    });
    const turnId = record(turn).id;
    if (typeof turnId !== "string") throw new Refused(undefined);
    this.#turnId ??= turnId;
  }

  #turnEnded(turn: Record<string, unknown>): void {
    if (this.#turnId !== undefined && turn.id !== this.#turnId) return;
    if (turn.status === "completed") {
      this.#end({ kind: "finished", text: this.#lastMessage });
      return;
    }
    const error = record(turn.error);
    const detail = text(error.message, 600);
    this.#end({
      kind: "failed",
      reason: error.codexErrorInfo === "unauthorized" ? "signed-out" : "error",
      ...(detail === undefined ? {} : { detail }),
    });
  }

  async #question(id: number | string, method: string, params: Record<string, unknown>): Promise<void> {
    const reply = (result: Record<string, unknown>): void => {
      if (!this.#closed) this.#channel.send({ id, result });
    };
    const mine = this.#threadId !== undefined && params.threadId === this.#threadId && this.#settled === undefined && this.#interrupted === undefined &&
      (this.#turnId === undefined || params.turnId === this.#turnId);
    switch (method) {
      case "item/commandExecution/requestApproval": {
        const network = record(params.networkApprovalContext);
        const host = text(network.host, 253);
        const command = whole(Array.isArray(params.command) ? params.command.join(" ") : params.command);
        const target = host ?? command;
        // A question that names nothing cannot be answered by someone who has to decide what they are allowing.
        // It still asks before some, such as one that deletes: with `never` it would refuse those instead.
        const allowed = mine && target !== undefined && (this.#free || await this.#observer.ask({
          kind: host === undefined ? "command" : "network",
          target,
          ...optional("cwd", text(params.cwd, 1_000)),
          ...optional("reason", text(params.reason, 500)),
        }));
        if (!allowed) this.#observer.refused();
        reply({ decision: allowed ? "accept" : "decline" });
        return;
      }
      case "item/fileChange/requestApproval": {
        // `grantRoot` asks for a folder for the rest of the session, which is more than one decision can cover.
        const root = text(params.grantRoot, 1_000);
        const target = whole(this.#changes.get(String(params.itemId)));
        const allowed = mine && root === undefined && target !== undefined && (this.#free || await this.#observer.ask({
          kind: "files", target, ...optional("reason", text(params.reason, 500)),
        }));
        if (!allowed) this.#observer.refused();
        reply({ decision: allowed ? "accept" : "decline" });
        return;
      }
      case "item/permissions/requestApproval":
        this.#observer.refused();
        reply({ permissions: {} });
        return;
      case "mcpServer/elicitation/request":
        this.#observer.refused();
        reply({ action: "decline", content: null });
        return;
      case "item/tool/requestUserInput": {
        const questions = (Array.isArray(params.questions) ? params.questions : []).map(record);
        if (mine) {
          for (const { question } of questions) {
            const asked = text(question, 500);
            if (asked !== undefined) this.#observer.wondered(asked);
          }
        }
        reply({ answers: Object.fromEntries(questions.flatMap(({ id: about }) => typeof about === "string" ? [[about, { answers: [NOBODY_ANSWERS] }]] : [])) });
        return;
      }
      default:
        if (!this.#closed) this.#channel.send({ id, error: { code: -32601, message: "not supported by this client" } });
    }
  }

  #end(outcome: AgentOutcome): void {
    if (this.#closed || this.#settled !== undefined) return;
    this.#settled = this.#usage === undefined ? outcome : { ...outcome, usage: this.#usage };
    this.#interrupted?.();
    this.#channel.finish();
  }
}

function optional<K extends string>(key: K, value: string | undefined): Partial<Record<K, string>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, string>);
}
