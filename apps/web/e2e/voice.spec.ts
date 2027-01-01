import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";
import { openVoiceScreen, STAGE_RUN, test } from "./layout-journeys.ts";
import { closePageAfterEach } from "./close-page.ts";

closePageAfterEach();

/**
 * Live voice, end to end in a real browser.
 *
 * What is real here: Chromium's microphone (a synthetic device, but the same capture path a person
 * uses), the page's own capture and playback, the WebSocket, the node's authentication and
 * single-session rule, and the conversation the transcript is written into.
 *
 * What is substituted: the provider. The node runs `CC_VOICE_FIXTURE=1`, a scripted adapter, so this
 * suite needs no account and spends no quota. That is a real limitation of this evidence and it is
 * stated rather than glossed: this run proves the browser-to-node path, and the adapter that talks
 * to Gemini is covered by unit tests plus one live operator-checked run recorded in
 * `plans/reports/`.
 *
 * The assertions are chosen so that a broken capture cannot pass: the fixture answers only after it
 * has received a second of audio, so a transcript in the UI means audio genuinely travelled from
 * the page, and `data-voice-audio-frames` means audio genuinely came back.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const EVIDENCE = join(process.cwd(), "plans", "reports", "evidence");

const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error(
    "CC_E2E_NODE_PORT is not set, so this suite does not know which node it is testing; run it through playwright.config.ts",
  );
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;

/** The words the fixture provider answers with. Kept here so the assertion and the fixture agree. */
/**
 * The live model's own scripted answer.
 *
 * It must not appear anywhere: the session is told to transcribe and to read back, and the agent is the
 * one that answers. Two answers to one question is the failure this guards against.
 */
const FIXTURE_REPLY = "node đã nhận được audio và trả lời bằng fixture";

/** What the voice fixture says once a second of real audio has reached the node. */
const FIXTURE_SPOKEN = "audio giả lập từ thiết bị micro";

/** What the agent answers to those words, scripted by the node's model fixture. */
const AGENT_REPLY = "Fixture đã nhận câu bạn nói và trả lời qua hội thoại, không phải model thật.";

function token(): string {
  const path = join(DATA_DIR, "identity.json");
  const parsed = JSON.parse(readFileSync(path, "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string" || parsed.localToken === "") {
    throw new Error(`no local token in ${path}`);
  }
  return parsed.localToken;
}

async function openApp(page: Page): Promise<void> {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

/** The first suggestion may reopen a previous voice session. Send the local chart request directly. */
async function startConversation(page: Page): Promise<void> {
  const request = "cho tui xem biểu đồ";
  await page.locator('[data-composer="true"]').fill(request);
  await page.locator('[data-send="true"]').click();
  const user = page.locator('[data-role="user"]');
  await expect(user).toHaveCount(1, { timeout: 15_000 });
  await expect(user).toContainText(request);
  await expect(page.locator('[data-role="assistant"]').first()).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("cc_conversation"))).not.toBeNull();
}

test("a session opened before any conversation exists still gets an answer", async ({ page }) => {
  /*
   * The case this suite was blind to, and the one a person hits first.
   *
   * Every other test here starts a conversation before opening voice, so there was always somewhere to answer. A
   * person who opens voice first has no conversation, and the node used to transcribe the sentence and then drop it:
   * no reply, no error, and a surface that read "listening". Measured in a real browser before the fix, one click
   * produced two sessions (the second refused `VOICE_SESSION_BUSY`) and the auth frame carried no conversation.
   */
  mkdirSync(EVIDENCE, { recursive: true });
  await openApp(page);
  // Deliberately no `startConversation`: a fresh page has nothing stored and no conversation yet.
  await expect(page.locator("[data-suggestion]").first()).toBeVisible();

  await page.locator('[data-voice-open="true"]').click();
  await expect(page.locator('[data-voice-state="listening"]')).toBeVisible({ timeout: 15_000 });

  await expect(page.locator(".cc-voice")).toContainText(FIXTURE_SPOKEN, { timeout: 20_000 });
  // The discriminating assertion: this answer only exists if a conversation was there to hold it.
  await expect(page.locator(".cc-voice")).toContainText(AGENT_REPLY, { timeout: 20_000 });
  await page.screenshot({ path: join(EVIDENCE, "voice-opened-without-a-conversation.png") });

  // One click, one session. A second one is refused by the node's single-session rule, and that refusal would be on
  // this screen instead of the answer above.
  await expect(page.locator(".cc-voice")).not.toContainText("already has a live voice session");
});

test("a microphone session carries audio both ways and records the transcript", async ({ page }) => {
  mkdirSync(EVIDENCE, { recursive: true });
  await openApp(page);
  await startConversation(page);
  let outputFrames = 0;
  // The fixture answers each second of microphone audio, so the queue is empty only for a moment before the next answer.
  // Each report is therefore compared with what had arrived when it was sent, not with what has arrived by a later look.
  let playedThrough = 0;
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== "/voice") return;
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string") outputFrames += 1;
    });
    socket.on("framesent", ({ payload }) => {
      if (typeof payload !== "string" || !payload.includes("playback-drained")) return;
      const report = JSON.parse(payload);
      if (report.type === "playback-drained" && report.version === 1 && report.through === outputFrames) playedThrough = report.through;
    });
  });

  // Opened from the composer, which is where a person looks to start talking. This button used to be
  // disabled with a tooltip while the working session sat in a settings tab.
  await page.locator('[data-voice-open="true"]').click();
  await openVoiceScreen(page);

  // The screen appears, and the assertion that matters is the next one: the node accepted the session
  // and capture opened. There is deliberately no assertion on the `connecting` state in between — it
  // lasts as long as the handshake, and a test that races a handshake fails on a fast machine and
  // passes on a slow one, which is the worst way for a test to be wrong.
  const voice = page.locator("[data-voice-state]");
  await expect(voice).toBeVisible();

  // Capture really opened, and the node accepted the session.
  await expect(page.locator('[data-voice-state="listening"]')).toBeVisible({ timeout: 15_000 });

  // The composer steps aside for the whole session. It is narrower than the panel over it, so half of it stayed
  // visible at both ends - and two things that look ready to receive the same sentence is a mode nobody can read.
  await expect(page.locator(".cc-composer-wrap")).toHaveCSS("opacity", "0");

  // Audio is leaving the browser. Asserted separately from the reply because otherwise a failure
  // cannot tell "nothing was captured" apart from "nothing was answered", and the two look the
  // same on screen while having nothing in common as bugs.
  await expect
    .poll(async () => Number(await page.locator("[data-voice-state]").getAttribute("data-voice-capture-frames")), {
      timeout: 15_000,
      message: "the browser never sent a capture frame",
    })
    .toBeGreaterThan(0);

  // What was said is transcribed, so the person can read their own sentence back while speaking.
  await expect(page.locator(".cc-voice")).toContainText(FIXTURE_SPOKEN, { timeout: 20_000 });

  // The answer arrives only if a second of real audio reached the node from the page, and it is the
  // agent's answer: the sentence was spoken, became a message, and the session read the reply back.
  await expect(page.locator(".cc-voice")).toContainText(AGENT_REPLY, { timeout: 20_000 });
  // The live model's own words never arrive, because it is no longer the one answering.
  await expect(page.locator(".cc-voice")).not.toContainText(FIXTURE_REPLY);

  // The answer is in the conversation behind the session, while the session is still open. The failure
  // this covers is real: the messages were written, and only a reload made them appear.
  await expect(page.locator('[data-role="assistant"]').last()).toContainText(AGENT_REPLY, { timeout: 20_000 });

  // Collapsed, the session stays running and stops hiding the conversation it is answering into.
  await page.locator('[data-voice-minimize="true"]').click();
  await expect(page.locator('[data-voice-collapsed="true"]')).toBeVisible({ timeout: 15_000 });
  // The body's parts go, except the waveform: it is the only evidence on screen that the microphone is
  // still live, and hiding it is what made a collapsed session look silent.
  await expect(page.locator(".cc-voice-orb")).toBeHidden();
  await expect(page.locator(".cc-voice-wave")).toBeVisible();
  // And the labels are gone, because the bar is one line tall: a status reading "Đang ngh…" looks like a fault
  // rather than a status, which is what the screenshots showed.
  await expect(page.locator(".cc-voice-action-text:visible")).toHaveCount(0);
  // The row is even: every button sits at the same height and as far from the next as the others do.
  const size = page.viewportSize()!;
  for (const width of [1280, 768, 390]) {
    await page.setViewportSize({ width, height: 800 });
    const boxes = await page.locator(".cc-voice-controls .cc-voice-action-icon").evaluateAll((icons) => icons.map((icon) => icon.getBoundingClientRect()).map(({ x, y, height }) => ({ x, y, middle: y + height / 2 })));
    expect(boxes, String(width)).toHaveLength(5);
    // The stage's bar leads with a larger microphone beside the status and the waveform: it shares the row's middle line,
    // and the four controls after it are the even row. The classic bar is one even row of five.
    const line = boxes.map(({ y, middle }) => (STAGE_RUN ? middle : y));
    expect(Math.max(...line) - Math.min(...line), String(width)).toBeLessThan(1);
    const row = STAGE_RUN ? boxes.slice(1) : boxes;
    const steps = row.slice(1).map(({ x }, index) => x - row[index]!.x);
    expect(Math.max(...steps) - Math.min(...steps), String(width)).toBeLessThan(1);
    await page.screenshot({ path: join(EVIDENCE, `voice-01b-small-orb-${String(width)}.png`) });
  }
  await page.setViewportSize(size);
  // Still the same conversation, still the answer, and still updating rather than frozen.
  await expect(page.locator('[data-role="assistant"]').last()).toContainText(AGENT_REPLY);
  await page.screenshot({ path: join(EVIDENCE, "voice-01b-collapsed-over-conversation.png"), fullPage: true });
  await page.locator('[data-voice-minimize="true"]').click();
  await expect(page.locator('[data-voice-collapsed="false"]')).toBeVisible({ timeout: 15_000 });

  // Audio came back and was scheduled for playback, in more than one frame.
  const frames = Number(await page.locator("[data-voice-state]").getAttribute("data-voice-audio-frames"));
  expect(frames).toBeGreaterThan(1);
  await expect.poll(() => playedThrough, {
    timeout: 15_000,
    message: "the browser did not acknowledge the last queued audio frame",
  }).toBeGreaterThanOrEqual(frames);

  // The waveform is driven by the frames themselves, so a row of bars that never moves would be a
  // picture of a microphone rather than a reaction to one.
  await expect.poll(async () => Number(await page.locator(".cc-voice").getAttribute("data-voice-level")), {
    timeout: 15_000,
    message: "no audio level was ever reported",
  }).toBeGreaterThan(0);

  await page.screenshot({ path: join(EVIDENCE, "voice-01-listening-with-transcript.png"), fullPage: true });

  // Mute is local and immediate, and it is visible.
  await page.locator("[data-voice-mute='true']").click();
  await expect(page.locator("[data-voice-mute='true']")).toHaveAttribute("data-muted", "true");
  await page.locator("[data-voice-mute='true']").click();
  await expect(page.locator("[data-voice-mute='true']")).toHaveAttribute("data-muted", "false");

  // Ending leaves the voice mode; the recording is what proves the session was real, and that is
  // asserted after the reload rather than on a panel that no longer exists.
  await page.locator("[data-voice-end='true']").click();
  await expect(page.locator(".cc-voice")).toBeHidden({ timeout: 15_000 });
  await expect(page.locator("[data-composer='true']")).toBeVisible();
  await page.screenshot({ path: join(EVIDENCE, "voice-02-after-ending.png"), fullPage: true });

  // The stored transcript survives a reload, which is the difference between showing a transcript
  // and recording a session. It is the assistant's answer that is stored, because that is the message
  // the agent's turn wrote while the sentence was being said.
  await page.reload();
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-role="assistant"]').last()).toContainText(AGENT_REPLY, {
    timeout: 15_000,
  });
  await page.screenshot({ path: join(EVIDENCE, "voice-03-recorded-after-reload.png"), fullPage: true });
});

test("quiet replies keep the microphone and transcript live across an explicit reopen", async ({ page }) => {
  await openApp(page);
  const open = page.locator('[data-voice-open="true"]');
  const voice = page.locator("[data-voice-state]");
  const mic = voice.locator("[data-voice-mute]");
  const sound = voice.locator("[data-voice-reply-sound]");
  const end = voice.locator("[data-voice-end]");
  let sessions = 0;
  let closed = 0;
  let outputFrames = 0;
  let drained = 0;
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== "/voice") return;
    sessions += 1;
    socket.on("close", () => { closed += 1; });
    if (sessions !== 2) return;
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string") outputFrames += 1;
    });
    socket.on("framesent", ({ payload }) => {
      if (typeof payload !== "string" || !payload.includes("playback-drained")) return;
      const report = JSON.parse(payload);
      if (report.type === "playback-drained" && report.version === 1) drained = report.through;
    });
  });

  await open.click();
  await openVoiceScreen(page);
  await expect(mic).toBeEnabled({ timeout: 15_000 });
  await mic.press("Space");
  await expect(mic).toHaveAttribute("data-muted", "true");
  await expect(sound).toBeVisible();
  await expect(sound).toHaveRole("button");
  await expect(sound).toHaveAccessibleName(/\S/);
  await expect(sound).toHaveAttribute("aria-pressed", "false");
  await sound.press("Enter");
  await expect(sound).toHaveAttribute("aria-pressed", "true");
  await expect(mic).toHaveAttribute("data-muted", "true");
  await end.click();
  await expect(voice).toBeHidden();
  await expect.poll(() => closed).toBe(1);
  expect(sessions).toBe(1);

  // Start quiet from the first frame, without racing a keypress against the fixture's short tone.
  await open.click();
  await openVoiceScreen(page);
  await expect(sound).toHaveAttribute("aria-pressed", "true");
  await expect(mic).toHaveAttribute("data-muted", "false");
  await expect(voice.locator("[data-voice-transcript]")).toContainText(FIXTURE_SPOKEN, { timeout: 20_000 });
  const answer = voice.locator("[data-voice-transcript-agent]");
  await expect(answer).toContainText(AGENT_REPLY, { timeout: 20_000 });
  await expect(answer).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(answer).toBeInViewport();
  for (const control of [mic, sound, end, voice.locator("[data-voice-type-instead]")]) {
    await expect(control).toBeInViewport({ ratio: 1 });
  }
  await page.screenshot({ path: join(EVIDENCE, "voice-quiet-replies.png") });
  await expect.poll(() => outputFrames > 1 && drained === outputFrames).toBe(true);
  await expect(voice).toHaveAttribute("data-voice-audio-frames", "0");

  // Only newly arriving frames can play after sound returns. Both controls use the same live socket.
  const quietThrough = drained;
  await sound.press("Space");
  await expect(sound).toHaveAttribute("aria-pressed", "false");
  await expect(mic).toHaveAttribute("data-muted", "false");
  await expect(voice).toHaveAttribute("data-voice-audio-frames", /^[1-9]\d*$/, { timeout: 20_000 });
  const scheduled = Number(await voice.getAttribute("data-voice-audio-frames"));
  expect(scheduled).toBeLessThanOrEqual(outputFrames - quietThrough);
  expect(sessions).toBe(2);
  await end.click();
  await expect.poll(() => closed).toBe(2);
});
