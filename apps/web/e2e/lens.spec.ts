import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, type Locator, type Page, type TestInfo } from "@playwright/test";

import type { Instant, Pin, TurnSceneSent, WidgetInstance } from "@clarkcant/contracts";
import { rgbaPng } from "../../runtime/src/test-support/fake-image-service.ts";
import { createPin, upsertWidgetInstance } from "../../../packages/storage/src/repositories/widgets.ts";
import { card, elsewhere, items, note, openCanvas, send, speak, test, type Bench } from "./canvas-bench.ts";

/**
 * Numbers on what is on the screen, used by typing, by voice, by keyboard, by touch and by a list that is only heard.
 *
 * Speech is scripted on the node, so nothing here says how well a number is recognised, and no person was timed.
 */

const numbers = (page: Page): Locator => page.locator("[data-lens-number]");
const chosen = async (page: Page): Promise<string[]> => page.locator("[data-lens-number][aria-selected='true']").evaluateAll((all) => all.map((one) => one.textContent ?? ""));
const list = (page: Page): Locator => page.getByRole("listbox", { name: "Các mục đã đánh số" });
/** Three rows of three with names that are easy to mix up. */
const nine = (): object[] => Array.from({ length: 9 }, (_, at) => note(`n${String(at + 1)}`, `Ảnh quán ${String((at % 3) + 1)}`, ((at % 3) - 1) * 300, (Math.floor(at / 3) - 1) * 190));
const refs = async (page: Page): Promise<Record<string, string | null>> => Object.fromEntries(await numbers(page).evaluateAll((all) => all.map((one) => [one.textContent ?? "", one.getAttribute("data-lens-ref")])));

/** A picture of 960 by 640 that the node keeps, shown on the canvas by the widget for one, or several by the one for those. */
async function picture(bench: Bench, ...alts: string[]): Promise<object> {
  const { node, api } = bench;
  const imageRefs: string[] = [];
  for (const [index, altText] of (alts.length === 0 ? ["Mặt tiền quán"] : alts).entries()) {
    const png = rgbaPng(960, 640, Uint8Array.from({ length: 960 * 640 * 4 }, (_, at) => (at % 4 === 3 ? 255 : at % 4 === 0 ? Math.floor((at / 4 % 960) / 4) : 90 + index * 40)));
    imageRefs.push((await api<{ image: { imageId: string } }>("POST", "/images", { dataBase64: png.toString("base64"), mimeType: "image/png", altText })).image.imageId);
  }
  const [id, props] = alts.length === 0 ? ["canvas.image@1", { imageRef: imageRefs[0], alt: "Mặt tiền quán" }] : ["canvas.gallery@1", { imageRefs, alts }];
  const { nodeId, ownerPrincipalId } = JSON.parse(readFileSync(join(node.dataDir, "identity.json"), "utf8")) as Pick<WidgetInstance, "ownerPrincipalId"> & { nodeId: string };
  const { conversationId } = await api<{ conversationId: string }>("POST", "/conversations", { title: "Ảnh quán" });
  const db = new DatabaseSync(join(node.dataDir, "node.sqlite"), { timeout: 5_000 });
  try {
    // SAFETY: ids and an instant this file writes itself; the node reads the row back through its own contract.
    upsertWidgetInstance(db, {
      instanceId: "winst_front", definitionRef: { id, version: "0.1.0", packageDigest: `sha256:${"b".repeat(64)}` }, ownerNodeId: nodeId, ownerPrincipalId, revision: 1, presentationRevision: 1,
      dataRevision: 1, actionBindingRevision: 1, props, dataRefs: [], connectionRefs: [], actionBindingIds: [], lifecycle: "active",
    } as unknown as WidgetInstance, "2026-12-01T09:00:00.000Z" as Instant);
    createPin(db, { pinId: "pin_front", conversationId, instanceId: "winst_front", displayMode: "compact", position: 0, refreshPolicy: "manual", createdAt: "2026-12-01T09:00:00.000Z" } as unknown as Pin);
  } finally {
    db.close();
  }
  return { type: "item.add", itemId: "sitem_front", target: { kind: "widget", nodeId, instanceId: "winst_front", conversationId }, title: "Mặt tiền quán", position: { x: 0, y: 0 }, size: { width: 640, height: 520 } };
}
const squares = (page: Page): Locator => page.locator(".cc-lens-thing[data-square]");
/** The part of its picture that each square is, as its ref says it. */
const partOf = (ref: string | null): { x: number; y: number; width: number; height: number; of: string } => {
  const [, x, y, width, height, of] = /\/region:(\d+),(\d+),(\d+),(\d+)@(\d+x\d+)$/.exec(ref ?? "") ?? [];
  return { x: Number(x), y: Number(y), width: Number(width), height: Number(height), of: of ?? "" };
};

async function capture(page: Page): Promise<Buffer> {
  const frame = page.locator("[data-canvas]");
  // The canvas the way an export takes it (`withoutChrome`).
  await frame.evaluate((root) => {
    root.setAttribute("data-canvas-capturing", "true");
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const stage = (await page.locator("[data-canvas-stage]").boundingBox())!;
  const picture = await page.screenshot({ clip: { ...stage, height: stage.height - 24 }, animations: "disabled", caret: "hide" });
  await frame.evaluate((root) => root.removeAttribute("data-canvas-capturing"));
  return picture;
}

test("typed: numbers go up, exactly those that were said are chosen, and only what is asked for next is done", async ({ bench }) => {
  const { page } = bench;
  await openCanvas(bench, ...nine());
  await send(page, "đánh số lên");
  await expect(numbers(page)).toHaveCount(9);
  await send(page, "lấy từ 3 tới 8 trừ số 6");
  await expect.poll(() => chosen(page)).toEqual(["3", "4", "5", "7", "8"]);
  await send(page, "3 to 12");
  await expect(page.getByText("Không có số 10 đến 12", { exact: false }).first()).toBeAttached();
  expect(await chosen(page), "nothing of a sentence that was refused").toEqual(["3", "4", "5", "7", "8"]);
  await send(page, "bỏ số 4");
  await expect.poll(() => chosen(page)).toEqual(["3", "5", "7", "8"]);
  await send(page, "hoàn tác");
  await expect.poll(() => chosen(page)).toEqual(["3", "4", "5", "7", "8"]);
  expect(await items(bench), "choosing is all that happened").toHaveLength(9);
  const { 2: second } = await refs(page);
  await send(page, "xóa số 2");
  await expect.poll(async () => (await items(bench)).map((id) => `item:${id}`)).not.toContain(second);
  expect(await items(bench)).toHaveLength(8);
  await expect(page.locator("[data-lens]"), "its own mark took over").toHaveAttribute("data-lens", "closed");
});

test("a number stays with its thing, goes when that goes, and never comes to mean another", async ({ bench }) => {
  const { page } = bench;
  await openCanvas(bench, ...nine());
  await send(page, "number everything");
  await expect(numbers(page)).toHaveCount(9);
  const before = await refs(page);
  const id = (number: number): string => (before[String(number)] ?? "").slice("item:".length);
  // Another screen moves one, removes one and puts something new where that stood.
  await elsewhere(bench, { type: "item.move", itemId: id(1), position: { x: 0, y: 300 } }, { type: "item.remove", itemId: id(4) }, note("new", "Mục mới", -300, 0));
  await expect(page.locator("[data-canvas-item='sitem_new']")).toBeVisible();
  await expect(numbers(page)).toHaveCount(8);
  const { 4: gone, ...kept } = before;
  expect(gone).toBeDefined();
  expect(await refs(page)).toEqual(kept);
  await send(page, "3 đến 5");
  await expect(page.getByText("Số 4 không còn chỉ đúng mục lúc đầu nữa", { exact: false }).first()).toBeAttached();
  expect(await chosen(page)).toEqual([]);
  await send(page, "đánh số lại");
  await expect(numbers(page)).toHaveCount(9);
});

test("spoken: choosing, refining, going back and putting the numbers away", async ({ bench }) => {
  const { page } = bench;
  await openCanvas(bench, ...nine());
  const say = (words: string): Promise<void> => speak(bench, words, 1);
  const done = (): Promise<void> => page.locator("[data-voice-end='true']").click();
  await say("đánh số lên");
  await expect(numbers(page)).toHaveCount(9, { timeout: 20_000 });
  await done();
  for (const [words, numbered] of [["lấy 2 tới 5 trừ 3", ["2", "4", "5"]], ["thêm số 9", ["2", "4", "5", "9"]], ["hoàn tác", ["2", "4", "5"]]] as const) {
    await say(words);
    await expect.poll(() => chosen(page), { timeout: 20_000, message: words }).toEqual(numbered);
    await done();
  }
  await say("tắt số đi");
  await expect(numbers(page)).toHaveCount(0, { timeout: 20_000 });
  expect(await items(bench)).toHaveLength(9);
});

test("by keyboard alone, as one list that is read out in order", async ({ bench }) => {
  const { page } = bench;
  await openCanvas(bench, ...nine(), ...[10, 11, 12].map((at) => note(`n${String(at)}`, `Ghi chú ${String(at)}`, 600, (at - 11) * 190)));
  await page.locator("[data-canvas-tool='number']").focus();
  await page.keyboard.press("Enter");
  await expect(list(page)).toBeFocused();
  await expect(page.locator(".cc-lens [role='status']")).toContainText("Đã đánh số 12 mục");
  const heard = await list(page).getByRole("option").evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")));
  expect(heard).toHaveLength(12);
  expect(heard.slice(0, 2)).toEqual([expect.stringMatching(/^Số 1: Ảnh quán/), expect.stringMatching(/^Số 2: /)]);
  const active = (): Promise<string | null> => list(page).evaluate((element) => document.getElementById(element.getAttribute("aria-activedescendant") ?? "")?.textContent ?? null);
  await page.keyboard.press("ArrowDown");
  expect(await active()).toBe("2");
  await page.keyboard.press("Space");
  // "1" could go on to be 12, so it waits. "7" could not.
  await page.keyboard.press("7");
  await expect.poll(() => chosen(page)).toEqual(["2", "7"]);
  await page.keyboard.press("1");
  expect(await chosen(page)).toEqual(["2", "7"]);
  await page.keyboard.press("2");
  await expect.poll(() => chosen(page)).toEqual(["2", "7", "12"]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => chosen(page)).toEqual(["2", "7"]);
  await page.keyboard.press("9");
  await page.keyboard.press("Shift+Home");
  await page.keyboard.press("Escape");
  await expect(numbers(page)).toHaveCount(0);
  await expect(page.locator("[data-canvas-tool='number']"), "back where it was asked for").toBeFocused();
  expect(await items(bench)).toHaveLength(12);
});

test("a picture of the canvas has none of the numbers in it", async ({ bench }) => {
  const { page } = bench;
  await openCanvas(bench, ...nine());
  await page.locator("[data-canvas]").focus();
  await page.waitForTimeout(500);
  const plain = await capture(page);
  await page.locator("[data-canvas-tool='number']").click();
  await numbers(page).nth(2).click();
  await expect.poll(() => chosen(page)).toEqual(["3"]);
  const shown = await page.screenshot({ clip: { ...(await page.locator("[data-canvas-stage]").boundingBox())! } });
  expect((await capture(page)).equals(plain), "the same picture with nine numbers up and one chosen").toBe(true);
  expect(shown.equals(plain)).toBe(false);
});

test("in the chat, a table's rows come before the table, and what is inside a framed app is said to have no numbers", async ({ bench }) => {
  const { page, api } = bench;
  await api("POST", "/packages/install", { packageId: "com.example.frame-widget", version: "1.0.0", localDigest: "sha256:frame-widget-digest" });
  await openCanvas(bench, note("only", "Ghi chú", 0));
  await page.locator("[data-canvas-tool='close']").click();
  await expect(page.locator("[data-canvas]")).toHaveCount(0);
  await send(page, `bố cục JSON ${JSON.stringify({
    title: "Kế hoạch quay",
    data: { scenes: { rows: [{ id: "s1", name: "Mở đầu" }, { id: "s2", name: "Chợ sớm" }, { id: "s3", name: "Bến sông" }] } },
    tables: [{ key: "scenes", label: "Cảnh", origin: "user", rowId: "id", roles: { label: "name" }, columns: [{ key: "name", label: "Tên cảnh", type: "text" }] }],
    layout: { kind: "stack", children: [{ kind: "widget", widget: "canvas.table@1", rows: { table: "scenes", fields: ["name"] }, props: { title: "Bảng cảnh" } }] },
  })}`);
  // Nobody asks about a table before it has come into sight.
  await expect(page.locator(".cc-row, .cc-onstage-result", { has: page.locator("[data-row-id='s3']") })).toHaveCSS("opacity", "1", { timeout: 30_000 });
  await send(page, "đánh số lên");
  await expect(numbers(page).first()).toBeVisible();
  const kinds = async (): Promise<string[]> => Object.values(await refs(page)).map((ref) => (ref ?? "").replace(/^widget:[^/]+/, "widget"));
  expect(await kinds()).toEqual(["widget/section:table-1", "widget/row:s1", "widget/row:s2", "widget/row:s3", "widget"]);
  await send(page, "2 và 4");
  await expect.poll(() => chosen(page)).toEqual(["2", "4"]);
  await page.locator("[data-lens-close]").click();

  // Opened below the conversation, the same rows are the ones that can be worked with, and they are numbered there.
  await page.locator("[data-open-live]").click();
  const live = page.locator("[data-pin-live]");
  // It fades in, and what cannot be seen yet gets no number.
  await expect(live.locator(".cc-card", { has: page.locator("[data-row-id='s1']") }).first()).toHaveCSS("opacity", "1", { timeout: 20_000 });
  await send(page, "đánh số lên");
  await expect(numbers(page).first()).toBeVisible();
  const row = Object.values(await refs(page)).findIndex((ref) => ref?.endsWith("/row:s1") === true);
  expect(row, "the row has no number").toBeGreaterThanOrEqual(0);
  const [number, drawn] = [(await numbers(page).nth(row).boundingBox())!, (await live.locator("[data-row-id='s1']").boundingBox())!];
  expect(Math.abs(number.y - drawn.y)).toBeLessThan(40);
  await page.locator("[data-lens-close]").click();

  await send(page, "widget cách ly");
  await expect(page.locator("[data-open-live]")).toHaveCount(2, { timeout: 30_000 });
  await page.locator("[data-open-live]").last().click();
  await expect(page.locator("[data-widget-frame]")).toHaveAttribute("data-frame-status", "ready", { timeout: 20_000 });
  await send(page, "đánh số lên");
  await expect(page.locator(".cc-lens [role='status']")).toContainText("Có 1 vùng không có cấu trúc để đọc");
  expect((await kinds()).at(-1), "the app itself has a number").toBe("widget");
});

test("a picture without parts is divided twice, and the place chosen in it is what the sentence is about", async ({ bench }) => {
  const { page } = bench;
  await openCanvas(bench, await picture(bench), note("menu", "Thực đơn", 480));
  const image = card(page, "front").locator("img[data-image-ref]");
  await expect(image).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => image.evaluate((shown: HTMLImageElement) => shown.naturalWidth)).toBe(960);

  // Said: the picture first, then a square of it, then a smaller one inside that.
  const say = async (words: string): Promise<void> => {
    await speak(bench, words, 1);
    await page.locator("[data-voice-end='true']").waitFor();
  };
  const done = (): Promise<void> => page.locator("[data-voice-end='true']").click();
  await send(page, "đánh số lên");
  await expect(numbers(page)).toHaveCount(2);
  const front = Object.entries(await refs(page)).find(([, ref]) => ref === "item:sitem_front")![0];
  await say(`chia ô số ${front}`);
  await expect(squares(page)).toHaveCount(9, { timeout: 20_000 });
  await done();
  const drawn = (await image.boundingBox())!;
  const middle = (await squares(page).nth(4).boundingBox())!;
  expect(Math.abs(middle.x + middle.width / 2 - (drawn.x + drawn.width / 2)), "the fifth square is the middle of the picture").toBeLessThan(3);
  expect(Math.abs(middle.y + middle.height / 2 - (drawn.y + drawn.height / 2))).toBeLessThan(3);
  await say("ô 5");
  await expect.poll(async () => partOf(Object.values(await refs(page))[0] ?? null).x, { timeout: 20_000 }).toBeGreaterThanOrEqual(319);
  await done();
  await expect(squares(page), "nine smaller ones, inside the one that was said").toHaveCount(9);
  await send(page, "số 1");
  await expect.poll(() => chosen(page)).toEqual(["1"]);
  const part = partOf((await refs(page))["1"] ?? null);
  expect(part.of).toBe("960x640");
  expect(Math.abs(part.x - 320)).toBeLessThanOrEqual(1);
  expect(Math.abs(part.y - 213)).toBeLessThanOrEqual(1);
  expect(Math.abs(part.width - 107)).toBeLessThanOrEqual(1);

  // Back the way it came, and by the keyboard alone from there.
  await send(page, "hoàn tác");
  await expect.poll(() => chosen(page)).toEqual([]);
  await send(page, "hoàn tác");
  await expect.poll(async () => partOf((await refs(page))["1"] ?? null).x).toBe(0);
  await page.getByRole("listbox", { name: "Các ô trong Mặt tiền quán" }).focus();
  await page.keyboard.press("9");
  await expect.poll(async () => partOf((await refs(page))["9"] ?? null)).toMatchObject({ of: "960x640" });
  await page.keyboard.press("9");
  await expect.poll(() => chosen(page)).toEqual(["9"]);
  const corner = partOf((await refs(page))["9"] ?? null);
  expect([corner.x + corner.width, corner.y + corner.height], "to the very edge of it").toEqual([960, 640]);
  expect(await page.locator("[data-lens-number]").first().getAttribute("aria-label")).toMatch(/^Ô 1: góc trên bên trái, /);

  // What Clark is asked about is that place in that version of the picture.
  const place = (await refs(page))["9"];
  const sent = page.waitForRequest((request) => request.method() === "POST" && /\/messages(?:\/stream)?$/.test(new URL(request.url()).pathname));
  await send(page, "chỗ này có gì");
  const { turnScene } = (await sent).postDataJSON() as { turnScene?: TurnSceneSent };
  expect(turnScene?.snapshot.selection).toEqual([place]);
  expect(turnScene?.snapshot.things.filter(({ ref }) => ref === place)).toHaveLength(1);
  expect(await items(bench), "choosing a place changes nothing").toHaveLength(2);
});

test("a browser that cannot be asked what is visible still numbers things and divides a picture", async ({ bench }) => {
  const { page } = bench;
  await page.addInitScript(() => { Reflect.deleteProperty(Element.prototype, "checkVisibility"); });
  await openCanvas(bench, note("n1", "Ảnh quán", -500, 0), await picture(bench));
  await send(page, "đánh số lên");
  await expect(numbers(page)).toHaveCount(2);
  const front = Object.entries(await refs(page)).find(([, ref]) => ref === "item:sitem_front")![0];
  await send(page, `chia ô số ${front}`);
  await expect(squares(page)).toHaveCount(9);
});

test("the squares on one of several pictures never come to be on another that is scrolled to", async ({ bench }) => {
  const { page } = bench;
  await openCanvas(bench, { ...(await picture(bench, "Mặt tiền", "Quầy bar", "Sân sau")), title: "Ảnh quán", size: { width: 360, height: 270 } });
  const images = card(page, "front").locator("img[data-image-ref]");
  await expect(images).toHaveCount(3, { timeout: 20_000 });
  await expect.poll(() => images.first().evaluate((shown: HTMLImageElement) => shown.naturalWidth)).toBe(960);
  // Two that look alike are rarely drawn alike to the last part of a pixel. That does not make the second one the larger.
  await page.addStyleTag({ content: ".cc-gallery li:nth-child(2) { margin-right: -0.4px; }" });
  await expect.poll(() => images.nth(1).evaluate((second: HTMLImageElement) => second.naturalWidth === 960 && second.getBoundingClientRect().width - document.querySelector("img[data-image-ref]")!.getBoundingClientRect().width > 0.1)).toBe(true);
  await send(page, "đánh số lên");
  await expect(numbers(page)).toHaveCount(1);
  await send(page, "chia ô số 1");
  await expect(squares(page)).toHaveCount(9);
  await expect(numbers(page).nth(4), "which of the pictures it is in is said").toHaveAttribute("aria-label", "Ô 5: chính giữa, Mặt tiền, Ảnh quán");
  await images.last().evaluate((last) => last.scrollIntoView({ block: "end" }));
  await expect(images.last()).toBeInViewport({ ratio: 0.9 });
  await expect(numbers(page), "the one they were on has given way").toHaveCount(0);
});

// A phone lists the work instead of laying it out, so the smallest screen with a canvas under a finger is a tablet.
test("numbers put up while the view is still moving are on everything it comes to rest on", async ({ bench }) => {
  const { page } = bench;
  await openCanvas(bench, ...Array.from({ length: 20 }, (_, at) => note(`w${String(at)}`, `Ghi chú ${String(at + 1)}`, (at % 5) * 900, Math.floor(at / 5) * 700)));
  await page.locator("[data-canvas-stage]").focus();
  for (let step = 0; step < 8; step += 1) await page.keyboard.press("+");
  await expect(page.locator(".cc-canvas-world")).not.toHaveAttribute("data-gliding");
  // One after the other, as fast as two sentences or two keys can come.
  await page.evaluate(async () => {
    document.querySelector<HTMLElement>("[data-canvas-tool='overview']")?.click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    document.querySelector<HTMLElement>("[data-canvas-tool='number']")?.click();
  });
  await expect(numbers(page)).toHaveCount(20);
});

test("in the list there is one set of numbers at a time", async ({ bench }) => {
  const { page } = bench;
  await openCanvas(bench, note("a", "Thực đơn", 0), note("b", "Khách mời", 300));
  await page.locator("[data-canvas-tool='list']").click();
  const own = page.locator(".cc-canvas-row-number").first();
  await expect(own).toBeVisible();
  await page.locator("[data-canvas-tool='number']").click();
  await expect(numbers(page)).toHaveCount(2);
  await expect(own).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(own).toBeVisible();
});

test.describe("on a tablet held upright", () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true });

  test("a finger chooses, takes back, goes on with what is chosen, or puts the numbers away", async ({ bench }) => {
    const { page } = bench;
    await page.setViewportSize({ width: 820, height: 1180 });
    await openCanvas(bench, ...["Một", "Hai", "Ba"].map((title, at) => note(`t${String(at)}`, title, 0, at * 200 - 200)));
    await page.locator("[data-canvas-tool='number']").tap();
    await expect(numbers(page)).toHaveCount(3);
    const box = (await numbers(page).first().boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    const bar = (await page.locator(".cc-lens-bar").boundingBox())!;
    expect(box.y, "not under the bar, where no finger could reach it").toBeGreaterThanOrEqual(bar.y + bar.height);
    await numbers(page).nth(0).tap();
    await numbers(page).nth(2).tap();
    await expect.poll(() => chosen(page)).toEqual(["1", "3"]);
    await page.locator(".cc-lens-bar").getByRole("button", { name: "Hoàn tác" }).tap();
    await expect.poll(() => chosen(page)).toEqual(["1"]);
    await page.locator("[data-lens-use]").tap();
    await expect(numbers(page)).toHaveCount(0);
    await expect(page.locator("[data-canvas-chrome='outline']")).toHaveCount(1);
    await page.locator("[data-canvas-tool='number']").tap();
    await page.locator("[data-lens-close]").tap();
    await expect(numbers(page)).toHaveCount(0);
    expect(await items(bench)).toHaveLength(3);
  });

  test("a finger divides a picture and takes one square of it", async ({ bench }) => {
    const { page } = bench;
    await page.setViewportSize({ width: 820, height: 1180 });
    await openCanvas(bench, await picture(bench));
    await expect(card(page, "front").locator("img[data-image-ref]")).toBeVisible({ timeout: 20_000 });
    await page.locator("[data-canvas-tool='number']").tap();
    await numbers(page).first().tap();
    await page.locator("[data-lens-divide]").tap();
    await expect(squares(page)).toHaveCount(9);
    const box = (await numbers(page).nth(4).boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    await numbers(page).nth(5).tap();
    // Closer still when nine more numbers fit under a finger, and otherwise this square is the place.
    const place = partOf((await refs(page))[(await chosen(page))[0] ?? "1"] ?? null);
    expect(place.x).toBeGreaterThanOrEqual(639);
    await page.locator("[data-lens-close]").tap();
    await expect(numbers(page)).toHaveCount(0);
  });
});

/** Five of nine by number and the same five by hand, both by a script: what it takes, and how many were wrong. */
test("choosing by number takes no wrong thing, and both ways are timed", async ({ bench }, info) => {
  const { page } = bench;
  await openCanvas(bench, ...nine());
  await page.locator("[data-canvas-tool='number']").click();
  const all = await refs(page);
  const wanted = [3, 4, 5, 7, 8].map((number) => (all[String(number)] ?? "").slice("item:".length));
  const started = Date.now();
  await send(page, "3 đến 8 trừ 6");
  await expect.poll(() => chosen(page)).toHaveLength(5);
  const byNumber = { ms: Date.now() - started, wrong: (await page.locator("[data-lens-number][aria-selected='true']").evaluateAll((some) => some.map((one) => one.getAttribute("data-lens-ref")))).filter((ref) => !wanted.includes((ref ?? "").slice("item:".length))).length };
  await page.locator("[data-lens-close]").click();
  const again = Date.now();
  await page.locator("[data-canvas-tool='list']").click();
  for (const id of wanted) await page.locator(`[data-canvas-row='${id}'] input[type='checkbox']`).check();
  const checked = await page.locator("[data-canvas-row]:has(input:checked)").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-canvas-row")));
  const byHand = { ms: Date.now() - again, wrong: checked.filter((id) => !wanted.includes(id ?? "")).length };
  expect(checked).toHaveLength(5);
  await record(info, bench, { task: "5 of 9 items with 3 repeated names", byNumber, byHand });
  expect(byNumber.wrong).toBe(0);
});

/** Thirteen of thirty that look alike, once by saying numbers and once by ticking them, both by a script. */
test("thirty alike keep their numbers when the page is laid out anew, and one sentence does what takes a press for each by hand", async ({ bench }, info) => {
  const { page } = bench;
  const alike = Array.from({ length: 30 }, (_, at) => ({ ...note(`a${String(at + 1)}`, `Ảnh quán ${String((at % 3) + 1)}`, ((at % 6) - 2.5) * 215, (Math.floor(at / 6) - 2) * 130), size: { width: 200, height: 110 } }));
  await openCanvas(bench, ...alike);
  await page.locator("[data-canvas-tool='overview']").click();
  /** What a person does: a press, or a sentence sent. */
  let steps = 0;
  const step = async (doing: Promise<unknown>): Promise<void> => {
    steps += 1;
    await doing;
  };

  await step(send(page, "đánh số lên"));
  await expect(numbers(page)).toHaveCount(30);
  const before = await refs(page);
  expect(new Set(Object.values(before)).size, "thirty numbers for thirty things").toBe(30);
  const places = (): Promise<string[]> => numbers(page).evaluateAll((all) => all.map((one) => { const { x, y } = one.getBoundingClientRect(); return `${String(Math.round(x))},${String(Math.round(y))}`; }));
  const drawn = await places();
  // A smaller window, and the first and the last have changed places from another screen: everything is somewhere else now.
  await page.setViewportSize({ width: 1240, height: 800 });
  await elsewhere(bench, { type: "item.move", itemId: "sitem_a1", position: { x: 537.5, y: 260 } }, { type: "item.move", itemId: "sitem_a30", position: { x: -537.5, y: -260 } });
  await page.locator("[data-canvas-tool='overview']").click();
  await expect.poll(places).not.toEqual(drawn);
  await expect.poll(() => refs(page), { message: "each number is still on the thing it was put on" }).toEqual(before);

  const wanted = [4, 5, 6, 7, 8, 10, 11, 13, 14, 15, 16, 17, 18].map((number) => before[String(number)] ?? "");
  const missed = (got: readonly string[]): number => got.filter((ref) => !wanted.includes(ref)).length + wanted.filter((ref) => !got.includes(ref)).length;
  await step(send(page, "lấy từ 4 đến 18 trừ 9 và 12"));
  await expect.poll(() => chosen(page)).toHaveLength(wanted.length);
  const byNumber = { steps, wrong: missed(await page.locator("[data-lens-number][aria-selected='true']").evaluateAll((all) => all.map((one) => one.getAttribute("data-lens-ref") ?? ""))) };
  await page.locator("[data-lens-close]").click();

  steps = 0;
  await step(page.locator("[data-canvas-tool='list']").click());
  await expect(page.locator("[data-canvas-row]")).toHaveCount(30);
  for (const ref of wanted) await step(page.locator(`[data-canvas-row='${ref.slice("item:".length)}'] input[type='checkbox']`).check());
  const byHand = { steps, wrong: missed(await page.locator("[data-canvas-row]:has(input:checked)").evaluateAll((rows) => rows.map((row) => `item:${row.getAttribute("data-canvas-row") ?? ""}`))) };

  await record(info, bench, { task: "13 of 30 items with 3 repeated names", byNumber, byHand });
  expect([byNumber.wrong, byHand.wrong], "neither way chose a wrong one or left one out").toEqual([0, 0]);
  const measured = `${String(byNumber.steps)} steps by number, ${String(byHand.steps)} by hand`;
  expect(byNumber.steps, measured).toBeLessThanOrEqual(3);
  expect(byHand.steps, measured).toBeGreaterThanOrEqual(byNumber.steps * 3);
});

async function record(info: TestInfo, _bench: Bench, measured: object): Promise<void> {
  const body = JSON.stringify(measured);
  info.annotations.push({ type: "selection", description: body });
  await info.attach("selection.json", { body, contentType: "application/json" });
}
