import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, type Locator } from "@playwright/test";
import { test } from "../layout-journeys.ts";

import { hasSeat, openReadmeBench, SIGN_IN_COLOUR, type ReadmeBench } from "./readme-bench.ts";

/**
 * One afternoon's run: pictures of a product's public site and of the dashboard behind its sign-in become the pictures
 * in its README.
 *
 * What is claimed is what happens where the parts meet. The session ends between signing in and the picture, and only
 * that one picture has to be asked for again; one of the public pictures is taken once more; and in the end all four
 * stand in the README once, in the order they were chosen, until Undo takes them out. What is played by a stand-in is
 * said in `readme-bench.ts`; nothing here says how a real account or a spoken sentence behaves.
 */
const PICTURES = process.env["CC_README_PICTURES"] ?? join(tmpdir(), "clarkcant-readme-pictures");
const REFUSED = "Chưa chia sẻ ảnh dashboard. Nếu bộ ảnh công khai còn hạn, hãy mở bộ ảnh đó rồi nói “Thử lại ảnh dashboard”.";

test.skip(!hasSeat, "needs a terminal and a virtual screen of its own: `script` and `Xvfb` on Linux");
test.describe.configure({ timeout: 240_000 });

let bench: ReadmeBench | undefined;
test.afterEach(async ({ browserName: _ }, info) => {
  if (bench && info.status !== info.expectedStatus) {
    await info.attach("the node's terminal", { body: bench.node.output().replaceAll(bench.dashboard.phrase, "…") });
    await bench.page.screenshot({ path: info.outputPath("page.png") }).catch(() => undefined);
  }
  await bench?.close();
  bench = undefined;
});

/** The shades of the sign-in page that a picture on the page shows, in pixels. */
const signInPixels = (picture: Locator): Promise<number> =>
  picture.evaluate(async (image: HTMLImageElement, [red, green, blue]) => {
    await image.decode();
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [image.naturalWidth, image.naturalHeight];
    const context = canvas.getContext("2d");
    if (context === null || canvas.width === 0) throw new Error("the picture is empty");
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let count = 0;
    for (let at = 0; at < data.length; at += 4) if (Math.abs(data[at]! - red) + Math.abs(data[at + 1]! - green) + Math.abs(data[at + 2]! - blue) < 24) count += 1;
    return count;
  }, SIGN_IN_COLOUR);

/** Every file the node keeps, except the Git objects, which are packed: the draft's own files are looked at by themselves. */
const kept = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((path) => !/(?:^|\/)\.git\//u.test(path)).map((path) => join(folder, path)).filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile());

test("four pictures of a site and of a dashboard whose session ends midway stand once in the README, and Undo takes them out", async ({ browser }) => {
  mkdirSync(PICTURES, { recursive: true });
  bench = await openReadmeBench(browser);
  const { page, say, owner, dashboard, git, project, readme, node } = bench;
  const cards = page.locator('[data-host-card="task-summary"]').filter({ has: page.locator("[data-website-preview]") });
  const chips = page.locator("[data-attachment-chip]");
  const open = async (card: Locator): Promise<void> => {
    await card.scrollIntoViewIfNeeded();
    if (await card.locator('[data-website-preview="closed"]').count()) await card.locator("[data-website-preview]").click();
    await expect(card.locator('[data-website-preview="ready"]')).toBeVisible({ timeout: 20_000 });
  };

  /** Into the next message, where so many files are then, and the card says that it is there. */
  const attach = async (card: Locator, files: number): Promise<void> => {
    await card.locator("[data-website-attach]").click();
    await expect(chips).toHaveCount(files);
    await expect(card.locator('[data-website-preview="draft"]')).toBeVisible();
    await expect(card.getByText(/Đã đính kèm (?:ảnh|cả 3 ảnh) vào bản nháp/u)).toBeVisible();
  };

  await say("Chụp một vài screenshot của demo-app website và demo-app dashboard để đưa vào README.");
  await expect(cards).toHaveCount(1, { timeout: 60_000 });
  const set = cards.first();

  // Signed in, and signed out by the server before the picture. Nothing of either page comes back.
  await owner.signIn(dashboard.expire);
  await expect(page.getByText(REFUSED)).toBeVisible({ timeout: 40_000 });
  await expect(cards).toHaveCount(1);

  // The two public pictures are still there to go on from, and the dashboard alone is asked for again.
  await open(set);
  await expect(set.locator("[data-website-shot] img")).toHaveCount(2);
  await say("Thử lại ảnh dashboard");
  await owner.signIn();
  await owner.coverAndShare();
  await expect(cards).toHaveCount(2, { timeout: 40_000 });
  expect(dashboard.signIns()).toEqual([true, true]);
  // The picture the owner covered and shared stands with the public ones, where the request named it.
  const shots = set.locator("[data-website-shot]");
  await expect(shots).toHaveCount(3);
  await expect(shots.nth(2)).toContainText("Dashboard");

  // One public picture once more, of its chart alone. The other one is not taken again.
  const visitedBefore = bench.visited().length;
  await set.scrollIntoViewIfNeeded();
  await say("Chụp lại ảnh 2, chỉ lấy biểu đồ");
  await expect(cards).toHaveCount(3, { timeout: 60_000 });
  expect(bench.visited().slice(visitedBefore).filter((path) => !path.includes("favicon"))).toEqual(["/guides/first-steps"]);
  const retaken = cards.nth(2);

  // Kept: both public pictures, the dashboard, and the chart. Each is looked at before it is attached.
  await open(set);
  expect(await signInPixels(shots.nth(2).locator("img"))).toBe(0);
  await attach(set, 3);
  await open(retaken);
  await retaken.locator('[data-website-omit="dashboard"]').click();
  await retaken.locator('[data-website-omit="overview"]').click();
  await expect(retaken.locator('[data-website-preview="ready"]')).toBeVisible();
  await attach(retaken, 4);
  await page.screenshot({ path: join(PICTURES, "readme-dashboard-chosen.png") });

  await say("Thêm các ảnh này vào README của demo-app", "the chosen files");
  const review = page.locator("[data-readme-review]");
  await expect(review).toHaveCount(1, { timeout: 60_000 });
  const draft = page.locator('[data-host-card="task-summary"]').filter({ has: review });
  await expect(draft).toContainText("Đã thêm 4 ảnh và kiểm tra cách hiển thị ở chiều rộng 390 và 1280 px");
  await review.click();
  await draft.locator("[data-readme-preview]").click();
  const pictures = draft.locator(".cc-readme-preview img");
  await expect(draft.locator('[data-readme-preview="ready"]')).toBeVisible({ timeout: 40_000 });
  await expect(pictures).toHaveCount(4);
  for (const picture of await pictures.all()) expect(await signInPixels(picture)).toBe(0);
  await page.screenshot({ path: join(PICTURES, "readme-dashboard-draft.png") });

  // The draft is a copy of its own, with one new section and four different files that are really there.
  const checkout = /^worktree (.+)$/mu.exec(git("worktree", "list", "--porcelain").split("\n\n")[1] ?? "")?.[1] ?? "";
  const written = readFileSync(join(checkout, "README.md"), "utf8");
  expect(written.match(/^## /gmu)).toHaveLength(readme.match(/^## /gmu)!.length + 1);
  const linked = [...written.matchAll(/!\[[^\]]*\]\(([^)]+)\)/gu)].map(([, path]) => join(checkout, path ?? ""));
  expect(linked).toHaveLength(4);
  const bytes = linked.map((path) => readFileSync(path).toString("base64"));
  expect(new Set(bytes).size).toBe(4);
  expect(readFileSync(join(project, "README.md"), "utf8")).toBe(readme);

  await draft.locator("[data-readme-undo]").click();
  await expect.poll(() => readFileSync(join(checkout, "README.md"), "utf8"), { timeout: 60_000 }).toBe(readme);
  await expect.poll(() => linked.filter((path) => existsSync(path))).toEqual([]);
  expect(readFileSync(join(project, "README.md"), "utf8")).toBe(readme);
  expect(git("status", "--porcelain")).toBe("");

  // What was typed to sign in, and the page it was typed in, are nowhere the node keeps anything.
  const files = kept(node.dataDir);
  expect(files.length).toBeGreaterThan(5);
  for (const secret of [dashboard.phrase, "Đăng nhập sổ quán", "Phiên đã hết hạn"]) {
    expect(files.filter((path) => readFileSync(path).includes(secret))).toEqual([]);
    expect(node.output()).not.toContain(secret);
  }
});
