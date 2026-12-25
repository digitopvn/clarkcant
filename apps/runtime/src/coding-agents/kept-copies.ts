import { createHash } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import { lstat, readdir, rm } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

import {
  codingAgentCopyHoldsWork, runIdSchema, taskIdSchema,
  type CodingAgentCopiesResponse, type CodingAgentCopy, type Instant,
} from "@clarkcant/contracts";
import { acquireLease, releaseLease } from "@clarkcant/core";
import { discardKeptWorktree, readKeptWorktree, removeEmptyTaskFolder } from "@clarkcant/project-work";
import { type Database, appendAuditEvent, codingAgentCopiesOf, getTask, lastCodingAgentRunIn, listActiveTasks, oneRow } from "@clarkcant/storage";

import type { NodeServices } from "../services.ts";
import { cachesOfCopy, removeCachesOfCopy } from "./copy-caches.ts";
import { CODING_AGENT_TASK_PREFIX, codingAgentOf } from "./task-scope.ts";

/**
 * The copies that coding agents worked in and that are still on this machine.
 *
 * What an agent wrote is only in its copy until somebody brings it into the project, so a copy stays until the person
 * removes it. They are found on disk: that is where they take up space, and a copy outlives the conversation it was made
 * for. What the records still say about one, such as what it was for, is added to that.
 */

type Services = Pick<NodeServices, "runtime" | "conductor">;

const MAX_LISTED = 200;
const READ_AT_ONCE = 4;
/** How long one copy may take to read. One that takes longer is listed as one that could not be read. */
const READ_MS = 15_000;
/** The most files counted in one copy. */
const MAX_COUNTED = 40_000;
const REMOVE_MS = 60_000;

/**
 * A folder named as this node names a coding agent's task. The prefix is read when asked and not as this module loads:
 * the module that declares it and this one import each other by way of others, so it may not be there yet.
 */
const isTaskFolder = (name: string): boolean => name.startsWith(CODING_AGENT_TASK_PREFIX) && /^[0-9a-f]{64}$/u.test(name.slice(CODING_AGENT_TASK_PREFIX.length));
/** Absolute even where the node was given its data folder relative to where it was started: it is shown, opened and handed to Git. */
const worktreesOf = (dataDir: string): string => resolve(dataDir, "worktrees");

/** Where the copy of one task is, when it is there. A link is not followed: nothing this node made is one. */
function copyAt(dataDir: string, copyId: string): string | undefined {
  const folder = join(worktreesOf(dataDir), copyId);
  try {
    if (!isTaskFolder(copyId) || !lstatSync(folder).isDirectory()) return undefined;
    const inside = readdirSync(folder, { withFileTypes: true });
    const [only] = inside;
    if (only === undefined) return undefined;
    // An agent has one copy, in a folder of its own. Anything else is what is left of one, and is shown as a whole.
    return inside.length === 1 && only.isDirectory() ? join(folder, only.name) : folder;
  } catch {
    return undefined;
  }
}

/** How many copies this conversation's agents left on this machine. Reads no Git, so a deletion can ask while it decides. */
export function copiesOfConversation(db: Database, dataDir: string, conversationId: string): number {
  return codingAgentCopiesOf(db, conversationId).filter((copyId) => copyAt(dataDir, copyId) !== undefined).length;
}

/** Where one copy is, for opening it. */
export function keptCopyPath({ runtime }: Services, copyId: string): string | undefined {
  return copyAt(runtime.dataDir, copyId);
}

export async function listKeptCopies(services: Services): Promise<CodingAgentCopiesResponse> {
  const { dataDir } = services.runtime;
  const names = await readdir(worktreesOf(dataDir)).catch((): string[] => []);
  const found = names.flatMap((copyId) => {
    const path = copyAt(dataDir, copyId);
    const madeAt = path && lstatSync(join(worktreesOf(dataDir), copyId), { throwIfNoEntry: false })?.mtimeMs;
    return path === undefined || madeAt === undefined ? [] : [{ copyId, path, madeAt: Number(madeAt) }];
  }).sort((a, b) => b.madeAt - a.madeAt);
  const listed = found.slice(0, MAX_LISTED);
  const copies: CodingAgentCopy[] = [];
  for (let at = 0; at < listed.length; at += READ_AT_ONCE) {
    copies.push(...await Promise.all(listed.slice(at, at + READ_AT_ONCE).map(({ copyId, path }) => readCopy(services, copyId, path))));
  }
  copies.sort((a, b) => (b.changedAt ?? "").localeCompare(a.changedAt ?? ""));
  return { copies, omitted: found.length - listed.length };
}

/** The end of a long name says the most. */
const shortened = (name: string): string => (name.length > 200 ? `…${name.slice(-199)}` : name);

async function readCopy(services: Services, copyId: string, path: string): Promise<CodingAgentCopy> {
  const { runtime: { db } } = services;
  const signal = AbortSignal.timeout(READ_MS);
  const [holds, size, caches] = await Promise.all([
    readKeptWorktree(path, signal).catch(() => undefined), measure(path, signal), measure(cachesOfCopy(worktreesOf(services.runtime.dataDir), copyId), signal, true),
  ]);
  const task = getTask(db, copyId);
  const run = lastCodingAgentRunIn(db, copyId);
  const project = holds === undefined ? basename(path).replace(/-[0-9a-f]{8}$/u, "") : basename(holds.repoPath);
  return {
    copyId: taskIdSchema.parse(copyId), project, path, inUse: isInUse(services, copyId),
    ...(task === undefined ? {} : { goal: task.goal.slice(0, 300) }),
    ...(run === undefined ? {} : { agent: run.runtimeName }),
    // Its package caches go with it, so they count towards what removing it frees.
    bytes: size.bytes + caches.bytes, bytesExact: size.exact && caches.exact,
    ...(size.changedAt === undefined ? {} : { changedAt: size.changedAt }),
    ...(holds === undefined ? {} : {
      ...(holds.branch === undefined ? {} : { branch: holds.branch }),
      onlyHere: {
        files: holds.files, commits: holds.commits, ignored: holds.ignored,
        ...(holds.ignoredWork.length === 0 ? {} : { ignoredWork: { count: holds.ignoredWork.length, names: holds.ignoredWork.slice(0, 5).map(shortened) } }),
      },
    }),
    // How far a count got before its time was up differs from one look to the next, and is no change to the copy.
    digest: holds?.digest ?? createHash("sha256").update(JSON.stringify([path, size.exact ? size : null])).digest("hex"),
  };
}

/** An agent runs in it, the work it was made for is not over, or work that goes on in it is still to start. */
export function isInUse({ runtime: { db }, conductor }: Services, copyId: string, mine?: string): boolean {
  const run = lastCodingAgentRunIn(db, copyId);
  if (run !== undefined && run.endedAt === undefined) return true;
  const held = oneRow<{ lease_id: string }>(
    db, "SELECT lease_id FROM leases WHERE resource_id = ? AND resource_kind = 'worktree' AND released_at IS NULL AND expires_at > ? AND lease_id IS NOT ?",
    `worktree:${copyId}`, conductor.now(), mine ?? null,
  );
  if (held !== undefined) return true;
  const task = getTask(db, copyId);
  // One whose end nobody heard of is over as far as its copy goes: nothing of it is running any more.
  return task !== undefined && listActiveTasks(db, task.conversationId).some((other) =>
    other.state !== "uncertain" && (other.taskId === copyId || codingAgentOf(other)?.continues?.checkoutTaskId === copyId));
}

async function measure(path: string, signal: AbortSignal, mayBeAbsent = false): Promise<{ bytes: number; exact: boolean; changedAt?: Instant }> {
  let bytes = 0;
  let counted = 0;
  let latest = 0;
  let exact = true;
  if (mayBeAbsent && lstatSync(path, { throwIfNoEntry: false }) === undefined) return { bytes, exact };
  const folders = [path];
  for (let here = folders.pop(); here !== undefined; here = folders.pop()) {
    const folder = here;
    if (signal.aborted || counted >= MAX_COUNTED) {
      exact = false;
      break;
    }
    try {
      const names = await readdir(folder);
      const some = names.slice(0, MAX_COUNTED - counted);
      if (some.length < names.length) exact = false;
      counted += some.length;
      latest = Math.max(latest, (await lstat(folder)).mtimeMs);
      for (const [index, info] of (await Promise.all(some.map((name) => lstat(join(folder, name)).catch(() => undefined)))).entries()) {
        if (info === undefined) continue;
        if (info.isDirectory()) folders.push(join(folder, some[index] ?? ""));
        else bytes += info.size;
        latest = Math.max(latest, info.mtimeMs);
      }
    } catch {
      exact = false;
    }
  }
  // A file can carry any date. One that is still to come says nothing about when somebody worked here.
  return { bytes, exact, ...(latest === 0 ? {} : { changedAt: new Date(Math.min(latest, Date.now())).toISOString() as Instant }) };
}

export type RemovedCopy =
  | { ok: true; copy: CodingAgentCopy }
  | { ok: false; code: "COPY_NOT_FOUND" | "COPY_IN_USE" | "COPY_CHANGED" | "COPY_HOLDS_WORK" | "COPY_NOT_REMOVED" };

/**
 * Remove one copy, because the person asked for that copy as they saw it.
 *
 * Nobody else may start in it meanwhile, so it is taken the way a run takes it. What it holds is read once more under
 * that, and a copy that is not what the person was shown stays: they agreed to lose what was there then.
 */
export async function removeKeptCopy(services: Services, copyId: string, agreed: { digest: string; discard: boolean }): Promise<RemovedCopy> {
  const { runtime: { db, dataDir, identity }, conductor } = services;
  const path = copyAt(dataDir, copyId);
  if (path === undefined) return { ok: false, code: "COPY_NOT_FOUND" };
  const coordination = { db, nodeId: conductor.nodeId, now: conductor.now, newId: conductor.newId };
  const lease = acquireLease(coordination, {
    resourceNodeId: conductor.nodeId, resourceId: `worktree:${copyId}`, resourceKind: "worktree",
    holderRunId: runIdSchema.parse(conductor.newId("run")), holderTaskId: taskIdSchema.parse(copyId), ttlMs: READ_MS + REMOVE_MS + 30_000,
  });
  if (!lease.ok) return { ok: false, code: "COPY_IN_USE" };
  const { leaseId } = lease.lease;
  try {
    if (isInUse(services, copyId, leaseId)) return { ok: false, code: "COPY_IN_USE" };
    const copy = await readCopy(services, copyId, path);
    if (copy.digest !== agreed.digest) return { ok: false, code: "COPY_CHANGED" };
    if (codingAgentCopyHoldsWork(copy) && !agreed.discard) return { ok: false, code: "COPY_HOLDS_WORK" };
    const { onlyHere } = copy;
    let removed = await discardKeptWorktree(path, AbortSignal.timeout(REMOVE_MS)).then(() => true, () => false);
    if (!removed && onlyHere === undefined) {
      // Its project has gone, or no longer knows it, so there is nobody but this node to take it away.
      removed = await rm(join(worktreesOf(dataDir), copyId), { recursive: true, force: true, maxRetries: 3 }).then(() => true, () => false);
    }
    await removeEmptyTaskFolder({ worktreesDir: worktreesOf(dataDir), taskId: copyId });
    removeCachesOfCopy(worktreesOf(dataDir), copyId);
    const held = onlyHere === undefined ? "what it held could not be read"
      : `${String(onlyHere.files)} files and ${String(onlyHere.commits)} commits only there` +
        (onlyHere.ignoredWork === undefined ? "" : `, and ${String(onlyHere.ignoredWork.count)} files or folders Git ignores`);
    appendAuditEvent(db, {
      auditId: conductor.newId("audit"), principalId: identity.ownerPrincipalId, nodeId: conductor.nodeId, kind: "interaction",
      summary: `the copy a coding agent worked in ${removed ? "was removed" : "could not be removed"} (${held})`,
      outcome: removed ? "done" : "failed", ref: copyId, at: conductor.now(),
    });
    return removed ? { ok: true, copy: { ...copy, inUse: false } } : { ok: false, code: "COPY_NOT_REMOVED" };
  } finally {
    releaseLease(coordination, leaseId);
  }
}
