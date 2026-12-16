#!/usr/bin/env node
// Opt in to real public Chromium captures on a disposable node. No model, login or README edit.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { handleRequest } from "../apps/runtime/src/gateway.ts";
import { isWithinRoot } from "../apps/runtime/src/path-roots.ts";
import { indexDirectoryPath } from "../apps/runtime/src/project-finder.ts";
import { lookupPublicWebsite } from "../apps/runtime/src/project-website.ts";
import { bootNodeServices } from "../apps/runtime/src/services.ts";
import { createTaskDispatcher } from "../apps/runtime/src/task-dispatch.ts";
import { taskDispatchReports } from "../apps/runtime/src/task-reporting.ts";
import { createWebsiteCaptureTool, websiteCaptureRequested } from "../apps/runtime/src/website-capture-tool.ts";
import { COMPOSER_SURFACE_HEADER, websiteReviewSchema } from "../packages/contracts/src/index.ts";
import { appendMessage, createConversation, getTask, messagesSince, nextMessageSequence } from "../packages/storage/src/index.ts";

const [folder, repository, optIn, ...extra] = process.argv.slice(2);
if (!folder || !repository || optIn !== "--capture-and-retake" || extra.length) {
  throw new Error("Use node tools/probe-website-retake.mjs <checkout> <owner/repo> --capture-and-retake");
}
const checkout = realpathSync.native(folder);
const scratch = realpathSync.native(tmpdir());
assert(!isWithinRoot(checkout, scratch), "Choose a temporary directory outside the checkout.");
const dataDir = await mkdtemp(join(scratch, "cc-retake-"));
let services;
try {
  services = bootNodeServices({ dataDir, label: "Website retake probe", jev: { config: { enabled: false } } });
  const { conductor, projects, runtime } = services;
  const { db, nodeId, newId, now } = conductor;
  const principalId = runtime.identity.ownerPrincipalId;
  projects.roots = () => [checkout];
  assert(indexDirectoryPath(projects, checkout).ok, "Cannot index the selected checkout.");
  const dispatcher = createTaskDispatcher({
    conductor, websiteProjects: projects, projectRoots: projects.roots, ownedRoots: projects.roots,
    ownerPrincipalId: () => principalId, ...taskDispatchReports(services),
  });
  services.taskDispatch = dispatcher;
  const conversationId = newId("conv");
  createConversation(db, { conversationId, homeNodeId: nodeId, at: now() });
  const post = (path, body) => handleRequest({ services }, {
    method: "POST", path, query: {}, body: JSON.stringify(body),
    headers: { authorization: "Bearer " + runtime.identity.localToken, [COMPOSER_SURFACE_HEADER]: "composer" },
  });

  async function pair(taskId) {
    assert(await dispatcher.drain(75_000), "Capture timed out.");
    assert.equal(getTask(db, taskId)?.state, "succeeded", "Check the public site, layout and Chromium sandbox.");
    const card = messagesSince(db, conversationId, 0).flatMap((message) => message.blocks)
      .find((block) => block.type === "task-summary-card" && block.taskId === taskId);
    assert.equal(card?.websiteShots?.length, 2, "Choose a project with a distinct, capturable public guide.");
    const bytes = [];
    for (const { preview } of card.websiteShots) {
      const response = await post("/tasks/" + taskId + "/website-preview", preview);
      assert.equal(response.status, 200);
      assert.equal(response.binary.cache, "no-store");
      const png = Buffer.from(response.binary.bytes);
      assert.equal("sha256:" + createHash("sha256").update(png).digest("hex"), preview.digest);
      bytes.push(png);
    }
    const row = db.prepare("SELECT document FROM runs WHERE task_id = ? AND run_id = ?").get(taskId, card.cardId);
    return { card, bytes, evidence: JSON.parse(row.document).evidence };
  }

  // Start at the host tool with the exact person request, without invoking a model to select it.
  const project = basename(checkout);
  const messageId = newId("msg");
  appendMessage(db, {
    messageId, conversationId, role: "user", authorNodeId: nodeId, authorPrincipalId: principalId,
    origin: "person", surface: "composer", delivery: "accepted", createdAt: now(),
    blocks: [{ type: "text", format: "plain", content: "Take some screenshots of the " + project + " website.", streaming: false }],
  }, nextMessageSequence(db, conversationId));
  const initialId = websiteCaptureRequested(conductor, conversationId, principalId, messageId, project, true);
  assert(initialId, "Use an unambiguous checkout name.");
  const signal = globalThis.AbortSignal.timeout(40_000);
  const tool = createWebsiteCaptureTool({
    tasks: conductor, projects, conversationId, principalId, origin: () => "person",
    userMessageId: () => messageId, signal: () => signal, dispatcher: () => dispatcher,
  }, async (remote, stop) => remote === repository ? lookupPublicWebsite(remote, stop) : undefined);
  const reply = await tool.execute({ project });
  const site = getTask(db, initialId)?.origin?.websiteCapture;
  assert(site, reply.text);
  assert.equal(site.repository, repository);
  const initial = await pair(initialId);
  const [home, guide] = initial.card.websiteShots;
  assert.deepEqual([home.slot, guide.slot], ["overview", "section"]);
  assert.deepEqual(initial.evidence.map(({ ref }) => ref), [site.origin, site.origin + site.guidePath]);

  function retake(card, shots) {
    const websiteReview = websiteReviewSchema.parse({
      version: 1, taskId: card.taskId, cardId: card.cardId, conversationId, revision: newId("review"),
      shots: shots.map(({ slot, preview }) => ({ slot, digest: preview.digest })),
    });
    return post("/conversations/" + conversationId + "/messages", {
      text: "Retake the second screenshot without the sidebar.", websiteReview,
    });
  }
  const swapped = [guide, home];
  const turn = await retake(initial.card, swapped);
  assert.equal(turn.body.resolution, "task-dispatched");
  const result = await pair(turn.body.taskId);
  const [kept, fresh] = result.card.websiteShots;
  assert.deepEqual(kept, guide);
  assert(result.bytes[0].equals(initial.bytes[1]), "The guide bytes changed.");
  assert.equal(fresh.slot, home.slot);
  assert.equal(fresh.preview.expiresAt, home.preview.expiresAt);
  assert.notEqual(fresh.preview.digest, home.preview.digest, "Expected a distinct homepage crop.");
  assert.deepEqual(result.evidence.map(({ ref, digest, verdict }) => ({ ref, digest, verdict })), [
    { ref: site.origin, digest: fresh.preview.digest, verdict: "verified" },
  ]);

  // A reopened review cannot replay the task. At expiry even the unused new review must be refused.
  assert.equal((await retake(initial.card, swapped)).body.resolution, "clarification");
  conductor.now = () => fresh.preview.expiresAt;
  assert.equal((await post("/tasks/" + result.card.taskId + "/website-preview", kept.preview)).status, 410);
  assert.equal((await retake(result.card, result.card.websiteShots)).body.resolution, "clarification");
  assert.equal(db.prepare("SELECT count(*) AS n FROM tasks").get().n, 2);
  assert.equal(db.prepare("SELECT count(*) AS n FROM runs").get().n, 2);
  console.log(JSON.stringify({ repository, head: site.head, initial: initial.card.websiteShots, retake: result.card.websiteShots }));
} finally {
  const dispatcher = services?.taskDispatch;
  try {
    dispatcher?.close();
    dispatcher?.stopAll();
    if (dispatcher) assert(await dispatcher.drain(20_000), "Dispatcher did not stop.");
  } finally {
    services?.runtime.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
