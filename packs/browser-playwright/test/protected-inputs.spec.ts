/// <reference lib="dom" />
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";

import { protectedInputsSafe } from "../src/capture.ts";

let browser: Browser;
let page: Page;
const login = "/sign-in";
const field = '<input type="password" required>';
const form = `<form method="post" action="/settings" autocomplete="off">${field}<button>Save</button></form>`;
const disclosure = `<details><summary>Options</summary><p>More</p><div>${form}</div></details>`;
const zero = "flex:none;width:0;height:0;min-height:0;border:0;padding:0";
const below = `<style>
  form { display:flex; flex-wrap:wrap; gap: 8px; align-items:center; }
  input { flex:1 1 240px; min-width:0; min-height:40px; }
  details { border-top:1px solid; padding: 12px 0; }
  summary { display:flex; min-height:36px; }
</style><div style="height:1450px"></div>`;

beforeAll(async () => {
  browser = await chromium.launch({ chromiumSandbox: true });
  page = await browser.newPage({
    javaScriptEnabled: false, offline: true, serviceWorkers: "block", viewport: { width: 1280, height: 720 },
  });
  const view = "http://127.0.0.1:18700/view";
  await page.route(view, (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.goto(view);
});

afterAll(async () => { await browser?.close(); });

it("accepts inert settings in closed disclosures below the viewport alongside ordinary offscreen setup fields", async () => {
  await page.setContent(below + disclosure.repeat(22) + '<form action="/setup"><input type="password"></form>');
  // Reading style before geometry can leave Chromium's closed contents without layout.
  const collapsed = await page.locator("details input").evaluateAll((nodes) => {
    const controls = nodes.filter((node) => getComputedStyle(node).display !== "none");
    return controls.filter((node) => {
      const rect = node.getBoundingClientRect();
      return !node.checkVisibility() && node.getClientRects().length === 1 &&
        rect.x === 0 && rect.y === 0 && rect.width === 0 && rect.height === 0;
    }).length;
  });
  expect(collapsed).toBeGreaterThan(0);
  expect(await protectedInputsSafe(page, login)).toBe(true);
  expect(await protectedInputsSafe(page)).toBe(true);
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  expect(await protectedInputsSafe(page, login)).toBe(false);
});

it.each([
  ["unrelated hidden input", '<input type="password" hidden>'],
  ["unmeasurable field outside a disclosure", form.replace("required", 'required style="display:none"')],
  ["transparent field outside a disclosure", form.replace("required", 'required style="opacity:0"')],
  ["overridden hidden attribute", form.replace("required", 'required hidden style="display:block"')],
  ["ambiguous summary", disclosure.replace("<summary>", "<summary>Extra</summary><summary>")],
  ["disabled native content lock", "<style>details::details-content { content-visibility: visible; }</style>" + disclosure],
  ["zero-sized field", form.replace("required", `required style="${zero}"`)],
  ["zero-sized field in a closed disclosure", disclosure.replace("required", `required style="${zero}"`)],
  ["fixed zero-sized field", disclosure.replace("required", `required style="position:fixed;top:0;left:0;${zero}"`)],
  ["hidden summary", disclosure.replace("<summary>", "<summary hidden>")],
  ["hidden parent", disclosure.replace("<div>", "<div hidden>")],
  ["CSS visibility hidden", disclosure.replace("required", 'required style="visibility:hidden"')],
  ["wrong form method", disclosure.replace("post", "get")],
  ["unspecified form target", disclosure.replace("/settings", "")],
  ["submit override", disclosure.replace("<button>", '<button formaction="/sign-in">')],
  ["autofill", disclosure.replace("required", 'required autocomplete="on"')],
  ["disabled validation", disclosure.replace("required", "required disabled")],
  ["open disclosure", disclosure.replace("<details>", "<details open>")],
  ["open ancestor", `<details open><summary>Parent</summary>${disclosure}</details>`],
  ["summary control", `<details><summary>${form}</summary></details>`],
  ["missing summary", disclosure.replace("<summary>Options</summary>", "")],
  ["hidden disclosure", disclosure.replace("<details>", "<details hidden>")],
  ["hidden input", disclosure.replace("required", "required hidden")],
  ["detached form", disclosure.replace(form, field)],
  ["cross-origin submission", disclosure.replace("/settings", "https://example.invalid/settings")],
  ["sign-in form", disclosure.replace("/settings", login)],
  ["verification challenge", disclosure.replace("required", 'required autocomplete="one-time-code"')],
  ["login challenge", disclosure.replace("required", 'required autocomplete="current-password"')],
  ["populated input", disclosure.replace("required", 'required value="test"')],
  ["unverified empty input", disclosure.replace("required", "")],
])("refuses %s below the viewport", async (_reason, html) => {
  await page.setContent(below + html);
  await page.evaluate(() => scrollTo(0, 0));
  await page.locator("input").evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).display));
  expect(await protectedInputsSafe(page, login)).toBe(false);
});

it("rejects a disclosure in view or displaced into view only during the password mask", async () => {
  await page.setContent(disclosure);
  expect(await protectedInputsSafe(page, login)).toBe(false);
  await page.setContent("<style>body:not(:last-child) details {position: fixed; top: 0}</style>" + below + disclosure);
  expect(await protectedInputsSafe(page, login)).toBe(true);
  await page.evaluate(() => document.documentElement.append(document.createElement("x-pw-glass")));
  expect(await protectedInputsSafe(page, login)).toBe(false);
});
