import { expect, it } from "vitest";

import { websiteCaptureRefused, websiteCaptureSummary } from "../src/website-capture-task.ts";

const home = { page: "home" } as const;
const pricing = { page: "pricing" } as const;
const guide = { page: "guide" } as const;

it("says what was taken and the one step that comes next", () => {
  const asked = { multiple: true, readme: true, pricing: true };
  expect(websiteCaptureSummary(true, asked, [home, pricing])).toBe("Tôi đã chụp trang chủ và trang giá. README chưa thay đổi. Hãy xem ảnh rồi bấm “Đưa vào README”.");
  expect(websiteCaptureSummary(false, asked, [home, pricing])).toBe("I took the homepage and the pricing page. The README is unchanged. Look at the pictures, then use the README button.");
  const alone = { multiple: false, readme: false };
  expect(websiteCaptureSummary(true, alone, [home])).toBe("Tôi đã chụp trang chủ. Ảnh chưa được lưu. Hãy xem rồi đính kèm nếu cần.");
  expect(websiteCaptureSummary(false, alone, [home])).toBe("I took the homepage. Nothing is saved yet. Look, then attach what you need.");
});

it("names the page that is missing, and never one that was not asked for", () => {
  const guideAsked = { multiple: true, readme: false };
  for (const vi of [true, false]) {
    expect(websiteCaptureSummary(vi, { ...guideAsked, pricing: true }, [home], "unverified")).toContain(vi ? "Chưa có ảnh trang giá." : "no picture of the pricing page");
    expect(websiteCaptureSummary(vi, guideAsked, [home], "unverified")).toContain(vi ? "Chưa có ảnh trang hướng dẫn." : "no picture of the guide");
    expect(websiteCaptureSummary(vi, guideAsked, [home], "none")).toContain(vi ? "không có liên kết nào" : "links to no public guide");
    expect(websiteCaptureSummary(vi, { multiple: false, readme: false }, [home])).not.toMatch(/README|hướng dẫn|guide/u);
    for (const taken of [[home], [home, guide], [home, pricing]]) {
      expect(websiteCaptureSummary(vi, guideAsked, taken)).not.toMatch(/terminal|dòng lệnh|px|bộ nhớ|in memory|xác minh|verif/u);
    }
  }
});

it("says when a page had to run its own code, and what the picture may lack for it", () => {
  const drawn = { ...home, scripted: { partial: false, moving: false } };
  const asked = { multiple: false, readme: false };
  expect(websiteCaptureSummary(true, asked, [drawn])).toContain("Trang chủ chỉ hiện nội dung khi chạy mã của trang, nên tôi đã mở lại trong một trình duyệt riêng, không dùng đăng nhập nào của bạn.");
  expect(websiteCaptureSummary(false, asked, [drawn])).toContain("The homepage shows nothing until its own code runs");
  expect(websiteCaptureSummary(true, asked, [drawn])).not.toMatch(/còn thiếu|chuyển động/u);
  const less = { ...pricing, scripted: { partial: true, moving: true } };
  expect(websiteCaptureSummary(true, asked, [home, less])).toMatch(/Trang giá chỉ hiện .* có thể còn thiếu\. Trang luôn chuyển động/u);
  expect(websiteCaptureSummary(false, asked, [drawn, less])).toContain("The homepage and the pricing page show nothing until their own code runs");
  expect(websiteCaptureSummary(true, { index: 1, unchanged: false, others: true }, [less])).toContain("Tôi đã chụp lại ảnh 2. Các ảnh khác giữ nguyên. Trang giá chỉ hiện");
});

it("keeps a retake to the picture it was about", () => {
  expect(websiteCaptureSummary(true, { index: 1, unchanged: false, others: true }, [guide])).toBe("Tôi đã chụp lại ảnh 2. Các ảnh khác giữ nguyên.");
  expect(websiteCaptureSummary(true, { index: 2, unchanged: true, others: true }, [guide])).toBe("Tôi đã chụp lại ảnh 3, nhưng ảnh mới giống hệt ảnh trước.");
  expect(websiteCaptureSummary(false, { index: 0, unchanged: true, others: true }, [home])).toBe("I retook picture 1, but it is identical to the one before.");
});

it("says why a page gave no picture and what the person can do about it", () => {
  const page = "https://demo.example/pricing";
  const reasons = ["error", "challenge", "maintenance", "scripts", "restless", "unstyled", "layout", "unavailable"] as const;
  for (const vi of [true, false]) {
    const texts = reasons.map((reason) => websiteCaptureRefused(vi, reason, page, false) ?? "");
    expect(new Set(texts).size).toBe(reasons.length);
    for (const text of texts) {
      expect(text).toContain(page);
      expect(text).toMatch(vi ? /yêu cầu lại|đính kèm ảnh/u : /ask again|attach it/iu);
      expect(text).not.toMatch(/viewport|DOM|JavaScript|CSS|frame|selector|Clark/u);
    }
    expect(websiteCaptureRefused(vi, "error", page, true)).toMatch(vi ? /^Chưa thay ảnh nào\./u : /^No image was replaced\./u);
    expect(websiteCaptureRefused(vi, "permission", page, false)).toBeUndefined();
  }
});
