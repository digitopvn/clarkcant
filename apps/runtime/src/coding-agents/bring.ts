import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  runIdSchema, taskIdSchema,
  type CodingAgentChange, type CodingAgentChangesResponse, type GitObservationBinding, type MovedCodingAgentChanges,
} from "@clarkcant/contracts";
import { acquireLease, decideExecution, readExecutionPolicy, releaseLease } from "@clarkcant/core";
import {
  inspectionGit, pinnedCheckoutLocation, planBringing, planTakingOut, settleBrought, writeBrought,
  type BroughtFile, type FileState, type PlannedFile,
} from "@clarkcant/project-work";
import { appendAuditEvent, codingAgentRunForTask, getTask } from "@clarkcant/storage";

import { agentRunBinding, checkGitObservation } from "../git-observation.ts";
import { verifiedLocalCheckout } from "../scheduled-project-scope.ts";
import type { NodeServices } from "../services.ts";
import { isInUse } from "./kept-copies.ts";
import { codingAgentOf } from "./task-scope.ts";

/**
 * Putting a coding agent's finished work into the project folder the person works in, and taking it out again.
 *
 * An agent writes in a copy of its own, so its work does nothing for the person until it is in their folder. It goes in
 * at exactly the revision that was shown, all of it or some of the files, uncommitted, and beside whatever the person
 * changed meanwhile. What was put in is kept in this node's data, so that it, and nothing else, can be taken out later,
 * also after a restart or once the copy has gone.
 */

type Services = Pick<NodeServices, "runtime" | "conductor" | "projects">;

/** Whether the person pressed it themselves. In a conversation a model made the call for them. */
export type BroughtBy = "person" | "conversation";

const MOVE_MS = 60_000;
/** How long what was put in can still be taken out. It holds file contents, so it is not kept for good. */
const KEPT_MS = 30 * 24 * 60 * 60_000;
/** One change to a project at a time: two that read the same files would each undo the other. */
const moving = new Map<string, Promise<unknown>>();

interface Target {
  conversationId: string;
  checkoutTaskId: string;
  agent: string;
  project: string;
  repoPath: string;
  copy: string | undefined;
  baseSha: string;
}

function targetOf(services: Services, taskId: string, binding: GitObservationBinding): Target | undefined {
  const { runtime: { db, dataDir }, projects } = services;
  const task = getTask(db, taskId);
  const work = task && codingAgentOf(task);
  if (task === undefined || work === undefined || work.review !== undefined || !isDeepStrictEqual(agentRunBinding(services, taskId), binding)) return undefined;
  const project = verifiedLocalCheckout(projects, work.pinnedBranch.projectId);
  if (project === undefined || project.path !== task.resources?.[0]?.path) return undefined;
  const checkoutTaskId = work.continues?.checkoutTaskId ?? task.taskId;
  const copy = pinnedCheckoutLocation({
    repoPath: project.path, taskId: checkoutTaskId, worktreesDir: join(dataDir, "worktrees"), pinnedBranch: work.pinnedBranch, freshAt: work.head,
  })?.path;
  return {
    conversationId: task.conversationId, checkoutTaskId, agent: codingAgentRunForTask(db, taskId)?.runtimeName ?? work.runtimeId,
    project: project.name, repoPath: project.path, copy, baseSha: work.head,
  };
}

/** What the person calls the agent whose run this is. */
export function agentNameOf(services: Pick<Services, "runtime">, taskId: string): string {
  return codingAgentRunForTask(services.runtime.db, taskId)?.runtimeName ?? "The agent";
}

/** Whether these changes can be put into the project at all, for a page that offers it. */
export function canBringIn(services: Services, taskId: string, binding: GitObservationBinding): boolean {
  try {
    return targetOf(services, taskId, binding)?.copy !== undefined;
  } catch {
    return false;
  }
}

const recordsOf = (services: Services): string => join(services.runtime.dataDir, "brought-changes");
const recordFile = (services: Services, { checkoutTaskId }: Target): string => join(recordsOf(services), `${checkoutTaskId}.json`);

const stored = (state: FileState): [string, boolean] | null => state === null ? null : [state.bytes.toString("base64"), state.executable];
const restored = (value: unknown): FileState => {
  if (value === null) return null;
  const [bytes, executable] = value as [string, boolean];
  if (typeof bytes !== "string" || typeof executable !== "boolean") throw new Error("Unreadable record");
  return { bytes: Buffer.from(bytes, "base64"), executable };
};

interface KeptFile { path: string; before: unknown; after: unknown; given: unknown }
const kept = (files: readonly BroughtFile[]): KeptFile[] =>
  files.map(({ path, before, after, given }) => ({ path, before: stored(before), after: stored(after), given: stored(given) }));
const read = (files: readonly KeptFile[]): BroughtFile[] =>
  files.map(({ path, before, after, given }) => ({ path, before: restored(before), after: restored(after), given: restored(given) }));

/** The record of what was put in, and of what that was to replace. Throws when it was kept and cannot be read: then nobody can say. */
function recordOf(services: Services, target: Target): { files: BroughtFile[]; replaced: BroughtFile[] } {
  let text: string;
  try {
    text = readFileSync(recordFile(services, target), "utf8");
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return { files: [], replaced: [] };
    throw cause;
  }
  const { version, repoPath, files, replaced = [] } = JSON.parse(text) as { version: unknown; repoPath: unknown; files: KeptFile[]; replaced?: KeptFile[] };
  if (version !== 1 || repoPath !== target.repoPath) throw new Error("Unreadable record");
  return { files: read(files), replaced: read(replaced) };
}

/** What was put into this project from this copy, also when this node stopped while it was putting in a later version. */
async function broughtBefore(services: Services, target: Target): Promise<BroughtFile[]> {
  const { files, replaced } = recordOf(services, target);
  return settleBrought(target.repoPath, files, replaced);
}

/** `replaced`: what `files` are about to take the place of, until they are written. */
function keep(services: Services, target: Target, files: readonly BroughtFile[], replaced: readonly BroughtFile[] = []): void {
  const file = recordFile(services, target);
  if (files.length === 0) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(recordsOf(services), { recursive: true, mode: 0o700 });
  const draft = `${file}.tmp`;
  writeFileSync(draft, JSON.stringify({
    version: 1, repoPath: target.repoPath, files: kept(files), ...(replaced.length === 0 ? {} : { replaced: kept(replaced) }),
  }), { mode: 0o600 });
  renameSync(draft, file);
}

async function dropOldRecords(services: Services): Promise<void> {
  const folder = recordsOf(services);
  for (const name of await readdir(folder).catch((): string[] => [])) {
    const info = await stat(join(folder, name)).catch(() => undefined);
    if (info !== undefined && Date.now() - info.mtimeMs > KEPT_MS) await rm(join(folder, name), { force: true });
  }
}

/** Whether anything from this run's copy is in the project now, as far as this node put it there. */
export function isBroughtIn(services: Services, taskId: string, binding: GitObservationBinding): boolean {
  try {
    const target = targetOf(services, taskId, binding);
    return target !== undefined && recordOf(services, target).files.length > 0;
  } catch {
    return false;
  }
}

const listed = (files: readonly PlannedFile[]): CodingAgentChange[] => files.map(({ path, change, state, why, renamedFrom, renamedTo }) => ({
  path, change, state, ...(why === undefined ? {} : { why }), ...(renamedFrom === undefined ? {} : { renamedFrom }), ...(renamedTo === undefined ? {} : { renamedTo }),
}));
const inTheWay = ({ state }: PlannedFile): boolean => state === "conflict" || state === "unsupported";

async function folderOf({ project, repoPath }: Target, signal: AbortSignal): Promise<{ project: string; branch?: string }> {
  const branch = await inspectionGit(["symbolic-ref", "--quiet", "--short", "HEAD"], repoPath, signal).catch(() => undefined);
  return { project, ...(branch === undefined || branch === "" ? {} : { branch }) };
}

/** The changes of one finished run, each against the project folder as it is now. Writes nothing. */
export async function readAgentChanges(services: Services, taskId: string, binding: GitObservationBinding): Promise<CodingAgentChangesResponse> {
  const signal = AbortSignal.timeout(MOVE_MS);
  try {
    const target = targetOf(services, taskId, binding);
    if (target?.copy === undefined) return { status: "unavailable" };
    if (isInUse(services, target.checkoutTaskId)) return { status: "busy" };
    const seen = await checkGitObservation(services, taskId, binding);
    if (seen.status === "unavailable") return { status: "unavailable" };
    const earlier = await broughtBefore(services, target);
    const plan = await planBringing({ repoPath: target.repoPath, copy: target.copy, baseSha: target.baseSha, earlier, signal });
    if (plan === undefined) return { status: "too-large" };
    return {
      status: "available", ...await folderOf(target, signal), headSha: seen.headSha, digest: seen.digest, files: listed(plan), brought: earlier.length,
    };
  } catch {
    return { status: "unavailable" };
  }
}

/** Put exactly that revision into the project folder, all of it or the files named. */
export async function bringAgentChanges(
  services: Services, taskId: string,
  { binding, headSha, digest, files }: { binding: GitObservationBinding; headSha: string; digest: string; files?: readonly string[] | undefined }, by: BroughtBy,
): Promise<MovedCodingAgentChanges> {
  return oneAtATime(services, taskId, binding, by, async (target, signal) => {
    const { copy, checkoutTaskId, repoPath, baseSha } = target;
    if (copy === undefined) return { status: "unavailable" };
    const { conductor, runtime: { db } } = services;
    // Taken as a run takes it, so that no agent starts in the copy while it is read.
    const coordination = { db, nodeId: conductor.nodeId, now: conductor.now, newId: conductor.newId };
    const lease = acquireLease(coordination, {
      resourceNodeId: conductor.nodeId, resourceId: `worktree:${checkoutTaskId}`, resourceKind: "worktree",
      holderRunId: runIdSchema.parse(conductor.newId("run")), holderTaskId: taskIdSchema.parse(taskId), ttlMs: MOVE_MS + 30_000,
    });
    if (!lease.ok) return { status: "busy" };
    try {
      if (isInUse(services, checkoutTaskId, lease.lease.leaseId)) return { status: "busy" };
      const asked = async (): Promise<boolean> => {
        const now = await checkGitObservation(services, taskId, binding);
        return now.status !== "unavailable" && now.headSha === headSha && now.digest === digest;
      };
      if (!await asked()) return { status: "changed" };
      const earlier = await broughtBefore(services, target);
      const plan = await planBringing({ repoPath, copy, baseSha, earlier, signal });
      if (plan === undefined) return { status: "too-large" };
      // What was read is what was shown, and not something written into the copy while it was being read.
      if (!await asked()) return { status: "changed" };
      if (files !== undefined && files.some((file) => !plan.some(({ path }) => path === file))) return { status: "changed" };
      // A new name is one change: asked for by either side of it, both go in, never leaving two copies or none.
      const wanted = files === undefined ? plan
        : plan.filter(({ path, renamedFrom, renamedTo }) => [path, renamedFrom, renamedTo].some((one) => one !== undefined && files.includes(one)));
      const blocked = wanted.filter(inTheWay);
      if (blocked.length > 0) return { status: "conflict", ...await folderOf(target, signal), files: listed(blocked) };
      const written = wanted.filter(({ state }) => state !== "same");
      if (written.length === 0) return { status: "nothing" };
      const put = new Map(earlier.map((file) => [file.path, file]));
      for (const { brought } of written) if (brought !== undefined) put.set(brought.path, brought);
      // Kept before anything is written: a node that stops in between still knows what it was putting in.
      keep(services, target, [...put.values()], earlier);
      const outcome = await writeBrought(repoPath, written);
      if (outcome !== "written") {
        keep(services, target, earlier);
        return { status: outcome };
      }
      try {
        keep(services, target, await settleBrought(repoPath, [...put.values()], []));
      } catch {
        // The record made before the writing says the same, and is settled whenever it is read.
      }
      await dropOldRecords(services);
      return { status: "done", ...await folderOf(target, signal), files: listed(written), left: [] };
    } finally {
      if (db.isOpen) releaseLease(coordination, lease.lease.leaseId);
    }
  });
}

/** Take out what was put in from this copy. What the person changed since so that it no longer fits stays, and is named. */
export async function takeOutAgentChanges(services: Services, taskId: string, binding: GitObservationBinding, by: BroughtBy): Promise<MovedCodingAgentChanges> {
  return oneAtATime(services, taskId, binding, by, async (target, signal) => {
    const earlier = await broughtBefore(services, target);
    if (earlier.length === 0) return { status: "nothing" };
    const plan = await planTakingOut(target.repoPath, earlier, signal);
    const left = plan.filter(inTheWay);
    const going = plan.filter((file) => !inTheWay(file));
    if (going.length === 0) return { status: "conflict", ...await folderOf(target, signal), files: listed(left) };
    const outcome = await writeBrought(target.repoPath, going);
    if (outcome !== "written") return { status: outcome };
    keep(services, target, earlier.filter(({ path }) => left.some((file) => file.path === path)));
    const written = going.filter(({ state }) => state !== "same");
    if (written.length === 0 && left.length === 0) return { status: "nothing" };
    return { status: "done", ...await folderOf(target, signal), files: listed(written), left: listed(left) };
  });
}

/** The person's policy, one change to a project at a time, and a line in the audit for each that was made. */
async function oneAtATime(
  services: Services, taskId: string, binding: GitObservationBinding, by: BroughtBy,
  work: (target: Target, signal: AbortSignal) => Promise<MovedCodingAgentChanges>,
): Promise<MovedCodingAgentChanges> {
  const { conductor, runtime: { db, identity } } = services;
  let target: Target | undefined;
  try {
    target = targetOf(services, taskId, binding);
  } catch {
    return { status: "unavailable" };
  }
  if (target === undefined) return { status: "unavailable" };
  const decision = decideExecution({
    policy: readExecutionPolicy(conductor, identity.ownerPrincipalId), intent: { kind: "interactive" },
    action: { kind: "effect", category: "local-write", operationDigest: `sha256:bring:${taskId}:${binding.digest}` },
  });
  // A policy that asks is answered by the person's own press, and by nothing a model says for them.
  if (decision.kind === "deny" || (decision.kind === "ask" && by !== "person")) return { status: "refused" };
  const { repoPath, agent, project } = target;
  const mine = target;
  const turn = (moving.get(repoPath) ?? Promise.resolve()).then(() => work(mine, AbortSignal.timeout(MOVE_MS))).catch((): MovedCodingAgentChanges => ({ status: "failed" }));
  moving.set(repoPath, turn);
  const outcome = await turn;
  if (moving.get(repoPath) === turn) moving.delete(repoPath);
  if (outcome.status === "done" && db.isOpen) {
    appendAuditEvent(db, {
      auditId: conductor.newId("audit"), principalId: identity.ownerPrincipalId, nodeId: conductor.nodeId, kind: "interaction",
      summary: `task ${taskId}: ${String(outcome.files.length)} files changed by ${agent} written to or taken out of the folder of ${project}`,
      outcome: "done", ref: taskId, at: conductor.now(),
    });
  }
  return outcome;
}
