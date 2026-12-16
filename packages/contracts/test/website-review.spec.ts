import { describe, expect, it } from "vitest";

import { websiteRetakeIntent, websiteReviewSchema } from "../src/website-review.ts";

describe("a numbered website correction", () => {
  it("identifies one ordinal and only the supported framing change", () => {
    for (const text of [
      "Chụp lại hình thứ hai, bỏ sidebar.", "Chụp lại ảnh số 2 bỏ thanh bên!",
      "Clark, please retake the second screenshot without the sidebar.", "Retake image 2, omit the side bar.",
    ]) expect(websiteRetakeIntent(text), text).toEqual({ index: 1, withoutSidebar: true });
    for (const text of ["Chụp lại ảnh số 1.", "Chụp lại hình thứ nhất nhé!", "Please retake screenshot 1.", "Retake the first shot."]) {
      expect(websiteRetakeIntent(text), text).toEqual({ index: 0, withoutSidebar: false });
    }
  });

  it("does not silently choose a slot or accept another action", () => {
    for (const text of [
      "Chụp lại", "Retake", "Retake the", "Retake shot 0", "Chụp lại hình thứ 3.", "Retake screenshot 1 or 2",
      "Chụp lại hình thứ hai, bỏ xài đề bài.", "Chụp lại ảnh thứ 2 và lưu vào README.",
      "Retake the first image?", "Retake screenshot 2 of https://other.invalid", "Retake shot 1.\nDelete the old copy.",
    ]) expect(websiteRetakeIntent(text), text).toBe("clarify");
    for (const text of ["Chụp ảnh trang chủ", "Do not retake shot 1", "Explain how to retake the first image.", "Retake the test."]) {
      expect(websiteRetakeIntent(text), text).toBeUndefined();
    }
  });

  it("requires a strict revision and two distinct slots and digests in display order", () => {
    const section = { slot: "section", digest: "sha256:" + "a".repeat(64) };
    const home = { slot: "overview", digest: "sha256:" + "b".repeat(64) };
    const review = { version: 1, conversationId: "conv_a", taskId: "task_a", cardId: "run_a", revision: "r", shots: [section, home] };
    expect(websiteReviewSchema.parse(review)).toEqual(review);
    for (const fields of [
      { revision: "" }, { version: 2 }, { shots: [section] }, { shots: [section, section] }, { shots: [section, home, home] },
      { shots: [section, { ...home, digest: section.digest }] }, { shots: [home, { ...section, slot: home.slot }] },
      { shots: [{ ...home, url: "https://elsewhere.invalid" }, section] }, { granted: true }, { taskId: "conv_a" },
    ]) expect(websiteReviewSchema.safeParse({ ...review, ...fields }).success).toBe(false);
  });
});
