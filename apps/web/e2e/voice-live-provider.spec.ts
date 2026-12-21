import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { appIntentDecisionSchema, hostControlReportSchema, voiceProgressSchema } from "@clarkcant/contracts";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import { matchAppIntent, normaliseIntentText } from "../../../packages/core/src/app-intents.ts";
import { voiceTurnTiming } from "./voice-turn-timing.ts";

// Gemini Live transcribes speech. The conversation model decides whether to call
// control_app. Only the microphone journey exercises both halves (docs/voice-live-provider.md).
const DATA_DIR = join(process.cwd(), ".data", "e2e");
const hasRecording = Boolean(process.env.CC_LIVE_VOICE_WAV?.trim());
test.skip(process.env.CC_LIVE_PROVIDER_TEST !== "1", "Live provider calls require CC_LIVE_PROVIDER_TEST=1.");
test.skip(!process.env.GEMINI_API_KEY?.trim(), "Export GEMINI_API_KEY for the live provider check.");
test.use({ trace: "off", screenshot: "off", video: "off" });

const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error(
    "CC_E2E_NODE_PORT is not set, so this suite does not know which node it is testing; run it through playwright.config.ts",
  );
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;

function token(): string {
  const path = join(DATA_DIR, "identity.json");
  const parsed = JSON.parse(readFileSync(path, "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string" || parsed.localToken === "") {
    throw new Error(`no local token in ${path}`);
  }
  return parsed.localToken;
}

async function openApp(page: Page): Promise<void> {
  // Avoid placing the local bearer in a URL or a navigation error.
  await page.addInitScript(
    ({ origin, bearer }) => {
      if (window === window.top && location.origin === origin) sessionStorage.setItem("cc_token", bearer);
    },
    { origin: `http://127.0.0.1:${process.env.CC_E2E_WEB_PORT}`, bearer: token() },
  );
  await page.goto(`/?gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

/**
 * Starts a conversation with the first static suggestion chip, a scripted sample-chart recipe
 * (`demo: true`, `packages/conversation-client/src/ConversationHeroEmptyState.tsx`) that answers on
 * its own without spending a real model turn. Waits for the reply's own article to land before
 * returning, not just the user bubble: the chart is still animating in for a moment after it
 * appears, and a click aimed at the header (Settings, the next suggestion) during that window can
 * land on the chart instead of its target — an interception the fixture-backed specs never hit
 * because a scripted reply there lands fast enough that nothing else raced it. This suite talks to a
 * real model, so a turn can take long enough for that window to matter.
 */
async function startConversation(page: Page): Promise<void> {
  await page.locator("[data-suggestion]").first().click();
  await expect(page.locator('[data-role="user"]')).toHaveCount(1, { timeout: 15_000 });
  await expect(page.locator('[data-role="assistant"]').last()).toBeVisible({ timeout: 15_000 });
}

/** Inject a completed sentence into the node, downstream of speech recognition. */
async function scriptLiveVoice(request: APIRequestContext, words: string): Promise<void> {
  const response = await request.post(`${GATEWAY}/voice-live/utterance`, {
    headers: { authorization: `Bearer ${token()}` },
    data: { words },
  });
  if (response.status() === 404) {
    throw new Error(
      "Voice live-provider text endpoint not found. Is the node running with CC_LIVE_PROVIDER_TEST=1?",
    );
  }
  expect(response.status()).toBe(200);
}

async function openVoice(page: Page): Promise<void> {
  await page.locator('[data-voice-open="true"]').click();
  await expect.poll(() => page.locator('[data-voice-state="listening"]').isVisible(), {
    message: "The live session should start listening",
    timeout: 15_000,
  }).toBe(true);
}

test("Settings previews saved Gemini voices without sending microphone audio", async ({ page }) => {
  test.skip(hasRecording, "Preview does not need a microphone recording.");
  await openApp(page);
  const sent: string[] = [];
  const samples: { bytes: number; peak: number }[] = [];
  page.on("websocket", (socket) => {
    if (socket.url() !== `ws://127.0.0.1:${NODE_PORT}/voice`) return;
    socket.on("framesent", ({ payload }) => {
      if (typeof payload !== "string") return void sent.push("unexpected audio");
      const frame = JSON.parse(payload) as { voicePreview?: { voiceName: string } };
      sent.push(frame.voicePreview?.voiceName ?? "unexpected control");
    });
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload === "string") return;
      let peak = 0;
      for (let i = 0; i + 1 < payload.byteLength; i += 2) peak = Math.max(peak, Math.abs(payload.readInt16LE(i)));
      samples.push({ bytes: payload.byteLength, peak });
    });
  });
  await page.locator("[data-settings='true']").click();
  await page.locator("#cc-tab-devices").click();
  await expect(page.locator("[data-voice-capabilities='gemini-live']")).toBeVisible();
  const picker = page.locator("[data-search-input='voice']");
  const button = page.locator("[data-voice-preview='true']");
  for (const name of ["Kore", "Puck"]) {
    await picker.fill(name);
    await picker.press("Enter");
    await expect(picker).toHaveValue(name);
    await button.click();
    await expect(button).toHaveAttribute("data-voice-preview-state", "playing", { timeout: 20_000 });
    if (name === "Kore") await button.click();
    await expect(button).toHaveAttribute("data-voice-preview-state", "idle");
  }
  expect(sent).toEqual(["Kore", "Puck"]);
  expect(samples).toHaveLength(2);
  for (const { bytes, peak } of samples) {
    expect(bytes % 2).toBe(0);
    expect(peak).toBeGreaterThan(0);
  }
  await page.reload();
  await page.locator("[data-settings='true']").click();
  await page.locator("#cc-tab-devices").click();
  await expect(picker).toHaveValue("Puck");
  await expect(page.locator("[data-role='user'],[data-role='assistant']")).toHaveCount(0);
});

/**
 * The Settings tab that is actually selected. Two ways of opening the panel are the same state when this matches.
 */
async function selectedTab(page: Page): Promise<string | null> {
  return page.locator('[role="tab"][data-selected="true"]').getAttribute("id");
}

function observedUploads(page: Page) {
  const ids = new Map<string, string>();
  page.on("response", async (response) => {
    if (response.url() !== `${GATEWAY}/attachments` || response.request().method() !== "POST" || response.status() !== 201) return;
    const { attachmentRef } = await response.json() as { attachmentRef: { filename: string; attachmentId: string } };
    ids.set(attachmentRef.filename, attachmentRef.attachmentId);
  });
  return ids;
}

test("a spoken file question reaches the model with the selected file contents", async ({ page }) => {
  test.skip(!hasRecording || process.env.CC_LIVE_PROVIDER !== "1", "Use a recording asking for the code in the attachment.");
  test.setTimeout(90_000);
  await openApp(page);
  // Generated after the recording was made. Neither the utterance nor the filename reveals the answer.
  const code = randomBytes(8).toString("hex").toUpperCase();
  const timing = voiceTurnTiming((text) => text.includes(code));
  const ids = observedUploads(page);
  await page.locator("[data-attachment-input]").setInputFiles({
    name: "note.txt", mimeType: "text/plain", buffer: Buffer.from(`Verification code / Mã kiểm tra = ${code}\n`),
  });
  await expect(page.locator('[data-attachment-state="ready"]')).toHaveCount(1);
  await expect.poll(() => Boolean(ids.get("note.txt"))).toBe(true);
  const expectedId = ids.get("note.txt");
  let captured = false;
  let questionAt = 0;
  let receiptAt = 0;
  let answeredAt = 0;
  let error = false;
  let replied = false;
  page.on("websocket", (socket) => {
    if (socket.url() !== `ws://127.0.0.1:${NODE_PORT}/voice`) return;
    timing?.observe(socket);
    socket.on("framesent", ({ payload }) => {
      if (Buffer.isBuffer(payload) && payload.some((byte) => byte !== 0)) captured = true;
    });
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string" || !captured) return;
      const frame = JSON.parse(payload) as Record<string, unknown>;
      if (frame.type === "error" || frame.type === "denied") error = true;
      if (frame.type === "attachments-used" && questionAt && Array.isArray(frame.attachmentIds)) {
        if (frame.attachmentIds.length !== 1 || frame.attachmentIds[0] !== expectedId || receiptAt) error = true;
        else receiptAt = performance.now();
      }
      if (frame.type !== "transcript" || frame.final !== true || typeof frame.text !== "string") return;
      if (frame.role === "user" && !questionAt && /\b(tep|file|attachment)\b/.test(normaliseIntentText(frame.text))) {
        questionAt = performance.now();
      }
      if (frame.role === "assistant" && receiptAt && !replied) {
        replied = true;
        if (frame.text.includes(code)) answeredAt = performance.now();
      }
    });
  });
  timing?.opening();
  await page.locator("[data-voice-attachments-open]").click();
  await expect.poll(() => ({ captured, heard: !!questionAt, stored: !!receiptAt, error, replied, exact: !!answeredAt }), { timeout: 65_000 })
    .toEqual({ captured: true, heard: true, stored: true, error: false, replied: true, exact: true });
  await timing?.waitForAudio();
  await page.locator("[data-voice-end]").click();
  await expect(page.locator(".cc-voice")).toBeHidden();
  await page.reload();
  await expect(page.locator('[data-role="user"] [data-attachment-block]')).toHaveCount(1);
  await expect.poll(async () => (await page.locator('[data-role="assistant"]').first().innerText()).includes(code)).toBe(true);
  timing?.report(questionAt, { attachmentReceipt: receiptAt });
  console.log(`Final transcript to file receipt: ${Math.round(receiptAt - questionAt)} ms, to exact answer: ${Math.round(answeredAt - questionAt)} ms`);
});

test("four spoken image references keep the selected order through storage and reload", async ({ page }) => {
  await checkImageOrder(page, false);
});

test("two picks while speaking keep gesture order after the pointer moves away", async ({ page }) => {
  await checkImageOrder(page, true);
});

async function checkImageOrder(page: Page, picking: boolean): Promise<void> {
  test.skip(!hasRecording || process.env.CC_LIVE_PROVIDER !== "1" || process.env.CC_LIVE_SCREENSHOTS !== "1" ||
    picking !== (process.env.CC_LIVE_PICKS === "1"),
  "Opt in to sending screenshots of the empty test app and a recording asking for the filenames.");
  test.setTimeout(120_000);
  await openApp(page);
  await expect(page.locator('[data-role="user"]')).toHaveCount(0);
  // Capture only the empty test app. The filenames do not exist when the WAV is recorded.
  const files: { name: string; mimeType: string; buffer: Buffer }[] = [];
  for (const [index, prefix] of ["z", "c", "a", "b"].entries()) {
    const buffer = await page.screenshot({ clip: { x: 360, y: 80 + 100 * index, width: 560, height: 200 + 8 * index } });
    files.push({ name: `${prefix}-${randomBytes(4).toString("hex")}.png`, mimeType: "image/png", buffer });
  }
  const ids = observedUploads(page);
  const draft = "Keep this typed request separate";
  await page.locator("[data-composer]").fill(draft);
  await page.locator("[data-attachment-input]").setInputFiles(files);
  const chips = page.locator('[data-attachment-chip][data-attachment-state="ready"]');
  await expect(chips).toHaveCount(4);
  await expect.poll(() => ids.size).toBe(4);
  if (!picking) await chips.nth(1).locator(".cc-chip-move").first().press("Enter");
  const order = picking ? [3, 0] : [1, 0, 2, 3];
  const names = order.map((i) => files[i]!.name);
  await expect(chips.locator(".cc-chip-name")).toHaveText(picking ? files.map((file) => file.name) : names);
  const expectedIds = names.map((name) => ids.get(name));
  expect(expectedIds.every(Boolean) && new Set(expectedIds).size === order.length).toBe(true);
  const exactOrder = (answer: string) => {
    const matches = answer.match(/[\w-]+\.png/gi) ?? [];
    return matches.length === order.length && names.every((name, i) => name === matches[i]);
  };
  const timing = voiceTurnTiming(exactOrder);

  let captured = false;
  let heardAt = 0;
  let receiptAt = 0;
  let receipts = 0;
  let voicedChunks = 0;
  const samplePositions: number[] = [];
  let answeredAt = 0;
  let failed = false;
  page.on("websocket", (socket) => {
    if (socket.url() !== `ws://127.0.0.1:${NODE_PORT}/voice`) return;
    timing?.observe(socket);
    socket.on("framesent", ({ payload }) => {
      if (Buffer.isBuffer(payload) && payload.some((byte) => byte !== 0)) {
        captured = true;
        voicedChunks++;
      }
      if (typeof payload === "string") {
        const message = JSON.parse(payload) as Record<string, unknown>;
        if (message.type === "attachment-pick" && typeof message.through === "number") samplePositions.push(message.through);
      }
    });
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string") return;
      const frame = JSON.parse(payload) as Record<string, unknown>;
      if (frame.type === "error" || frame.type === "denied") failed = true;
      if (frame.type === "attachments-used") {
        receipts++;
        const used = frame.attachmentIds;
        if (heardAt && Array.isArray(used) && used.length === order.length && expectedIds.every((id, i) => id === used[i])) {
          receiptAt = performance.now();
        } else failed = true;
      }
      if (!captured || frame.type !== "transcript" || frame.final !== true || typeof frame.text !== "string") return;
      if (frame.role === "user" && !heardAt && /\b(anh|hinh|images|screenshots)\b/.test(normaliseIntentText(frame.text))) {
        heardAt = performance.now();
      }
      if (frame.role === "assistant" && receiptAt && !answeredAt && exactOrder(frame.text)) answeredAt = performance.now();
    });
  });
  timing?.opening();
  if (picking) {
    await page.locator("[data-voice-picks-open]").click();
    const buttons = page.locator(".cc-voice-pick");
    // Point during the spoken request, away from the uncertain onset of the first syllable.
    await expect.poll(() => voicedChunks).toBeGreaterThanOrEqual(4);
    for (const index of order) {
      const button = buttons.nth(index);
      await button.click();
      await expect(button).toHaveAttribute("aria-pressed", "true");
      if (index === order[0]) {
        const frames = () => page.locator(".cc-voice").getAttribute("data-voice-capture-frames").then(Number);
        const previous = await frames();
        await expect.poll(frames).toBeGreaterThan(previous + 3);
      }
    }
    await buttons.nth(1).hover();
    expect(heardAt).toBe(0);
    expect(samplePositions).toHaveLength(2);
    expect(samplePositions[0]).toBeGreaterThan(0);
    expect(samplePositions[1]).toBeGreaterThan(samplePositions[0]!);
    console.log("Pick positions in 16 kHz microphone samples", samplePositions);
  } else await page.locator("[data-voice-attachments-open]").click();
  await expect.poll(() => ({ captured, heard: !!heardAt, stored: !!receiptAt, exact: !!answeredAt, failed }),
    { timeout: 90_000 }).toEqual({ captured: true, heard: true, stored: true, exact: true, failed: false });
  await timing?.waitForAudio();
  await page.locator("[data-voice-end]").click();
  await expect(page.locator(".cc-voice")).toBeHidden();
  await expect(page.locator("[data-composer]")).toHaveValue(draft);
  if (picking) await expect(chips.locator(".cc-chip-name")).toHaveText([files[1]!.name, files[2]!.name]);
  expect(receipts).toBe(1);
  await page.reload();
  const turns = page.locator('[data-role="user"]');
  await expect(turns).toHaveCount(1);
  const blocks = turns.locator("[data-attachment-block]");
  await expect(blocks).toHaveCount(order.length);
  for (const [i, name] of names.entries()) {
    await expect.poll(async () => (await blocks.nth(i).innerText()).includes(name)).toBe(true);
    await expect.poll(() => blocks.nth(i).locator("img").evaluate((image) =>
      image instanceof HTMLImageElement ? [image.naturalWidth, image.naturalHeight] : []))
      .toEqual([560, 200 + 8 * order[i]!]);
  }
  await expect.poll(async () => exactOrder(await page.locator('[data-role="assistant"]').first().innerText())).toBe(true);
  timing?.report(heardAt, { attachmentReceipt: receiptAt });
  console.log(`Final transcript to ${order.length}-image receipt: ${Math.round(receiptAt - heardAt)} ms, to exact order: ${Math.round(answeredAt - heardAt)} ms`);
}

/** Cancel after authentication has left the browser but before capture is allowed.
 * Record counts only. Even a failed live test must not report the auth frame. */
async function cancelStartingVoice(page: Page): Promise<void> {
  let auth = 0;
  let earlyAudio = false;
  let ready = false;
  let closed = false;
  page.once("websocket", (socket) => {
    if (socket.url() !== `ws://127.0.0.1:${NODE_PORT}/voice`) return;
    socket.on("framesent", ({ payload }) => {
      if (Buffer.isBuffer(payload)) earlyAudio = true;
      else if (JSON.parse(payload).type === "auth") auth++;
    });
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload === "string" && JSON.parse(payload).type === "ready") ready = true;
    });
    socket.on("close", () => { closed = true; });
  });
  await page.locator('[data-voice-open="true"]').click();
  await expect.poll(() => auth, { intervals: [10, 20, 50] }).toBe(1);
  await page.locator("[data-voice-end]").click();
  await expect(page.locator(".cc-voice")).toBeHidden();
  await expect.poll(() => closed).toBe(true);
  expect({ auth, ready, earlyAudio }).toEqual({ auth: 1, ready: false, earlyAudio: false });
  await expect(page.locator('[data-role="user"]')).toHaveCount(0);
}

test("microphone audio reaches Gemini Live, control_app and the AI settings tab", async ({ page }) => {
  test.skip(!hasRecording || process.env.CC_LIVE_PROVIDER !== "1", "Opt in with CC_LIVE_PROVIDER=1 and an approved CC_LIVE_VOICE_WAV.");
  test.setTimeout(90_000);
  await openApp(page);
  await expect(page.locator("#cc-tab-ai")).toHaveCount(0);
  if (process.env.CC_LIVE_VOICE_RESTART === "1") await cancelStartingVoice(page);

  // Observe the real socket before opening voice. Hold only checkpoints and the
  // issued control id so a failing assertion cannot print audio or transcripts.
  const timing = voiceTurnTiming();
  let captured = false;
  let recognizedAt = 0;
  let decisionAt = 0;
  let acceptedAt = 0;
  let transcribed = false;
  let recognizedRequest = false;
  let controlId: string | undefined;
  let toolId: string | undefined;
  let toolFinished = false;
  let progressEnded = false;
  let technicalCaption = false;
  const sawLiveTool = await page.evaluateHandle(() => {
    const observation = { seen: false };
    const observer = new MutationObserver(() => {
      if (document.querySelector('[data-live="true"] [data-tool-name="control_app"]')) {
        observation.seen = true;
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return observation;
  });
  let answerFailed = false;
  let replied = false;
  page.on("websocket", (socket) => {
    if (socket.url() !== `ws://127.0.0.1:${NODE_PORT}/voice`) return;
    timing?.observe(socket);
    socket.on("framesent", ({ payload }) => {
      if (Buffer.isBuffer(payload) && payload.some((byte) => byte !== 0)) captured = true;
    });
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string" || !captured) return;
      const frame = JSON.parse(payload) as Record<string, unknown>;
      if (frame.type === "error" && frame.code === "VOICE_ANSWER_FAILED") answerFailed = true;
      if (frame.type === "voice-progress") {
        const event = voiceProgressSchema.safeParse(frame).data?.event;
        if (!event) return;
        if (event.type === "tool-start" && event.name === "control_app" && !replied) toolId = event.toolCallId;
        if (event.type === "tool-end" && toolId === event.toolCallId && !replied) toolFinished = true;
        if (event.type === "end" && event.messageId && toolFinished && !replied) progressEnded = true;
      }
      if (frame.type === "transcript" && frame.role === "assistant" && frame.final === true) {
        replied = true;
        technicalCaption ||= /Trả lời bằng model|Answered by a model|Lệnh thoát với mã|The command exited with code/i.test(String(frame.text));
      }
      if (frame.type === "transcript" && frame.role === "user" && typeof frame.text === "string" && frame.text.trim()) {
        // A real recognizer must emit an in-progress line before the completed request.
        if (frame.final === false) transcribed = true;
        if (frame.final === true && transcribed) {
          const words = normaliseIntentText(frame.text);
          recognizedRequest = /\b(cai dat|settings)\b/.test(words) && /\b(ai|a[. ]+i)\b/.test(words)
            && matchAppIntent(frame.text) === undefined;
          if (recognizedRequest) recognizedAt = performance.now();
        }
      }
      if (frame.type !== "app-intent" || !recognizedRequest) return;
      const decision = appIntentDecisionSchema.safeParse(frame.decision).data;
      if (decision?.kind === "intent" && decision.intent.kind === "settings.tab" && decision.intent.tab === "ai") {
        controlId = decision.controlId;
        decisionAt = performance.now();
      }
    });
  });

  // The page may finish before the next assertion polls. Register the observer
  // first and require the node to have accepted this exact page's report.
  let done = false;
  page.on("response", async (response) => {
    if (!controlId || response.url() !== `${GATEWAY}/app-intents/host-control/${controlId}`) return;
    const request = response.request();
    if (request.method() !== "POST" || response.status() !== 200) return;
    const report = hostControlReportSchema.safeParse(request.postDataJSON()).data;
    const ack = (await response.json()) as { settled?: boolean };
    done = report?.ran === true && ack.settled === true;
    if (done) acceptedAt = performance.now();
  });

  timing?.opening();
  await openVoice(page);
  await page.locator('[data-voice-minimize="true"]').click();
  await expect(page.locator('[data-voice-collapsed="true"]')).toBeVisible();
  await expect.poll(() => ({ captured, transcribed, recognizedRequest }), { timeout: 25_000 })
    .toEqual({ captured: true, transcribed: true, recognizedRequest: true });
  await expect.poll(() => ({ agentDecision: Boolean(controlId), done, answerFailed, replied }), { timeout: 35_000 })
    .toEqual({ agentDecision: true, done: true, answerFailed: false, replied: true });
  await expect.poll(() => page.locator('#cc-tab-ai[aria-selected="true"]').isVisible()).toBe(true);
  expect({ liveTool: (await sawLiveTool.jsonValue()).seen, toolStarted: !!toolId, toolFinished, progressEnded, technicalCaption })
    .toEqual({ liveTool: true, toolStarted: true, toolFinished: true, progressEnded: true, technicalCaption: false });
  await expect(page.locator('[data-live="true"]')).toHaveCount(0);
  await expect(page.locator('[data-role="assistant"] .cc-model-note')).toHaveCount(1);
  await expect(page.locator('[data-role="assistant"]')).toHaveCount(1);
  await timing?.waitForAudio();
  timing?.report(recognizedAt, { controlDecision: decisionAt, acceptedPageReport: acceptedAt });
  console.log(`Final transcript to accepted page report: ${Math.round(acceptedAt - recognizedAt)} ms`);
});

/**
 * A long sentence that doesn't match the deterministic registry, so it goes through
 * the agent path. The agent should decide to call control_app with settings.open.
 * Matching the pattern from voice-agent-control.spec.ts.
 */
const LIVE_SETTINGS_SENTENCE = "nhờ agent xử lý giúp tôi mở cài đặt để tôi chọn lại mô hình nhé";

test("an injected settings request reaches control_app and lands on the same panel as a click", async ({
  page,
  request,
}) => {
  test.skip(hasRecording, "Text injection is disabled for microphone runs.");
  await openApp(page);
  await startConversation(page);

  // Click Settings first so the two paths are compared against the app's own control.
  const clickedTab = await (async () => {
    await page.locator('[data-settings="true"]').click();
    await expect(page.locator('[role="tabpanel"]')).toBeVisible({ timeout: 10_000 });
    return selectedTab(page);
  })();

  // Close settings. The conversation `startConversation` already opened is still there underneath
  // it - closing a secondary surface preserves conversation state, per this repo's own UI rule - so
  // there is no fresh hero screen here for a second `startConversation()` to click a chip on; calling
  // it again was clicking a `[data-suggestion]` chip that either was not there or, when the app still
  // rendered one next to an active conversation, ran a second scripted recipe into it and failed the
  // "exactly one user message" assertion for a reason that had nothing to do with voice or the agent.
  await page.keyboard.press("Escape");
  await expect(page.locator('[role="tabpanel"]')).not.toBeVisible({ timeout: 5_000 });

  await openVoice(page);

  await scriptLiveVoice(request, LIVE_SETTINGS_SENTENCE);

  // Wait for the agent to respond via the real model and decide to call control_app
  await expect(page.locator('[role="tabpanel"]')).toBeVisible({ timeout: 30_000 });

  const voiceTab = await selectedTab(page);
  expect(voiceTab).toBe(clickedTab);
});

/**
 * A long sentence for navigation that doesn't match the registry.
 * Matching the pattern from voice-agent-control.spec.ts.
 */
const LIVE_HOME_SENTENCE = "nhờ agent xử lý giúp tôi việc quay về màn hình bắt đầu nhé";

test("an injected home-navigation request reaches control_app", async ({ page, request }) => {
  test.skip(hasRecording, "Text injection is disabled for microphone runs.");

  await openApp(page);
  await startConversation(page);

  // Click home button first for comparison
  await page.locator('[data-home="true"]').click();

  // Back to conversation and start voice FIRST (before sending utterance)
  await startConversation(page);
  await openVoice(page);

  await scriptLiveVoice(request, LIVE_HOME_SENTENCE);

  // The agent should understand this and call `control_app` with `nav.home`. Asserted on the
  // deterministic *effect* `runAppIntent` produces, not on the model's own words: the real model is
  // free to compose its spoken reply however it wants around the tool result (`packages/contracts/
  // src/app-intents.ts`'s fixed `nav.home` read-back is a value control_app hands the model, not a
  // string the model is bound to echo verbatim - this run's own agent wrapped it in a longer sentence
  // of its own), so the one fact worth proving here is the same one the click test at the top of this
  // file proves: the header's own start screen, reached through `runAppIntent`, the executor a click
  // also goes through.
  await expect(page.locator("[data-suggestion]").first()).toBeVisible({ timeout: 30_000 });
});
