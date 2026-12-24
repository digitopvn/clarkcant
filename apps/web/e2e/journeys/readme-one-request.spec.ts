import { mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { hasSeat, openReadmeBench, page as webPage, PAGES, type ReadmeBench } from "./readme-bench.ts";

/**
 * One request in everyday words, one look at the pictures, one press: the README draft with them is there.
 *
 * Nothing is placed before the person has seen the pictures, and nothing else has to be typed. The site and the project
 * are the ones of `readme-bench.ts`, which says what is real and what is a stand-in.
 */
const PICTURES = process.env["CC_README_PICTURES"] ?? join(tmpdir(), "clarkcant-readme-pictures");

test.skip(!hasSeat, "needs a terminal and a virtual screen of its own: `script` and `Xvfb` on Linux");
test.describe.configure({ timeout: 180_000 });

let bench: ReadmeBench | undefined;
test.afterEach(async ({ browserName: _ }, info) => {
  if (bench && info.status !== info.expectedStatus) {
    await info.attach("the node's terminal", { body: bench.node.output().replaceAll(bench.dashboard.phrase, "…") });
    await bench.page.screenshot({ path: info.outputPath("page.png") }).catch(() => undefined);
  }
  await bench?.close();
  bench = undefined;
});

test("a request in everyday words becomes a README draft after one look at the pictures", async ({ browser }) => {
  mkdirSync(PICTURES, { recursive: true });
  bench = await openReadmeBench(browser, {
    pages: {
      ...PAGES,
      "/pricing": webPage("Giá", `<style>main{width:960px;margin:40px auto}section{padding:24px;border:1px solid #ccd}h2{margin-top:32px}</style><main><h1>Bảng giá</h1><section><h2>Quán nhỏ</h2><p>Miễn phí cho ba người đầu tiên.</p></section><section><h2>Chuỗi quán</h2><p>99.000 đ mỗi quán một tháng.</p></section></main>`),
    },
  });
  const { page, project, readme, git } = bench;
  const composer = page.locator('[data-composer="true"]');
  await composer.fill("chụp giùm trang chủ với trang giá của demo-app rồi nhét vô README nha");
  await composer.press("Enter");
  const card = page.locator('[data-host-card="task-summary"]').filter({ has: page.locator("[data-website-preview]") });
  await expect(card).toHaveCount(1, { timeout: 60_000 });
  expect(bench.visited().filter((path) => !path.includes("favicon"))).toEqual(["/", "/pricing"]);

  // Not before the pictures have been looked at.
  await expect(card.locator("[data-website-readme]")).toHaveCount(0);
  await card.locator("[data-website-preview]").click();
  await expect(card.locator('[data-website-preview="ready"]')).toBeVisible({ timeout: 20_000 });
  await expect(card.locator("[data-website-shot]").nth(1)).toContainText("Trang giá");
  await page.screenshot({ path: join(PICTURES, "one-request-look.png") });

  await composer.fill("một câu đang viết dở");
  // The button goes away once it has done its work. Somebody at the keyboard stays on the card, not at the top of the page.
  await card.getByRole("button", { name: "Đưa vào README của demo-app" }).press("Enter");
  const review = page.locator("[data-readme-review]");
  await expect(review).toHaveCount(1, { timeout: 60_000 });
  await expect(card.locator("[data-website-preview]")).toBeFocused();
  await expect(page.locator("[data-attachment-chip]")).toHaveCount(0);
  await expect(composer).toHaveValue("một câu đang viết dở");
  await review.scrollIntoViewIfNeeded();
  await expect(review).toBeInViewport();
  await page.screenshot({ path: join(PICTURES, "one-request-draft.png"), animations: "disabled" });

  const checkout = /^worktree (.+)$/mu.exec(git("worktree", "list", "--porcelain").split("\n\n")[1] ?? "")?.[1] ?? "";
  expect([...readFileSync(join(checkout, "README.md"), "utf8").matchAll(/!\[[^\]]*\]\(([^)]+)\)/gu)]).toHaveLength(2);
  expect(readFileSync(join(project, "README.md"), "utf8")).toBe(readme);
});
