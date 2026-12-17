#!/usr/bin/env node
// Opt in to real public Chromium captures on a disposable node. No model, login or README edit.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { configureDashboardReview, stopDashboardReview } from "../apps/runtime/src/dashboard-review.ts";
import { handleRequest } from "../apps/runtime/src/gateway.ts";
import { isWithinRoot } from "../apps/runtime/src/path-roots.ts";
import { indexDirectoryPath } from "../apps/runtime/src/project-finder.ts";
import { lookupPublicWebsite } from "../apps/runtime/src/project-website.ts";
import { bootNodeServices } from "../apps/runtime/src/services.ts";
import { createTaskDispatcher } from "../apps/runtime/src/task-dispatch.ts";
import { taskDispatchReports } from "../apps/runtime/src/task-reporting.ts";
import { createWebsiteCaptureTool, websiteCaptureRequested } from "../apps/runtime/src/website-capture-tool.ts";
import { COMPOSER_SURFACE_HEADER, websiteReviewSchema } from "../packages/contracts/src/index.ts";
import { EXECUTION_POLICY_PREFERENCE_KEY, readExecutionPolicy, writeRegisteredPreference } from "../packages/core/src/index.ts";
import { appendMessage, createConversation, getTask, messageById, messagesSince, nextMessageSequence } from "../packages/storage/src/index.ts";

const [folder, repository, optIn, ...extra] = process.argv.slice(2);
const [flag, configPath] = extra;
if (!folder || !repository || optIn !== "--capture-and-retake" ||
    (extra.length && (extra.length !== 2 || flag !== "--decline-dashboard" || !isAbsolute(configPath)))) {
  throw new Error("Use node tools/probe-website-retake.mjs <checkout> <owner/repo> --capture-and-retake [--decline-dashboard <absolute-config-path>]");
}
if (configPath) assert(process.stdin.isTTY && process.stdout.isTTY, "Declining dashboard review requires an interactive terminal.");
const checkout = realpathSync.native(folder);
const scratch = realpathSync.native(tmpdir());
assert(!isWithinRoot(checkout, scratch), "Choose a temporary directory outside the checkout.");
const dataDir = await mkdtemp(join(scratch, "cc-retake-"));
let services;
let dashboard;
try {
  services = bootNodeServices({ dataDir, label: "Website retake probe", jev: { config: { enabled: false } } });
  const { conductor, projects, runtime } = services;
  const { db, nodeId, newId, now } = conductor;
  const principalId = runtime.identity.ownerPrincipalId;
  if (configPath) {
    dashboard = await configureDashboardReview(db, configPath);
    assert(dashboard, "Check the local dashboard review configuration outside the checkout.");
    console.log("Press Enter once at each of the two dashboard prompts to decline. Do not approve or sign in.");
  }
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
  const target = dashboard ? "website and dashboard" : "website";
  const messageId = newId("msg");
  appendMessage(db, {
    messageId, conversationId, role: "user", authorNodeId: nodeId, authorPrincipalId: principalId,
    origin: "person", surface: "composer", delivery: "accepted", createdAt: now(),
    blocks: [{ type: "text", format: "plain", content: `Take some screenshots of the ${project} ${target}.`, streaming: false }],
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
  assert(site.guidePath);
  const path = [site.guidePath, site.alternateGuidePath].find((entry) => entry && site.origin + entry === initial.evidence[1]?.ref);
  assert(path, "The guide must be a document named before approval.");
  assert.deepEqual(initial.evidence.map(({ ref }) => ref), [site.origin, site.origin + path]);

  function reviewFor(card, shots) {
    return websiteReviewSchema.parse({
      version: 1, taskId: card.taskId, cardId: card.cardId, conversationId, revision: newId("review"),
      shots: shots.map(({ slot, preview }) => ({ slot, digest: preview.digest })),
    });
  }

  if (dashboard) {
    const review = reviewFor(initial.card, initial.card.websiteShots);
    const offer = /confirm in the terminal|xác nhận ở cửa sổ dòng lệnh/u;
    const refusal = /No dashboard retry started|Chưa thử lại ảnh dashboard/u;
    async function retry(binding, expected) {
      const { status, body } = await post("/conversations/" + conversationId + "/messages", {
        text: "Retry the dashboard screenshot.", websiteReview: websiteReviewSchema.parse(binding),
      });
      assert.equal(status, 202);
      assert.equal(body.resolution, "clarification");
      assert.equal(body.taskId, null);
      const reply = messageById(db, conversationId, body.messageIds[0]);
      assert.match(reply?.blocks.find((block) => block.type === "text")?.content, expected);
    }

    // The operator finishes after the dispatcher. Wait for its host report, never read or write terminal input.
    async function waitForDecline(attempt) {
      const timeout = globalThis.AbortSignal.timeout(60_000);
      for (;;) {
        const blocks = messagesSince(db, conversationId, 0).filter((message) => message.role === "assistant")
          .flatMap((message) => message.blocks);
        assert(!blocks.some((block) => block.websitePreview), "A private preview was shared.");
        const texts = blocks.filter((block) => block.type === "text").map((block) => block.content);
        assert.equal(texts.filter((text) => offer.test(text)).length, attempt, "Check the dashboard offer and project binding.");
        const ended = texts.filter((text) => /No dashboard image was shared|Chưa chia sẻ ảnh dashboard/u.test(text));
        if (ended.length === attempt) break;
        assert(!timeout.aborted, "Timed out waiting for the dashboard review to end.");
        await delay(100);
      }
      const current = await pair(initialId);
      assert.deepEqual(current.card.websiteShots, initial.card.websiteShots);
      assert(current.bytes.every((png, index) => png.equals(initial.bytes[index])), "A public screenshot changed.");
    }

    await waitForDecline(1);
    await retry({ ...review, cardId: newId("run") }, refusal);
    const [first, second] = review.shots;
    await retry({ ...review, shots: [{ ...first, digest: second.digest }, { ...second, digest: first.digest }] }, refusal);
    await retry(review, offer);
    await retry(review, refusal);
    await waitForDecline(2);
    await retry({ ...review, revision: newId("review") }, refusal);
    assert.equal(db.prepare("SELECT count(*) AS n FROM tasks").get().n, 1);
    assert.equal(db.prepare("SELECT count(*) AS n FROM attachments").get().n, 0);
    console.log("Both dashboard reviews ended without sharing. The public images and expiry are unchanged.");
  }

  function retake(card, shots) {
    return post("/conversations/" + conversationId + "/messages", {
      text: "Retake the second screenshot without the sidebar.", websiteReview: reviewFor(card, shots),
    });
  }
  const swapped = [guide, home];
  const turn = await retake(initial.card, swapped);
  assert.equal(turn.body.resolution, "task-dispatched");
  const result = await pair(turn.body.taskId);
  const selected = getTask(db, turn.body.taskId).origin.websiteCapture;
  assert.equal(selected.guidePath, path);
  assert.equal(selected.alternateGuidePath, undefined);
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
  let last = result;
  if (path === site.alternateGuidePath) {
    const originalOrder = [fresh, kept];
    const originalPolicy = readExecutionPolicy(conductor, principalId);
    const setPolicy = (value) => assert(writeRegisteredPreference(conductor, {
      principalId, key: EXECUTION_POLICY_PREFERENCE_KEY, source: "user", value,
    }).ok);
    setPolicy({ ...originalPolicy, rules: [{ effectCategory: "media-capture", decision: "deny" }] });
    assert.equal((await retake(result.card, originalOrder)).body.resolution, "clarification");
    assert.equal(db.prepare("SELECT count(*) AS n FROM tasks").get().n, 2);
    setPolicy(originalPolicy);
    const retry = await retake(result.card, originalOrder);
    assert.equal(retry.body.resolution, "task-dispatched");
    last = await pair(retry.body.taskId);
    const request = getTask(db, retry.body.taskId).origin.websiteCapture;
    assert.equal(request.guidePath, path);
    assert.equal(request.alternateGuidePath, undefined);
    const [stable, changed] = last.card.websiteShots;
    assert.deepEqual(stable, fresh);
    assert(last.bytes[0].equals(result.bytes[1]), "Retaking the guide changed the reviewed homepage.");
    assert.equal(changed.slot, "section");
    assert.equal(changed.preview.expiresAt, guide.preview.expiresAt);
    assert.deepEqual(last.evidence.map(({ ref, digest, verdict }) => ({ ref, digest, verdict })), [
      { ref: site.origin + path, digest: changed.preview.digest, verdict: "verified" },
    ]);
    console.log("Alternate guide retake verified. Denied capture created no task. Homepage bytes and expiry preserved.");
  }
  conductor.now = () => fresh.preview.expiresAt;
  assert.equal((await post("/tasks/" + last.card.taskId + "/website-preview", last.card.websiteShots[0].preview)).status, 410);
  assert.equal((await retake(last.card, last.card.websiteShots)).body.resolution, "clarification");
  const count = last === result ? 2 : 3;
  assert.equal(db.prepare("SELECT count(*) AS n FROM tasks").get().n, count);
  assert.equal(db.prepare("SELECT count(*) AS n FROM runs").get().n, count);
  console.log(JSON.stringify({ repository, head: site.head, initial: initial.card.websiteShots, retake: result.card.websiteShots }));
} finally {
  const dispatcher = services?.taskDispatch;
  try {
    dispatcher?.close();
    if (dashboard) {
      stopDashboardReview(services.runtime.db, true);
      if (!await dashboard.drainDashboardReview(2_000)) dashboard.stopDashboardReviewNow();
    }
    dispatcher?.stopAll();
    if (dispatcher) assert(await dispatcher.drain(20_000), "Dispatcher did not stop.");
  } finally {
    services?.runtime.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
