import { expect, it } from "vitest";

import { websiteCaptureSummary } from "../src/website-capture-task.ts";

const frame = { width: 1280, height: 694 };
const mixed = { multiple: true, dashboard: true, readme: true };

for (const vi of [true, false]) {
  it(`reports the public result and only the remaining requested steps in ${vi ? "Vietnamese" : "English"}`, () => {
    const pair = websiteCaptureSummary(vi, mixed, frame, "captured");
    expect(pair).toContain(vi ? "trang chủ và trang hướng dẫn" : "homepage and guide");
    expect(pair).toContain(vi ? "Chưa chụp dashboard" : "dashboard was not captured");
    expect(pair).toContain(vi ? "xác nhận riêng" : "separate approval");
    expect(pair).toContain(vi ? "Chưa sửa README" : "README was not edited");
    expect(pair).toContain(vi ? "yêu cầu riêng kèm ảnh đã duyệt" : "attach the reviewed images to a new request");
    expect(pair).not.toMatch(/terminal|dòng lệnh/u);

    const missing = websiteCaptureSummary(vi, { ...mixed, readme: false }, frame, "none");
    expect(missing).toContain(vi ? "Không tìm thấy liên kết phù hợp" : "No eligible public guide link");
    expect(missing).toContain("dashboard");
    expect(missing).not.toMatch(/README|xác minh|verify/u);

    const skipped = websiteCaptureSummary(vi, { ...mixed, dashboard: false }, frame, "unverified");
    expect(skipped).toContain(vi ? "Chưa xác minh được ảnh hướng dẫn" : "Could not verify a separate guide image");
    expect(skipped).toContain("README");
    expect(skipped).not.toMatch(/dashboard|liên kết|guide link/u);
  });
}

it("keeps a single homepage request and numbered retakes focused on the selected image", () => {
  const home = { multiple: false, dashboard: false, readme: false };
  expect(websiteCaptureSummary(false, home, frame, "none")).toBe("Captured the public homepage (1280 × 694 px) in memory.");
  expect(websiteCaptureSummary(true, { index: 1, unchanged: true }, frame, "captured")).toContain("giống hệt ảnh trước");
  expect(websiteCaptureSummary(false, { index: 0, unchanged: true }, frame, "captured")).toContain("identical to the previous image");
  expect(websiteCaptureSummary(true, { index: 1, unchanged: false }, frame, "captured"))
    .toBe("Đã chụp lại ảnh số 2. Ảnh còn lại và hạn xem trước vẫn giữ nguyên.");
});
