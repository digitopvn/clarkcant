import { describe, expect, it } from "vitest";

import { intentOriginSchema } from "../src/tasks.ts";
import { websiteEditBindingSchema, websiteEditRequestSchema, websiteShotEditIntent, websiteShotEditSchema, websiteRetakeIntent, websiteReviewIntent, websiteReviewSchema } from "../src/website-review.ts";

describe("editing the local screenshot selection", () => {
  it.each([
    ["Swap the screenshots.", { swap: [1, 2] }],
    ["Clark, please switch the two screenshots!", { swap: [1, 2] }],
    ["Đổi chỗ hai ảnh chụp màn hình.", { swap: [1, 2] }],
    ["Đảo thứ tự hai ảnh màn hình nhé!".normalize("NFD"), { swap: [1, 2] }],
    ["Omit the first screenshot.", { omit: 1 }],
    ["Remove screenshot number 2.", { omit: 2 }],
    ["Bỏ ảnh chụp màn hình thứ hai.", { omit: 2 }],
    ["Bỏ hình màn hình số 1.", { omit: 1 }],
    ["Bỏ ảnh chụp màn hình thứ ba.", { omit: 3 }],
    ["Undo the screenshot edit.", "undo"],
    ["Hoàn tác chỉnh sửa ảnh chụp màn hình.", "undo"],
    ["Khôi phục danh sách ảnh chụp màn hình trước đó.", "undo"],
  ])("recognises a single named operation in %s, whether or not a selection is open", (text, edit) => {
    expect(websiteShotEditIntent(text)).toEqual(edit);
    expect(websiteShotEditIntent(text, 2)).toEqual(edit);
    expect(websiteReviewIntent(text)).toBeUndefined();
  });

  it.each([
    ["Đổi chỗ ảnh 1 và ảnh 3.", { swap: [1, 3] }],
    ["doi cho anh 1 va anh 3", { swap: [1, 3] }],
    ["Đổi chỗ 1 và 3", { swap: [1, 3] }],
    ["Đổi ảnh thứ hai với ảnh cuối nhé", { swap: [2, 3] }],
    ["Hoán đổi tấm đầu tiên và tấm thứ ba", { swap: [1, 3] }],
    ["Đổi chỗ hai ảnh đầu giúp mình", { swap: [1, 2] }],
    ["Đổi chỗ hai ảnh cuối", { swap: [2, 3] }],
    ["Swap the first two.", { swap: [1, 2] }],
    ["swap the last two pictures", { swap: [2, 3] }],
    ["Swap picture 1 and picture 3", { swap: [1, 3] }],
    ["switch the first and the third", { swap: [1, 3] }],
    ["swap 2 with 3 please", { swap: [2, 3] }],
    ["Bỏ ảnh số hai.", { omit: 2 }],
    ["bo anh so 2", { omit: 2 }],
    ["Bỏ tấm cuối đi", { omit: 3 }],
    ["xóa ảnh thứ 3 khỏi bộ ảnh", { omit: 3 }],
    ["Remove the second picture", { omit: 2 }],
    ["leave out the last one", { omit: 3 }],
    ["Drop photo 5", { omit: 5 }],
    ["Lấy lại ảnh vừa bỏ", "undo"],
    ["put the picture back", "undo"],
  ])("reads %s about the three pictures that are open, and about nothing when none is", (text, edit) => {
    expect(websiteShotEditIntent(text, 3)).toEqual(edit);
    expect(websiteShotEditIntent(text)).toBeUndefined();
  });

  it.each([
    ["Bỏ ảnh dashboard", { omit: "dashboard" }],
    ["bỏ ảnh trang chủ đi", { omit: "home" }],
    ["bo anh trang gia", { omit: "pricing" }],
    ["xóa ảnh của trang hướng dẫn", { omit: "guide" }],
    ["remove the homepage picture", { omit: "home" }],
    ["leave out the screenshot of the pricing page", { omit: "pricing" }],
    ["đổi chỗ ảnh dashboard và ảnh trang chủ", { swap: ["dashboard", "home"] }],
    ["swap the dashboard picture with picture 1", { swap: ["dashboard", 1] }],
    ["Lấy lại ảnh 2", { restore: 2 }],
    ["lay lai anh dashboard", { restore: "dashboard" }],
    ["bring back the homepage picture", { restore: "home" }],
    ["put picture 3 back", { restore: 3 }],
  ])("reads %s by the page or number named", (text, edit) => {
    expect(websiteShotEditIntent(text, 3)).toEqual(edit);
    // Without an open preview only words that say "screenshot" are about one.
    if (!/screen ?shot/u.test(text)) expect(websiteShotEditIntent(text)).toBeUndefined();
    expect(websiteShotEditSchema.safeParse(edit).success).toBe(true);
  });

  it("asks which pictures are meant when three are shown and two are named without saying which", () => {
    for (const text of ["Swap the pictures.", "Đổi chỗ hai ảnh.", "Swap the screenshots."]) {
      expect(websiteShotEditIntent(text, 2), text).toEqual({ swap: [1, 2] });
      expect(websiteShotEditIntent(text, 3), text).toBe("clarify");
    }
    for (const text of ["Bỏ ảnh.", "Đổi chỗ ảnh 2 và ảnh 2", "remove a picture"]) expect(websiteShotEditIntent(text, 3), text).toBe("clarify");
  });

  it("refuses a second instruction, an uncertain ordinal or missing scope", () => {
    for (const text of [
      "Swap the screenshots and upload them.", "Swap the screenshots?", "Omit screenshots 1 and 2.",
      "Bỏ ảnh chụp màn hình.", "Undo screenshot edit.\nDelete my files.",
    ]) expect(websiteShotEditIntent(text), text).toBe("clarify");
    for (const text of [
      "Hoàn tất chỉnh sửa ảnh chụp màn hình.", "Phím tắt chỉnh sửa ảnh chụp màn hình.",
      "Undo", "Hoàn tác", "Delete the first file.",
      "Do not swap the screenshots.", "Explain how to omit the first screenshot.", "Chụp lại số 2, bỏ sidebar.",
      "Bỏ sidebar khỏi ảnh chụp màn hình.", "Retry the dashboard screenshot.",
    ]) for (const count of [undefined, 3]) expect(websiteShotEditIntent(text, count), text).toBeUndefined();
  });

  it("leaves a request explicitly targeting something outside the preview to the normal route", () => {
    for (const text of [
      "Remove screenshots from the README.", "Omit the first screenshot in the document.",
      "Remove screenshot.png from the README.", "Swap the screenshots, in the README.",
      "Remove screenshot: draft.png from the article.", "Bỏ ảnh chụp màn hình.jpg khỏi README.",
      "Bỏ ảnh chụp màn hình khỏi README.", "Đổi chỗ hai ảnh màn hình trong tệp báo cáo.",
      "Remove screenshot annotations.", "Swap the screenshots in the presentation.",
      "Bỏ ảnh số 2 vào README.", "Bỏ các ảnh này vào README của Atlas", "Bỏ ảnh nền", "Đổi ảnh đại diện của tôi", "Swap the fonts",
    ]) for (const count of [undefined, 3]) expect(websiteShotEditIntent(text, count), text).toBeUndefined();
  });

  it("binds a closed set of operations to one opaque revision without URLs or authority", () => {
    const binding = { version: 2, revision: "original", count: 3 };
    const request = { type: "apply-website-edit", requestId: "req", revision: binding.revision, edit: "undo" };
    expect(websiteEditBindingSchema.parse(binding)).toEqual(binding);
    for (const edit of ["undo", { swap: [1, 3] }, { omit: 2 }]) expect(websiteEditRequestSchema.parse({ ...request, edit })).toEqual({ ...request, edit });
    for (const extra of [{ version: 1 }, { count: 0 }, { count: 4 }]) expect(websiteEditBindingSchema.safeParse({ ...binding, ...extra }).success).toBe(false);
    for (const extra of [{ revision: "" }, { revision: "x".repeat(129) }, { url: "https://example.org" }]) {
      expect(websiteEditBindingSchema.safeParse({ ...binding, ...extra }).success).toBe(false);
      expect(websiteEditRequestSchema.safeParse({ ...request, ...extra }).success).toBe(false);
    }
    for (const extra of [
      { requestId: "" }, { edit: "attach" }, { edit: "swap" }, { edit: { swap: [1, 1] } }, { edit: { omit: 0 } },
      { edit: { omit: 1, swap: [1, 2] } }, { type: "freeze-website-edit" },
    ]) expect(websiteEditRequestSchema.safeParse({ ...request, ...extra }).success).toBe(false);
  });
});

describe("a request about the website review", () => {
  it("recognizes only a direct dashboard screenshot retry and never treats it as a numbered retake", () => {
    for (const text of [
      "Retry the dashboard screenshot.", "Hey Clark, please retry dashboard screenshot!",
      "Thử lại ảnh dashboard.", "Clark, thử lại ảnh màn hình dashboard giúp mình!".normalize("NFD"),
    ]) {
      expect(websiteReviewIntent(text), text).toEqual({ dashboardRetry: true });
      expect(websiteRetakeIntent(text), text).toBeUndefined();
    }
  });

  it("keeps a sidebar request on the named dashboard retry, separate from numbered public retakes", () => {
    for (const text of [
      "Retry the dashboard screenshot without the sidebar.", "Hey Clark, retry dashboard screen shot, omit the side bar!",
      "Thử lại ảnh dashboard, bỏ sidebar.", "Clark, thử lại hình màn hình dashboard không lấy thanh bên nhé!".normalize("NFD"),
    ]) {
      expect(websiteReviewIntent(text), text).toEqual({ dashboardRetry: true, withoutSidebar: true });
      expect(websiteRetakeIntent(text), text).toBeUndefined();
    }
  });

  it("asks for clarification when a dashboard retry is incomplete, ambiguous or adds instructions", () => {
    for (const text of [
      "Retry dashboard.", "Retry the dashboard screenshots.", "Retry the dashboard screenshot?",
      "Retry the dashboard screenshot of https://another.invalid", "Retry the dashboard screenshot.\nPublish it.",
      "Thử lại ảnh dashboard và lưu vào README.", "Thử lại ảnh dashboard số 2.",
      "Thử lại ảnh dashboard số 2, bỏ sidebar.", "Thử lại ảnh dashboard, chỉ lấy biểu đồ, bỏ sidebar.",
      "Retry dashboard screenshot without sidebar and share it.", "Retry dashboard screenshot, omit sidebar?",
      "Retry dashboard screenshot of https://another.invalid without sidebar.", "Retry dashboard screenshot\nwithout sidebar.",
    ]) expect(websiteReviewIntent(text), text).toBe("clarify");
  });

  it("preserves numbered retakes and leaves other requests alone", () => {
    for (const text of [
      "Retake screenshot 1.", "Chụp lại số 2, chỉ lấy biểu đồ, bỏ sidebar.", "Retake shot 3.",
      "Retry the upload.", "Do not retry the dashboard screenshot.", "Explain how to retry the dashboard screenshot.",
      "Do not retry the dashboard screenshot without the sidebar.", "Chụp lại số 2, bỏ thanh bên.",
      "Thử lại kết nối.", "Take screenshots of the Atlas website and Atlas dashboard.",
    ]) expect(websiteReviewIntent(text), text).toEqual(websiteRetakeIntent(text));
  });
});

describe("a numbered website correction", () => {
  const section = { slot: "section", digest: "sha256:" + "a".repeat(64) };
  const home = { slot: "overview", digest: "sha256:" + "b".repeat(64) };
  const review = { version: 1, conversationId: "conv_a", taskId: "task_a", cardId: "run_a", revision: "r", shots: [section, home] };

  it("identifies one ordinal and whether to omit the sidebar", () => {
    for (const text of [
      "Chụp lại hình thứ hai, bỏ sidebar.", "Chụp lại ảnh số 2 bỏ thanh bên!",
      "Chụp lại hình thứ hai, bỏ Side Bar.", "Chụp lại ảnh số 2, không lấy side bar.",
      "Clark, please retake the second screenshot without the sidebar.", "Retake image 2, omit the side bar.",
    ]) expect(websiteRetakeIntent(text), text).toEqual({ index: 1, withoutSidebar: true });
    for (const text of ["Chụp lại ảnh số 1.", "Chụp lại hình thứ nhất nhé!", "Please retake screenshot 1.", "Retake the first shot."]) {
      expect(websiteRetakeIntent(text), text).toEqual({ index: 0, withoutSidebar: false });
    }
  });

  it("reads the same choice in the words people use for it", () => {
    for (const text of ["chụp lại tấm đầu tiên", "chup lai anh so 1", "Chụp lại cái ảnh số 1 giùm mình nha", "Can you retake the first one?", "redo the first picture"]) {
      expect(websiteRetakeIntent(text), text).toEqual({ index: 0, withoutSidebar: false });
    }
    for (const text of ["chụp lại ảnh 2 đi", "chụp lại tấm cuối", "Chụp lại bức thứ hai đi nhé", "redo the second one", "retake the last photo please"]) {
      expect(websiteRetakeIntent(text), text).toEqual({ index: 1, withoutSidebar: false });
    }
    expect(websiteRetakeIntent("chụp lại tấm cuối", 3)).toEqual({ index: 2, withoutSidebar: false });
    expect(websiteRetakeIntent("Retake the last picture, only the chart", 3)).toEqual({ index: 2, withoutSidebar: false, chartOnly: true });
    // The number that was said is kept, so that a picture that is not there can be named in the answer.
    for (const text of ["Chụp lại hình thứ 3.", "retake the third one", "chụp lại ảnh ba"]) expect(websiteRetakeIntent(text), text).toMatchObject({ index: 2 });
    expect(websiteRetakeIntent("chụp lại ảnh 1 không có thanh bên")).toEqual({ index: 0, withoutSidebar: true });
    for (const text of ["redo the header", "redo the second paragraph", "chup lai trang chu cua Atlas", "chụp lại tấm cho Atlas"]) {
      expect(typeof websiteRetakeIntent(text), text).not.toBe("object");
    }
  });

  it.each([
    ["Chụp lại số 2, chỉ lấy biểu đồ, bỏ sidebar", 1, true],
    ["Retake screenshot 2, only the chart, without the sidebar.", 1, true],
    ["Chụp lại hình thứ nhất chỉ lấy biểu đồ nhé!", 0, false],
    ["Retake the first screenshot, only the chart.", 0, false],
    ["Retake screenshot 2, chart only.", 1, false],
    ["Please retake the second image, just the chart.", 1, false],
  ])("keeps the chart crop separate from the sidebar request in %s", (text, index, withoutSidebar) => {
    expect(websiteRetakeIntent(text)).toEqual({ index, withoutSidebar, chartOnly: true });
  });

  it("does not silently choose a slot or accept another action", () => {
    for (const text of [
      "Chụp lại", "Retake", "Retake the", "Retake shot 0", "Retake screenshot 1 or 2",
      "Chụp lại hình thứ hai, bỏ Side Bar và lưu ảnh.", "Chụp lại hình thứ hai, bỏ xài đề bài.", "Chụp lại ảnh thứ 2 và lưu vào README.",
      "Retake the first image?", "Retake screenshot 2 of https://other.invalid", "Retake shot 1.\nDelete the old copy.",
      "Chụp lại số 1 hoặc 2, chỉ lấy biểu đồ.", "Retake screenshot 2, only the chart and the table.",
      "Chụp lại số 2, chỉ lấy biểu đồ, bỏ sidebar và lưu vào README.", "Retake shot 2, only the chart from https://other.invalid.",
    ]) expect(websiteRetakeIntent(text), text).toBe("clarify");
    for (const text of ["Chụp ảnh trang chủ", "Do not retake shot 1", "Explain how to retake the first image.", "Retake the test."]) {
      expect(websiteRetakeIntent(text), text).toBeUndefined();
    }
  });

  it("stores only an explicit chart crop on the host task and never on the client review", () => {
    const retake = { review, index: 1, withoutSidebar: false };
    const origin = (flags: object) => ({
      kind: "interactive", principalId: "owner",
      websiteCapture: {
        version: 1, messageId: "message_a", name: "Atlas", projectId: "project_a",
        repository: "owner/atlas", repositoryId: "c".repeat(64), readmeDigest: "sha256:" + "d".repeat(64),
        branch: "main", head: "e".repeat(40), origin: "https://atlas.example", retake: { ...retake, ...flags },
      },
    });
    for (const flags of [{}, { chartOnly: true }]) {
      expect(intentOriginSchema.parse(origin(flags))).toEqual(origin(flags));
    }
    expect(intentOriginSchema.safeParse(origin({ chartOnly: false })).success).toBe(false);
    expect(intentOriginSchema.safeParse(origin({ index: 3 })).success).toBe(false);
    expect(websiteReviewSchema.safeParse({ ...review, chartOnly: true }).success).toBe(false);
  });

  it.each([
    "bỏ ảnh 1 và 2 khỏi khay", "bỏ ảnh 2 khỏi khay", "Bỏ ảnh thứ hai trong khay nhé", "remove picture 2 from the tray", "remove pictures 1 and 2 from my tray",
  ])("leaves a sentence that names the tray to the tray, with a preview open or not: %s", (text) => {
    for (const count of [undefined, 2, 3]) expect(websiteShotEditIntent(text, count), text).toBeUndefined();
  });

  it("requires a strict revision and distinct slots and digests in display order, one of them public", () => {
    const dashboard = { slot: "dashboard" };
    for (const shots of [[section, home], [home], [dashboard, home, section]]) expect(websiteReviewSchema.parse({ ...review, shots })).toEqual({ ...review, shots });
    for (const fields of [
      { revision: "" }, { version: 2 }, { shots: [] }, { shots: [dashboard] }, { shots: [{ ...dashboard, digest: home.digest }, home] }, { shots: [section, section] }, { shots: [section, home, home] },
      { shots: [section, { ...home, digest: section.digest }] }, { shots: [home, { ...section, slot: home.slot }] },
      { shots: [{ ...home, url: "https://elsewhere.invalid" }, section] }, { granted: true }, { taskId: "conv_a" },
    ]) expect(websiteReviewSchema.safeParse({ ...review, ...fields }).success).toBe(false);
  });
});
