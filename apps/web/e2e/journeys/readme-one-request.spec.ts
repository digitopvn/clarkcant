import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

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

/** The same place at a desktop and on a phone, light and dark, for a person to look at. The window ends as it began. */
async function look(page: Page, name: string) {
  const size = page.viewportSize()!;
  for (const [place, view] of [["desktop", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
    await page.setViewportSize(view);
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({ path: join(PICTURES, `${name}-${place}-${colorScheme}.png`), animations: "disabled" });
    }
  }
  await page.emulateMedia({ colorScheme: null });
  await page.setViewportSize(size);
}

test("two READMEs that fit are asked about once, and the one chosen gets the pictures in its own folder and language", async ({ browser }) => {
  mkdirSync(PICTURES, { recursive: true });
  bench = await openReadmeBench(browser);
  const { page, project, git } = bench;
  const vietnamese = "# Trang web\n\nTrang của quán, mở được trên máy tính và điện thoại.\n\n<table>\n<tr><td><b>Nhanh</b></td><td>Mở là dùng</td></tr>\n</table>\n\n## Cài đặt\n\nChạy lệnh bên dưới.\n";
  for (const [file, text] of [["packages/web/README.md", vietnamese], ["apps/web/README.md", "# Web app\n\nThe app people open.\n"]] as const) {
    mkdirSync(join(project, file, ".."), { recursive: true });
    writeFileSync(join(project, file), text);
  }
  git("add", ".");
  git("commit", "-m", "Parts");

  const drawing = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const shot = async (name: string, width: number, height: number, colour: string) => {
    await drawing.setViewportSize({ width, height });
    await drawing.setContent(`<body style="margin:0;font:32px Arial;background:${colour}"><h1 style="padding:32px">Quán nhỏ</h1><p style="padding:32px">Việc hôm nay</p></body>`);
    return { name, mimeType: "image/png", buffer: await drawing.screenshot() };
  };
  const files = [await shot("website-homepage.png", 1280, 720, "#eef3f8"), await shot("website-pricing-mobile.png", 390, 844, "#f8f1e6")];
  await drawing.close();

  const composer = page.locator('[data-composer="true"]');
  await page.locator("[data-attachment-input]").setInputFiles(files);
  await expect(page.locator("[data-attachment-chip]")).toHaveCount(2);
  await composer.fill("Thêm hai ảnh này vào README của web trong demo-app");
  await composer.press("Enter");
  const question = page.locator("[data-question-id]");
  await expect(question).toContainText("Có nhiều README khớp với lời bạn: apps/web và packages/web.", { timeout: 30_000 });
  await expect(question.locator("[data-question-option]")).toHaveText(["apps/web", "packages/web"]);
  await look(page, "which-readme-asked");

  await question.locator("[data-question-option]").nth(1).click();
  const submit = question.locator('[data-question-answer="submit"]');
  if (await submit.isVisible()) await submit.click();
  const review = page.locator("[data-readme-review]");
  await expect(review).toHaveCount(1, { timeout: 60_000 });
  const draft = page.locator('[data-host-card="task-summary"]').filter({ has: review });
  await expect(draft).toContainText("Bản nháp packages/web/README.md · demo-app");
  await review.click();
  await draft.locator("[data-readme-preview]").click();
  await expect(draft.locator('[data-readme-preview="ready"]')).toBeVisible({ timeout: 40_000 });
  await expect(draft.locator(".cc-readme-preview img")).toHaveCount(2);
  await draft.scrollIntoViewIfNeeded();
  await look(page, "which-readme-draft");

  const checkout = /^worktree (.+)$/mu.exec(git("worktree", "list", "--porcelain").split("\n\n")[1] ?? "")?.[1] ?? "";
  const written = () => readFileSync(join(checkout, "packages/web/README.md"), "utf8");
  // After what the table says, which no line of it is changed for, and before the first section of its own.
  expect(written()).toBe(vietnamese.replace("## Cài đặt", [
    "## Ảnh chụp màn hình", "", "![Trang chủ](docs/images/homepage.png)", "",
    '<img src="docs/images/pricing-mobile.png" alt="Trang giá trên điện thoại" width="296">', "", "## Cài đặt",
  ].join("\n")));
  const pictures = ["homepage", "pricing-mobile"].map((name) => join(checkout, "packages/web/docs/images", `${name}.png`));
  expect(pictures.map((path, index) => readFileSync(path).equals(files[index]!.buffer))).toEqual([true, true]);
  expect(readFileSync(join(checkout, "apps/web/README.md"), "utf8")).toBe("# Web app\n\nThe app people open.\n");
  expect(git("status", "--porcelain")).toBe("");

  await draft.locator("[data-readme-undo]").click();
  await expect.poll(written, { timeout: 60_000 }).toBe(vietnamese);
  await expect.poll(() => pictures.filter((path) => existsSync(path))).toEqual([]);
});
