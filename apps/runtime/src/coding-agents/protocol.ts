import type {
  CodingAgentPlanStepStatus, CodingAgentPosture, CodingAgentToolKind, CodingAgentToolStatus, RuntimeFeatureName, RuntimeInventoryList, RuntimeIntegration,
  RuntimeId,
} from "@clarkcant/contracts";

/**
 * What the host needs from a coding agent installed on this node, whatever protocol it speaks.
 *
 * An adapter turns one agent's documented, structured protocol into these few facts and back. It decides nothing about
 * the run: which working copy it gets, what it may touch, when it is stopped and how the task settles stay with the
 * dispatcher. Everything here comes from structured events. Words an agent writes are passed on as its words.
 */

export interface AgentLaunch {
  /** The working copy the agent runs in, and in the restricted posture the only place it may write. */
  cwd: string;
  prompt: string;
  posture: CodingAgentPosture;
  /** `review` reads and answers; it may change nothing, whatever the posture. */
  mode: "write" | "review";
  /** A fresh id, for an agent that lets the caller name the new session. */
  sessionId: string;
  /** The session to go on with, by the agent's own id for it. */
  resume?: string;
}

/** Something the agent asks before doing. `summary` is the agent's own description, quoted to the person as such. */
export interface AgentQuestion {
  kind: "command" | "files" | "network";
  /** The command line, the files or the host it is about. */
  target?: string;
  /** Where a command would run, when the agent said so. */
  cwd?: string;
  reason?: string;
}

export interface AgentUsage {
  tokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  estimatedCostUsd?: number;
}

/** How the agent said its work ended, in its own structured terms. Absent until it said so. */
export type AgentOutcome =
  | { kind: "finished"; text: string; usage?: AgentUsage }
  /** `as-root`: the agent does not work without questions for the user that owns the machine, and did not start. */
  | { kind: "failed"; reason: "error" | "signed-out" | "no-session" | "as-root"; detail?: string; usage?: AgentUsage };

/**
 * What an agent reported about one of its tool calls. Sent when the call starts and again as more is known; a field left
 * out keeps what was said before. Text is the agent's, as it arrived: the host redacts and bounds it before it is kept.
 */
export interface AgentToolUpdate {
  /** The agent's own id for the call. */
  id: string;
  tool: CodingAgentToolKind;
  /** What the agent calls the tool. */
  name: string;
  status?: Exclude<CodingAgentToolStatus, "unknown">;
  title?: string;
  target?: string;
  files?: readonly string[];
  /** The whole output so far, or why the call failed. */
  output?: string;
  /** More output, to go after what arrived before. */
  outputDelta?: string;
  exitCode?: number;
  durationMs?: number;
}

/** One step of the list an agent keeps of its own work. */
export interface AgentPlanStep {
  text: string;
  status: CodingAgentPlanStepStatus;
}

/** What the host hears while a run is going. */
export interface AgentObserver {
  /** The agent named its session, and its version when it says one. */
  session(id: string, version?: string): void;
  /** The agent's latest message to the reader. */
  said(text: string): void;
  /** Ask the person. Only a `true` allows it, and only this once. */
  ask(question: AgentQuestion): Promise<boolean>;
  /** The agent was refused something it wanted, by its own restricted mode or by the host. */
  refused(): void;
  /** The agent asked the person something in words, and was told that nobody can answer while it works. */
  wondered(question: string): void;
  /** The agent started a tool call, or said more about one. */
  used(update: AgentToolUpdate): void;
  /** The agent's list of its own steps, whole, as it now stands. */
  planned(steps: readonly AgentPlanStep[]): void;
}

export interface AgentChannel {
  send(message: Record<string, unknown>): void;
  /** Close the agent's input: nothing more will be said to it, so it can finish and exit. */
  finish(): void;
}

/**
 * What became of guidance given to a running session. `accepted`: the agent confirmed it. `sent`: it was handed over
 * and the agent has not confirmed it yet. `refused`: the session is not taking any.
 */
export type SteerResult = "accepted" | "sent" | "refused";

/** One conversation with one agent process. */
export interface AgentSession {
  begin(): void;
  receive(message: Record<string, unknown>): void;
  steer(text: string): Promise<SteerResult>;
  /**
   * Ask the agent to end the turn it is in, along with the commands it started for it. Settles once the agent says so, or
   * at once when there is nothing to end. Absent when its protocol has no such request.
   */
  interrupt?(): Promise<void>;
  /** The process has ended: nothing waiting on it will be answered. */
  ended(): void;
  outcome(): AgentOutcome | undefined;
}

/**
 * The JSON-RPC codes for a request the other side cannot read: invalid request, unknown method, invalid parameters.
 * Only such an answer says the two do not speak the same protocol. No answer, a process that ended and any other error
 * can be different the next time, so a look that met one of those does not call the version unsupported.
 */
export const UNREADABLE_REQUEST: ReadonlySet<number> = new Set([-32600, -32601, -32602]);

/** What a look at an installed agent established, without starting a session or needing a sign-in. */
export interface AgentProbe {
  state: "available" | "not-signed-in" | "unsupported" | "unknown";
  version?: string;
}

/** Runs the agent's own status commands for a probe. Never a session, and never one that sends anything to a model. */
export interface AgentProbeTools {
  run(args: readonly string[]): Promise<{ code: number | null; stdout: string }>;
  /** Exchange messages with the agent's protocol server until `done`, then end it. Rejects when it does not answer. */
  exchange<T>(args: readonly string[], talk: (channel: AgentChannel, done: (value: T) => void) => (message: Record<string, unknown>) => void): Promise<T>;
}

/**
 * What an agent keeps on this machine for itself: its settings, its sign-in and its sessions.
 *
 * An agent held to its working copy still writes here, or its sign-in could not be renewed and its session could not be
 * gone back to. What decides what it runs the next time, for the person and outside any hold, is kept as it is.
 */
export interface AgentSettings {
  /**
   * The variable a person moves the folder with, when the agent documents one, and the folder's name in the home folder
   * when they have not.
   */
  variable?: string;
  folder: string;
  /**
   * For an agent that writes only in some folders of that one: those folders. A held agent then reads the folder itself
   * and changes only what is in these, so a setting at its top cannot be changed or made. `decides` names what inside
   * them it may not change either.
   */
  within?: readonly string[];
  /** Files it keeps in the home folder, beside that one, and inside it once it has been moved. Read, never written. */
  beside: readonly string[];
  /** Names it writes as it works. Anything else already there is the person's, whether or not it is known here. */
  writes: RegExp;
  /** What decides what runs later, so it may not be made either. `neutral` is what a file says when nothing is set. */
  decides: readonly { name: string; neutral?: string }[];
  /**
   * Folders that would let it act through the person's own sessions: where one takes requests, and the scripts one runs
   * while it is open. Copies of other projects too. The agent gets empty ones of its own where the system can do that.
   */
  outOfSight: readonly string[];
  /**
   * Folders it fills by itself with what it then runs or follows. What a held run left in one would be used later
   * outside any hold, so it gets an empty one of its own where the system can give it that. Elsewhere it reads the one
   * that is there, and can change nothing in it.
   */
  refilled?: readonly string[];
  /** Single files in it that would let it act as the person. A held agent does not see the ones that are there. */
  hidden?: readonly string[];
}

export interface CodingAgentAdapter {
  /** Clark's own name for it on every node; the display name is what a person calls it. */
  runtimeId: RuntimeId;
  displayName: string;
  /** Other ways a person says it, for matching what they asked. Lower case. */
  spokenNames: readonly string[];
  /**
   * What a transcript writes instead of its name, as patterns: spellings of the sound, and words that also mean something
   * else. Left out while none are known, and then only its names are heard.
   */
  heardAs?: { sound: string; word: string };
  command: string;
  integration: RuntimeIntegration;
  /** The traits this adapter uses and the agent documents. Claimed only once a probe found a version that has them. */
  traits: Partial<Record<RuntimeFeatureName, "supported" | "unsupported">>;
  settings: AgentSettings;
  environment?: Readonly<Record<string, string>>;
  /** Variables of the person's own environment it needs to find its sign-in. No key or token is named here. */
  passes?: readonly string[];
  /**
   * It has no limits of its own to rely on. Short of full access it runs only where the system can hold it to its copy,
   * and not at all where the system cannot.
   */
  needsHold?: true;
  /** The first version that says why it did not start, when an older one Clark also runs only exits. */
  explainsStartFrom?: string;
  probe(tools: AgentProbeTools): Promise<AgentProbe>;
  /**
   * What the agent has of its own: skills, extensions and MCP servers, by name. Read through the same tools as a probe,
   * so never a session and nothing sent to a model. Only a list whose trait is `supported` is used, and what comes back
   * is untrusted: the host keeps a name and a description from each entry and drops anything else.
   */
  inventory?(tools: AgentProbeTools): Promise<Partial<Record<RuntimeInventoryList, readonly unknown[]>>>;
  /**
   * For an agent that puts its commands in a sandbox of its own: whether that sandbox starts, and holds, where `tools`
   * runs things. Absent when it has none.
   */
  ownSandboxHolds?(tools: AgentProbeTools): Promise<boolean>;
  argv(launch: AgentLaunch): string[];
  open(launch: AgentLaunch, channel: AgentChannel, observer: AgentObserver): AgentSession;
}

/** The longest text of an agent's kept from one message. The rest stays in the agent's own session. */
export const MAX_AGENT_TEXT = 8_000;

export function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function text(value: unknown, max = MAX_AGENT_TEXT): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, max) : undefined;
}

/** The longest command or list of files put to the person. A longer one is refused: a yes covers what they could read. */
const MAX_ASKED_CHARS = 4_000;

/** What a yes would cover, only when all of it can be shown. */
export function whole(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= MAX_ASKED_CHARS ? text(value) : undefined;
}

/** The answer to a question in words. It says that the host gives it, so nothing passes for the person's own choice. */
export const NOBODY_ANSWERS =
  "Nobody can answer while you work. Decide by what was asked and what the project already does, and say in your final message what you decided and why.";

export function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** `1.2.3` anywhere in a version line. An agent that prints none has no version, which is not the same as an old one. */
export function versionIn(output: string): string | undefined {
  return /(?:^|[\s(v])(\d+\.\d+\.\d+)(?=$|[\s)+-])/u.exec(output.slice(0, 500))?.[1];
}

export function atLeast(version: string, minimum: string): boolean {
  const [a, b] = [version, minimum].map((value) => value.split(".").map(Number));
  for (let i = 0; i < 3; i += 1) {
    const [x, y] = [a?.[i] ?? 0, b?.[i] ?? 0];
    if (x !== y) return x > y;
  }
  return true;
}
