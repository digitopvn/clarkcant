#!/usr/bin/env node
// Opt in to live public captures and a reversible README draft in a disposable clone.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, open, readFile, realpath, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { chromium, expect } from "@playwright/test";

import { attachNodeVoice } from "../apps/runtime/src/bootstrap/voice-bootstrap.ts";
import { indexDirectoryPath } from "../apps/runtime/src/project-finder.ts";
import { lookupPublicWebsite } from "../apps/runtime/src/project-website.ts";
import { createNodeServer } from "../apps/runtime/src/server.ts";
import { bootNodeServices } from "../apps/runtime/src/services.ts";
import { createTaskDispatcher } from "../apps/runtime/src/task-dispatch.ts";
import { taskDispatchReports } from "../apps/runtime/src/task-reporting.ts";
import { DEFAULT_EXECUTION_POLICY_CONFIG } from "../packages/contracts/src/index.ts";
import { EXECUTION_POLICY_PREFERENCE_KEY, writeRegisteredPreference } from "../packages/core/src/index.ts";
import { inspectionGit, managedWorktreePath } from "../packs/project-work/src/index.ts";
import { createConversation, effectsForTask, getTask, messagesSince, nextMessageSequence } from "../packages/storage/src/index.ts";

const [repository, optIn, mode, name, ...files] = process.argv.slice(2);
const spoken = mode === "--voice";
assert(/^[\w-]+\/[\w-][\w.-]*$/u.test(repository ?? "") && optIn === "--capture-and-undo" &&
  (mode === undefined || (spoken && files.length === 3 && /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,63}$/u.test(name) && name === name.trim())),
  "Use node tools/probe-public-readme.mjs <owner/repo> --capture-and-undo [--voice <project> <capture.wav> <retake.wav> <draft.wav>]");
const project = spoken ? name : repository.split("/")[1];
const voiceKey = spoken && process.env.GEMINI_API_KEY?.trim();
if (spoken) {
  assert(process.env.CC_LIVE_PROVIDER_TEST === "1" && voiceKey, "Voice requires CC_LIVE_PROVIDER_TEST=1 and GEMINI_API_KEY.");
  // Pass the credential only to the node, never to Chromium or the public checkout.
  delete process.env.GEMINI_API_KEY;
}
const clips = [];
for (const file of files) {
  const path = await realpath(file);
  const info = await lstat(path);
  assert(info.isFile() && info.size <= 16 * 1024 * 1024 && !path.includes("%") && /\.wav$/iu.test(path),
    "Use a local WAV file of at most 16 MiB without % in its path.");
  const handle = await open(path, "r");
  try {
    const header = Buffer.alloc(12);
    await handle.read(header);
    assert(header.toString("ascii", 0, 4) === "RIFF" && header.toString("ascii", 8) === "WAVE", "Invalid WAV header.");
  } finally {
    await handle.close();
  }
  clips.push(path);
}
assert(await lookupPublicWebsite(repository, globalThis.AbortSignal.timeout(15_000)), "Check gh access and the public homepage.");
const root = fileURLToPath(new URL("../apps/web/", import.meta.url));
const vite = createRequire(join(root, "package.json")).resolve("vite");
const { preview } = await import(pathToFileURL(vite).href);
const temp = await realpath(tmpdir());
const sandbox = await mkdtemp(join(temp, "cc-readme-"));
const checkout = join(sandbox, project);
const dataDir = join(sandbox, ".node");
const worktreesDir = join(dataDir, "worktrees");
const origin = "http://127.0.0.1:36815";
const app = "http://127.0.0.1:34815";
const git = (path, ...args) => inspectionGit(args, path, globalThis.AbortSignal.timeout(15_000));
const digest = (bytes) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
let services, server, web, browser, voice;
try {
  // gh has verified public metadata. Fetch only that public checkout without host Git settings.
  execFileSync("git", [
    "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "credential.helper=",
    "-c", "http.followRedirects=false", "clone", "--template=", "--depth=1", "--no-tags",
    "--", "https://github.com/" + repository + ".git", checkout,
  ], {
    cwd: dirname(process.execPath), windowsHide: true, timeout: 90_000, stdio: "ignore",
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
      GIT_ALLOW_PROTOCOL: "https", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null", GIT_ATTR_NOSYSTEM: "1",
    },
  });
  const head = await git(checkout, "rev-parse", "HEAD");
  const file = join(checkout, "README.md");
  const info = await lstat(file);
  assert(info.isFile() && info.size <= 1024 * 1024, "Use a regular README.md within the supported size.");
  const original = await readFile(file);
  const clean = async (path) => {
    assert.equal(await git(path, "rev-parse", "HEAD"), head);
    assert.equal(await git(path, "status", "--porcelain", "--untracked-files=all"), "");
  };
  await clean(checkout);
  services = bootNodeServices({ dataDir, label: "Public README probe", jev: { config: { enabled: false } } });
  const { conductor, projects, runtime } = services;
  const { db, newId, nodeId, now } = conductor;
  const principalId = runtime.identity.ownerPrincipalId;
  assert.equal(conductor.respondWithModel, undefined);
  projects.roots = () => [checkout];
  const indexed = indexDirectoryPath(projects, checkout);
  assert(indexed.ok);
  const policy = writeRegisteredPreference(conductor, {
    principalId, key: EXECUTION_POLICY_PREFERENCE_KEY, source: "user",
    value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [{ effectCategory: "local-write", decision: "execute" }] },
  });
  assert(policy.ok);
  services.taskDispatch = createTaskDispatcher({
    conductor, websiteProjects: projects, readmeImages: { dataDir, projects },
    ownedRoots: projects.roots, projectRoots: projects.roots, worktreesDir: () => worktreesDir,
    ownerPrincipalId: () => principalId, ...taskDispatchReports(services),
  });
  const id = newId("conv");
  createConversation(db, { conversationId: id, homeNodeId: nodeId, at: now() });
  server = createNodeServer({ services, origin });
  if (spoken) {
    voice = attachNodeVoice({
      server, services, fixtureVoice: undefined,
      env: { GEMINI_API_KEY: voiceKey, CC_VOICE_RECOGNIZER: "gemini-transcribe" },
    });
  }
  await new Promise((resolve, reject) => server.once("error", reject).listen(36815, "127.0.0.1", resolve));
  web = await preview({ root, preview: { host: "127.0.0.1", port: 34815, strictPort: true }, logLevel: "error" });
  // Chromium takes one microphone file per process. Reopen the same conversation for each new clip.
  let page;
  async function openConversation(index) {
    const clip = clips[index];
    await browser?.close();
    browser = await chromium.launch(clip ? { args: [
      "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
      "--use-file-for-fake-audio-capture=" + clip + "%noloop",
    ] } : {});
    page = await browser.newPage({
      viewport: { width: 1280, height: 930 }, reducedMotion: "reduce", permissions: clip ? ["microphone"] : [],
    });
    await page.addInitScript(({ token, id, app }) => {
      if (globalThis.location.origin !== app || globalThis !== globalThis.top) return;
      const { localStorage, sessionStorage } = globalThis;
      localStorage.setItem("cc_onboarded", "1");
      sessionStorage.setItem("cc_token", token);
      sessionStorage.setItem("cc_conversation", id);
    }, { token: runtime.identity.localToken, id, app });
    await page.goto(app + "/?gateway=" + encodeURIComponent(origin));
    if (index > 0) {
      await page.locator("[data-website-preview]").last().click({ timeout: 15_000 });
      const images = page.locator("[data-website-preview-image]");
      await expect(images).toHaveCount(2);
      await expect.poll(() => images.evaluateAll((items) => items.every((image) => image.naturalWidth > 0))).toBe(true);
    }
  }
  await openConversation(0);
  const evidence = await mkdtemp(join(temp, "cc-public-evidence-"));
  console.log(spoken ? "Voice input, three separate microphone sessions" : "Typed input");
  console.log("Public screenshots:", evidence);
  const tasks = () => db.prepare("SELECT task_id FROM tasks").all().map(({ task_id }) => getTask(db, task_id));
  const attachments = () => db.prepare("SELECT count(*) AS n FROM attachments").get().n;
  async function send(text, phase, kind, timeout, expectedAttachments = []) {
    const after = nextMessageSequence(db, id) - 1;
    if (spoken) {
      const withImages = expectedAttachments.length > 0;
      if (withImages) await expect(page.locator('[data-attachment-chip][data-attachment-state="ready"]')).toHaveCount(2);
      await page.locator(withImages ? "[data-voice-attachments-open]" : '[data-voice-open="true"]').click({ timeout: 10_000 });
      await expect.poll(() => messagesSince(db, id, after).some(({ role }) => role === "assistant"),
        { timeout: 35_000, message: phase + " did not receive a spoken response." }).toBe(true);
      await page.locator('[data-voice-end="true"]').click({ timeout: 5_000 });
    } else {
      await page.locator("[data-composer]").fill(text);
      await page.locator("[data-send]").click();
    }
    const deadline = globalThis.performance.now() + timeout;
    // A refusal can be plain text. Only a successful task can supply a review control.
    let task;
    await expect.poll(() => {
      const turn = messagesSince(db, id, after);
      const index = turn.findIndex(({ role }) => role === "user");
      if (index < 0) return false;
      task = tasks().find(({ origin }) => origin?.[kind]?.messageId === turn[index].messageId);
      if (task) return !services.taskDispatch.reportPending(task.taskId);
      return turn.slice(index + 1).some(({ role }) => role === "assistant");
    }, { timeout, message: phase + " timed out waiting for a report." }).toBe(true);
    const requests = messagesSince(db, id, after).filter(({ role }) => role === "user");
    assert.equal(requests.length, 1, phase + " expected a single utterance or message.");
    if (spoken) assert.equal(requests[0].surface, "voice");
    const refs = requests[0].blocks.filter(({ type }) => type === "attachment").map(({ attachment }) => attachment.sha256);
    assert.deepEqual(refs, expectedAttachments);
    assert(task, phase + " received a reply without a matching task.");
    assert.equal(task.state, "succeeded", phase + " task ended in state " + task.state + ".");
    const card = messagesSince(db, id, after).flatMap(({ blocks }) => blocks)
      .find((block) => block.type === "task-summary-card" && block.taskId === task.taskId);
    return { task, card, remaining: Math.max(1, deadline - globalThis.performance.now()) };
  }
  const pixels = new Map();
  let reviewedGuide;
  async function capture(text, count) {
    const start = globalThis.performance.now();
    const phase = count === 1 ? "Public capture" : "Website retake";
    const { task: current, card, remaining } = await send(text, phase, "websiteCapture", 95_000);
    const site = current.origin.websiteCapture;
    if (count === 1) {
      assert.equal(site.retake, undefined);
    } else {
      assert.equal(site.retake?.index, 1, "The retake must target the second reviewed shot.");
      assert.equal(site.retake.withoutSidebar, true, "The accepted retake lost the sidebar exclusion.");
      assert.equal(site.retake.chartOnly, undefined, "The retake must preserve the requested crop.");
    }
    if (card?.websitePreview) {
      assert.fail(site.guidePath ? "Only the homepage was verified. No separate guide image was verified."
        : "Only the homepage was verified. No eligible guide link was found.");
    }
    assert.equal(card?.websiteShots?.length, 2, phase + " did not report two screenshots.");
    const trigger = page.locator("[data-website-preview]");
    await expect(trigger).toHaveCount(count, { timeout: remaining });
    await trigger.last().click();
    const shots = page.locator(".cc-website-shots").last().locator("[data-website-preview-image]");
    await expect(shots).toHaveCount(2);
    assert.equal(tasks().length, count);
    assert.equal(site.projectId, indexed.projectId);
    assert.equal(site.repository, repository);
    assert.equal(site.head, head);
    const row = db.prepare("SELECT document FROM runs WHERE task_id = ? AND run_id = ?").get(current.taskId, card.cardId);
    const { evidence } = JSON.parse(row.document);
    if (count === 1) {
      assert(site.guidePath);
      reviewedGuide = [site.guidePath, site.alternateGuidePath].find((path) => path && site.origin + path === evidence[1]?.ref);
      assert(reviewedGuide, "The guide must be a document named before approval.");
      console.log("Guide selected", reviewedGuide === site.guidePath ? "first" : "alternate");
    } else {
      assert.equal(site.guidePath, reviewedGuide);
      assert.equal(site.alternateGuidePath, undefined);
    }
    assert.deepEqual(evidence.map(({ ref }) => ref), count === 1 ? [site.origin, site.origin + reviewedGuide] : [site.origin]);
    const changed = count === 1 ? card.websiteShots : card.websiteShots.slice(1);
    assert.deepEqual(evidence.map(({ digest, verdict }) => ({ digest, verdict })),
      changed.map(({ preview }) => ({ digest: preview.digest, verdict: "verified" })));
    const images = await checkedImages(shots, card.websiteShots.map(({ preview }) => preview.digest));
    const elapsed = Math.round(globalThis.performance.now() - start);
    assert.equal(attachments(), 0);
    await clean(checkout);
    console.log("Capture", count, elapsed, "ms", images);
    return card.websiteShots;
  }

  async function checkedImages(locator, expected) {
    await expect(locator).toHaveCount(2);
    const observed = await locator.evaluateAll(async (images) => Promise.all(images.map(async (image) => {
      await image.decode();
      // The web CSP permits displaying a local blob, never fetching it again.
      const canvas = globalThis.document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const sha = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", rgba));
      return {
        digest: "sha256:" + Array.from(sha, (n) => n.toString(16).padStart(2, "0")).join(""),
        width: image.naturalWidth, height: image.naturalHeight,
      };
    })));
    assert.notEqual(observed[0].digest, observed[1].digest);
    for (const [index, image] of observed.entries()) {
      const key = expected[index];
      if (!pixels.has(key)) pixels.set(key, image);
      else assert.deepEqual(image, pixels.get(key));
    }
    return observed;
  }

  const [home, guide] = await capture("Take some screenshots of the " + project + " website.", 1);
  assert.deepEqual([home.slot, guide.slot], ["overview", "section"]);
  if (spoken) await openConversation(1);
  await page.locator("[data-website-swap]").click();
  await expect(page.locator("[data-website-shot]").first()).toHaveAttribute("data-website-shot", guide.slot);
  await page.locator(`[data-website-omit="${home.slot}"]`).click();
  const selected = page.locator("[data-website-shot]");
  const visibleImages = page.locator("[data-website-preview-image]");
  await expect(selected).toHaveCount(1);
  await expect(selected).toHaveAttribute("data-website-shot", guide.slot);
  // Hold the real identity read behind the transcript. Never let a default order take a press.
  const identity = /\/node(?:\?.*)?$/u;
  let delayed = false;
  const gate = Promise.withResolvers();
  const holdNode = async (route) => {
    if (route.request().method() === "GET") {
      delayed = true;
      await gate.promise;
    }
    await route.continue();
  };
  await page.route(identity, holdNode);
  await page.reload();
  const reopen = page.locator("[data-website-preview]").last();
  try {
    await expect(reopen).toBeVisible({ timeout: 15_000 });
    assert(delayed, "The identity response must still be pending.");
    await expect(reopen).toBeDisabled();
    await expect(visibleImages).toHaveCount(0);
  } finally {
    gate.resolve();
    await page.unrouteAll({ behavior: "wait" });
  }
  await expect(reopen).toBeEnabled();
  await reopen.click();
  await expect(selected).toHaveCount(1);
  await expect(selected).toHaveAttribute("data-website-shot", guide.slot);
  await page.locator("[data-website-undo]").click();
  await expect(selected.first()).toHaveAttribute("data-website-shot", guide.slot);
  await expect(selected.last()).toHaveAttribute("data-website-shot", home.slot);
  await checkedImages(visibleImages, [guide.preview.digest, home.preview.digest]);
  assert.equal(attachments(), 0);
  assert.equal(tasks().length, 1);
  await page.screenshot({ path: join(evidence, "recovered-order.png") });
  console.log("Reload restored the omission, Undo restored the swapped pair and both pixel hashes matched.");
  const [kept, fresh] = await capture("Retake the second screenshot without the sidebar.", 2);
  assert.deepEqual(kept, guide);
  assert.equal(fresh.slot, home.slot);
  assert.equal(fresh.preview.expiresAt, home.preview.expiresAt);
  assert.notEqual(fresh.preview.digest, home.preview.digest);
  assert.notEqual(pixels.get(fresh.preview.digest).digest, pixels.get(home.preview.digest).digest);
  const expected = [kept.preview.digest, fresh.preview.digest];
  if (spoken) await openConversation(2);
  await page.locator("[data-website-attach]").last().click();
  await expect(page.locator("[data-website-status]").last()).toHaveAttribute("data-website-status", "draft", { timeout: 15_000 });
  assert.equal(tasks().length, 2);
  await clean(checkout);
  const start = globalThis.performance.now();
  const { task: draft, card, remaining } = await send(
    "Add these screenshots to the " + project + " README.", "README draft", "readmeImages", 90_000, expected,
  );
  assert(card?.readmeReview, "README draft did not report a review.");
  const review = page.locator("[data-readme-review]");
  await review.waitFor({ timeout: remaining });
  const draftMs = Math.round(globalThis.performance.now() - start);
  assert.equal(tasks().length, 3);
  assert.equal(draft.origin.readmeImages.count, 2);
  assert.equal(draft.origin.readmeImages.projectId, indexed.projectId);
  assert.equal(draft.origin.readmeImages.head, head);
  assert.deepEqual(effectsForTask(db, draft.taskId).map(({ state, submitAttempts }) => [state, submitAttempts]), [["confirmed", 1]]);
  const tree = managedWorktreePath(worktreesDir, draft.taskId, checkout);
  const diff = await git(tree, "diff", "--", "README.md");
  const links = Array.from(diff.matchAll(/^\+!\[[^\]]+\]\(([^)]+\.png)\)\r?$/gm), (match) => match[1]);
  assert.equal(links.length, 2);
  for (const [index, link] of links.entries()) {
    assert(/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.png$/u.test(link));
    assert.equal(digest(await readFile(join(tree, link))), expected[index]);
  }
  await clean(checkout);
  console.log("README draft", draftMs, "ms, two ordered PNGs, one confirmed write");
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: width === 1280 ? 1440 : 930 });
    if (width === 390) await page.reload();
    await review.click();
    await page.locator("[data-readme-preview]").click();
    await expect(page.locator("[data-readme-preview]")).toHaveAttribute("data-readme-preview", "ready", { timeout: 15_000 });
    const gallery = page.locator(".cc-readme-preview");
    const images = gallery.locator("img");
    await checkedImages(images, expected);
    assert(await images.evaluateAll((items) => items.every((item) => {
      const rect = item.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= globalThis.innerWidth &&
        item.alt.trim().length > 0 && globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth;
    })), "Check the README preview layout and alt text at " + width);
    await gallery.evaluate((element) => element.scrollIntoView({ block: "center" }));
    assert(await images.evaluateAll((items) => items.every((image) => {
      const { left, right, top, bottom } = image.getBoundingClientRect();
      return [left + 2, right - 2].every((x) => [top + 2, bottom - 2].every((y) => globalThis.document.elementFromPoint(x, y) === image));
    })), "A preview is obscured at " + width);
    await gallery.screenshot({ path: join(evidence, "gallery-" + width + ".png") });
    console.log("Reviewed", width);
  }
  await page.reload();
  await review.click();
  await page.locator("[data-readme-undo]").click();
  await expect(review).toHaveAttribute("data-readme-review", /^(undoing|undone)$/, { timeout: 30_000 });
  assert(await services.taskDispatch.drain(60_000), "Undo did not finish.");
  await review.click();
  await expect(review).toHaveAttribute("data-readme-review", "undone", { timeout: 30_000 });
  for (const path of [checkout, tree]) {
    assert((await readFile(join(path, "README.md"))).equals(original));
    await clean(path);
  }
  for (const link of links) await assert.rejects(lstat(join(tree, link)), { code: "ENOENT" });
  assert.equal(tasks().length, 4);
  assert.equal(tasks().find((task) => task.origin?.readmeUndo?.taskId === draft.taskId)?.state, "succeeded");
  console.log("Undo verified", repository, head);
} finally {
  try {
    await browser?.close();
    await voice?.close();
    await web?.close();
    if (server?.listening) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    const dispatcher = services?.taskDispatch;
    dispatcher?.close();
    dispatcher?.stopAll();
    if (dispatcher) assert(await dispatcher.drain(20_000));
  } finally {
    services?.runtime.close();
    await rm(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
