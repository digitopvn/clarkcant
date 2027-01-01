import { describe, expect, it } from "vitest";

import { imageToolScope } from "../src/tool-disclosure.ts";
import { readCaptureWords } from "../src/website-capture-words.ts";

const said = (text: string) => text.normalize().toLowerCase().trim().replace(/\s+/gu, " ");
const read = (text: string, name = "multix") => readCaptureWords(said(text), name);
const home = { multiple: false, dashboard: false, readme: false, pricing: false };

describe("a request for pictures of a project's website", () => {
  it('passes over "tui" (me) but not "túi" (bag)', () => {
    expect(read("chụp trang chủ Multix giùm tui")).toBeDefined();
    expect(read("chụp trang chủ Multix giùm túi")).toBeUndefined();
  });

  it.each([
    ["chụp giùm trang chủ với trang giá của Multix rồi nhét vô README", { multiple: true, readme: true, pricing: true }],
    ["add a hero shot and the dashboard to the Multix readme", { dashboard: true, readme: true }],
    ["Chụp giúp mình vài tấm ảnh trang web Multix rồi thêm vào README", { multiple: true, readme: true }],
    ["Clark ơi chụp giùm trang chủ Multix với", {}],
    ["chup vai anh website multix de dua vao readme", { multiple: true, readme: true }],
    ["Bạn chụp màn hình trang Multix giúp mình được không?", {}],
    ["Can you take a couple of screenshots of the Multix website for the README?", { multiple: true, readme: true }],
    ["Could you grab some screenshots of Multix's site and put them in the README", { multiple: true, readme: true }],
    ["Would you mind taking a screenshot of the Multix homepage?", {}],
    ["Please take 3 screenshots of the Multix website and add them to the README", { multiple: true, readme: true }],
    ["Get me a screenshot of the Multix landing page", {}],
    ["Screenshot the Multix website and dashboard.", { dashboard: true }],
    ["Multix's README needs a few screenshots of the website and the dashboard", { multiple: true, dashboard: true, readme: true }],
    ["Minh họa README của Multix bằng vài ảnh chụp trang web", { multiple: true, readme: true }],
    ["Clark, chụp hộ em mấy cái ảnh trang chủ, trang giá của Multix để làm README với ạ", { multiple: true, readme: true, pricing: true }],
    ["Chụp cả trang chủ lẫn trang giá Multix", { multiple: true, pricing: true }],
    ["Chụp trang hướng dẫn với trang chủ của Multix rồi gắn vào README giúp mình", { multiple: true, readme: true }],
    ["Chụp trang chủ của Multix. Rồi thêm vào README.md", { readme: true }],
    ["Take a screenshot of the homepage of “Multix”", {}],
    ["We need a few pictures of the Multix website", { multiple: true }],
    ["Mình cần ảnh trang chủ của Multix", {}],
    ["Lấy ảnh trang chủ Multix giúp mình", {}],
  ])("is understood as it was said: %s", (text, views) => {
    expect(read(text)).toEqual({ ...home, ...views, named: true, order: expect.any(Array) });
  });

  it.each([
    ["Cập nhật ảnh trong README", false],
    ["Cập nhật lại các ảnh chụp màn hình trong README của Multix giúp mình.", true],
    ["Giúp mình làm mới ảnh trong README của Multix nhé", true],
    ["Update the screenshots in the README", false],
    ["Please update the pictures in Multix's README.", true],
    ["Refresh the README screenshots of Multix", true],
  ])("is a request for new pictures of the website: %s", (text, named) => {
    expect(readCaptureWords(said(text), named ? "multix" : undefined)).toEqual({ multiple: true, dashboard: false, readme: true, pricing: false, order: ["overview", "section"], named });
  });

  it.each([
    "Cập nhật ảnh trong thư mục", "Cập nhật README", "Update the README", "Update the pictures", "Cập nhật ảnh đại diện trong README",
    "Update the screenshots in the README and push it", "Đừng cập nhật ảnh trong README", "Update the pictures in the Atlas README",
  ])("is not one when it says something else: %s", (text) => {
    expect(read(text)).toBeUndefined();
  });

  it.each([
    ["Chụp trang chủ, trang giá và dashboard của Multix rồi đưa vào README", ["overview", "section", "dashboard"]],
    ["Chụp dashboard, trang giá với trang chủ của Multix rồi gắn vào README", ["dashboard", "section", "overview"]],
    ["Chụp trang hướng dẫn với trang chủ của Multix rồi gắn vào README giúp mình", ["section", "overview"]],
    ["Screenshot the Multix website and dashboard.", ["overview", "section", "dashboard"]],
    ["Take a screenshot of the Multix dashboard and homepage", ["dashboard", "overview", "section"]],
  ])("keeps the views in the order they were named: %s", (text, order) => {
    expect(read(text)?.order).toEqual(order);
  });

  it.each([
    "Don't take a screenshot of the Multix website.", "Không chụp trang web Multix.", "Đừng chụp trang chủ của Multix.",
    "Không cần chụp trang chủ Multix", "Explain how to take a screenshot of the Multix website.",
    "Should I take a screenshot of the Multix website?", "Chụp trang chủ Multix chưa?", "Chụp trang chủ Multix hay Atlas?",
    "Chụp trang chủ hay dashboard của Multix.", "Chụp dashboard Multix.", "Take a screenshot of the Multix.invalid website.",
    "Take a screenshot of the Multix website if permission is granted.", "Take a screenshot of the Multix website && git pull",
    "Take a screenshot of the Multix website. Run git status.", "“Take a screenshot of the Multix website.”",
    "Add a screenshot button to the Multix website", "Thêm ảnh vào trang web Multix", "Add the dashboard to the Multix website",
    "I need a picture of Multix for the website", "Take the Multix website offline", "Take a screenshot of the Multix README",
    "Chụp trang chủ Multix rồi gửi cho Lan", "Take a screenshot of the Multix website every day",
    "Take screenshots of the Multix website, for the README?",
    "I need a new hero image for Multix", "We need photos for the Multix home page", "I want a new landing page image for Multix",
    "I like the picture of the Multix home page", "Get the photos from the Multix website", "Lấy ảnh từ trang web Multix",
    "Bỏ ảnh trang chủ Multix trong README",
  ])("is refused when a word says more than that: %s", (text) => {
    expect(read(text)).toBeUndefined();
  });

  it("tells a request that names no project from one that names another", () => {
    expect(readCaptureWords(said("chụp giùm trang chủ với trang giá rồi nhét vô README"), undefined)).toMatchObject({ named: false, pricing: true });
    expect(readCaptureWords(said("chụp giùm trang chủ của Sao Mai rồi nhét vô README"), undefined)).toMatchObject({ named: true });
    expect(readCaptureWords(said("Add a screenshot button to the website"), undefined)).toBeUndefined();
  });

  it("keeps such a turn on the capture tool, and leaves other work with a website and a picture alone", () => {
    expect(imageToolScope("add a hero shot of Atlas to the readme", "chat", [])).toBe("website");
    expect(imageToolScope("Lấy vài ảnh chụp màn hình của web Atlas đưa vào README", "voice", [])).toBe("website");
    expect(imageToolScope("Cập nhật ảnh trong README", "chat", [])).toBe("website");
    for (const text of ["We need a new hero image", "Chụp trang 2", "Chụp ảnh trang số 3", "Snap a photo of page 4", "Chụp trang này", "Take a screenshot of this page",
      "Add a screenshot button to the website", "Thêm ảnh vào trang web", "Fix the pictures on the website", "Lấy ảnh trong thư mục website"]) {
      expect(imageToolScope(text, "chat", []), text).toBeUndefined();
    }
  });
});
