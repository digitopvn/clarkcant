import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { noteStarted, stopTree } from "../process-tree.ts";
import { workerEnvironment } from "../worker-process.ts";
import { type AgentHold, type HoldAnswer, type HoldRefusal, neverRan } from "./hold.ts";
import { jsonLines } from "./json-lines.ts";
import { endTraced, stopAgentProcess, traceAgent } from "./stop.ts";
import type { AgentProgram } from "./npm-shim.ts";
import type { AgentChannel, AgentLaunch, AgentObserver, AgentOutcome, AgentProbeTools, AgentSession, CodingAgentAdapter } from "./protocol.ts";

/**
 * Running an installed coding agent as a process of this node.
 *
 * The host learns how a run ended from two things only: the structured event the agent's protocol ends with, and the
 * exit of the process. What the agent prints on stderr is drained and dropped, never read for meaning.
 */

/** How long an agent that said it was done may take to exit once its input is closed, before the host ends it. */
const LINGER_MS = 10_000;
/** How long output already written is still read after the exit, when something the agent started holds the pipe. */
const DRAIN_MS = 1_000;
const PROBE_MS = 10_000;
/** What names the folder for temporary files, on this system. */
const TEMPORARY = process.platform === "win32" ? ["TEMP", "TMP"] : ["TMPDIR"];
const PROBE_OUTPUT_CHARS = 64 * 1024;

export interface AgentRunEnd {
  /** The agent's own account of the end. Absent when the process ended without one. */
  outcome?: AgentOutcome;
  /** Whether the process ran at all. */
  started: boolean;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  /** The agent had said it was done and did not exit, so the host ended it. */
  endedByHost: boolean;
  /** Why it was not started: it was to be held to its copy, and could not be. */
  refused?: HoldRefusal;
  /** Names among its own settings that somebody replaced while it was held. */
  settingsReplaced?: string[];
}

/**
 * What a run came to, from its terminal event and its exit together.
 *
 * An exit nobody announced is `unknown` whatever its code: a process that returned 0 without a terminal event did not
 * say its work was finished. One that announced success and then crashed contradicts itself, which is unknown too.
 */
export function runVerdict(end: AgentRunEnd): "finished" | "failed" | "unknown" {
  if (!end.started) return "failed";
  if (end.outcome === undefined) return "unknown";
  if (end.outcome.kind === "failed") return "failed";
  return end.exitCode === 0 || end.endedByHost ? "finished" : "unknown";
}

/**
 * The environment an agent starts with: the same small set a worker gets, so no key this node holds reaches it. It
 * finds its own sign-in the way it does in a terminal, under the home directory or where the person pointed it.
 */
export function agentEnvironment(adapter: CodingAgentAdapter, source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env = workerEnvironment("real", undefined, source);
  const { variable } = adapter.settings;
  for (const name of [...(variable === undefined ? [] : [variable]), ...(adapter.passes ?? [])]) {
    const value = source[name];
    if (value !== undefined && value !== "") env[name] = value;
  }
  return { ...env, ...adapter.environment };
}

/** Start it, inside the hold when there is one. Throws when that could not be prepared: it never starts without it. */
function start(program: AgentProgram, args: readonly string[], cwd: string, env: Record<string, string>, hold?: AgentHold): ChildProcess {
  const words = [...(program.args ?? []), ...args];
  const how = hold === undefined ? { file: program.path, args: words, options: { cwd, env } } : hold.start(program.path, words, env);
  if (how === undefined) throw new Error("the process could not be held to its folder");
  const child = spawn(how.file, how.args, {
    ...how.options,
    stdio: ["pipe", "pipe", "pipe"],
    // Its own group, so a stop reaches what the agent started as well as the agent.
    detached: process.platform !== "win32",
    windowsHide: true,
  });
  noteStarted(child);
  // Writing to a process that has gone fails here; its exit is what is reported.
  child.stdin?.on("error", () => undefined);
  child.stderr?.resume();
  return child;
}

function channelTo(child: ChildProcess, finished: () => void): AgentChannel {
  return {
    send(message) {
      if (child.stdin?.writable === true) child.stdin.write(`${JSON.stringify(message)}\n`);
    },
    finish() {
      child.stdin?.end();
      finished();
    },
  };
}

export async function runAgentProcess(input: {
  adapter: CodingAgentAdapter;
  executable: AgentProgram;
  launch: AgentLaunch;
  observer: AgentObserver;
  /**
   * The process exists, and its session can take guidance from now until it ends. `stop` ends both, once however often it
   * is asked, and settles when nothing that can be traced to the agent is left.
   */
  onStarted: (child: ChildProcess, session: AgentSession, stop: () => Promise<void>) => void;
  source?: NodeJS.ProcessEnv;
  lingerMs?: number;
  /** Hold the process to its copy, given the run's temporary folder. Absent starts it as the person would. */
  hold?: (temporary: string) => HoldAnswer;
}): Promise<AgentRunEnd> {
  const { adapter, launch } = input;
  const notStarted: AgentRunEnd = { started: false, exitCode: null, signal: null, endedByHost: false };
  // The run's own, so an agent held to its working copy needs no folder that anything else on the machine uses.
  const temporary = await mkdtemp(join(tmpdir(), "clarkcant-agent-")).catch(() => undefined);
  if (temporary === undefined) return notStarted;
  const discard = (): Promise<void> => rm(temporary, { recursive: true, force: true }).catch(() => undefined);
  const answer = input.hold?.(temporary);
  if (answer?.ok === false) {
    await discard();
    return { ...notStarted, refused: answer.why };
  }
  const hold = answer?.hold;
  let child: ChildProcess;
  try {
    child = start(input.executable, adapter.argv(launch), launch.cwd, {
      ...agentEnvironment(adapter, input.source), ...Object.fromEntries(TEMPORARY.map((name) => [name, temporary])),
    }, hold);
  } catch {
    hold?.release();
    await discard();
    return { ...notStarted, ...(hold === undefined ? {} : { refused: "not-held" as const }) };
  }
  let endedByHost = false;
  let heard = false;
  let linger: NodeJS.Timeout | undefined;
  const look = traceAgent(child);
  const channel = channelTo(child, () => {
    // It is about to go by itself, and with it what says which commands are its own.
    look();
    linger ??= setTimeout(() => {
      endedByHost = true;
      void stop();
    }, input.lingerMs ?? LINGER_MS);
  });
  const session = adapter.open(launch, channel, input.observer);
  let stopping: Promise<void> | undefined;
  const stop = (): Promise<void> => (stopping ??= stopAgentProcess(child, session, look));
  const lines = jsonLines((message) => {
    heard = true;
    session.receive(message);
  });
  child.stdout?.on("data", (chunk: Buffer) => {
    lines.push(chunk);
  });

  const exited = new Promise<Pick<AgentRunEnd, "started" | "exitCode" | "signal">>((resolve) => {
    child.once("error", () => {
      // Before a pid exists this is a start that failed; afterwards an exit still follows.
      if (child.pid === undefined) resolve({ started: false, exitCode: null, signal: null });
    });
    child.once("exit", (exitCode, signal) => {
      const done = (): void => {
        clearTimeout(drain);
        resolve({ started: true, exitCode, signal });
      };
      const drain = setTimeout(done, DRAIN_MS);
      child.once("close", done);
    });
  });
  if (child.pid !== undefined) {
    input.onStarted(child, session, stop);
    session.begin();
  }

  const exit = await exited;
  clearTimeout(linger);
  lines.end();
  session.ended();
  // The agent has gone. Anything it left running would go on writing in a working copy nobody owns, so a stop that is
  // still reaching what the agent started is waited for as well.
  if (exit.started) await (stopping ?? endTraced(child, look));
  child.stdout?.destroy();
  await discard();
  const settingsReplaced = hold?.release() ?? [];
  if (hold !== undefined && neverRan(exit.exitCode, heard)) return { ...notStarted, refused: "not-held" };
  const outcome = session.outcome();
  return { ...exit, endedByHost, ...(outcome === undefined ? {} : { outcome }), ...(settingsReplaced.length === 0 ? {} : { settingsReplaced }) };
}

/** The agent's own status commands, bounded in time and output, for a probe. With a hold they run held, as a session would. */
export function probeTools(adapter: CodingAgentAdapter, executable: AgentProgram, cwd: string, source?: NodeJS.ProcessEnv, hold?: AgentHold): AgentProbeTools {
  const env = agentEnvironment(adapter, source);
  const bounded = <T>(child: ChildProcess, work: (resolve: (value: T) => void, reject: (cause: Error) => void) => void): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const fail = (): void => {
        reject(new Error("the agent did not answer"));
      };
      const timer = setTimeout(fail, PROBE_MS);
      child.once("error", fail);
      work((value) => { clearTimeout(timer); resolve(value); }, (cause) => { clearTimeout(timer); reject(cause); });
    }).finally(() => stopTree(child));

  return {
    run(args) {
      const child = start(executable, args, cwd, env, hold);
      child.stdin?.end();
      let stdout = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        if (stdout.length < PROBE_OUTPUT_CHARS) stdout += chunk.toString("utf8");
      });
      return bounded(child, (resolve) => {
        child.once("close", (code) => { resolve({ code, stdout }); });
      });
    },
    exchange(args, talk) {
      const child = start(executable, args, cwd, env, hold);
      return bounded(child, (resolve, reject) => {
        const gone = (): void => { reject(new Error("the agent did not answer")); };
        const channel = channelTo(child, gone);
        const receive = talk(channel, (value) => { resolve(value); });
        const lines = jsonLines(receive);
        child.stdout?.on("data", (chunk: Buffer) => { lines.push(chunk); });
        child.once("close", gone);
      });
    },
  };
}
