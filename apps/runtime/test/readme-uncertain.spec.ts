import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { digestSchema, nodeIdSchema, nowInstant, principalIdSchema, taskIdSchema } from "@clarkcant/contracts";
import { acquireLease, advanceResolving, applyTaskEvent, createTask, releaseLease, settleDispatchedTask } from "@clarkcant/core";
import { CONTROLLED_CODE_TASK, ensureManagedWorktree, prepareReadmeGallery } from "@clarkcant/project-work";
import { createConversation, effectsForTask, getTask, inTransaction, taskEventDocuments } from "@clarkcant/storage";
import { afterEach, expect } from "vitest";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { reconcileEffectForNode } from "../src/effect-reconciliation.ts";
import { changeReadmeDraft, hasDraftGrant } from "../src/readme-images-task.ts";
import { readReadmeRecovery } from "../src/readme-recovery.ts";
import { bootNodeServices } from "../src/services.ts";
import { png } from "./fixtures/selected-images.ts";

const { it, settled } = trackedTests(60_000);
let root: string;
afterEach(async () => {
  await settled();
  await removeTestDirectory(root);
});

it("marks a submitted README write uncertain without Stop and settles the person's answer without replay", async () => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-uncertain-")));
  const repoPath = join(root, "project");
  mkdirSync(repoPath);
  const git = (...args: string[]) => execFileSync("git", args, {
    cwd: repoPath, windowsHide: true,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  git("init", "--quiet", "--initial-branch=main");
  writeFileSync(join(repoPath, "README.md"), "# Local draft\n");
  git("add", "README.md");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "initial");
  const services = bootNodeServices({ dataDir: join(root, "node"), label: "Uncertain README" });
  try {
    const { conductor: deps, runtime: { db, identity } } = services;
    const principalId = principalIdSchema.parse(identity.ownerPrincipalId);
    const nodeId = nodeIdSchema.parse(identity.nodeId);
    const conversationId = "conv_readme";
    createConversation(db, { conversationId, homeNodeId: nodeId, at: nowInstant() });
    const { taskId } = createTask(deps, {
      conversationId, goal: "Add a screenshot to the README", principal: { kind: "user", principalId, nodeId },
      resources: [{ kind: "repository", path: repoPath }],
    });
    applyTaskEvent(deps, taskId, "resolve.start");
    advanceResolving(deps, taskId, { kind: "ready", executionNodeId: nodeId });
    const running = applyTaskEvent(deps, taskId, "dispatch.acknowledged");
    if (!running.ok) throw new Error(running.message);
    const grant = acquireLease(deps, {
      resourceNodeId: nodeId, resourceId: CONTROLLED_CODE_TASK.ref, resourceKind: "capability",
      holderTaskId: taskIdSchema.parse(taskId), ttlMs: 60_000,
    });
    if (!grant.ok) throw new Error(grant.code);
    const tree = await ensureManagedWorktree({ repoPath, taskId, worktreesDir: join(root, "worktrees") });
    if (!tree.ok) throw new Error(tree.message);
    const readme = join(tree.worktree.path, "README.md");
    // Git can check out CRLF on Windows. The recovery record must preserve the checkout's exact bytes.
    const before = readFileSync(readme, "utf8");
    expect(before).toMatch(/^# Local draft\r?\n$/);
    const bytes = png(80);
    const draft = await prepareReadmeGallery(tree.worktree, "Preview", [{
      path: "preview.png", alt: "Preview", bytes, digest: digestSchema.parse("sha256:" + createHash("sha256").update(bytes).digest("hex")),
    }]);
    const input = {
      deps, task: running.task, principalId, runId: deps.newId("run"), granted: false,
      leaseId: grant.lease.leaseId, epoch: grant.lease.epoch, signal: new AbortController().signal,
    };
    const concurrent = "# A newer edit\n";
    const report = await changeReadmeDraft(input, {
      draft, operation: "apply", summary: "Added preview", startedAt: deps.now(),
      checkInputs: async () => readFileSync(readme, "utf8") === before,
      authorized: (digest) => {
        // The last lease check follows Git's preflight. A competing edit now makes the real patch fail after submission.
        if (inTransaction(db)) writeFileSync(readme, concurrent);
        return hasDraftGrant(input, digest);
      },
    });
    expect(report.verified).toBe(false);
    const effects = effectsForTask(db, taskId);
    expect(effects).toMatchObject([{ state: "unknown", submitAttempts: 1 }]);
    expect(getTask(db, taskId)?.state).toBe("uncertain");
    expect(settleDispatchedTask(deps, taskId, report).outcome).toBe("uncertain");
    releaseLease(deps, grant.lease.leaseId);
    expect(getTask(db, taskId)?.state).toBe("uncertain");
    expect(taskEventDocuments(db, { taskId, kind: "task.state_changed", limit: 1 })).toMatchObject([
      { from: "running", state: "uncertain", event: "effect.unknown" },
    ]);
    const effectId = effects[0]!.effectId;
    expect(readReadmeRecovery(db, taskId)).toMatchObject({ before, effectId });
    expect(reconcileEffectForNode(services, { effectId, source: "click", outcome: "failed", at: deps.now() }))
      .toMatchObject({ ok: true, response: { settled: "failed", remainingUnknown: 0 } });
    expect(getTask(db, taskId)?.state).toBe("failed");
    expect(effectsForTask(db, taskId)).toMatchObject([{ effectId, state: "failed", submitAttempts: 1 }]);
    expect(readFileSync(readme, "utf8")).toBe(concurrent);
    expect(existsSync(join(tree.worktree.path, "preview.png"))).toBe(false);
  } finally {
    services.runtime.close();
  }
});
