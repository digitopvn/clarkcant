import { expect, type Locator, type Page } from "@playwright/test";

import { card, composer, elsewhere, items, note, openCanvas, scene, send, speak, test } from "./canvas-bench.ts";

/**
 * Pointing at things on the canvas in a real browser: by voice with presses, by where they stand, and by typing.
 *
 * The microphone is Chromium's own synthetic one and what it "says" is scripted on the node, so what is shown here is
 * the way from the page's audio, screen and presses to the canvas. How well real speech is recognised is not.
 */

const marks = (page: Page): Locator => page.locator("[data-turn-target]");

test("two things pressed while speaking are the two that are meant, wherever the pointer comes to rest", async ({ bench }) => {
  const { page } = bench;
  await openCanvas(bench, note("budget", "Ngân sách", -400), note("menu", "Thực đơn", 0), note("photos", "Ảnh quán", 400));
  await speak(bench, "gom hai cái này", 4);
  await card(page, "budget").click({ position: { x: 60, y: 60 } });
  await card(page, "menu").click({ position: { x: 60, y: 60 } });
  await card(page, "photos").hover();
  const grouped = async (): Promise<string[]> => (await scene(bench)).items.filter((item) => item.groupId !== null).map((item) => item.itemId).toSorted();
  await expect.poll(grouped, { timeout: 20_000 }).toEqual(["sitem_budget", "sitem_menu"]);
  expect(await items(bench), "nothing else came of it").toHaveLength(3);
});

test("the one on the left is the one that stood there when the sentence began", async ({ bench }) => {
  const { page } = bench;
  await openCanvas(bench, note("budget", "Ngân sách", -400), note("menu", "Thực đơn", 0), note("photos", "Ảnh quán", 400));
  await speak(bench, "xóa cái bên trái", 8);
  // While it is still being said, another screen carries it to the far right and puts something new in its place.
  await elsewhere(bench, { type: "item.move", itemId: "sitem_budget", position: { x: 800, y: 0 } }, note("decoy", "Mục mới", -400));
  await expect(card(page, "decoy")).toBeVisible({ timeout: 6_000 });
  expect(await items(bench), "it is still being said").toHaveLength(4);
  await expect.poll(() => items(bench), { timeout: 20_000 }).toEqual(["sitem_decoy", "sitem_menu", "sitem_photos"]);
});

test("a typed sentence points at the same things, asks once when two fit, and a number answers it", async ({ bench }) => {
  const { page } = bench;
  await openCanvas(bench, note("first", "Bảng giá", -400, -120), note("second", "Bảng ca", -400, 120), note("photos", "Ảnh quán", 400));
  await send(page, "xóa cái bên trái");
  await expect(page.locator("[data-turn-marks='asking']")).toBeAttached();
  await expect(marks(page)).toHaveCount(2);
  expect(await items(bench), "nothing is done while it is not known which").toHaveLength(3);
  // Half a sentence that is being written stays where it is.
  await composer(page).fill("còn việc này nữa");
  await page.locator("[data-turn-target='item:sitem_second']").getByRole("button").click();
  await expect.poll(() => items(bench), { timeout: 20_000 }).toEqual(["sitem_first", "sitem_photos"]);
  await expect(composer(page)).toHaveValue("còn việc này nữa");
  await composer(page).fill("");

  await card(page, "photos").focus();
  await page.keyboard.press("Space");
  await send(page, "open cái này");
  await expect(page.locator("[data-canvas-item='sitem_photos'][data-presented]")).toBeVisible();
  await expect(page.locator("[data-turn-target='item:sitem_photos']")).toHaveAttribute("data-why", "selected");
});

test("a thing asked for by its name goes, and the words after it take that back, put it right or leave it alone", async ({ bench }) => {
  const { page } = bench;
  await openCanvas(bench, note("budget", "Bảng giá", -400), note("menu", "Thực đơn", 0), note("photos", "Ảnh biển", 400));
  // By what they are called: a thing that was taken off and put back is the same thing under a new id.
  const left = (...titles: string[]) => expect.poll(async () => (await scene(bench)).items.map((item) => item.title).toSorted(), { timeout: 20_000 }).toEqual(titles.toSorted());
  await send(page, "ừm, xóa giúp anh ảnh biển với");
  await left("Bảng giá", "Thực đơn");
  await send(page, "hoàn tác");
  await left("Bảng giá", "Thực đơn", "Ảnh biển");
  await send(page, "xóa cái ở giữa");
  await left("Bảng giá", "Ảnh biển");
  // The right one goes and the wrong one is back, with nothing said twice.
  await send(page, "à nhầm, cái bên trái");
  await left("Thực đơn", "Ảnh biển");
  await send(page, "xóa ảnh biển, à mà thôi");
  await expect(page.locator(".cc-canvas-reply-words")).toHaveText("Được, tôi giữ nguyên mọi thứ.");
  await left("Thực đơn", "Ảnh biển");
});

test("the same thing said aloud: a name, and then a correction", async ({ bench }) => {
  await openCanvas(bench, note("budget", "Bảng giá", -400), note("menu", "Thực đơn", 0), note("photos", "Ảnh biển", 400));
  await speak(bench, "ờ xóa thực đơn đi, à nhầm, ảnh biển", 4);
  await expect.poll(() => items(bench), { timeout: 20_000 }).toEqual(["sitem_budget", "sitem_menu"]);
});

test("the canvas in front needs no name: typed and spoken words zoom it, take back, and go to a thing by what it is called", async ({ bench }) => {
  const { page } = bench;
  await openCanvas(bench, note("budget", "Ngân sách", -400), note("menu", "Thực đơn", 0), note("guests", "Khách mời khai trương", 6000));
  const world = page.locator(".cc-canvas-world");
  const zoom = async (): Promise<number> => Number(/scale\(([\d.]+)\)/.exec((await world.getAttribute("style")) ?? "")?.[1]);
  const before = await zoom();
  await send(page, "phóng to lên");
  await expect.poll(zoom).toBeGreaterThan(before);
  await send(page, "zoom out");
  await expect.poll(zoom).toBeCloseTo(before, 3);
  // Sent while the view is still on its way back, when another one is the leftmost in sight.
  await send(page, "xóa cái bên trái");
  await expect.poll(() => items(bench)).toEqual(["sitem_guests", "sitem_menu"]);
  await send(page, "hoàn tác giúp mình");
  await expect.poll(() => items(bench), { timeout: 20_000 }).toHaveLength(3);
  // Out of sight on the right, and the only one these words can mean.
  await send(page, "mở ghi chú khách mời");
  await expect(page.locator("[data-canvas-item='sitem_guests'][data-presented]")).toBeVisible();
  await send(page, "quay lại");
  await expect(page.locator("[data-canvas-item='sitem_guests'][data-presented]")).toHaveCount(0);
  await speak(bench, "đưa mình tới thực đơn", 1);
  await expect(page.locator("[data-canvas-item='sitem_menu'][data-presented]")).toBeVisible({ timeout: 20_000 });
  expect(await items(bench), "looking changes nothing").toHaveLength(3);
  await send(page, "xóa ghi chú khách mời");
  await expect.poll(() => items(bench), { timeout: 20_000 }).not.toContain("sitem_guests");
  expect(await items(bench), "and only that").toHaveLength(2);
});
