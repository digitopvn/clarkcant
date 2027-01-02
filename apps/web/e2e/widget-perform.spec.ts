import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type APIRequestContext, type FrameLocator, type Page } from "@playwright/test";
import { STAGE_RUN, test } from "./layout-journeys.ts";

import { closePageAfterEach } from "./close-page.ts";
import { holdVoiceAudio } from "./hold-voice-audio.ts";

closePageAfterEach();

/**
 * Clark performing an action an isolated widget offers, from what the person types in the composer.
 *
 * Each package is installed first and its widget placed through `place_widget`, the tool a model has, so the widget's
 * offered actions are bound the way a real install binds them. The person selects something in the widget, then types a
 * request; the fixture model calls `perform_widget_action`, the node checks it like any bound action, the page hands it
 * to the mounted frame, and the frame's answer becomes the tool's result. What changes is asserted in the frame itself.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error(
    "CC_E2E_NODE_PORT is not set, so this suite does not know which node it is testing; run it through playwright.config.ts",
  );
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;
const FRAME = "[data-pin-live] [data-widget-frame] iframe";

const SPREADSHEET = { packageId: "com.clarkcant.reference.spreadsheet", digest: "sha256:spreadsheet-digest", widgetId: "com.clarkcant.reference.spreadsheet.main@1" };
const TEXT_EDITOR = {
  packageId: "com.clarkcant.reference.text-editor",
  digest: "sha256:text-editor-reference-digest",
  widgetId: "com.clarkcant.reference.text-editor.main@1",
};

function token(): string {
  const parsed = JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string" || parsed.localToken === "") throw new Error("no local token");
  return parsed.localToken;
}

const headers = (): Record<string, string> => ({ authorization: `Bearer ${token()}` });

/** Installed for the journey, or restored when an earlier run uninstalled it. */
async function install(request: APIRequestContext, packageId: string, localDigest: string): Promise<void> {
  const listed = (await (await request.get(`${GATEWAY}/packages`, { headers: headers() })).json()) as { packages: { packageId: string }[] };
  if (listed.packages.some((entry) => entry.packageId === packageId)) return;
  const installed = await request.post(`${GATEWAY}/packages/install`, { headers: headers(), data: { packageId, version: "1.0.0", localDigest } });
  if (installed.ok()) return;
  const restored = await request.post(`${GATEWAY}/packages/${encodeURIComponent(packageId)}/restore`, { headers: headers() });
  expect(restored.ok(), `install answered ${String(installed.status())}: ${await installed.text()}`).toBe(true);
}

async function uninstall(request: APIRequestContext, packageId: string): Promise<void> {
  await request.post(`${GATEWAY}/packages/${encodeURIComponent(packageId)}/uninstall`, { headers: headers() });
}

async function say(page: Page, text: string): Promise<void> {
  const composer = page.locator("[data-composer='true']");
  await composer.waitFor();
  await composer.fill(text);
  await composer.press("Enter");
}

/** Place the widget through `place_widget` and open it live, as the person would. */
async function placeAndOpen(page: Page, widgetId: string, ready: string): Promise<FrameLocator> {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  await say(page, `place widget ${widgetId}`);
  await expect(page.getByText("Fixture: tui gọi place_widget").last()).toContainText("Actions you can perform on it", { timeout: 20_000 });
  const open = page.locator("[data-open-live]").last();
  await expect(open).toBeVisible({ timeout: 20_000 });
  await open.click();
  await expect(page.locator("[data-pin-live] [data-widget-frame]")).toHaveAttribute("data-frame-status", "ready", { timeout: 20_000 });
  const frame = page.frameLocator(FRAME);
  await expect(frame.locator(ready)).toHaveCount(1, { timeout: 20_000 });
  return frame;
}

const POLICY_KEY = "execution.policy";

async function storedPolicy(request: APIRequestContext): Promise<Record<string, unknown>> {
  const listed = (await (await request.get(`${GATEWAY}/preferences`, { headers: headers() })).json()) as { preferences: { key: string; value: unknown }[] };
  const policy = listed.preferences.find((entry) => entry.key === POLICY_KEY)?.value;
  if (typeof policy !== "object" || policy === null) throw new Error("the node reports no execution policy");
  return policy as Record<string, unknown>;
}

async function writePolicy(request: APIRequestContext, value: Record<string, unknown>): Promise<void> {
  const written = await request.put(`${GATEWAY}/preferences/${POLICY_KEY}`, { headers: headers(), data: { value } });
  expect(written.ok(), await written.text()).toBe(true);
}

/** Type a value into a cell of the sheet, as the person would. */
async function typeCell(page: Page, frame: FrameLocator, cell: string, value: string): Promise<void> {
  await frame.locator(`.cell[data-cell='${cell}']`).click();
  await page.keyboard.press("Enter");
  const editor = frame.locator("[data-sheet-editor]");
  await expect(editor).toBeVisible();
  await editor.fill(value);
  await page.keyboard.press("Enter");
  await expect(editor).toBeHidden();
}

test.afterAll(async ({ request }) => {
  await uninstall(request, SPREADSHEET.packageId);
  await uninstall(request, TEXT_EDITOR.packageId);
});

test("a range selected in the spreadsheet is formatted as a percentage when the person asks in the composer", async ({ page, request }) => {
  test.setTimeout(180_000);
  await install(request, SPREADSHEET.packageId, SPREADSHEET.digest);
  await page.setViewportSize({ width: 1280, height: 900 });
  const frame = await placeAndOpen(page, SPREADSHEET.widgetId, "#root[data-widget-ready='true']");

  // A value to format: 0.25 in B2 and C3, shown plain.
  for (const cell of ["B2", "C3"]) {
    await frame.locator(`.cell[data-cell='${cell}']`).click();
    await page.keyboard.press("Enter");
    const editor = frame.locator("[data-sheet-editor]");
    await expect(editor).toBeVisible();
    await editor.fill("0.25");
    await page.keyboard.press("Enter");
    await expect(editor).toBeHidden();
  }
  await expect(frame.locator(".cell[data-cell='B2']").first()).toHaveText("0.25");

  await frame.locator(".cell[data-cell='B2']").click();
  await frame.locator(".cell[data-cell='C3']").click({ modifiers: ["Shift"] });
  await expect(frame.locator("[data-sheet-address]")).toHaveText("C3 · B2:C3");

  const streamed = page.waitForRequest((sent) => sent.method() === "POST" && new URL(sent.url()).pathname.endsWith("/messages/stream"));
  await say(page, "format this as a percentage");
  const streamUrl = (await streamed).url();
  await expect(page.getByText("Fixture: tui gọi perform_widget_action").last()).toContainText("Done", { timeout: 30_000 });
  await expect(frame.locator("[data-sheet-status]")).toHaveText("Clark đã định dạng B2:C3 thành phần trăm.");
  await expect(frame.locator(".cell[data-cell='B2']").first()).toHaveText("25%");
  await expect(frame.locator(".cell[data-cell='C3']").first()).toHaveText("25%");

  // Undo steps back the format Clark applied, like one the person asked for.
  await frame.locator("[data-sheet-undo-format]").click();
  await expect(frame.locator(".cell[data-cell='B2']").first()).toHaveText("0.25");

  // A caller that never said it can hand a perform to a frame (a plain HTTP client, as the CLI or a relay is) is sent
  // none: the turn learns at once that nobody can ask the widget, rather than waiting on a report that cannot come.
  const machine = await request.post(streamUrl, {
    headers: { ...headers(), "content-type": "application/json", accept: "text/event-stream" },
    data: { text: "format this as a percentage" },
  });
  expect(machine.ok()).toBe(true);
  const machineReply = await machine.text();
  expect(machineReply).toContain("FRAME_NOT_MOUNTED");
  expect(machineReply).not.toContain("event: widget-perform");
  await expect(frame.locator(".cell[data-cell='B2']").first()).toHaveText("0.25");

  // Closed, the widget cannot be asked from this page either: the refusal reaches the conversation, nothing changes.
  await page.locator("[data-close-live]").first().click();
  await expect(page.locator("[data-pin-live] [data-widget-frame]")).toHaveCount(0);
  await say(page, "format this as a percentage");
  await expect(page.getByText("Fixture: tui gọi perform_widget_action").last()).toContainText("Not performed", { timeout: 30_000 });
  await expect(page.getByText("Fixture: tui gọi perform_widget_action").last()).toContainText("FRAME_NOT_MOUNTED");
});

test("under Ask, Clark's perform waits on the host's card: refused, nothing changes; approved, the range is formatted", async ({ page, request }) => {
  const { cell, waitForSelection } = await openSheetForSelectionChange(page, request);
  const published = waitForSelection("B2");
  await cell("B2").click();
  await published;
  await expect(cell("B2")).toHaveText("0.25");

  const previous = await storedPolicy(request);
  try {
    await writePolicy(request, { ...previous, rules: [{ effectCategory: "local-write", decision: "ask" }] });

    // The card shows everything the widget would be sent, and nothing reaches the widget until the person answers.
    await say(page, "format this as a percentage");
    const refused = page.locator("[data-host-card='approval']").last();
    await expect(refused).toBeVisible({ timeout: 30_000 });
    await expect(refused).toContainText('"format": "percent"');
    await refused.locator("[data-deny]").click();
    await expect(page.getByText(/Đã từ chối: widget không được yêu cầu|Refused: the widget was not asked/u).last()).toBeVisible({ timeout: 20_000 });
    await expect(cell("B2")).toHaveText("0.25");
    await expect(cell("C3")).toHaveText("0.5");

    // Asked again, a new card; approved on this screen, which shows the widget, the frame does it.
    await say(page, "format this as a percentage");
    const approved = page.locator("[data-host-card='approval']").last();
    await expect(approved.locator("[data-approve]")).toBeEnabled({ timeout: 30_000 });
    await approved.locator("[data-approve]").click();
    await expect(cell("B2")).toHaveText("25%", { timeout: 30_000 });
    await expect(cell("C3")).toHaveText("0.5");
    await expect(page.getByText(/Đã duyệt: widget đã thực hiện|Approved: the widget performed/u).last()).toBeVisible({ timeout: 20_000 });
  } finally {
    await writePolicy(request, previous);
  }
});

async function openSheetForSelectionChange(page: Page, request: APIRequestContext) {
  test.setTimeout(180_000);
  await install(request, SPREADSHEET.packageId, SPREADSHEET.digest);
  await page.setViewportSize({ width: 1280, height: 900 });
  const frame = await placeAndOpen(page, SPREADSHEET.widgetId, "#root[data-widget-ready='true']");
  const cell = (name: string) => frame.locator(`.cell[data-cell='${name}']`);
  const instanceId = await page.locator("[data-pin-live] [data-widget-frame]").getAttribute("data-widget-frame");
  // The editor closes before the save finishes. Ask only after both values reach the node.
  const saved = page.waitForResponse(async (response) => {
    const url = new URL(response.url());
    if (url.origin !== GATEWAY || !url.pathname.endsWith(`/widgets/${instanceId}/state`) ||
        response.request().method() !== "POST" || !response.ok()) return false;
    const { state } = await response.json() as { state: { edits: Record<string, string> } };
    return state.edits["B2"] === "0.25" && state.edits["C3"] === "0.5";
  });
  // Cursor moves publish a selection without editing the sheet. The node must hold the
  // exact range before a request, even on a fast browser.
  const waitForSelection = (range: string) =>
    page.waitForResponse((response) => {
      const sent = response.request();
      const url = new URL(sent.url());
      if (sent.method() !== "POST" || url.origin !== GATEWAY || !url.pathname.endsWith(`/widgets/${instanceId}/semantic`)) return false;
      const { proposal } = sent.postDataJSON() as { proposal: { selectedIds?: string[] } };
      return proposal.selectedIds?.length === 1 && proposal.selectedIds[0] === range && response.ok();
    });
  await typeCell(page, frame, "B2", "0.25");
  // Enter in C3 selects C4. Wait for that publication as well as the save so an
  // earlier B2 response cannot be mistaken for a fresh selection after setup.
  const moved = waitForSelection("C4");
  await typeCell(page, frame, "C3", "0.5");
  await Promise.all([saved, moved]);
  return { frame, cell, waitForSelection };
}

// Hold C3's publication until the page answers the perform. Only the frame host knows
// the selection has moved while the node still sees the original range.
async function checkPendingSelection(
  page: Page,
  frame: FrameLocator,
  semanticUrl: string,
  perform: (selectC3: () => Promise<void>) => Promise<void>,
): Promise<void> {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(semanticUrl, async (route) => {
    await held;
    await route.continue();
  }, { times: 1 });
  const sent = page.waitForRequest(semanticUrl);
  try {
    const reported = page.waitForResponse((response) =>
      response.url().startsWith(`${GATEWAY}/app-intents/widget-perform/`) && response.request().method() === "POST",
    );
    await perform(async () => {
      await frame.locator(".cell[data-cell='C3']").click();
      await expect(frame.locator("[data-sheet-address]")).toHaveText("C3");
      const selection = await sent;
      expect(selection.method()).toBe("POST");
      expect(selection.postDataJSON()).toMatchObject({ proposal: { selectedIds: ["C3"] } });
    });
    const report = await reported;
    expect(report.ok()).toBe(true);
    expect(report.request().postDataJSON()).toMatchObject({ status: "refused", by: "page", code: "WIDGET_TARGET_STALE" });
  } finally {
    release();
  }
  expect((await (await sent).response())?.ok()).toBe(true);
}

async function checkStaleFormat(page: Page, request: APIRequestContext, change: "published" | "in-flight" | "saved"): Promise<void> {
  const { frame, cell, waitForSelection } = await openSheetForSelectionChange(page, request);
  const selectRange = async (from: string, to: string) => {
    const range = `${from}:${to}`;
    const published = waitForSelection(range);
    await cell(from).click();
    await cell(to).click({ modifiers: ["Shift"] });
    await expect(frame.locator("[data-sheet-address]")).toHaveText(`${to} · ${range}`);
    return (await published).url();
  };
  const readSheet = async (semanticUrl: string) => {
    const live = await request.get(semanticUrl.replace(/\/semantic$/u, "/live"), { headers: headers() });
    expect(live.ok()).toBe(true);
    const sheet = (await live.json()) as { revision: number; stateRevision: number; state: { edits: Record<string, string> } };
    expect(sheet.revision).toEqual(expect.any(Number));
    return sheet;
  };

  const previous = await storedPolicy(request);
  try {
    await writePolicy(request, { ...previous, rules: [{ effectCategory: "local-write", decision: "ask" }] });
    const semanticUrl = await selectRange("B2", "B3");
    const before = await readSheet(semanticUrl);
    await say(page, "format this as a percentage");
    const approve = page.locator("[data-host-card='approval'] [data-approve]");
    await expect(approve).toBeEnabled({ timeout: 30_000 });
    const original = await approve.getAttribute("data-approve");

    if (change === "in-flight") {
      await checkPendingSelection(page, frame, semanticUrl, async (selectC3) => {
        await selectC3();
        await approve.click();
      });
      await selectRange("C2", "C3");
    } else {
      if (change === "saved") {
        // Blur commits an ordinary edit without moving the cursor or changing the range.
        const saved = page.waitForResponse((response) =>
          response.url() === semanticUrl.replace(/\/semantic$/u, "/state") && response.request().method() === "POST",
        );
        const published = waitForSelection("B2:B3");
        await frame.getByRole("grid").press("F2");
        const editor = frame.locator("[data-sheet-editor]");
        await editor.fill("0.75");
        await editor.blur();
        expect((await saved).ok()).toBe(true);
        await published;
        await expect(frame.locator("[data-sheet-address]")).toHaveText("B3 · B2:B3");
        const after = await readSheet(semanticUrl);
        expect(after.stateRevision).toBeGreaterThan(before.stateRevision);
        expect(after.state.edits["B3"]).toBe("0.75");
      } else {
        expect((await readSheet(await selectRange("C2", "C3"))).revision).toBe(before.revision);
      }
      const decision = page.waitForResponse((response) =>
        response.url().endsWith(`/approvals/${original}/decide`) && response.request().method() === "POST",
      );
      await approve.click();
      const answer = await decision;
      expect(answer.ok()).toBe(true);
      expect(await answer.json()).not.toHaveProperty("perform");
      const stale = /vùng chọn ban đầu\. Không có gì được gửi\. Hãy kiểm tra vùng chọn|original widget and selection\. Nothing was sent\. Check the selection/u;
      await expect(page.getByText(stale)).toBeVisible();
    }
    await expect(approve).toHaveCount(0);
    await expect(cell("B2")).toHaveText("0.25");
    await expect(cell("C3")).toHaveText("0.5");
    if (change === "saved") await expect(cell("B3")).toHaveText("0.75");

    await say(page, "format this as a percentage");
    await expect(approve).toBeEnabled({ timeout: 30_000 });
    expect(await approve.getAttribute("data-approve")).not.toBe(original);
    await approve.click();
    await expect(page.getByText(/Đã duyệt: widget đã thực hiện|Approved: the widget performed/u)).toBeVisible({ timeout: 20_000 });
    const range = change === "saved" ? "B2:B3" : "C2:C3";
    await expect(frame.locator("[data-sheet-status]")).toHaveText(`Clark đã định dạng ${range} thành phần trăm.`);
    await expect(cell("B2")).toHaveText(change === "saved" ? "25%" : "0.25");
    await expect(cell("C3")).toHaveText(change === "saved" ? "0.5" : "50%");
    if (change === "saved") await expect(cell("B3")).toHaveText("75%");
  } finally {
    await writePolicy(request, previous);
  }
}

test("approving after a selection change formats neither range until a fresh request is approved", async ({ page, request }) => {
  await checkStaleFormat(page, request, "published");
});

test("approving while a selection change is in flight cannot format the new selection", async ({ page, request }) => {
  await checkStaleFormat(page, request, "in-flight");
});

test("approving after a saved cell edit cannot format the same range without a fresh request", async ({ page, request }) => {
  await checkStaleFormat(page, request, "saved");
});

async function askForPercentByVoice(page: Page, request: APIRequestContext): Promise<void> {
  const scripted = await request.post(`${GATEWAY}/voice-fixture/words`, { headers: headers(), data: { words: "format this as a percentage" } });
  expect(scripted.status()).toBe(200);
  await page.locator('[data-voice-open="true"]').click();
}

test("a spoken format while a selection change is in flight leaves both cells untouched until a fresh request", async ({ page, request }) => {
  const whilePaused = await holdVoiceAudio(page);
  const { frame, cell, waitForSelection } = await openSheetForSelectionChange(page, request);
  const published = waitForSelection("B2");
  await cell("B2").click();
  const semanticUrl = (await published).url();

  await askForPercentByVoice(page, request);
  await checkPendingSelection(page, frame, semanticUrl, (selectC3) => whilePaused(async () => {
    // Out of the way of the sheet. On the stage the session is already its small bar.
    if (!STAGE_RUN) await page.locator("[data-voice-minimize]").click();
    await selectC3();
  }));
  // The fixture repeats its sentence. Start a new session for the deliberate retry.
  await page.locator("[data-voice-end]").click();
  await expect(page.locator("[data-host-card='approval']")).toHaveCount(0);
  await expect(cell("B2")).toHaveText("0.25");
  await expect(cell("C3")).toHaveText("0.5");

  await askForPercentByVoice(page, request);
  await expect(cell("C3")).toHaveText("50%", { timeout: 30_000 });
  await page.locator("[data-voice-end]").click();
  await expect(cell("B2")).toHaveText("0.25");
  await expect(page.locator("[data-host-card='approval']")).toHaveCount(0);
  // Each format creates an undo entry, even if it repeats the same format.
  const undo = frame.locator("[data-sheet-undo-format]");
  await undo.click();
  await expect(cell("C3")).toHaveText("0.5");
  await expect(undo).toBeHidden();
});

/**
 * The same request said out loud while the sheet is focused: "format this as a percentage", which names none of the
 * sheet's labels (its action's label is "Định dạng vùng đang chọn"). The voice session hands the sentence to Clark's
 * turn with the sheet's offered actions as data; the fixture model takes the binding id from that data — a spoken turn
 * without it performs nothing — and performs through `perform_widget_action`, and the page's voice socket hands the
 * request to the frame. The provider is the voice fixture (`CC_VOICE_FIXTURE=1`); the socket, the policy and the frame
 * are real.
 */
test("a range is formatted when the person says so out loud without naming the action's label", async ({ page, request }) => {
  const { cell, waitForSelection } = await openSheetForSelectionChange(page, request);
  const published = waitForSelection("B2");
  await cell("B2").click();
  await published;
  await expect(cell("B2")).toHaveText("0.25");

  await askForPercentByVoice(page, request);
  await expect(cell("B2")).toHaveText("25%", { timeout: 30_000 });
  await expect(cell("C3")).toHaveText("0.5");
  await expect(page.getByText("Fixture: tui gọi perform_widget_action").last()).toContainText("Done", { timeout: 30_000 });
});

test("the text selected in the editor is replaced when the person asks in the composer", async ({ page, request }) => {
  test.setTimeout(180_000);
  await install(request, TEXT_EDITOR.packageId, TEXT_EDITOR.digest);
  await page.setViewportSize({ width: 1280, height: 900 });
  const frame = await placeAndOpen(page, TEXT_EDITOR.widgetId, "#root[data-editor-ready='true']");

  await frame.locator("[data-editor-open]").click();
  const prompt = page.locator("[data-artifact-prompt='pick']");
  await expect(prompt).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await prompt.locator("[data-artifact-choose]").click();
  await (await chooser).setFiles({ name: "ghi-chu.txt", mimeType: "text/plain", buffer: Buffer.from("Dòng một.\nhãy viết hoa câu này.\nDòng ba.\n") });
  await expect(frame.locator("[data-editor-status='opened']")).toHaveCount(1, { timeout: 20_000 });

  // The editor says what is selected once the selection settles; the request is sent after the node holds it, as a
  // person typing would be.
  const published = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/widgets\/[^/]+\/semantic$/.test(new URL(response.url()).pathname) &&
      (response.request().postData() ?? "").includes("selectedText") &&
      response.ok(),
  );
  await frame.locator("[data-editor-text]").evaluate((element) => {
    const area = element as HTMLTextAreaElement;
    const start = area.value.indexOf("hãy viết hoa câu này.");
    area.focus();
    area.setSelectionRange(start, start + "hãy viết hoa câu này.".length);
    area.dispatchEvent(new Event("select"));
  });
  await expect(frame.locator("[data-editor-meta]")).toContainText("đã chọn 21 ký tự");
  await published;

  await say(page, "uppercase the selection");
  await expect(page.getByText("Fixture: tui gọi perform_widget_action").last()).toContainText("Done", { timeout: 30_000 });
  await expect(frame.locator("[data-editor-text]")).toHaveValue("Dòng một.\nHÃY VIẾT HOA CÂU NÀY.\nDòng ba.\n");
  await expect(frame.locator("[data-editor-status]")).toContainText("Clark đã thay đoạn đã chọn.");
  await expect(frame.locator("[data-editor-dirty]")).toHaveAttribute("data-editor-dirty", "true");
});
