import { runtimeIdSchema } from "@clarkcant/contracts";

import { agyActivity, locatedFiles } from "./agy-activity.ts";
import {
  MAX_AGENT_TEXT, NOBODY_ANSWERS, UNREADABLE_REQUEST, atLeast, count, record, text, versionIn, whole,
  type AgentChannel, type AgentLaunch, type AgentObserver, type AgentOutcome, type AgentQuestion, type AgentSession,
  type AgentSettings, type AgentUsage, type CodingAgentAdapter, type SteerResult,
} from "./protocol.ts";

/**
 * Antigravity CLI (`agy`), through `agy acp`: the Agent Client Protocol, JSON-RPC 2.0 over stdio, one object per line.
 *
 * Checked on 2026-12-24 against the official documentation:
 *   - https://antigravity.google/docs/cli/acp and https://antigravity.google/docs/ide/extensions/acp (`agy acp`, sessions,
 *     permissions, sign-in)
 *   - https://antigravity.google/docs/cli/reference/ (`--version`, `--dangerously-skip-permissions`)
 *   - https://agentclientprotocol.com (the messages)
 * and against release 1.6.4, answered by a stand-in for its model. `agy -p --output-format stream-json` streams events
 * too, but takes no guidance and no request to stop, which is why the protocol server is used.
 *
 * Its own limits are not ones to rely on: with questions on, it still writes outside its folder without asking, and its
 * plan mode only asks the model to change nothing. So short of full access it runs only where the system holds it
 * (`needsHold`). Held and limited, what it asks permission for is put to the person, except reading a file, which the
 * hold already bounds. Full access and "free in its own copy" start it with `--dangerously-skip-permissions`.
 */

/** The first release Clark runs: its changelog says the protocol server applies permission rules from this one. */
const AGY_MINIMUM = "1.5.30";

/**
 * `~/.gemini`, which Gemini CLI uses too. No variable moves it. `agy` writes its conversations and state in
 * `antigravity-cli`, and its plugins and projects in `config`; its own settings, hooks, servers, rules and skills sit in
 * both and beside them. It puts `antigravity-cli/bin` first on the path of every command it runs, writes its own
 * `agentapi` there before the first one, and unpacks its own skills and plugins into `antigravity-cli/builtin` as it
 * starts; a command fails when `agentapi` cannot be written. `cli-server.json` is how to reach an `agy` the person has
 * open; `oauth_creds.json` is the sign-in of Gemini CLI, and `.env` is where Gemini CLI lets a person keep its key.
 */
const SETTINGS: AgentSettings = {
  folder: ".gemini",
  within: ["antigravity-cli", "config"],
  beside: [],
  writes: /^(?:antigravity-cli|config)$/u,
  decides: [
    { name: "config/AGENTS.md", neutral: "" },
    ...["config/config.json", "config/hooks.json", "config/mcp_config.json", "config/workflows.json", "antigravity-cli/settings.json", "antigravity-cli/hooks.json"]
      .map((name) => ({ name, neutral: "{}\n" })),
    ...["config/agents", "config/global_workflows", "config/plugins", "config/rules", "config/sidecars", "config/skills", "config/workflows"]
      .map((name) => ({ name })),
  ],
  outOfSight: [],
  refilled: ["antigravity-cli/bin", "antigravity-cli/builtin"],
  hidden: ["antigravity-cli/cli-server.json", "oauth_creds.json", ".env"],
};

/** A request past this without an answer means the server is not going to give one. A turn has no such limit. */
const ANSWER_MS = 60_000;
/** How long a steer waits for the agent to take it up before saying only that it was handed over. */
const CONFIRM_MS = 5_000;
/** How often one run is told that nobody can answer, so that an agent which keeps asking does come to an end. */
const MAX_ANSWERS = 3;
/** The protocol's code for a request that needs a sign-in. */
const SIGN_IN_REQUIRED = -32000;
/** How a turn that could not reach its model says so: as a message of the agent's, which it is not. */
const FAULT = /^⚠ agent executor error:\s*/u;

const CLIENT = { name: "clarkcant", title: "ClarkCant", version: "1" } as const;

/**
 * It reads a `/word` that stands alone anywhere in a prompt as one of its commands. A word joiner, which shows nothing,
 * keeps those words. A path keeps its slashes: it has a second one, or a dot and more.
 */
const COMMAND_WORD = /(^|\s)\/(?=[a-z][\w-]*(?::[\w-]+)*[.,;:!?)\]}"'’”]*(?:\s|$))/giu;
export const literalPrompt = (words: string): string => words.replace(COMMAND_WORD, "$1\u2060/");

/** A request the server refused. Its own sentence is kept apart, as something it said. */
class Refused extends Error {
  readonly code: number | undefined;
  readonly detail: string | undefined;
  constructor(code?: number, detail?: string) {
    super("the agent refused the request");
    this.code = code;
    this.detail = detail;
  }
}

type RequestId = number | string;

/** Requests sent, matched to their answers by id. */
class Rpc {
  readonly #channel: AgentChannel;
  readonly #waiting = new Map<number, { resolve(value: Record<string, unknown>): void; reject(cause: Error): void; timer: NodeJS.Timeout | undefined }>();
  #next = 1;

  constructor(channel: AgentChannel) {
    this.#channel = channel;
  }

  ask(method: string, params: Record<string, unknown>, within: number | undefined = ANSWER_MS): Promise<Record<string, unknown>> {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      const timer = within === undefined ? undefined : setTimeout(() => {
        this.#waiting.delete(id);
        reject(new Refused());
      }, within);
      timer?.unref();
      this.#waiting.set(id, { resolve, reject, timer });
      this.#channel.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: Record<string, unknown>): void {
    this.#channel.send({ jsonrpc: "2.0", method, params });
  }

  reply(id: RequestId, answer: { result: Record<string, unknown> } | { error: { code: number; message: string } }): void {
    this.#channel.send({ jsonrpc: "2.0", id, ...answer });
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
      waiting.reject(new Refused(typeof code === "number" ? code : undefined, text(said, 600)));
    } else waiting.resolve(record(message.result));
    return true;
  }

  end(): void {
    for (const { reject, timer } of this.#waiting.values()) {
      clearTimeout(timer);
      reject(new Refused());
    }
    this.#waiting.clear();
  }
}

/** The handshake. No file or terminal is offered, so it uses its own tools on this machine. */
async function greet(rpc: Rpc): Promise<string | undefined> {
  const answer = await rpc.ask("initialize", {
    protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: CLIENT,
  });
  // Another protocol version is one this node cannot read, as much as a request it refuses to read.
  if (answer.protocolVersion !== 1) throw new Refused(-32602);
  return text(record(answer.agentInfo).version, 80);
}

/** Whether there is a sign-in, by listing its sessions. Nothing is started and nothing is sent to a model. */
async function signedIn(rpc: Rpc): Promise<boolean> {
  await greet(rpc);
  try {
    await rpc.ask("session/list", {});
    return true;
  } catch (cause) {
    if (cause instanceof Refused && cause.code === SIGN_IN_REQUIRED) return false;
    throw cause;
  }
}

/** A command, or another server's tool: what it does is not told by the files it names. */
const runsSomething = (call: Record<string, unknown>): boolean => call.name === "run_command" || call.name === "call_mcp_tool";

/** What a yes would allow, only when all of it can be shown. */
function questionOf(call: Record<string, unknown>): AgentQuestion | undefined {
  const input = record(call.rawInput ?? call.args);
  if (call.name === "run_command") {
    const target = whole(input.CommandLine);
    const reason = text(input.toolSummary, 500);
    return target === undefined ? undefined : { kind: "command", target, ...(reason === undefined ? {} : { reason }) };
  }
  if (call.kind === "fetch" && !runsSomething(call)) {
    const target = whole(input.url ?? input.Url);
    return target === undefined ? undefined : { kind: "network", target };
  }
  const files = runsSomething(call) ? [] : locatedFiles(call);
  if (files.length > 0) {
    const target = whole(files.join(", "));
    return target === undefined ? undefined : { kind: "files", target };
  }
  const mcp = call.name === "call_mcp_tool";
  const name = mcp ? `${String(input.ServerName)}/${String(input.ToolName)}` : text(call.name, 200);
  const target = name === undefined ? undefined : whole(`${name} ${JSON.stringify((mcp ? input.Arguments : input) ?? {})}`);
  return target === undefined ? undefined : { kind: "command", target };
}

export const agy: CodingAgentAdapter = {
  runtimeId: runtimeIdSchema.parse("rt_antigravity"),
  displayName: "Antigravity",
  // “agy” last: the shortest way to say it, and the name of its command.
  spokenNames: ["google antigravity", "antigravity cli", "antigravity", "anti gravity", "agy cli", "a g y", "agy"],
  command: "agy",
  integration: "native-protocol",
  traits: {
    spawn: "supported", observe: "supported", resume: "supported", steer: "supported", stop: "supported",
    "event-stream": "supported", "host-approval-bridge": "supported", usage: "supported",
  },
  settings: SETTINGS,
  // A sign-in is kept in the system's keyring where there is one, which on Linux is reached over this bus.
  passes: ["DBUS_SESSION_BUS_ADDRESS"],
  needsHold: true,

  async probe(tools) {
    const version = versionIn((await tools.run(["--version"])).stdout);
    if (version === undefined) return { state: "unknown" };
    if (!atLeast(version, AGY_MINIMUM)) return { state: "unsupported", version };
    try {
      const ready = await tools.exchange<boolean | "unreadable">(["acp"], (channel, done) => {
        const rpc = new Rpc(channel);
        void signedIn(rpc).then(done, (cause: unknown) => {
          if (cause instanceof Refused && cause.code !== undefined && UNREADABLE_REQUEST.has(cause.code)) done("unreadable");
          else channel.finish();
        });
        return (message) => { rpc.answered(message); };
      });
      if (ready === "unreadable") return { state: "unsupported", version };
      return { state: ready ? "available" : "not-signed-in", version };
    } catch {
      return { state: "unknown", version };
    }
  },

  argv: (launch) => ["acp", ...(launch.posture !== "restricted" && launch.mode === "write" ? ["--dangerously-skip-permissions"] : [])],
  open: (launch, channel, observer) => new AgySession(launch, channel, observer),
};

class AgySession implements AgentSession {
  readonly #launch: AgentLaunch;
  readonly #channel: AgentChannel;
  readonly #observer: AgentObserver;
  readonly #rpc: Rpc;
  readonly #activity: ReturnType<typeof agyActivity>;
  /** Started so that it asks nothing. */
  readonly #free: boolean;
  #sessionId: string | undefined;
  /**
   * The turns asked for and not answered yet. A prompt sent while one runs takes it over: the earlier request is answered
   * at once, and the turn goes on until the later one is.
   */
  readonly #turns = new Set<number>();
  #sent = 0;
  /** Guidance handed over and not yet taken up. */
  readonly #steers = new Set<(result: SteerResult) => void>();
  /** The message that is still arriving, in pieces. */
  #message: { id: string; words: string } | undefined;
  #lastMessage = "";
  /** What the last message said went wrong with its model, when that is how the turn is ending. */
  #fault: string | undefined;
  /** It asked something in words, and has not been told that nobody can answer. */
  #waitsForAnswer = false;
  readonly #questions = new Set<string>();
  #answers = 0;
  /** Permission requests that have had no reply. */
  readonly #permissions = new Set<RequestId>();
  #usage: Required<Pick<AgentUsage, "tokens" | "inputTokens" | "outputTokens">> | undefined;
  #settled: AgentOutcome | undefined;
  #closed = false;
  /** Set once a stop was asked for, and called when the turn it ends is over. */
  #interrupted: (() => void) | undefined;

  constructor(launch: AgentLaunch, channel: AgentChannel, observer: AgentObserver) {
    this.#launch = launch;
    this.#channel = channel;
    this.#observer = observer;
    this.#rpc = new Rpc(channel);
    this.#activity = agyActivity(observer);
    this.#free = launch.posture !== "restricted" && launch.mode === "write";
  }

  begin(): void {
    void this.#start().catch((cause: unknown) => {
      const detail = cause instanceof Refused ? cause.detail : undefined;
      this.#end({ kind: "failed", reason: "error", ...(detail === undefined ? {} : { detail }) });
    });
  }

  receive(message: Record<string, unknown>): void {
    if (this.#rpc.answered(message)) return;
    if (typeof message.method !== "string") return;
    const params = record(message.params);
    if (typeof message.id === "number" || typeof message.id === "string") {
      void this.#request(message.id, message.method, params);
      return;
    }
    // Only this run's session, and only once it was given its work: what comes before is about earlier runs.
    if (message.method !== "session/update" || this.#sent === 0 || params.sessionId !== this.#sessionId) return;
    const update = record(params.update);
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
        this.#piece(update);
        return;
      case "tool_call":
      case "tool_call_update":
        this.#say();
        // It went on working, so what it said before was not the end of the turn.
        this.#fault = undefined;
        if (update.name === "ask_question") this.#wonders(update);
        else this.#activity.call(update);
        return;
      default:
        return;
    }
  }

  async steer(words: string): Promise<SteerResult> {
    if (this.#closed || this.#settled !== undefined || this.#interrupted !== undefined || this.#turns.size === 0) return "refused";
    return new Promise((resolve) => {
      const heard = (result: SteerResult): void => {
        clearTimeout(timer);
        this.#steers.delete(heard);
        resolve(result);
      };
      const timer = setTimeout(() => { heard("sent"); }, CONFIRM_MS);
      timer.unref();
      this.#steers.add(heard);
      this.#prompt(words);
    });
  }

  async interrupt(): Promise<void> {
    if (this.#closed || this.#settled !== undefined || this.#sessionId === undefined || this.#turns.size === 0) return;
    const over = new Promise<void>((resolve) => { this.#interrupted = resolve; });
    this.#rpc.notify("session/cancel", { sessionId: this.#sessionId });
    // A question still waiting holds the turn open.
    for (const id of this.#permissions) this.#rpc.reply(id, { result: { outcome: { outcome: "cancelled" } } });
    this.#permissions.clear();
    await over;
  }

  ended(): void {
    this.#say();
    this.#closed = true;
    for (const heard of this.#steers) heard("refused");
    this.#rpc.end();
    this.#interrupted?.();
  }

  outcome(): AgentOutcome | undefined {
    return this.#settled;
  }

  async #start(): Promise<void> {
    const { cwd, prompt, resume } = this.#launch;
    const version = await greet(this.#rpc);
    let sessionId: unknown;
    try {
      const where = { cwd, mcpServers: [] };
      sessionId = resume === undefined
        ? (await this.#rpc.ask("session/new", where)).sessionId
        : (await this.#rpc.ask("session/resume", { ...where, sessionId: resume })).sessionId ?? resume;
    } catch (cause) {
      if (!(cause instanceof Refused) || this.#closed) throw cause;
      const reason = cause.code === SIGN_IN_REQUIRED ? "signed-out" : resume === undefined ? "error" : "no-session";
      this.#end({ kind: "failed", reason, ...(cause.detail === undefined ? {} : { detail: cause.detail }) });
      return;
    }
    // A different session than the one asked for is not the one this run was given.
    if (typeof sessionId !== "string" || (resume !== undefined && sessionId !== resume)) {
      this.#end({ kind: "failed", reason: resume === undefined ? "error" : "no-session" });
      return;
    }
    this.#sessionId = sessionId;
    this.#observer.session(sessionId, version);
    // A session gone back to keeps its mode. The one that asks is the one a limited run needs.
    if (!this.#free) await this.#rpc.ask("session/set_mode", { sessionId, modeId: "default" });
    this.#prompt(prompt);
  }

  #prompt(words: string): void {
    const turn = (this.#sent += 1);
    this.#turns.add(turn);
    this.#waitsForAnswer = false;
    this.#rpc.ask("session/prompt", { sessionId: this.#sessionId, prompt: [{ type: "text", text: literalPrompt(words) }] }, undefined).then(
      (result) => {
        this.#turns.delete(turn);
        this.#count(result.usage);
        // Answered at once because a later prompt took it over, or done with that prompt taken in: it has the guidance.
        for (const heard of this.#steers) heard("accepted");
        if (this.#turns.size === 0) this.#turnEnded(result.stopReason);
      },
      (cause: unknown) => {
        this.#turns.delete(turn);
        for (const heard of this.#steers) heard("refused");
        if (this.#turns.size > 0) return;
        const refused = cause instanceof Refused ? cause : new Refused();
        this.#end({
          kind: "failed", reason: refused.code === SIGN_IN_REQUIRED ? "signed-out" : "error",
          ...(refused.detail === undefined ? {} : { detail: refused.detail }),
        });
      });
  }

  #turnEnded(stopReason: unknown): void {
    this.#say();
    if (this.#fault !== undefined) {
      const detail = text(this.#fault, 600);
      this.#end({
        kind: "failed", reason: /\b401\b|UNAUTHENTICATED/u.test(this.#fault) ? "signed-out" : "error",
        ...(detail === undefined ? {} : { detail }),
      });
      return;
    }
    if (stopReason !== "end_turn") {
      this.#end({ kind: "failed", reason: "error", ...(typeof stopReason === "string" ? { detail: stopReason.slice(0, 80) } : {}) });
      return;
    }
    // A question in words ends the turn, and the next prompt is taken as its answer.
    if (this.#waitsForAnswer && this.#answers < MAX_ANSWERS && this.#interrupted === undefined) {
      this.#answers += 1;
      this.#prompt(NOBODY_ANSWERS);
      return;
    }
    this.#end({ kind: "finished", text: this.#lastMessage });
  }

  #piece(update: Record<string, unknown>): void {
    const { type, text: words } = record(update.content);
    if (type !== "text" || typeof words !== "string") return;
    const id = typeof update.messageId === "string" ? update.messageId : "";
    // A question it asks is also written out, as a piece that belongs to no message.
    if (id === "" && this.#waitsForAnswer) return;
    if (this.#message?.id !== id) {
      this.#say();
      this.#message = { id, words };
    } else if (this.#message.words.length < MAX_AGENT_TEXT) this.#message.words += words;
  }

  /** Pass on the message that was arriving, now that it is whole. */
  #say(): void {
    const said = text(this.#message?.words);
    this.#message = undefined;
    if (said === undefined || this.#closed) return;
    const fault = FAULT.exec(said);
    if (fault !== null) {
      this.#fault = said.slice(fault[0].length);
      return;
    }
    this.#fault = undefined;
    this.#lastMessage = said;
    this.#observer.said(said);
  }

  #wonders(update: Record<string, unknown>): void {
    const id = String(update.toolCallId);
    // Said again as it goes on, and once more when the answer reaches it.
    if (this.#questions.has(id) || update.status === "failed") return;
    this.#questions.add(id);
    this.#waitsForAnswer = true;
    const { questions } = record(update.rawInput ?? update.args);
    for (const entry of Array.isArray(questions) ? questions : []) {
      const asked = text(record(entry).question, 500);
      if (asked !== undefined) this.#observer.wondered(asked);
    }
  }

  #count(usage: unknown): void {
    const { totalTokens, inputTokens, outputTokens } = record(usage);
    const tokens = count(totalTokens);
    if (tokens === undefined || tokens === 0) return;
    this.#usage = {
      tokens: (this.#usage?.tokens ?? 0) + tokens,
      inputTokens: (this.#usage?.inputTokens ?? 0) + (count(inputTokens) ?? 0),
      outputTokens: (this.#usage?.outputTokens ?? 0) + (count(outputTokens) ?? 0),
    };
  }

  async #request(id: RequestId, method: string, params: Record<string, unknown>): Promise<void> {
    if (method !== "session/request_permission") {
      this.#rpc.reply(id, { error: { code: -32601, message: "not supported by this client" } });
      return;
    }
    const call = record(params.toolCall);
    const mine = !this.#closed && this.#settled === undefined && this.#interrupted === undefined && params.sessionId === this.#sessionId;
    this.#permissions.add(id);
    const allowed = mine && await this.#allows(call);
    // A stop has answered it already.
    if (!this.#permissions.delete(id) || this.#closed) return;
    if (!allowed) {
      this.#observer.refused();
      this.#activity.declined(call.toolCallId);
    }
    // Only ever this once: a yes that is remembered would answer what nobody was asked.
    const wanted = allowed ? "allow_once" : "reject_once";
    const { optionId } = record((Array.isArray(params.options) ? params.options : []).find((option) => record(option).kind === wanted));
    this.#rpc.reply(id, { result: { outcome: typeof optionId === "string" ? { outcome: "selected", optionId } : { outcome: "cancelled" } } });
  }

  async #allows(call: Record<string, unknown>): Promise<boolean> {
    if (this.#free) return true;
    // What a held run can read is what the system lets it see.
    if ((call.kind === "read" || call.kind === "search") && !runsSomething(call) && locatedFiles(call).length > 0) return true;
    if (this.#launch.mode === "review") return false;
    const question = questionOf(call);
    return question !== undefined && await this.#observer.ask(question);
  }

  #end(outcome: AgentOutcome): void {
    if (this.#closed || this.#settled !== undefined) return;
    this.#settled = this.#usage === undefined ? outcome : { ...outcome, usage: this.#usage };
    this.#interrupted?.();
    this.#channel.finish();
  }
}
