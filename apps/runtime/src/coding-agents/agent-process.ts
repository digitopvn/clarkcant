import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { noteStarted, stopTree } from "../process-tree.ts";
import { workerEnvironment } from "../worker-process.ts";
import { jsonLines } from "./json-lines.ts";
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
  for (const name of adapter.settingsVariables) {
    const value = source[name];
    if (value !== undefined && value !== "") env[name] = value;
  }
  return { ...env, ...adapter.environment };
}

function start(executable: string, args: readonly string[], cwd: string, env: Record<string, string>): ChildProcess {
  const child = spawn(executable, [...args], {
    cwd, env,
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
  executable: string;
  launch: AgentLaunch;
  observer: AgentObserver;
  /** The process exists, and its session can take guidance from now until it ends. */
  onStarted: (child: ChildProcess, session: AgentSession) => void;
  source?: NodeJS.ProcessEnv;
  lingerMs?: number;
}): Promise<AgentRunEnd> {
  const { adapter, launch } = input;
  // The run's own, so an agent held to its working copy needs no folder that anything else on the machine uses.
  const temporary = await mkdtemp(join(tmpdir(), "clarkcant-agent-")).catch(() => undefined);
  if (temporary === undefined) return { started: false, exitCode: null, signal: null, endedByHost: false };
  const child = start(input.executable, adapter.argv(launch), launch.cwd, {
    ...agentEnvironment(adapter, input.source), ...Object.fromEntries(TEMPORARY.map((name) => [name, temporary])),
  });
  let endedByHost = false;
  let linger: NodeJS.Timeout | undefined;
  const channel = channelTo(child, () => {
    linger ??= setTimeout(() => {
      endedByHost = true;
      void stopTree(child);
    }, input.lingerMs ?? LINGER_MS);
  });
  const session = adapter.open(launch, channel, input.observer);
  const lines = jsonLines((message) => {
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
    input.onStarted(child, session);
    session.begin();
  }

  const exit = await exited;
  clearTimeout(linger);
  lines.end();
  session.ended();
  // The agent has gone. Anything it left running in its group would go on writing in a working copy nobody owns.
  if (exit.started) await stopTree(child);
  child.stdout?.destroy();
  await rm(temporary, { recursive: true, force: true }).catch(() => undefined);
  const outcome = session.outcome();
  return { ...exit, endedByHost, ...(outcome === undefined ? {} : { outcome }) };
}

/** The agent's own status commands, bounded in time and output, for a probe. */
export function probeTools(adapter: CodingAgentAdapter, executable: string, cwd: string, source?: NodeJS.ProcessEnv): AgentProbeTools {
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
      const child = start(executable, args, cwd, env);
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
      const child = start(executable, args, cwd, env);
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
