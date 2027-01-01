import { SETTINGS_TAB_LABELS, SETTINGS_TABS, type SettingsTab } from "@clarkcant/contracts";
import { beforeEach, describe, expect, it } from "vitest";

import {
  APP_INTENT_KINDS,
  APP_INTENT_NOT_UNDERSTOOD,
  SLASH_COMMANDS,
  SLASH_COMMAND_INTENTS,
  type AppIntentKind,
  describeAppIntent,
} from "@clarkcant/contracts";
import { migrate, openDatabase } from "@clarkcant/storage";
import {
  isAppCommandShaped,
  matchAppIntent,
  newConversationReadBack,
  normaliseIntentText,
  recordAppIntentEvent,
  resolveAppIntent,
  savedToolNamed,
  settingsTabNamed,
  slashCommandAppIntent,
  type SavedToolTarget,
  type ThemeTarget,
} from "../src/app-intents.ts";

/**
 * Matching sentences to application intents.
 *
 * The two claims worth testing are the two rules: every documented way of asking maps to exactly one
 * intent, and a sentence that is not a command is left alone. The second is the one that would do
 * damage if it broke, because a registry that swallows real questions is worse than no registry.
 */

const AT = "2026-09-19T07:00:00.000Z" as never;
const TOKEN = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

function mint() {
  return TOKEN;
}

/**
 * The phrases the documentation promises, written here rather than read out of the implementation:
 * a table tested against itself proves nothing.
 */
const DOCUMENTED: readonly { kind: AppIntentKind; vietnamese: readonly string[]; english: string }[] = [
  { kind: "window.orb", vietnamese: ["chỉ hiện biểu tượng", "thu về orb"], english: "just show the icon" },
  { kind: "widget.detach", vietnamese: ["tách widget ra cửa sổ riêng"], english: "pop the chart out into its own window" },
  { kind: "work.stop-all", vietnamese: ["dừng khẩn cấp", "ngừng tất cả"], english: "stop all work" },
  {
    kind: "shell.select",
    vietnamese: ["chuyển sang bố cục sân khấu", "chuyển về bố cục cổ điển"],
    english: "switch to the stage layout",
  },
  {
    kind: "conversation.delete",
    vietnamese: ["xoá hội thoại này", "xoá cuộc trò chuyện này"],
    english: "delete this conversation",
  },
  {
    kind: "voice.end",
    vietnamese: ["kết thúc phiên thoại", "dừng phiên thoại lại giúp tôi", "kết thúc phiên"],
    english: "end the voice session",
  },
  {
    kind: "voice.open",
    vietnamese: ["mở phiên thoại", "bắt đầu phiên thoại"],
    english: "start voice",
  },
  {
    // Distinct from nav.home: this closes what is on top of the conversation without leaving it.
    kind: "nav.conversation",
    vietnamese: ["về cuộc trò chuyện", "quay lại cuộc trò chuyện"],
    english: "back to the conversation",
  },
  {
    kind: "model.cycle",
    vietnamese: ["chuyển sang model tiếp theo", "đổi sang model khác"],
    english: "cycle the model",
  },
  {
    kind: "window.expand",
    vietnamese: ["mở rộng cửa sổ", "phóng to cửa sổ lên", "hiện lại cửa sổ"],
    english: "expand the window",
  },
  {
    kind: "window.minimise",
    vietnamese: ["thu nhỏ cửa sổ xuống thanh tác vụ", "thu nhỏ cửa sổ", "thu nhỏ xuống"],
    english: "minimise the window",
  },
  {
    kind: "window.minimal",
    vietnamese: ["thu nhỏ tối thiểu", "thu về thanh voice", "thu gọn về thanh voice"],
    english: "minimal bar",
  },
  {
    kind: "window.fullscreen",
    vietnamese: ["phóng to toàn màn hình", "mở toàn màn hình", "phóng to cửa sổ ra toàn màn hình"],
    english: "go full screen",
  },
  {
    kind: "window.windowed",
    vietnamese: ["thoát toàn màn hình", "thoát chế độ toàn màn hình"],
    english: "exit full screen",
  },
  {
    kind: "settings.open",
    vietnamese: ["mở cài đặt", "mở settings", "mở phần cài đặt"],
    english: "open settings",
  },
  {
    kind: "settings.tab",
    vietnamese: ["mở tab model", "đổi sang tab công cụ", "chuyển sang tab thiết bị"],
    english: "switch to the models tab",
  },
  {
    kind: "nav.home",
    vietnamese: ["về màn hình bắt đầu", "về trang chủ", "về nhà"],
    english: "go home",
  },
  {
    kind: "composer.attach",
    vietnamese: ["mở hộp thoại chọn tệp", "đính kèm tệp", "chọn tệp đính kèm"],
    english: "attach a file",
  },
  {
    kind: "canvas.open",
    vietnamese: ["mở canvas", "Mở canvas lên nhé."],
    english: "open the canvas",
  },
  {
    kind: "canvas.add",
    vietnamese: ["đưa lên canvas", "đặt cái này lên canvas"],
    english: "put this on the canvas",
  },
  {
    kind: "canvas.focus",
    vietnamese: ["mở bảng ngân sách trên canvas"],
    english: "go to the budget table on the canvas",
  },
  {
    kind: "canvas.select",
    vietnamese: ["chọn tất cả ảnh trên canvas"],
    english: "select items 2 to 5 on the canvas",
  },
  {
    kind: "canvas.overview",
    vietnamese: ["xem toàn cảnh canvas"],
    english: "show everything on the canvas",
  },
  {
    kind: "canvas.arrange",
    vietnamese: ["sắp xếp lại canvas", "dọn gọn canvas giúp tôi"],
    english: "tidy up the canvas",
  },
  {
    kind: "canvas.group",
    vietnamese: ["gom nhóm các mục đang chọn"],
    english: "group the selected items",
  },
  {
    kind: "canvas.undo",
    vietnamese: ["hoàn tác trên canvas"],
    english: "undo the last change on the canvas",
  },
  {
    kind: "canvas.undo-layout",
    vietnamese: ["hoàn tác sắp xếp"],
    english: "undo the layout",
  },
  {
    kind: "canvas.back",
    vietnamese: ["quay lại mục trước trên canvas"],
    english: "go back to the previous item",
  },
  {
    kind: "canvas.ungroup",
    vietnamese: ["bỏ nhóm trên canvas"],
    english: "ungroup these on the canvas",
  },
  {
    kind: "canvas.redo",
    vietnamese: ["làm lại trên canvas"],
    english: "redo that on the canvas",
  },
  {
    kind: "canvas.view",
    vietnamese: ["phóng to canvas", "kéo canvas sang trái"],
    english: "zoom in on the canvas",
  },
  {
    kind: "lens.open",
    vietnamese: ["đánh số lên", "đánh số lại giúp tôi", "hiện số lên"],
    english: "number everything",
  },
  {
    kind: "lens.divide",
    vietnamese: ["chia ô", "chia nó thành ô", "chia lưới"],
    english: "divide it into squares",
  },
  {
    kind: "lens.close",
    vietnamese: ["tắt số đi", "bỏ đánh số"],
    english: "hide the numbers",
  },
  {
    kind: "app.quit",
    vietnamese: ["thoát ứng dụng", "thoát app", "đóng ứng dụng"],
    english: "quit the app",
  },
  {
    // Opening the catalogue needs no target, so these phrases are testable without a target table.
    kind: "widgets.open",
    vietnamese: ["mở thư viện widget", "mở widget library"],
    english: "open widget library",
  },
  {
    // "show widget" with no widget named lands on the catalogue, which is the honest degradation:
    // the library is a view action, so the worst case is a catalogue the person can close.
    kind: "widgets.show",
    vietnamese: ["hiện widget"],
    english: "show widget",
  },
  {
    // Whole-sentence phrases: recognised only when they are the entire request, courtesy aside.
    kind: "inbox.open",
    vietnamese: ["mở hộp thư", "Mở hộp thư giúp tôi.", "xem thông báo", "mo hop thu", "mở hộp thư của tôi"],
    english: "open my inbox",
  },
  {
    kind: "inbox.ask",
    vietnamese: ["hỏi Clark về thông báo mới nhất", "Xử lý thông báo mới nhất đi.", "hoi ve thong bao moi nhat"],
    english: "ask Clark about the latest notification",
  },
  {
    // Whole-sentence too: "dừng lại ở bước build" is work for the agent, not a stop.
    kind: "turn.stop",
    vietnamese: ["dừng lại", "Dừng lại!", "ngừng lại", "dừng trả lời", "dừng viết đi", "dung lai"],
    english: "stop generating",
  },
  {
    // Whole-sentence: the answer to "did that take effect?". Which effect it answers is decided on the node, which
    // refuses rather than guesses when not exactly one is waiting (apps/runtime/test/effect-reconciliation.spec.ts).
    kind: "effect.confirmed",
    vietnamese: ["đã có hiệu lực", "Nó đã có hiệu lực rồi.", "việc đó đã có hiệu lực", "da co hieu luc"],
    english: "it took effect",
  },
  {
    // Whole-sentence: the action only. Which notice it acts on is decided on the node, from the inbox as it is now
    // (apps/runtime/test/notice-action-surfaces.spec.ts).
    kind: "notice.act",
    vietnamese: ["bỏ thông báo mới nhất", "Chạy lại việc nền bị lỗi.", "đánh dấu thông báo mới nhất đã đọc", "hỏi lại câu hỏi đã hết hạn"],
    english: "dismiss the latest notification",
  },
  {
    // "chưa có hiệu lực" must not read as its positive twin: the longest phrase decides, and "chua" is in this one.
    kind: "effect.failed",
    vietnamese: ["chưa có hiệu lực", "Nó chưa có hiệu lực.", "việc đó chưa có hiệu lực", "chua co hieu luc"],
    english: "it did not take effect",
  },
  {
    // "sang" is "to" and "sáng" is "light": the scheme is read with its tone marks, so these three differ.
    kind: "appearance.set-color-scheme",
    vietnamese: ["chuyển giao diện sang tối", "đổi giao diện sang sáng", "bật chế độ tối", "đổi giao diện theo hệ thống"],
    english: "switch to dark mode",
  },
  {
    kind: "appearance.reset",
    vietnamese: ["đặt lại giao diện", "khôi phục giao diện mặc định"],
    english: "reset the theme",
  },
  {
    kind: "appearance.open-theme-gallery",
    vietnamese: ["mở danh sách giao diện", "xem thư viện giao diện"],
    english: "open the theme gallery",
  },
  {
    kind: "tools.open",
    vietnamese: ["mở công cụ đã lưu", "xem các công cụ đã lưu"],
    english: "open my saved tools",
  },
  {
    // It opens the form. Saving stays the person's press, so nothing here asks for confirmation.
    kind: "tools.save",
    vietnamese: ["lưu cái này thành công cụ", "lưu widget này thành công cụ"],
    english: "save this as a tool",
  },
  {
    // "Của tôi" is what is asked for here, not courtesy: `artifact-library.spec.ts` holds what stays a request.
    kind: "artifacts.open",
    vietnamese: ["mở tài liệu của tôi", "mở thư viện"],
    english: "open my documents",
  },
  {
    kind: "agents.open",
    vietnamese: ["xem các agent", "các agent đang làm gì"],
    english: "show my agents",
  },
  // These name the tray, so they are commands on any page. Shorter ones depend on what is in it (`tray-intents.spec.ts`).
  {
    kind: "tray.attach",
    vietnamese: ["đính kèm hết trong khay", "đính kèm ảnh đầu tiên trong khay"],
    english: "attach everything in the tray",
  },
  {
    kind: "tray.remove",
    vietnamese: ["bỏ ảnh thứ hai khỏi khay", "Xoá mục 3 ra khỏi khay nhé."],
    english: "take the second picture out of the tray",
  },
  {
    kind: "tray.clear",
    vietnamese: ["dọn khay", "xoá hết khỏi khay", "Làm trống khay giúp tôi"],
    english: "clear the tray",
  },
  {
    kind: "tray.pin",
    vietnamese: ["ghim ảnh cuối trong khay", "ghim tất cả trong khay"],
    english: "pin the first item in the tray",
  },
  {
    kind: "tray.unpin",
    vietnamese: ["bỏ ghim ảnh thứ hai trong khay", "bỏ ghim hết trong khay"],
    english: "unpin everything in the tray",
  },
];

describe("every documented way of asking maps to one intent", () => {
  it("matches each Vietnamese and English phrase to exactly the intent it names", () => {
    for (const entry of DOCUMENTED) {
      for (const phrase of [...entry.vietnamese, entry.english]) {
        const match = matchAppIntent(phrase);
        expect(match, `"${phrase}" should be a command`).toBeDefined();
        expect(match?.kind, `"${phrase}" should be understood`).toBe("intent");
        if (match?.kind !== "intent") throw new Error("unreachable");
        // Exactly one: a phrase that matched two intents would have no defensible answer, and the
        // longest-phrase rule is what makes the answer deterministic rather than table-ordered.
        expect(match.intent.kind, `"${phrase}"`).toBe(entry.kind);
      }
    }
  });

  it("covers every intent kind that a sentence with no target table can name", () => {
    // `model.select` is the one kind this table cannot cover, and for the same reason `widgets.show`'s
    // specific-widget phrases are not enumerated here: naming a specific configured model alias from a
    // sentence needs the alias vocabulary injected the way a widget target does, and that is a runtime
    // concern (see apps/runtime/test/app-intents.spec.ts), not this matcher's own. `model.select` is
    // still reachable - by a click that already knows the alias, or by `control_app` - just not by a
    // sentence this table alone resolves. `orb.select` is the same shape: it needs the style's name,
    // which the Settings control and `control_app` carry, and a phrase table naming every style in two
    // languages would be a second copy of the preset list to keep in step. `appearance.set-theme` needs the installed
    // themes, which the node injects; it is covered below with a target table. `canvas.remove` needs the items it is
    // about, which only the screen can say; the node reads those sentences against what was shown. Choosing by number and
    // going back to the choice before are read beside the numbers that are up, in the same place. `canvas.change` is what
    // Clark makes of a request, never a sentence. `photo.edit` is read where the photo is, by the photo editor's own
    // microphone and by the composer beside it.
    const coverableKinds = APP_INTENT_KINDS.filter(
      (kind) => kind !== "model.select" && kind !== "orb.select" && kind !== "appearance.set-theme" && kind !== "canvas.remove" && kind !== "canvas.change" && kind !== "lens.choose" && kind !== "lens.undo" && kind !== "photo.edit",
    );
    expect(DOCUMENTED.map((entry) => entry.kind).sort()).toEqual([...coverableKinds].sort());
  });

  it("a long command phrase wins over a short one", () => {
    const minimal = matchAppIntent("thu nhỏ tối thiểu");
    expect(minimal?.kind === "intent" && minimal.intent.kind).toBe("window.minimal");

    // The short phrase still means what it says; it just does not steal the longer request.
    const minimise = matchAppIntent("thu nhỏ cửa sổ");
    expect(minimise?.kind === "intent" && minimise.intent.kind).toBe("window.minimise");
  });

  it("reads the same whether the tone marks arrived or not", () => {
    expect(normaliseIntentText("Thu Nhỏ Tối Thiểu")).toBe("thu nho toi thieu");
    expect(normaliseIntentText("đổi sang tab")).toBe("doi sang tab");
    const accented = matchAppIntent("mở cài đặt");
    const bare = matchAppIntent("mo cai dat");
    expect(accented).toEqual(bare);
  });
});

describe("a notice action said as a sentence", () => {
  const actionOf = (sentence: string) => {
    const match = matchAppIntent(sentence);
    return match?.kind === "intent" && match.intent.kind === "notice.act" ? match.intent : undefined;
  };

  it("names the action and never a notice, in Vietnamese and English", () => {
    const expected: readonly [string, string][] = [
      ["đánh dấu thông báo mới nhất đã đọc", "mark-read"],
      ["mark the latest notification as unread", "mark-unread"],
      ["Bỏ thông báo mới nhất.", "dismiss"],
      ["hoãn thông báo mới nhất", "snooze"],
      ["đưa thông báo đã hoãn trở lại", "unsnooze"],
      ["bring back the snoozed notification", "unsnooze"],
      ["chạy lại việc nền bị lỗi", "retry"],
      ["retry the failed background work", "retry"],
      ["cài bản cập nhật mới nhất", "update"],
      ["skip this version", "skip-version"],
      ["ask the expired question again", "ask-again"],
      ["hoàn tác bỏ thông báo", "restore"],
      ["Hoàn tác việc bỏ thông báo.", "restore"],
      ["undo dismissing the notification", "restore"],
      ["undo dismissing the notice", "restore"],
    ];
    for (const [sentence, action] of expected) {
      expect(actionOf(sentence), sentence).toEqual({ kind: "notice.act", noticeAction: action });
    }
  });

  it("is recognised only as the whole request, so work that mentions a notification stays with the agent", () => {
    expect(actionOf("bỏ thông báo mới nhất rồi xoá thư mục build")).toBeUndefined();
    expect(actionOf("retry the failed background work and then deploy to production")).toBeUndefined();
  });
});

describe("a command the registry does not know", () => {
  it("says so and produces nothing executable", () => {
    const sentence = "mở cửa sổ trời giúp tôi";
    expect(isAppCommandShaped(sentence)).toBe(true);

    const match = matchAppIntent(sentence);
    expect(match?.kind).toBe("refused");
    if (match?.kind !== "refused") throw new Error("unreachable");
    expect(match.say).toBe(APP_INTENT_NOT_UNDERSTOOD);
    // Marked as naming no command, so a caller can tell it from a command it could not finish.
    expect(match.unplaced).toBe(true);

    const resolution = resolveAppIntent({ text: sentence, mintConfirmationToken: mint });
    // No intent in any branch: the refusal is not a weak "intent" that a caller might act on.
    expect(resolution.kind).toBe("refused");
    expect("intent" in resolution).toBe(false);
    // The mark stays on the match: a resolution carries only the sentence.
    expect("unplaced" in resolution).toBe(false);
  });

  it("leaves work that only opens like a command to Clark", () => {
    for (const sentence of [
      "đổi sang biểu đồ tròn", "phóng to ảnh này", "phóng to bản đồ", "mở cái báo cáo hôm qua giúp mình", "thu nhỏ cái bảng", "mở rộng phần chi phí", "chuyển sang ghi chú khách mời", "mo cai file ke hoach",
      "switch to a pie chart", "go back to the table", "minimize the table",
    ]) expect(matchAppIntent(sentence), sentence).toBeUndefined();
  });

  it("refuses a tab change that names no tab rather than guessing one", () => {
    const match = matchAppIntent("đổi sang tab");
    expect(match?.kind).toBe("refused");
    if (match?.kind !== "refused") throw new Error("unreachable");
    // And it names only tabs that exist, by the labels the Vietnamese panel shows. This used to read "not memory",
    // which was true while the Memory tab did not exist; now that it does, the durable property is that the
    // sentence comes from the list rather than that one particular tab is missing from it.
    for (const tab of SETTINGS_TABS) expect(match.say).toContain(SETTINGS_TAB_LABELS[tab].vi);
    expect(match.say).toContain("Bộ nhớ");
    expect(match.say).not.toContain("plugins");
    // A tab change is a command, named and not finished, so it is not marked as naming none.
    expect(match.unplaced).toBeUndefined();
  });

  it("refuses an unknown command in English when asked, and in Vietnamese by default", () => {
    const sentence = "mở cửa sổ trời giúp tôi";
    const vi = matchAppIntent(sentence);
    const en = matchAppIntent(sentence, { locale: "en" });
    if (vi?.kind !== "refused" || en?.kind !== "refused") throw new Error("unreachable");
    expect(vi.say).toBe(APP_INTENT_NOT_UNDERSTOOD);
    expect(en.say).not.toBe(vi.say);
    expect(en.say.toLowerCase()).toContain("did not understand");

    const resolution = resolveAppIntent({ text: sentence, mintConfirmationToken: mint, locale: "en" });
    expect(resolution.kind).toBe("refused");
    expect("say" in resolution && resolution.say).toBe(en.say);
  });

  it("refuses a tab change with no tab named in English when asked", () => {
    const match = matchAppIntent("đổi sang tab", { locale: "en" });
    if (match?.kind !== "refused") throw new Error("unreachable");
    expect(match.say).toContain("Extensions");
    expect(match.say.toLowerCase()).toContain("not sure");
    for (const tab of SETTINGS_TABS) expect(match.say).toContain(SETTINGS_TAB_LABELS[tab].en);
  });
});

/** Every name a visible tab label gives: the whole label and each part either side of "&", in the bare spelling. */
function visibleLabelNames(): { name: string; typed: string; tab: SettingsTab }[] {
  return SETTINGS_TABS.flatMap((tab) =>
    Object.values(SETTINGS_TAB_LABELS[tab]).flatMap((label) =>
      [label, ...label.split("&").map((part) => part.trim())].map((typed) => ({
        typed,
        name: normaliseIntentText(typed.replace(/&/g, " ")),
        tab,
      })),
    ),
  );
}

describe("a Settings tab named by the label the panel shows", () => {
  it("covers every word on every tab, in English and Vietnamese", () => {
    const names = visibleLabelNames().map((entry) => entry.name);
    for (const expected of ["bo nho", "giong noi", "routing", "dinh tuyen", "thiet bi", "nha phat trien", "ai routing"]) {
      expect(names).toContain(expected);
    }
  });

  it("opens the matching tab from /settings <label> for every visible label word", () => {
    for (const { typed, tab } of visibleLabelNames()) {
      expect(settingsTabNamed(typed), typed).toBe(tab);
      expect(slashCommandAppIntent({ command: "settings", argument: typed }, "vi"), typed).toEqual({
        kind: "intent",
        intent: { kind: "settings.tab", tab },
      });
    }
  });

  it("opens the matching tab from a typed or spoken \"mở tab …\" for every visible label word", () => {
    for (const { typed, tab } of visibleLabelNames()) {
      expect(matchAppIntent(`mở tab ${typed}`), typed).toEqual({ kind: "intent", intent: { kind: "settings.tab", tab } });
    }
  });

  it("reads the label words the issue found refused", () => {
    expect(settingsTabNamed("Bộ nhớ")).toBe("memory");
    expect(settingsTabNamed("giọng nói")).toBe("devices");
    expect(settingsTabNamed("AI & Routing")).toBe("ai");
    expect(settingsTabNamed("routing")).toBe("ai");
    expect(matchAppIntent("mở tab bộ nhớ")).toEqual({ kind: "intent", intent: { kind: "settings.tab", tab: "memory" } });
  });

  it("still refuses a name no tab has", () => {
    expect(settingsTabNamed("billing")).toBeUndefined();
    expect(settingsTabNamed("nho")).toBeUndefined();
  });

  it("reads a tab name only as whole words, never inside a longer word", () => {
    // "invoice" holds "voice" and "email" holds "ai"; "cài đặt" holds "ai" once its marks are gone.
    for (const [sentence, locale] of [
      ["open the invoice tab", "en"],
      ["open settings tab for my invoices", "en"],
      ["open the email tab", "en"],
      ["mở tab invoice", "vi"],
      ["mở tab email", "vi"],
      ["mở tab cài đặt", "vi"],
      ["open the cài đặt tab", "en"],
    ] as const) {
      const match = matchAppIntent(sentence, { locale });
      expect(match?.kind, sentence).toBe("refused");
    }
    expect(matchAppIntent("open the voice tab", { locale: "en" })).toEqual({ kind: "intent", intent: { kind: "settings.tab", tab: "devices" } });
    expect(matchAppIntent("mở tab ai", { locale: "vi" })).toEqual({ kind: "intent", intent: { kind: "settings.tab", tab: "ai" } });
  });
});

describe("the slash commands that are app intents", () => {
  it("reads /settings, /settings <tab> and /new as the host's own intents", () => {
    expect(slashCommandAppIntent({ command: "settings", argument: "" }, "vi")).toEqual({ kind: "intent", intent: { kind: "settings.open" } });
    expect(slashCommandAppIntent({ command: "settings", argument: "tab ai" }, "en")).toEqual({
      kind: "intent",
      intent: { kind: "settings.tab", tab: "ai" },
    });
    expect(slashCommandAppIntent({ command: "new", argument: "" }, "vi")).toEqual({ kind: "intent", intent: { kind: "nav.home" } });
  });

  it("refuses a tab that does not exist by listing the tabs by their labels in the person's language", () => {
    const vi = slashCommandAppIntent({ command: "settings", argument: "billing" }, "vi");
    expect(vi).toEqual({
      kind: "refused",
      say: `Cài đặt không có mục “billing”. Các mục: ${SETTINGS_TABS.map((tab) => SETTINGS_TAB_LABELS[tab].vi).join(", ")}. Gõ /settings để mở Cài đặt.`,
    });
    expect(vi?.kind === "refused" && vi.say).toContain("Thiết bị & Giọng nói");
    const en = slashCommandAppIntent({ command: "settings", argument: "billing" }, "en");
    expect(en?.kind === "refused" && en.say).toContain("Experience, AI & Routing, Control");
  });

  it("says, for /new left during a reply, that the reply goes on in the conversation kept behind", () => {
    expect(newConversationReadBack("en", true)).toContain("still finishing the reply in the previous one");
    expect(newConversationReadBack("vi", true)).toContain("vẫn đang viết nốt câu trả lời ở cuộc trước");
    for (const locale of ["en", "vi"] as const) {
      expect(newConversationReadBack(locale, true)).toContain("/sessions");
      expect(newConversationReadBack(locale, false)).toContain("/sessions");
      expect(newConversationReadBack(locale, false)).not.toBe(newConversationReadBack(locale, true));
    }
  });

  it("reads a command that stands for one intent exactly as the shared copy the page goes home by, whatever follows it", () => {
    // The page carries `/new` out before the node answers, reading `SLASH_COMMAND_INTENTS`; were the node to read a
    // command another way, the page would act on a meaning the node does not give it.
    for (const command of SLASH_COMMANDS) {
      const shared = SLASH_COMMAND_INTENTS[command];
      if (shared === undefined) continue;
      for (const argument of ["", "background", "a title"]) {
        for (const locale of ["vi", "en"] as const) {
          expect(slashCommandAppIntent({ command, argument }, locale), `/${command} ${argument}`).toEqual({ kind: "intent", intent: { kind: shared } });
        }
      }
    }
    expect(SLASH_COMMAND_INTENTS.new).toBe("nav.home");
  });

  it("leaves every other command to be answered as a message", () => {
    for (const command of ["thinking", "sessions", "login", "logout", "background", "changelog", "report", "develop", "model"] as const) {
      expect(slashCommandAppIntent({ command, argument: "" }, "vi")).toBeUndefined();
    }
  });
});

describe("the tools a person saved, by command", () => {
  const targets: readonly SavedToolTarget[] = [
    { toolId: "tool-1", name: "Khảo sát hiện trường" },
    { toolId: "tool-2", name: "Khảo sát hiện trường – Porto" },
    { toolId: "tool-3", name: "Weekly budget" },
  ];
  const savedToolTargets = () => targets;
  const slash = (argument: string, locale: "vi" | "en" = "vi") => slashCommandAppIntent({ command: "tools", argument }, locale, { savedToolTargets });

  it("opens the list for /tools, the form for /tools save in either language, and one tool for its name", () => {
    expect(slash("")).toEqual({ kind: "intent", intent: { kind: "tools.open" } });
    for (const word of ["save", "Save", "lưu", "luu"]) expect(slash(word)).toEqual({ kind: "intent", intent: { kind: "tools.save" } });
    // The exact name wins over the longer one that also holds those words, with or without tone marks.
    for (const name of ["Khảo sát hiện trường", "khao sat hien truong", "“Khảo sát hiện trường”"]) {
      expect(slash(name)).toEqual({ kind: "intent", intent: { kind: "tools.open", savedToolId: "tool-1", savedToolName: "Khảo sát hiện trường" } });
    }
    expect(slash("budget", "en")).toMatchObject({ intent: { savedToolId: "tool-3" } });
  });

  it("asks which one when a name fits several instead of picking, and refuses by name when it fits none", () => {
    const tools = [{ savedToolId: "tool-1", name: "Khảo sát hiện trường" }, { savedToolId: "tool-2", name: "Khảo sát hiện trường – Porto" }];
    const asked = slash("khảo sát");
    expect(asked).toEqual({ kind: "intent", intent: { kind: "tools.open", savedToolChoice: { asked: "khảo sát", tools } } });
    if (asked?.kind !== "intent") throw new Error("no question was asked");
    expect(describeAppIntent(asked.intent, "vi")).toBe(
      "Có 2 công cụ đã lưu hợp với “khảo sát”: “Khảo sát hiện trường” và “Khảo sát hiện trường – Porto”. Bạn muốn mở cái nào?",
    );
    expect(describeAppIntent(asked.intent, "en")).toBe(
      "2 of your saved tools fit “khảo sát”: “Khảo sát hiện trường” and “Khảo sát hiện trường – Porto”. Which one should I open?",
    );
    // Two tools with the same name fit it equally well.
    const twins = [{ toolId: "a", name: "Budget" }, { toolId: "b", name: "budget" }];
    expect(savedToolNamed("Budget", twins, "en")).toMatchObject({ intent: { savedToolChoice: { tools: [{ savedToolId: "a" }, { savedToolId: "b" }] } } });
    expect(slash("invoices", "en")).toEqual({
      kind: "refused",
      say: "You have no saved tool called “invoices”, so nothing was opened. Type /tools to see the ones you saved.",
    });
    expect(slash("hoá đơn")).toMatchObject({ kind: "refused", say: expect.stringContaining("Bạn chưa lưu công cụ nào tên “hoá đơn”") as unknown as string });
  });

  it("reads a sentence that names one, and leaves a sentence that only mentions one to the agent", () => {
    const match = (text: string) => matchAppIntent(text, { savedToolTargets });
    expect(match("mở công cụ đã lưu Weekly budget")).toMatchObject({ kind: "intent", intent: { kind: "tools.open", savedToolId: "tool-3" } });
    expect(match("open my saved tool weekly budget.")).toMatchObject({ kind: "intent", intent: { savedToolId: "tool-3" } });
    expect(match("mở lại công cụ đã lưu trường khảo sát porto")).toMatchObject({ intent: { savedToolId: "tool-2" } });
    // Without the word "saved" it is one of the person's tools only when one of them fits.
    for (const text of ["mở công cụ weekly budget", "Open the weekly budget tool.", "open my tool budget"]) {
      expect(match(text), text).toMatchObject({ kind: "intent", intent: { kind: "tools.open", savedToolId: "tool-3" } });
    }
    expect(match("mở công cụ khảo sát")).toMatchObject({ intent: { savedToolChoice: { asked: "khảo sát" } } });
    expect(match("open the tool for merging PDFs")).toBeUndefined();
    expect(match("mở công cụ nén ảnh giúp tôi")).toBeUndefined();
    expect(match("save this as a tool for the whole team and explain how it works")).toBeUndefined();
    expect(match("công cụ đã lưu nào dùng dữ liệu tháng trước")).toBeUndefined();
  });

  it.each([
    "Lưu lại cái này thành công cụ nhé", "Lưu bảng này thành công cụ", "luu bang nay lam cong cu giup minh", "Clark ơi, lưu cái này thành công cụ", "Giữ cái này lại làm công cụ để dùng lại",
    "Lưu nó thành một công cụ đi", "Lưu công cụ này", "Hãy lưu bản này thành công cụ.",
    "Save it as a tool", "Please save this table as a tool", "Keep this as a tool", "Can you save this as a reusable tool?", "Save this as a tool I can reuse", "Save this tool", "Save that as a tool for me",
  ])("opens the form that saves for %s", (text) => {
    expect(matchAppIntent(text, { savedToolTargets })).toEqual({ kind: "intent", intent: { kind: "tools.save" } });
  });

  it("opens one or the list however politely it is asked", () => {
    const match = (text: string) => matchAppIntent(text, { savedToolTargets });
    for (const text of ["Mở lại công cụ weekly budget giúp mình nhé", "Clark ơi mở công cụ weekly budget", "Please open my weekly budget tool", "Can you open the tool weekly budget?", "Cho mình xem công cụ đã lưu weekly budget"]) {
      expect(match(text), text).toMatchObject({ intent: { kind: "tools.open", savedToolId: "tool-3" } });
    }
    for (const text of ["Cho tôi xem các công cụ đã lưu", "Mở giúp mình các công cụ đã lưu", "Please show me my saved tools", "Show me the tools I saved", "Xem những công cụ mình đã lưu"]) {
      expect(match(text), text).toEqual({ kind: "intent", intent: { kind: "tools.open" } });
    }
  });

  it.each([
    "Lưu công cụ này vào thư mục dự án", "Turn this function into a tool", "Save this file as a tool config", "Đừng lưu cái này thành công cụ", "Don't save this as a tool",
    "Làm sao để lưu cái này thành công cụ", "How do I save this as a tool", "Lưu thành công cụ hay thành tệp thì hơn", "Biến script này thành công cụ dòng lệnh", "Mở công cụ nén ảnh giúp mình",
  ])("leaves %s to the agent", (text) => {
    expect(matchAppIntent(text, { savedToolTargets })).toBeUndefined();
  });
});

describe("a work request is not an app intent", () => {
  it("leaves a question that mentions settings to the agent", () => {
    const question = "xem cài đặt của máy chủ này giúp tôi";
    expect(isAppCommandShaped(question)).toBe(false);
    expect(matchAppIntent(question)).toBeUndefined();
    // `none` is the value that means "carry on as before" - the registry does not block it.
    expect(resolveAppIntent({ text: question, mintConfirmationToken: mint }).kind).toBe("none");
  });

  it("leaves a long sentence that opens with a command verb to the agent", () => {
    const prose = "mở tài liệu kiến trúc ra và cho tôi biết phần nào nói về bộ nhớ của ứng dụng này";
    expect(prose.split(" ").length).toBeGreaterThan(8);
    expect(isAppCommandShaped(prose)).toBe(false);
  });

  it("leaves a short work request alone even though it starts with a verb-like word", () => {
    // "them" is not a control verb on purpose: this is work, and refusing it would be a worse failure
    // than not recognising one way of saying "attach a file".
    const request = "thêm ghi chú vào tài liệu";
    expect(request.split(" ").length).toBeLessThan(8);
    expect(isAppCommandShaped(request)).toBe(false);
    expect(resolveAppIntent({ text: request, mintConfirmationToken: mint }).kind).toBe("none");
  });

  it("does not refuse a short work request that opens with a control verb", () => {
    // "mở" opens real commands, so the verb alone cannot decide: this sentence starts with it and is a request for
    // work. What separates the two is that this one is not about the application's own furniture.
    const request = "mở tài liệu giúp tôi";
    expect(request.split(" ").length).toBeLessThan(8);
    expect(isAppCommandShaped(request)).toBe(false);
    expect(resolveAppIntent({ text: request, mintConfirmationToken: mint }).kind).toBe("none");

    // The same verb about the window is a command, and one the registry does not know, so it is refused rather than
    // handed on - which is the whole point of recognising the shape at all.
    expect(matchAppIntent("mở cửa sổ trời")?.kind).toBe("refused");
  });

  it("does not read an ordinary sentence as a command because of a shared bare spelling", () => {
    // Found by a regression rather than by reasoning: "thu" (thu nhỏ) and "thủ" (thủ đô) are the same string once the
    // tone marks are stripped, so a one-word test on the bare form refused this sentence. The shape test reads the
    // marks; the phrase table still does not, because a transcriber may drop them.
    const sentence = "Thủ đô là Paris.";
    expect(normaliseIntentText(sentence)).toBe("thu do la paris.");
    expect(isAppCommandShaped(sentence)).toBe(false);
    expect(resolveAppIntent({ text: sentence, mintConfirmationToken: mint }).kind).toBe("none");
  });

  it("does not stop a reply on a yes, or on an instruction that only starts with a stop", () => {
    // Without tone marks "dừng" and "đúng" are one spelling, and "đúng" is the commonest one-word answer there is: a
    // stop that fired on it would cut off the reply the person had just agreed with.
    for (const answer of ["đúng", "Đúng rồi", "dung"]) {
      expect(matchAppIntent(answer)?.kind, answer).not.toBe("intent");
    }
    for (const request of ["dừng lại ở bước build rồi chạy test", "stop the dev server on port 3000"]) {
      const match = matchAppIntent(request);
      expect(match?.kind === "intent" && match.intent.kind, request).not.toBe("turn.stop");
    }
  });

  it("leaves a request about an email inbox or an error message to the agent", () => {
    // The inbox phrases count only as the whole sentence. Anything longer is somebody asking for work that happens
    // to mention an inbox or a notification, and refusing it as an unknown command would be the worse failure.
    for (const request of [
      "open my gmail inbox",
      "mở hộp thư email của tôi",
      "check the inbox of the support mailbox",
      "tắt thông báo lỗi này",
      "mở thông báo lỗi ra xem",
      "đóng hợp đồng với khách hàng",
      "mở thư viện ảnh",
    ]) {
      expect(resolveAppIntent({ text: request, mintConfirmationToken: mint }).kind, request).toBe("none");
    }
  });

  it("closes the inbox by going back to the conversation", () => {
    const match = matchAppIntent("đóng hộp thư");
    expect(match?.kind === "intent" && match.intent.kind).toBe("nav.conversation");
  });

  it("leaves a request that only starts like the file dialog to the agent", () => {
    expect(matchAppIntent("mở hộp thư email của tôi")).toBeUndefined();
    expect(matchAppIntent("mở hộp đựng bút trong ảnh")).toBeUndefined();
    const inbox = matchAppIntent("mở hộp thư");
    expect(inbox?.kind === "intent" && inbox.intent.kind).toBe("inbox.open");
    const attach = matchAppIntent("mở hộp thoại chọn tệp");
    expect(attach?.kind === "intent" && attach.intent.kind).toBe("composer.attach");
  });

  it("is not fooled by a tab name inside a question", () => {
    expect(resolveAppIntent({ text: "model nào đang chạy vậy", mintConfirmationToken: mint }).kind).toBe("none");
  });
});

describe("the appearance commands", () => {
  const THEMES: readonly ThemeTarget[] = [
    { phrase: "Clark Default", themeRef: "builtin:clark", name: "Clark Default" },
    { phrase: "Dusk", themeRef: "pkg:dusk@1.0.0#dusk", name: "Dusk" },
    { phrase: "Dusk Pro", themeRef: "pkg:dusk@1.0.0#dusk-pro", name: "Dusk Pro" },
  ];
  const withThemes = { themeTargets: () => THEMES };

  it("chooses an installed theme by its name, the longest name first", () => {
    for (const [sentence, themeRef] of [
      ["đổi giao diện sang Dusk", "pkg:dusk@1.0.0#dusk"],
      ["chuyển sang chủ đề Dusk Pro nhé", "pkg:dusk@1.0.0#dusk-pro"],
      ["switch the theme to Dusk Pro", "pkg:dusk@1.0.0#dusk-pro"],
      ["doi giao dien sang clark default", "builtin:clark"],
    ] as const) {
      const match = matchAppIntent(sentence, withThemes);
      expect(match?.kind === "intent" && match.intent, sentence).toMatchObject({ kind: "appearance.set-theme", themeRef });
    }
  });

  it("reads the colour scheme with its tone marks, and refuses to guess between two", () => {
    const dark = matchAppIntent("chuyển giao diện sang tối");
    expect(dark?.kind === "intent" && dark.intent).toEqual({ kind: "appearance.set-color-scheme", colorScheme: "dark" });
    const light = matchAppIntent("chuyển giao diện sang sáng");
    expect(light?.kind === "intent" && light.intent).toEqual({ kind: "appearance.set-color-scheme", colorScheme: "light" });
    // Without any marks, as many people type, the last word still says which.
    for (const [typed, colorScheme] of [["doi sang giao dien toi", "dark"], ["chuyen giao dien sang toi", "dark"], ["doi sang giao dien sang", "light"], ["chuyen giao dien sang sang", "light"]] as const) {
      const match = matchAppIntent(typed);
      expect(match?.kind === "intent" && match.intent, typed).toEqual({ kind: "appearance.set-color-scheme", colorScheme });
    }
    expect(matchAppIntent("chuyen giao dien sang")?.kind).not.toBe("intent");
    expect(matchAppIntent("doi giao dien sang hay toi")?.kind).not.toBe("intent");
    // No scheme named: "sang" is only "to".
    expect(matchAppIntent("chuyển giao diện sang")?.kind).not.toBe("intent");
    expect(matchAppIntent("đổi giao diện sáng hay tối")?.kind).not.toBe("intent");
  });

  it("leaves work about somebody else's interface or theme to the agent", () => {
    for (const request of [
      "mở giao diện quản trị WordPress",
      "đổi giao diện trang WordPress sang tối",
      "switch my vscode theme to dark",
      "change the theme of the blog to Dusk",
      "open the themes folder",
      "chuyển sang chủ đề khác",
      "đổi chủ đề cuộc trò chuyện",
      "make a dark theme",
      "make me a light theme please",
      "create a dark theme",
      "build a dark mode theme",
    ]) {
      const resolution = resolveAppIntent({ text: request, mintConfirmationToken: mint, ...withThemes });
      expect(resolution.kind === "intent" && resolution.intent.kind.startsWith("appearance."), request).toBe(false);
    }
  });

  it("keeps the scheme phrases when an installed theme is named with their words", () => {
    const colliding: readonly ThemeTarget[] = [
      ...THEMES,
      { phrase: "Dark", themeRef: "pkg:x@1.0.0#dark", name: "Dark" },
      { phrase: "Light Mode", themeRef: "pkg:x@1.0.0#light-mode", name: "Light Mode" },
      { phrase: "Dark Forest", themeRef: "pkg:x@1.0.0#dark-forest", name: "Dark Forest" },
    ];
    const options = { themeTargets: () => colliding };
    for (const [sentence, colorScheme] of [
      ["switch to dark mode", "dark"],
      ["change the theme to dark", "dark"],
      ["đổi giao diện sang dark", "dark"],
      ["turn on light mode", "light"],
    ] as const) {
      const match = matchAppIntent(sentence, options);
      expect(match?.kind === "intent" && match.intent, sentence).toEqual({ kind: "appearance.set-color-scheme", colorScheme });
    }
    // A name with a word of its own is still found, even when it begins with a scheme word.
    const forest = matchAppIntent("switch the theme to dark forest", options);
    expect(forest?.kind === "intent" && forest.intent).toMatchObject({ kind: "appearance.set-theme", themeRef: "pkg:x@1.0.0#dark-forest" });
  });

  it("asks for the installed themes only for a sentence about the look", () => {
    let asked = 0;
    const counting = { themeTargets: () => ((asked += 1), THEMES) };
    matchAppIntent("mở cài đặt", counting);
    matchAppIntent("viết cho tôi một bài thơ", counting);
    expect(asked).toBe(0);
    matchAppIntent("đổi giao diện sang Dusk", counting);
    expect(asked).toBe(1);
  });

  it("makes every appearance intent executable without a question", () => {
    for (const intent of [
      { kind: "appearance.set-theme", themeRef: "builtin:clark", themeName: "Clark Default" },
      { kind: "appearance.set-color-scheme", colorScheme: "dark" },
      { kind: "appearance.reset" },
      { kind: "appearance.open-theme-gallery" },
    ] as const) {
      expect(resolveAppIntent({ intent, mintConfirmationToken: mint }).kind, intent.kind).toBe("intent");
    }
  });
});

describe("quitting and answering about an effect always ask first", () => {
  it("makes every intent but app.quit and the effect answers executable, and those a question", () => {
    for (const kind of APP_INTENT_KINDS) {
      const resolution = resolveAppIntent({ intent: { kind }, mintConfirmationToken: mint });
      if (kind === "app.quit" || kind === "effect.confirmed" || kind === "effect.failed") {
        expect(resolution.kind, kind).toBe("needs-confirmation");
        expect("confirmationToken" in resolution).toBe(true);
      } else {
        expect(resolution.kind, kind).toBe("intent");
      }
    }
  });

  it("carries the tab on a settings intent and nothing extra on the others", () => {
    const resolution = resolveAppIntent({
      intent: { kind: "settings.tab", tab: "extensions" },
      mintConfirmationToken: mint,
    });
    expect(resolution.kind === "intent" && resolution.intent).toEqual({ kind: "settings.tab", tab: "extensions" });
  });
});

describe("the read-back sentence", () => {
  it("exists once for every intent, in Vietnamese, and is a question only for the one that asks", () => {
    const sentences = APP_INTENT_KINDS.map((kind) => describeAppIntent({ kind }));
    for (const [index, sentence] of sentences.entries()) {
      expect(sentence.length, APP_INTENT_KINDS[index]).toBeGreaterThan(0);
      expect(sentence.trim()).toBe(sentence);
    }
    expect(new Set(sentences).size).toBe(APP_INTENT_KINDS.length);
    expect(describeAppIntent({ kind: "app.quit" })).toMatch(/\?$/);
    expect(sentences.filter((sentence) => sentence.endsWith("?"))).toHaveLength(1);
  });

  it("reads back in English when the caller asks for it, defaulting to Vietnamese otherwise", () => {
    const sentences = APP_INTENT_KINDS.map((kind) => describeAppIntent({ kind }, "en"));
    for (const kind of APP_INTENT_KINDS) {
      const english = describeAppIntent({ kind }, "en");
      expect(english.length, kind).toBeGreaterThan(0);
      // Every English sentence must differ from its Vietnamese counterpart: a kind that fell through
      // to the Vietnamese branch untranslated would otherwise pass silently.
      expect(english, kind).not.toBe(describeAppIntent({ kind }));
    }
    expect(new Set(sentences).size).toBe(APP_INTENT_KINDS.length);
    expect(describeAppIntent({ kind: "app.quit" }, "en")).toMatch(/\?$/);
    expect(describeAppIntent({ kind: "app.quit" })).toBe(describeAppIntent({ kind: "app.quit" }, "vi"));
  });
});

describe("the audit record", () => {
  let deps: { db: ReturnType<typeof openDatabase>; nodeId: string; now: () => never; newId: (prefix: string) => string };

  beforeEach(() => {
    const db = openDatabase({ path: ":memory:" });
    migrate(db);
    let counter = 0;
    deps = { db, nodeId: "node_test", now: () => AT, newId: (prefix: string) => `${prefix}_${counter++}` };
  });

  it("records what was done, from where, and never the words that were said", () => {
    recordAppIntentEvent(deps, { intent: { kind: "settings.tab", tab: "extensions" }, source: "voice", confirmed: false });

    const row = deps.db
      .prepare("SELECT kind, document, conversation_id FROM events WHERE kind = ?")
      .get("app.intent") as { kind: string; document: string; conversation_id: string | null };

    expect(JSON.parse(row.document)).toEqual({
      kind: "settings.tab",
      tab: "extensions",
      source: "voice",
      confirmed: false,
    });
    // Closed shape: the record answers "what was done", so there is no field a spoken sentence could
    // have been parked in.
    expect(Object.keys(JSON.parse(row.document)).sort()).toEqual(["confirmed", "kind", "source", "tab"]);
    expect(row.conversation_id).toBeNull();
  });
});

describe("the window, widget and stop sentences", () => {
  it.each([
    ["just show the icon", "window.orb"],
    ["chỉ hiện biểu tượng", "window.orb"],
    ["shrink the window", "window.minimal"],
    ["pop the chart out into its own window", "widget.detach"],
    ["tách widget ra cửa sổ riêng", "widget.detach"],
    ["stop everything", "work.stop-all"],
    ["dừng khẩn cấp", "work.stop-all"],
    ["stop", "turn.stop"],
  ])("reads %s as %s", (sentence, kind) => {
    expect(resolveAppIntent({ text: sentence, mintConfirmationToken: mint as never })).toMatchObject({ kind: "intent", intent: { kind } });
  });
});

it("does not set off the emergency stop for a sentence that writes \"đúng\"", () => {
  expect(matchAppIntent("đúng tất cả việc đang chạy")).toBeUndefined();
  expect(matchAppIntent("dừng tất cả việc đang chạy")).toMatchObject({ intent: { kind: "work.stop-all" } });
});
