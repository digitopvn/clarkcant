import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { sep } from "node:path";

import {
  CODING_AGENT_ACTIVITY_LIMITS as LIMITS,
  type CodingAgentPlan, type CodingAgentRunChanges, type CodingAgentToolKind, type CodingAgentToolStatus, type Instant,
} from "@clarkcant/contracts";
import { readChangedFiles } from "@clarkcant/project-work";
import { saveCodingAgentEntry, saveCodingAgentSnapshot, type CodingAgentEntryKind, type Database } from "@clarkcant/storage";

import { readable, redactPath, relativeTo } from "./activity-text.ts";
import { quotableWords } from "./agent-words.ts";
import type { AgentObserver, AgentPlanStep, AgentToolUpdate } from "./protocol.ts";

/**
 * Writing down what one run reports while it goes, and what its copy holds.
 *
 * Everything is redacted and bounded before it is stored. Nothing here can end or delay the run: what cannot be written
 * is left out, and nothing an agent did not report is filled in.
 */

/** Output kept in memory for one call, redacted and cut only when it is written. */
const RAW_OUTPUT = 32_000;
/** How often output that keeps coming is written. */
const OUTPUT_EVERY_MS = 750;
/** How often the copy is read while the run goes on, besides after each tool call. */
const CHANGES_EVERY_MS = 3_000;
const AFTER_CALL_MS = 300;
/** A copy that takes long to read is left alone for this many times as long, so the reading stays a small part of the work. */
const REST_PER_READ = 4;
const READ_CHANGES_MS = 10_000;

export interface RunActivity {
  observer: Pick<AgentObserver, "said" | "wondered" | "used" | "planned">;
  /** The last line of the latest thing it said, ready to be shown as a quote of it. Undefined while it said nothing. */
  lastWords(): string | undefined;
  /** Start looking at the copy while the agent works. */
  watch(): void;
  /** The process has ended: close what was left running, and read the copy a last time when the agent was started. */
  finish(started: boolean): Promise<void>;
}

interface Call {
  at: Instant;
  tool: CodingAgentToolKind;
  name: string;
  status: CodingAgentToolStatus;
  title?: string;
  target?: string;
  files?: string[];
  output: string;
  outputCut: boolean;
  exitCode?: number;
  durationMs?: number;
  endedAt?: Instant;
  /** The content last written, so that the same again is not a change. */
  written?: string;
  due?: NodeJS.Timeout;
}

const cut = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

/** The last of a long text, from the start of a line where there is one. */
function last(text: string, max: number): string {
  if (text.length <= max) return text;
  const tail = text.slice(text.length - max);
  const line = tail.indexOf("\n");
  return line >= 0 && line < tail.length - 1 ? tail.slice(line + 1) : tail;
}

export function recordRunActivity(input: {
  db: Database;
  runId: string;
  now: () => Instant;
  /** The folder the agent works in: what it names inside it is kept relative to it. */
  folder: string;
  /** The copy whose changes are read. Absent for a run that may change nothing. */
  copy?: { repoPath: string; baseSha: string; exclude: (path: string) => boolean };
}): RunActivity {
  const { db, runId, now, folder, copy } = input;
  let real = folder;
  try {
    real = realpathSync.native(folder);
  } catch {
    // Named as it was made, then.
  }
  // An agent may write a folder of this machine with either slash.
  const relative = relativeTo([folder, real, folder.replaceAll("\\", "/"), real.replaceAll("\\", "/")]);
  const text = (value: string): string => readable(relative(value)).trim();
  const filePath = (value: string): string => {
    const named = relative(value);
    return redactPath(sep === "\\" && !/^(?:[A-Za-z]:|[\\/])/u.test(named) ? named.replaceAll("\\", "/") : named);
  };
  const calls = new Map<string, Call>();
  let messages = 0;
  let quoted: string | undefined;
  let plan: { key: string; steps: CodingAgentPlan["steps"] } | undefined;
  let closed = false;
  let complained = false;

  const kept = (write: () => void): void => {
    if (!db.isOpen) return;
    try {
      write();
    } catch (cause) {
      if (complained) return;
      complained = true;
      process.stderr.write(`coding agent activity: run ${runId} could not be written down (${cause instanceof Error ? cause.message : String(cause)})\n`);
    }
  };
  const entry = (entryId: string, kind: CodingAgentEntryKind, document: Record<string, unknown>): void => {
    kept(() => { saveCodingAgentEntry(db, runId, { entryId, kind, document: JSON.stringify(document) }, LIMITS.entries); });
  };

  const message = (words: string, question: boolean): void => {
    if (closed) return;
    const said = text(words);
    if (said === "") return;
    // Taken from the whole message: what is stored below keeps its start, and the last line may be past that.
    if (!question) quoted = quotableWords(said) ?? quoted;
    const at = now();
    entry(`message:${String((messages += 1))}`, "message", {
      kind: "message", at, updatedAt: at, text: cut(said, LIMITS.message),
      ...(said.length > LIMITS.message ? { truncated: true } : {}), ...(question ? { question: true } : {}),
    });
  };

  /* The changed files. One read at a time; a request that comes during one is answered by one more after it. */
  let reading: Promise<void> | undefined;
  let again = false;
  let lastChanges: string | undefined;
  let poll: NodeJS.Timeout | undefined;
  let soon: NodeJS.Timeout | undefined;
  let restUntil = 0;
  const readCopy = async (final: boolean): Promise<void> => {
    if (copy === undefined) return;
    const found = await readChangedFiles({
      repoPath: copy.repoPath, path: folder, baseSha: copy.baseSha, limit: LIMITS.changedFiles, exclude: copy.exclude,
      signal: AbortSignal.timeout(READ_CHANGES_MS),
    }).catch(() => undefined);
    // What could not be read keeps what was read before, which says when that was and that it is not the last one.
    if (found === undefined) return;
    const files = found.files.map((file) => ({ ...file, path: cut(redactPath(file.path), LIMITS.path) }));
    const content = {
      files, fileCount: found.fileCount, added: found.added, removed: found.removed, truncated: found.fileCount > files.length, final,
    };
    const key = JSON.stringify(content);
    if (key === lastChanges) return;
    lastChanges = key;
    const changes: CodingAgentRunChanges = { ...content, observedAt: now() };
    kept(() => { saveCodingAgentSnapshot(db, runId, "changes", JSON.stringify(changes)); });
  };
  const look = (): void => {
    if (closed || copy === undefined) return;
    if (reading !== undefined) {
      again = true;
      return;
    }
    const from = Date.now();
    reading = readCopy(false).finally(() => {
      reading = undefined;
      restUntil = Date.now() + REST_PER_READ * (Date.now() - from);
      if (again) {
        again = false;
        lookSoon();
      }
    });
  };
  const lookSoon = (): void => {
    if (closed || copy === undefined || soon !== undefined) return;
    soon = setTimeout(() => {
      soon = undefined;
      look();
    }, Math.max(AFTER_CALL_MS, restUntil - Date.now()));
    soon.unref();
  };

  const write = (key: string, call: Call): void => {
    clearTimeout(call.due);
    delete call.due;
    // Until the call has ended, only whole lines: half a secret is not yet the shape of one.
    const open = call.status === "running" || call.status === "unknown";
    const output = text(open ? call.output.slice(0, call.output.lastIndexOf("\n") + 1) : call.output);
    const shown = last(output, LIMITS.output);
    const content = {
      kind: "tool", tool: call.tool, name: call.name, status: call.status, at: call.at,
      ...(call.title === undefined ? {} : { title: call.title }),
      ...(call.target === undefined ? {} : { target: call.target }),
      ...(call.files === undefined ? {} : { files: call.files }),
      ...(shown === "" ? {} : { output: shown }),
      ...(shown !== "" && (call.outputCut || output.length > shown.length) ? { outputTruncated: true } : {}),
      ...(call.exitCode === undefined ? {} : { exitCode: call.exitCode }),
      ...(call.durationMs === undefined ? {} : { durationMs: call.durationMs }),
      ...(call.endedAt === undefined ? {} : { endedAt: call.endedAt }),
    };
    const same = JSON.stringify(content);
    if (same === call.written) return;
    call.written = same;
    entry(key, "tool", { ...content, updatedAt: now() });
  };

  const hold = (call: Call, output: string): void => {
    call.outputCut ||= output.length > RAW_OUTPUT;
    // Cut at a line, so that what is left never starts inside a word that was a secret.
    call.output = last(output, RAW_OUTPUT);
  };

  const used = (update: AgentToolUpdate): void => {
    if (closed) return;
    const key = update.id.length <= 150 ? `tool:${update.id}` : `tool:${createHash("sha256").update(update.id).digest("hex")}`;
    const known = calls.get(key);
    const call: Call = known ?? { at: now(), tool: update.tool, name: "", status: "running", output: "", outputCut: false };
    call.tool = update.tool;
    // An identifier, not prose: the broad shapes would take ordinary names with them.
    call.name = cut(redactPath(update.name).trim() || "tool", LIMITS.toolName);
    const title = update.title === undefined ? "" : text(update.title);
    if (title !== "") call.title = cut(title, LIMITS.title);
    const target = update.target === undefined ? "" : text(update.target);
    if (target !== "") call.target = cut(target, LIMITS.target);
    const files = (update.files ?? []).map(filePath).filter((file) => file !== "");
    if (files.length > 0) call.files = files.slice(0, LIMITS.files).map((file) => cut(file, LIMITS.path));
    if (update.output !== undefined) hold(call, update.output);
    if (update.outputDelta !== undefined) hold(call, call.output + update.outputDelta);
    if (update.exitCode !== undefined) call.exitCode = update.exitCode;
    if (update.durationMs !== undefined) call.durationMs = Math.round(update.durationMs);
    if (update.status !== undefined) call.status = update.status;
    calls.set(key, call);
    if (call.status !== "running") {
      call.endedAt = now();
      write(key, call);
      calls.delete(key);
      lookSoon();
    } else if (known !== undefined && update.outputDelta !== undefined) {
      call.due ??= setTimeout(() => { write(key, call); }, OUTPUT_EVERY_MS);
      call.due.unref();
    } else {
      write(key, call);
    }
  };

  const planned = (steps: readonly AgentPlanStep[]): void => {
    if (closed) return;
    const named = steps.map((step) => ({ text: cut(text(step.text), LIMITS.planStep), status: step.status })).filter((step) => step.text !== "");
    const key = JSON.stringify(named);
    if (key === plan?.key || (plan === undefined && named.length === 0)) return;
    const at = now();
    const before = new Map((plan?.steps ?? []).map((step) => [step.text, step]));
    const timed: CodingAgentPlan["steps"] = named.slice(0, LIMITS.planSteps).map((step) => {
      const earlier = before.get(step.text);
      const startedAt = step.status === "pending" ? undefined : earlier?.startedAt ?? (step.status === "in-progress" ? at : undefined);
      const completedAt = step.status === "completed" ? earlier?.completedAt ?? at : undefined;
      return { ...step, ...(startedAt === undefined ? {} : { startedAt }), ...(completedAt === undefined ? {} : { completedAt }) };
    });
    plan = { key, steps: timed };
    const document: CodingAgentPlan = { steps: timed, updatedAt: at, ...(named.length > timed.length ? { truncated: true } : {}) };
    kept(() => { saveCodingAgentSnapshot(db, runId, "plan", JSON.stringify(document)); });
  };

  return {
    observer: {
      said: (words) => { message(words, false); },
      wondered: (question) => { message(question, true); },
      used,
      planned,
    },
    lastWords: () => quoted,
    watch() {
      if (closed || copy === undefined || poll !== undefined) return;
      poll = setInterval(() => {
        // A run can outlast the node's store, and then there is nowhere to put what would be read.
        if (!db.isOpen) clearInterval(poll);
        else if (reading === undefined && Date.now() >= restUntil) look();
      }, CHANGES_EVERY_MS);
      poll.unref();
    },
    async finish(started) {
      if (closed) return;
      closed = true;
      clearInterval(poll);
      clearTimeout(soon);
      for (const [key, call] of calls) {
        // Nobody said how it ended, and nothing runs it now.
        call.status = "unknown";
        call.endedAt = now();
        write(key, call);
      }
      calls.clear();
      again = false;
      await reading;
      // A node that is closing has nowhere to put it, and nobody to wait on the read.
      if (started && db.isOpen) await readCopy(true);
    },
  };
}
