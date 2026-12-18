import { describe, expect, it } from "vitest";

import { type SemanticView } from "@clarkcant/contracts";

import {
  describeVoiceWidgetAction,
  NO_FOCUSED_SURFACE_SAY,
  resolveVoiceWidgetAction,
} from "../src/widget-voice-action.ts";

/**
 * Matching a spoken sentence to a widget action.
 *
 * The property that matters is negative: a sentence can only ever select an action the focused instance already
 * offers, and the binding id that gets invoked is the one the view published. If that ever stops being true, voice
 * becomes a way to invoke an action a widget never announced, which is a class of bug no amount of permission
 * checking downstream would catch.
 */

function view(actions: { actionBindingId: string; label: string; requiresApproval?: boolean }[]): SemanticView {
  return {
    instanceId: "winst_calendar",
    summary: "Lịch tháng 9",
    selectedIds: [],
    availableActions: actions.map((action) => ({
      actionBindingId: action.actionBindingId,
      label: action.label,
      requiresApproval: action.requiresApproval ?? false,
    })),
    textRepresentation: "Lịch tháng 9, có 3 sự kiện.",
    dataFreshness: { source: "live" },
  };
}

const CALENDAR = view([
  { actionBindingId: "act_prev", label: "Kỳ trước" },
  { actionBindingId: "act_next", label: "Kỳ sau" },
  { actionBindingId: "act_this", label: "Tháng này" },
]);

const OVERVIEW = view([{ actionBindingId: "act_period", label: "Đổi khoảng thời gian" }]);

describe("the final choice in one spoken request", () => {
  it.each([
    "Đừng tạo ảnh", "Không tạo ảnh", "dung tao anh", "Tạo ảnh, à không, thôi",
    "Tạo ảnh... hủy đi!", "Tạo ảnh, à không, ý mình là cái khác", "Tạo ảnh, à không, đừng tạo ảnh",
    "Don't generate image", "Please don’t generate image", "Do not generate image", "Generate image, never mind",
    "Generate image — actually, don't", "Generate image, scratch that", "Generate image, no, cancel that",
    "Generate image, don't actually generate image", "Generate image, no, no, generate image",
    "Tạo ảnh, à không, Tạo ảnh là gì?", "Tạo ảnh, à không, bỏ lệnh Tạo ảnh",
    "Generate image, no, what does Generate image do?", "Đừng dùng nút Tạo ảnh",
  ])("withholds even an approval request for %s", (utterance) => {
    const focused = view([
      { actionBindingId: "act_image", label: "Tạo ảnh", requiresApproval: true },
      { actionBindingId: "act_generate", label: "Generate image", requiresApproval: true },
    ]);
    expect(resolveVoiceWidgetAction({ utterance, focused })).toMatchObject({
      ok: false, reason: "withdrawn", focused: true, say: expect.stringContaining("chưa làm gì"),
    });
  });

  it.each(["Đừng tạo ảnh", "Don't generate image", "Stop timer, never mind", "Tạo ảnh, thôi"])(
    "does not let an offered label hide the speaker's withdrawal in %s", (label) => {
      const focused = view([{ actionBindingId: "press", label }]);
      expect(resolveVoiceWidgetAction({ utterance: label, focused })).toMatchObject({ ok: false, reason: "withdrawn" });
    },
  );

  it.each(["Stop timer", "Cancel order", "Dừng đồng hồ", "Hủy đơn"])("still accepts the control label %s", (label) => {
    const focused = view([{ actionBindingId: "press", label }]);
    expect(resolveVoiceWidgetAction({ utterance: label, focused }).ok).toBe(true);
    expect(resolveVoiceWidgetAction({ utterance: "Don't " + label, focused }).ok).toBe(false);
    expect(resolveVoiceWidgetAction({ utterance: label + ", actually, something else", focused })).toMatchObject({
      ok: false, reason: "withdrawn",
    });
  });

  it.each(["show the month, no thanks", "Xem theo tuần, à không, tháng mười hai",
    "Show the week, no. What’s on my calendar this month?", "Đừng xem theo tháng", "Do not switch to week",
    "Please don’t show the month", "This week, never mind", "Show the month, no",
    "Xem theo tháng, không", "Show the month, cancel", "Do not actually show the month",
    "Do not show the month, no", "Đừng xem theo tháng, thôi", "Show the month, never mind, cancel that"])(
    "does not revive a choice or guess an unsupported correction in %s", (utterance) => {
      expect(resolveVoiceWidgetAction({ utterance, focused: OVERVIEW })).toMatchObject({ ok: false, reason: "withdrawn" });
    },
  );

  it.each([
    ["Xem theo tuần, à không, xem theo tháng", "month"],
    ["xem theo thang a khong theo tuan", "week"],
    ["xem theo tuần, ý tôi là tháng", "month"],
    ["show the week, no, show the month", "month"],
    ["week, no, I mean month.", "month"],
    ["show the week, no, actually show the month", "month"],
    ["Xem theo tuần, à không, ý mình là xem theo tháng.", "month"],
    ["Show the month — actually, this week", "week"],
    ["Show the week. I mean the month.", "month"],
    ["Đổi khoảng thời gian theo tuần", "week"],
    ["Cho tôi xem tổng quan theo tháng", "month"],
    ["this week, this week", "week"],
  ])("takes only the unambiguous period in %s", (utterance, period) => {
    for (const label of ["Đổi khoảng thời gian", "Change the period"]) {
      const focused = view([{ actionBindingId: "act_period", label }]);
      expect(resolveVoiceWidgetAction({ utterance, focused })).toMatchObject({
        ok: true, action: { actionBindingId: "act_period", args: { period } },
      });
    }
  });

  it("takes the corrected label with its own approval requirement", () => {
    const focused = view([
      { actionBindingId: "first", label: "Kỳ trước" },
      { actionBindingId: "last", label: "Kỳ sau", requiresApproval: true },
    ]);
    expect(resolveVoiceWidgetAction({ utterance: "Kỳ trước, à không, kỳ sau", focused })).toMatchObject({
      ok: true, action: { actionBindingId: "last", requiresApproval: true },
    });
  });

  it.each(["week or month", "xem theo tuần hay tháng", "xem theo tháng và theo tuần",
    "Đổi khoảng thời gian theo tuần hoặc theo tháng", "week, actually week or month"])(
    "asks for one period when given %s", (utterance) => {
      expect(resolveVoiceWidgetAction({ utterance, focused: OVERVIEW, locale: "en" })).toMatchObject({
        ok: false, reason: "ambiguous", say: expect.stringContaining("Which one"),
      });
    },
  );

  it.each([
    ["Kỳ trước", "Kỳ sau", "Kỳ trước hoặc kỳ sau"],
    ["Kỳ trước", "Ky truoc", "Xem kỳ trước"],
    ["Đổi khoảng thời gian", "This week", "This week"],
    ["Save", "Save draft", "Save draft"],
  ])("never breaks ties between %s and %s by length or view order", (one, two, utterance) => {
    const actions = [{ actionBindingId: "first", label: one }, { actionBindingId: "second", label: two }];
    for (const offered of [actions, actions.toReversed()]) {
      expect(resolveVoiceWidgetAction({ utterance, focused: view(offered) })).toMatchObject({ ok: false, reason: "ambiguous" });
    }
  });

  it.each(["What's happening this weekend?", "monthly report", "xem theo tuầntrước", "a weeké", "đừng quên buổi họp"])(
    "leaves unrelated words in %s to the ordinary turn", (utterance) => {
      expect(resolveVoiceWidgetAction({ utterance, focused: OVERVIEW })).toEqual({
        ok: false, focused: true, say: expect.any(String),
      });
    },
  );

  it.each(["How many days are in a week?", "What’s on my calendar this month?", "How long is a month?",
    "Is a week or a month longer?", "Why is this week not a holiday?", "How many days are in a week? Actually, month.",
    "Có bao nhiêu cuộc họp trong tuần này?", "Tuần này hay tháng này có nhiều việc hơn?"])(
    "leaves an English question about a period to the agent in %s", (utterance) => {
      const focused = view([{ actionBindingId: "period", label: "Change the period" }]);
      expect(resolveVoiceWidgetAction({ utterance, focused })).toEqual({ ok: false, focused: true, say: expect.any(String) });
    },
  );

  it.each([["Dùng nút Tạo ảnh", "Tạo ảnh"], ["Dùng mẫu này", "Dùng mẫu này"]])(
    "keeps the accented affirmative verb in %s", (utterance, label) => {
      const focused = view([{ actionBindingId: "press", label }]);
      expect(resolveVoiceWidgetAction({ utterance, focused })).toMatchObject({ ok: true, action: { actionBindingId: "press" } });
    },
  );

  it("matches punctuation around a label but never part of a longer word", () => {
    const focused = view([{ actionBindingId: "pin", label: "Pin" }]);
    expect(resolveVoiceWidgetAction({ utterance: "Please, pin!", focused }).ok).toBe(true);
    expect(resolveVoiceWidgetAction({ utterance: "unpin this", focused }).ok).toBe(false);
  });
});

describe("a spoken action", () => {
  it("names an action the focused instance actually offers", () => {
    const resolved = resolveVoiceWidgetAction({ utterance: "cho tôi xem kỳ trước", focused: CALENDAR });

    expect(resolved.ok).toBe(true);
    if (!resolved.ok) throw new Error("unreachable");
    expect(resolved.action.actionBindingId).toBe("act_prev");
    // The label travels with it, because the read-back has to name what is about to happen rather than the id.
    expect(resolved.action.label).toBe("Kỳ trước");
    expect(resolved.action.requiresApproval).toBe(false);
  });

  it("reads the same words whether the tone marks arrived or not", () => {
    const accented = resolveVoiceWidgetAction({ utterance: "xem kỳ sau đi", focused: CALENDAR });
    const bare = resolveVoiceWidgetAction({ utterance: "xem ky sau di", focused: CALENDAR });
    expect(accented).toEqual(bare);
  });

  it("matches the label the widget offers rather than a phrase this file happens to know", () => {
    // A widget nobody has written a phrasing table for still works: the label is the contract.
    const other = view([{ actionBindingId: "act_sync", label: "Đồng bộ dữ liệu" }]);
    const resolved = resolveVoiceWidgetAction({ utterance: "đồng bộ dữ liệu giúp tôi", focused: other });
    expect(resolved.ok && resolved.action.actionBindingId).toBe("act_sync");
  });

  it("carries the argument the words implied, so the widget's own contract is what validates it", () => {
    // The label this application actually publishes, and the operation behind it needs period: "week" | "month".
    const overview = view([{ actionBindingId: "act_period", label: "Đổi khoảng thời gian" }]);

    const byMonth = resolveVoiceWidgetAction({ utterance: "xem theo tháng", focused: overview });
    expect(byMonth.ok && byMonth.action.actionBindingId).toBe("act_period");
    expect(byMonth.ok && byMonth.action.args).toEqual({ period: "month" });

    const byWeek = resolveVoiceWidgetAction({ utterance: "xem theo tuần", focused: overview });
    expect(byWeek.ok && byWeek.action.args).toEqual({ period: "week" });

    // Naming the action without saying what it should do carries no argument. Whether that is an error is the
    // widget's business, and its refusal names what it wanted - which this file cannot know and must not guess.
    const bare = resolveVoiceWidgetAction({ utterance: "đổi khoảng thời gian", focused: overview });
    expect(bare.ok && bare.action.args).toEqual({});
  });

  it("keeps the approval flag the widget sets, so a spoken sentence alone cannot run it", () => {
    const guarded = view([{ actionBindingId: "act_delete", label: "Xoá sự kiện", requiresApproval: true }]);
    const resolved = resolveVoiceWidgetAction({ utterance: "xoá sự kiện", focused: guarded });

    expect(resolved.ok && resolved.action.requiresApproval).toBe(true);
    if (!resolved.ok) throw new Error("unreachable");
    // And the read-back asks rather than announcing, for the same reason a spoken quit asks: a question at the end is
    // what tells the person they are expected to answer before anything happens.
    const said = describeVoiceWidgetAction(resolved.action);
    expect(said).toContain("xác nhận");
    expect(said.trim().endsWith("?")).toBe(true);
    // The one that needs no approval announces instead, so the two are not the same sentence.
    expect(
      describeVoiceWidgetAction({ actionBindingId: "act_next", label: "Kỳ sau", requiresApproval: false, args: {} }),
    ).not.toContain("xác nhận");
  });
});

describe("what the resolver declines to do", () => {
  it("refuses an utterance naming no offered action rather than guessing one", () => {
    const resolved = resolveVoiceWidgetAction({ utterance: "cho tôi xem tháng mười hai", focused: CALENDAR });

    expect(resolved.ok).toBe(false);
    if (resolved.ok) throw new Error("unreachable");
    // A sentence, not an empty result: being refused is a complete answer and has to sound like one.
    expect(resolved.say.length).toBeGreaterThan(0);
    expect(resolved.say).not.toContain("act_");
  });

  it("takes the binding id from the view and never from the words", () => {
    // The sentence names a binding that the instance does not offer, and one that exists nowhere. Neither may be
    // invoked: the id that comes back is always one the view published.
    const resolved = resolveVoiceWidgetAction({
      utterance: "chạy act_delete ngay đi",
      focused: CALENDAR,
    });

    expect(resolved.ok).toBe(false);
    // And if something does match, it is still an offered id.
    const real = resolveVoiceWidgetAction({ utterance: "act_next kỳ sau", focused: CALENDAR });
    expect(real.ok && real.action.actionBindingId).toBe("act_next");
  });

  it("answers that nothing is focused instead of blaming the words", () => {
    const resolved = resolveVoiceWidgetAction({ utterance: "kỳ sau", focused: undefined });
    expect(resolved.ok).toBe(false);
    if (resolved.ok) throw new Error("unreachable");
    // Different answer from "I did not understand you", because the two need different things from the person.
    expect(resolved.say).toBe(NO_FOCUSED_SURFACE_SAY);
  });

  it("refuses when the focused widget offers no actions at all", () => {
    const resolved = resolveVoiceWidgetAction({ utterance: "kỳ sau", focused: view([]) });
    expect(resolved.ok).toBe(false);
  });

  it("refuses an empty utterance rather than matching the first action", () => {
    expect(resolveVoiceWidgetAction({ utterance: "   ", focused: CALENDAR }).ok).toBe(false);
  });

  it("says each refusal in the person's language, and says whether a widget was focused at all", () => {
    expect(resolveVoiceWidgetAction({ utterance: "next", focused: undefined, locale: "en" })).toEqual({
      ok: false,
      say: "No widget is open right now, so I have no action to do.",
      focused: false,
    });
    expect(resolveVoiceWidgetAction({ utterance: "next", focused: view([]), locale: "en" })).toEqual({
      ok: false,
      say: "The open widget has no action for me to do.",
      focused: true,
    });
    const unmatched = resolveVoiceWidgetAction({ utterance: "show me december", focused: CALENDAR, locale: "en" });
    if (unmatched.ok) throw new Error("unreachable");
    expect(unmatched.say.startsWith("I'm not sure what you want to do with the open widget. It offers: ")).toBe(true);
    expect(unmatched.focused).toBe(true);
    // Vietnamese when no language is given, as before.
    expect(resolveVoiceWidgetAction({ utterance: "kỳ sau", focused: undefined })).toMatchObject({ say: NO_FOCUSED_SURFACE_SAY, focused: false });
  });
});
