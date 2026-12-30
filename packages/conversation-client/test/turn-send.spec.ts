import { describe, expect, it, vi } from "vitest";
import { type WebsiteEditOutcome, type WebsiteShotEdit, websiteReviewSchema } from "@clarkcant/contracts";
import { GatewayClient, GatewayError, type MessageOptions, type ReplyStreamEvent, type Timeline } from "../src/api.ts";

/**
 * The send lifecycle, without a browser.
 *
 * The hook runs against a small stand-in for React's hooks that keeps state and refs between renders, so a test can
 * render again and read `busy` from what the hook returns, the way a component would. What matters here is what a send
 * does when it ends: which chips it hands back and whether it touches the busy flag. The browser journeys cover the
 * screen.
 */

/**
 * Effects run only for a harness that asks for them (`runEffects`), after each render whose dependencies changed, the
 * way React runs them: enough to move the page's own marks when the conversation on screen changes.
 */
const hooks = {
  states: [] as { value: unknown }[],
  refs: [] as { current: unknown }[],
  effects: [] as { deps: readonly unknown[] | undefined }[],
  state: 0,
  ref: 0,
  effect: 0,
  runEffects: false,
  unmount: () => {},
};

vi.mock("react", () => ({
  useState: (initial: unknown) => {
    const slot = (hooks.states[hooks.state] ??= { value: initial });
    hooks.state += 1;
    return [slot.value, (value: unknown) => (slot.value = value)];
  },
  useRef: (initial: unknown) => {
    const ref = (hooks.refs[hooks.ref] ??= { current: initial });
    hooks.ref += 1;
    return ref;
  },
  useCallback: (fn: unknown) => fn,
  useLayoutEffect: (effect: () => () => void) => { hooks.unmount = effect(); },
  useEffect: (effect: () => unknown, deps?: readonly unknown[]) => {
    const slot = hooks.effects[hooks.effect];
    hooks.effect += 1;
    if (!hooks.runEffects) return;
    const changed = slot === undefined || deps === undefined || slot.deps === undefined || deps.some((value, index) => !Object.is(value, slot.deps?.[index]));
    hooks.effects[hooks.effect - 1] = { deps };
    if (changed) effect();
  },
}));

const { restoredDraft, useTurnSend } = await import("../src/use-turn-send.ts");
const { useInboxNoticeActions } = await import("../src/inbox/use-inbox-notice-actions.ts");
type Deps = Parameters<typeof useTurnSend>[0];
type Chip = Deps["chips"][number];
type StreamHandlers = { signal?: AbortSignal; onEvent: (event: ReplyStreamEvent) => void; onDone: (result: unknown) => void };

/** Each stream waits until the test ends it, so a send can be held in flight across a restart. */
function harness(
  chips: readonly Chip[],
  appIntent: (request: { text: string }) => Promise<unknown> = async () => ({ kind: "none" }),
  options: { firstMessage?: boolean; goHome?: boolean; live?: boolean; stream?: (handlers: StreamHandlers) => Promise<void>; turnScreen?: Deps["turnScreen"] } = {},
) {
  /**
   * What the page shows. A first message has no conversation yet: the page learns its id only once the node made it.
   * A `live` harness follows the conversation the hook sets and runs effects, as the page does; the others keep the
   * conversation fixed, so a test reads exactly one send at a time.
   */
  const screen = {
    conversationId: options.firstMessage === true ? undefined : ("conv_1" as string | undefined),
    chips,
    timeline: undefined as Timeline | undefined,
  };
  hooks.states = [];
  hooks.refs = [];
  hooks.effects = [];
  hooks.runEffects = options.live === true;
  /** Files stored again in a new conversation after a restart left theirs. */
  const carried: (readonly Chip[])[] = [];
  const dispatched: unknown[] = [];
  const streams: (() => void)[] = [];
  const messages: MessageOptions[] = [];
  const asked: unknown[] = [];
  const pending: unknown[] = [];
  const ran: unknown[] = [];
  const notices: string[] = [];
  const cleared: number[] = [];
  const cutOff: number[] = [];
  /** The composer, as the page holds it: a command typed during a reply stays in it while the node reads it. */
  const draft = { value: "" };
  const client = {
    sendAppIntent: (request: { text: string }) => {
      asked.push(request);
      return appIntent(request);
    },
    // A live page's next conversation is a new one; the fixed harness only ever shows one.
    createConversation: async () => ({ conversationId: options.live === true ? "conv_2" : "conv_1" }),
    streamMessage: async (_target: string, _text: string, handlers: StreamHandlers, message: MessageOptions) => {
      messages.push(message);
      if (options.stream !== undefined) return options.stream(handlers);
      await new Promise<void>((done) => streams.push(done));
      handlers.onDone({ resolution: "model", timeline: { messages: [] } });
    },
  };
  const noop = (): void => undefined;
  const render = (): ReturnType<typeof useTurnSend> => {
    hooks.state = 0;
    hooks.ref = 0;
    hooks.effect = 0;
    return useTurnSend({
      client: client as never,
      ...(options.turnScreen && { turnScreen: options.turnScreen }),
      conversationId: screen.conversationId,
      setConversationId: (id) => {
        if (options.live === true) screen.conversationId = id;
      },
      onConversationReady: undefined,
      onSessionReset: undefined,
      applyTimeline: noop,
      timeline: screen.timeline,
      setTimeline: noop,
      chips: screen.chips,
      dispatchChips: (action) => dispatched.push(action),
      readChips: () => screen.chips,
      carryChips: (moving) => carried.push(moving),
      chosenReferences: [],
      onReferencesSent: noop,
      beginHeroExit: noop,
      resetHero: noop,
      setDatasets: noop,
      setSnapshots: noop,
      setPendingIntent: (decision) => pending.push(decision),
      runIntent: (decision) => {
        ran.push(decision);
        // Going home is the restart, as the page's own executor does it.
        if (options.goHome === true && decision.kind === "intent" && decision.intent.kind === "nav.home") render().restartSession();
      },
      onNotice: (text) => notices.push(text),
      clearDraft: () => {
        cleared.push(1);
        draft.value = "";
      },
      readDraft: () => draft.value,
      onSendFailed: (text) => (draft.value = restoredDraft(draft.value, text)),
      onCutOff: () => cutOff.push(1),
      t: (key) => key,
    });
  };
  /** Another conversation on screen, the way voice, a file on the start screen or `/sessions` puts one there. */
  const open = (id: string): void => {
    screen.conversationId = id;
    render();
  };
  return { render, dispatched, streams, messages, asked, pending, ran, notices, cleared, cutOff, draft, screen, carried, open };
}

const READY: Chip = { id: "chip_1", filename: "a.png", mime: "image/png", sizeBytes: 10, state: "ready", attachmentId: "att_1" };
/** A file attached for the next message while a command was being read. */
const FILE: Chip = { id: "chip_2", filename: "bao-cao.pdf", mime: "application/pdf", sizeBytes: 20, state: "ready", attachmentId: "att_2" };

describe("a message about pictures that were just taken", () => {
  const screenAsked = (): { counts: (number | null)[]; turnScreen: NonNullable<Deps["turnScreen"]> } => {
    const counts: (number | null)[] = [];
    const captures = async (_id: string, count: number | null) => (counts.push(count), { attachmentIds: [], refused: "unsupported" as const });
    return { counts, turnScreen: { clientId: "page_1", remember: () => () => undefined, at: () => null, forMessage: () => ({ snapshot: { v: 1 } as never, captures: 1 }), captures, show: () => undefined } };
  };

  it("looks for them when it brings none, and says why there are none", async () => {
    const { counts, turnScreen } = screenAsked();
    const { render, streams, messages } = harness([], undefined, { turnScreen });
    const sending = render().send("mô tả ảnh vừa chụp");
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    streams[0]?.();
    await sending;
    expect(counts).toEqual([1]);
    expect(messages[0]).toMatchObject({ attachmentIds: [], turnScene: { captures: "unsupported" } });
  });

  it("carries none of the pictures that are only to be asked about, and names them beside the screen", async () => {
    const { turnScreen } = screenAsked();
    const captures = vi.fn(async () => ({ attachmentIds: ["att_a", "att_b"], refused: "unsure" as const }));
    const forMessage = () => ({ snapshot: { v: 1 } as never, captures: null, about: "trang giá" });
    const { render, streams, messages } = harness([], undefined, { turnScreen: { ...turnScreen, captures, forMessage } });
    const sending = render().send("so sánh mấy ảnh trang giá vừa chụp");
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    streams[0]?.();
    await sending;
    expect(captures).toHaveBeenCalledWith(expect.any(String), null, "trang giá");
    expect(messages[0]).toMatchObject({ attachmentIds: [], turnScene: { captures: "unsure", candidates: ["att_a", "att_b"] } });
  });

  it("is about the picture on it when there is one, so the folder is not looked in and nothing refuses it", async () => {
    const { counts, turnScreen } = screenAsked();
    const { render, streams, messages } = harness([READY], undefined, { turnScreen });
    const sending = render().send("đây là ảnh vừa chụp, mô tả giúp tôi");
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    streams[0]?.();
    await sending;
    expect(counts).toEqual([]);
    expect(messages[0]).toMatchObject({ attachmentIds: ["att_1"], turnScene: { captures: null } });
  });
});

describe("sending a website review request", () => {
  /** The open preview of three pictures. */
  const shown = (apply: (edit: WebsiteShotEdit) => WebsiteEditOutcome) => ({ revision: "rev_1", count: 3, current: () => true, apply });
  const review = websiteReviewSchema.parse({
    version: 1, taskId: "task_site", cardId: "run_site", conversationId: "conv_1", revision: "rev_1",
    shots: [{ slot: "section", digest: `sha256:${"1".repeat(64)}` }, { slot: "overview", digest: `sha256:${"2".repeat(64)}` }],
  });

  it.each(["Chụp lại ảnh số 2.", "Retake picture 9.", "Thử lại ảnh dashboard."])("reads the visible review before clearing the draft for %s", async (text) => {
    const { render, streams, messages, draft } = harness([]);
    draft.value = text;
    const sending = render().send(draft.value, { readWebsiteReview: () => draft.value ? review : undefined });
    expect(messages[0]?.websiteReview).toEqual(review);
    expect(draft.value).toBe("");
    streams[0]?.();
    await sending;
  });

  it("edits only the open review, preserving the draft's files and leaving the message stream alone", async () => {
    const { render, draft, dispatched, notices, messages, streams } = harness([READY]);
    const edits: WebsiteShotEdit[] = [];
    draft.value = "Bỏ ảnh chụp màn hình thứ hai.";
    const sent = render().send(draft.value, { editWebsiteReview: () => shown((edit) => { edits.push(edit); return "applied"; }) });
    streams[0]?.();
    await sent;
    expect(edits).toEqual([{ omit: 2 }]);
    expect(messages).toEqual([]);
    expect(dispatched).toEqual([]);
    expect(notices).toEqual(["blocks.website.omitted"]);
    expect(draft.value).toBe("");
  });

  it.each<[string, WebsiteShotEdit, string]>([
    ["đổi chỗ ảnh 1 và ảnh 3", { swap: [1, 3] }, "blocks.website.swapped"],
    ["swap the first two", { swap: [1, 2] }, "blocks.website.swapped"],
    ["bỏ ảnh số hai", { omit: 2 }, "blocks.website.omitted"],
  ])("does what “%s” says to the open preview", async (text, edit, said) => {
    const { render, draft, messages, streams, notices } = harness([]);
    draft.value = text;
    const edits: WebsiteShotEdit[] = [];
    const sent = render().send(text, { editWebsiteReview: () => shown((one) => { edits.push(one); return "applied"; }) });
    streams[0]?.();
    await sent;
    expect(edits).toEqual([edit]);
    expect(messages).toEqual([]);
    expect(notices).toEqual([said]);
    expect(draft.value).toBe("");
  });

  it("leaves “bỏ ảnh số hai” to the message when the message has pictures of its own", async () => {
    const { render, draft, messages, streams } = harness([READY]);
    draft.value = "bỏ ảnh số hai";
    const edits: WebsiteShotEdit[] = [];
    const sent = render().send(draft.value, { editWebsiteReview: () => shown((one) => { edits.push(one); return "applied"; }) });
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    streams[0]?.();
    await sent;
    expect(edits).toEqual([]);
    expect(messages).toHaveLength(1);
  });

  it.each<[string, WebsiteEditOutcome, string, number]>([
    ["Swap the first two.", "unavailable", "blocks.website.editUnavailable", 1],
    ["Bỏ ảnh số 5.", "missing", "blocks.website.editMissing", 1],
    ["Bỏ ảnh 1.", "last", "blocks.website.editLast", 1],
    ["Undo screenshot edit.", "nothing", "blocks.website.editNothing", 1],
    ["Đổi chỗ hai ảnh.", "applied", "blocks.website.editUnclear", 0],
  ])("keeps %s in the draft and says why nothing changed (%s)", async (text, outcome, said, tries) => {
    const { render, draft, messages, streams, notices } = harness([]);
    draft.value = text;
    const edits: WebsiteShotEdit[] = [];
    const sent = render().send(text, { editWebsiteReview: () => shown((edit) => { edits.push(edit); return outcome; }) });
    streams[0]?.();
    await sent;
    expect(edits).toHaveLength(tries);
    expect(messages).toEqual([]);
    expect(draft.value).toBe(text);
    expect(notices).toEqual([said]);
  });

  it.each(["Remove screenshots from the README.", "Remove screenshot.png from the README."])(
    "sends %s normally even with a screenshot preview", async (text) => {
    const { render, streams, messages } = harness([]);
    const edits: WebsiteShotEdit[] = [];
    const sending = render().send(text, {
      editWebsiteReview: () => shown((edit) => { edits.push(edit); return "applied"; }),
    });
    streams[0]?.();
    await sending;
    expect(edits).toEqual([]);
    expect(messages).toHaveLength(1);
  });

  it("does not let a surface edit a screenshot selection", async () => {
    const { render, streams, messages } = harness([]);
    const edits: WebsiteShotEdit[] = [];
    const sending = render().send("Swap the first two.", {
      references: [], editWebsiteReview: () => shown((edit) => { edits.push(edit); return "applied"; }),
    });
    streams[0]?.();
    await sending;
    expect(edits).toEqual([]);
    expect(messages).toHaveLength(1);
  });

  it("keeps the draft and its attachments when the review button sends its own request", async () => {
    const { render, streams, messages, dispatched, draft } = harness([READY]);
    draft.value = "keep writing";
    const sending = render().send("Retake screenshot 1.", { references: [], readWebsiteReview: () => review });
    expect(messages[0]).toEqual({ websiteReview: review, attachmentIds: [], references: [] });
    streams[0]?.();
    await sending;
    expect(draft.value).toBe("keep writing");
    expect(dispatched).toEqual([]);
  });

  it.each([
    { text: "What time is it?", chips: [] },
    { text: "Retake screenshot 1.", chips: [READY] },
    { text: "Retry the dashboard screenshot and send it.", chips: [] },
    { text: "Retry the dashboard screenshot.", chips: [READY] },
  ])("does not select the preview for $text with $chips", async ({ text, chips }) => {
    const { render, streams, messages } = harness(chips);
    const readWebsiteReview = vi.fn(() => review);
    const sending = render().send(text, { readWebsiteReview });
    expect(readWebsiteReview).not.toHaveBeenCalled();
    expect(messages[0]).not.toHaveProperty("websiteReview");
    streams[0]?.();
    await sending;
  });
});

describe("when a send ends", () => {
  /** The node's done frame can arrive a render before the response body closes. */
  function noticeCommand() {
    const decision = { kind: "intent", intent: { kind: "inbox.ask" }, requiresConfirmation: false, readBack: "hỏi" };
    let close!: () => void;
    let fail!: (error: Error) => void;
    const body = new Promise<void>((resolve, reject) => {
      close = resolve;
      fail = reject;
    });
    const page = harness([], undefined, {
      stream: ({ onDone }) => {
        onDone({ resolution: "command", appIntent: decision, timeline: { messages: [] } });
        return body;
      },
    });
    const sending = page.render().send("hỏi Clark về thông báo mới nhất");
    return { ...page, sending, decision, close, fail };
  }

  it("hands the notice command to the host once, when the turn can send its reference", async () => {
    const { render, pending, sending, decision, close } = noticeCommand();
    expect(render().busy).toBe(true);
    expect(render().pendingUser).toBeUndefined();
    expect(pending).toEqual([]);

    close();
    await sending;
    expect(render().busy).toBe(false);
    expect(pending).toEqual([decision]);
  });

  it("discards the finished command if the person restarts before the body closes", async () => {
    const { render, pending, sending, close } = noticeCommand();
    render().restartSession();
    close();
    await sending;
    expect(pending).toEqual([]);
  });

  it("does not run the command when reading the rest of the body fails", async () => {
    const { render, pending, sending, fail } = noticeCommand();
    fail(new Error("stream interrupted"));
    await sending;
    expect(render().error).toBe("stream interrupted");
    expect(pending).toEqual([]);
  });

  it("hands live host controls to the executor immediately without repeating them at the end", async () => {
    const decision = { kind: "intent", intent: { kind: "inbox.open" }, requiresConfirmation: false, readBack: "mở", controlId: "ctrl_1" } as const;
    let finish!: () => void;
    const { render, pending } = harness([], undefined, {
      stream: async ({ onEvent, onDone }) => {
        onEvent({ type: "host-control", decision });
        await new Promise<void>((resolve) => (finish = resolve));
        onDone({ resolution: "model", appIntent: { kind: "none" }, timeline: { messages: [] } });
      },
    });
    const sending = render().send("mở hộp thư cho tôi");
    expect(render().busy).toBe(true);
    expect(pending).toEqual([decision]);
    finish();
    await sending;
    expect(pending).toEqual([decision]);
  });

  it("hands back exactly the chips it carried, so chips added meanwhile stay", async () => {
    const { render, dispatched, streams } = harness([READY]);
    const sending = render().send("xem ảnh này");
    expect(render().busy).toBe(true);
    streams[0]?.();
    await sending;
    expect(dispatched).toEqual([{ type: "sent", chipIds: ["chip_1"] }]);
    expect(render().busy).toBe(false);
  });

  it("a send from a session the person already left never changes busy for the current one", async () => {
    const { render, dispatched, streams } = harness([READY]);
    const old = render().send("xem ảnh này");
    render().restartSession();
    expect(render().busy).toBe(false);

    // A newer send in the new conversation, still running when the old one ends.
    const newer = render().send("viết một câu trả lời thật dài");
    expect(render().busy).toBe(true);
    streams[0]?.();
    await old;
    expect(render().busy).toBe(true);
    // Nor does the old send hand back chips: the restart already cleared that session's.
    expect(dispatched).toEqual([{ type: "cleared" }]);

    streams[1]?.();
    await newer;
    expect(render().busy).toBe(false);
  });
});

describe("while Ask Clark is reading the inbox", () => {
  function heldInbox() {
    const page = harness([], undefined, { live: true });
    const reads: ((id: string) => void)[] = [];
    const client = new GatewayClient({
      baseUrl: "http://127.0.0.1:8765",
      token: "tok",
      fetchImpl: () => new Promise<Response>((resolve) => {
        reads.push((noticeId) => {
          const readAt = "2026-09-24T07:00:00.000Z";
          const notice = { noticeId, title: noticeId, createdAt: readAt, sourceKind: "background", category: "result", severity: "success" };
          resolve(Response.json({ waiting: [], notices: [notice], unread: 1, readAt }));
        });
      }),
    });
    const closeInbox = vi.fn();
    const noop = () => undefined;
    function render() {
      const turn = page.render();
      const { askAboutLatestNotice } = useInboxNoticeActions({
        client, busy: turn.busy, send: turn.send, watchTurn: turn.watchNewStart,
        inboxOpen: false, closeInbox, insertReference: () => "added", composerInput: { current: null },
        t: (key) => key, refreshTimeline: noop, onInboxChanged: noop, refreshInboxPanel: noop, locale: "en",
      });
      return { ...turn, askAboutLatestNotice };
    }
    return { ...page, render, reads, closeInbox };
  }

  it("does not send into the conversation left by a restart", async () => {
    const { render, reads, messages, closeInbox } = heldInbox();
    const question = render().askAboutLatestNotice();
    render().restartSession();
    reads[0]?.("ntc_1");
    const result = await question.catch((cause: unknown) => cause);
    expect(messages).toEqual([]);
    expect(closeInbox).not.toHaveBeenCalled();
    expect(result).toEqual(new Error("inbox.ask.changed"));
  });

  it("drops the lookup when switching hosts unmounts the conversation", async () => {
    const { render, reads, messages } = heldInbox();
    const question = render().askAboutLatestNotice();
    hooks.unmount();
    reads[0]?.("ntc_1");
    await expect(question).rejects.toThrow("inbox.ask.changed");
    expect(messages).toEqual([]);
  });

  it.each([true, false])("never overlaps or follows a newer send (still replying: %s)", async (replying) => {
    const { render, reads, messages, streams } = heldInbox();
    const question = render().askAboutLatestNotice();
    const sending = render().send("Tin nhắn mới");
    if (!replying) {
      streams[0]?.();
      await sending;
    }
    expect(render().busy).toBe(replying);
    reads[0]?.("ntc_1");
    const result = await question.catch((cause: unknown) => cause);
    expect(messages).toHaveLength(1);
    expect(result).toEqual(new Error(replying ? "inbox.ask.busy" : "inbox.ask.changed"));
    if (replying) {
      streams[0]?.();
      await sending;
    }
  });

  it("sends only the most recent request's notice even when the earlier read answers first", async () => {
    const { render, reads, messages, streams } = heldInbox();
    const first = render().askAboutLatestNotice();
    const second = render().askAboutLatestNotice();
    reads[0]?.("ntc_1");
    await expect(first).rejects.toThrow("inbox.ask.changed");
    reads[1]?.("ntc_2");
    await second;
    expect(messages).toEqual([{ attachmentIds: [], references: [{ kind: "notice", noticeId: "ntc_2", label: "ntc_2" }] }]);
    streams[0]?.();
  });
});

describe("a command typed while a reply is being written", () => {
  it("drops a notice decision that arrives after leaving the conversation during a reply", async () => {
    let finish!: (decision: unknown) => void;
    const lookup = new Promise<unknown>((resolve) => { finish = resolve; });
    const { render, streams, asked, pending, ran, notices, draft, cleared } = harness([], () => lookup, { live: true });
    const reply = render().send("Tell me a story");
    draft.value = "Hỏi Clark về thông báo mới nhất";
    const command = render().send(draft.value);
    expect(asked).toHaveLength(1);
    render().restartSession();
    draft.value = "A draft in the next conversation";
    const previousClears = cleared.length;
    finish({ kind: "intent", intent: { kind: "inbox.ask" }, requiresConfirmation: false, readBack: "hỏi" });
    await command;
    expect(pending).toEqual([]);
    expect(ran).toEqual([]);
    expect(notices).toEqual([]);
    expect(draft.value).toBe("A draft in the next conversation");
    expect(cleared).toHaveLength(previousClears);
    streams[0]?.();
    await reply;
  });

  it("sends /settings to the node's app-intent decision and runs the Settings it answers", async () => {
    const decision = { kind: "intent", intent: { kind: "settings.tab", tab: "memory" }, requiresConfirmation: false, readBack: "x" };
    const { render, streams, asked, pending, cleared, notices, draft } = harness([], async () => decision);
    const reply = render().send("viết một câu trả lời thật dài");
    expect(render().busy).toBe(true);

    draft.value = "/settings bộ nhớ";
    await render().send("/settings bộ nhớ");
    expect(asked).toEqual([{ text: "/settings bộ nhớ", source: "chat", conversationId: "conv_1" }]);
    expect(pending).toEqual([decision]);
    expect(notices).toEqual([]);
    // Once for the reply that started, once for the command the node answered.
    expect(cleared).toHaveLength(2);

    streams[0]?.();
    await reply;
  });

  it("keeps any other slash command in the draft and says why it waits, rather than doing nothing", async () => {
    const { render, streams, pending, cleared, notices } = harness([]);
    const reply = render().send("viết một câu trả lời thật dài");

    await render().send("/thinking high");
    expect(pending).toEqual([]);
    expect(cleared).toHaveLength(1);
    expect(notices).toEqual(["intents.commandWaits"]);

    streams[0]?.();
    await reply;
  });

  it("says the node could not be asked when the lookup fails, and keeps the draft", async () => {
    const { render, streams, cleared, notices } = harness([], async () => {
      throw new Error("offline");
    });
    const reply = render().send("viết một câu trả lời thật dài");

    await render().send("/settings");
    expect(cleared).toHaveLength(1);
    expect(notices).toEqual(["intents.commandLookupFailed"]);

    streams[0]?.();
    await reply;
  });

  it("leaves an ordinary sentence in the draft without a remark", async () => {
    const { render, streams, notices, cleared } = harness([]);
    const reply = render().send("viết một câu trả lời thật dài");

    await render().send("và thêm một ví dụ nữa");
    expect(notices).toEqual([]);
    expect(cleared).toHaveLength(1);

    streams[0]?.();
    await reply;
  });

  it("starts the new conversation on /new at once, then says the node's read-back: the reply goes on in the one left behind", async () => {
    const readBack = "Started a new conversation. Clark is still finishing the reply in the previous one, which is kept; reopen it any time with /sessions.";
    const decision = { kind: "intent", intent: { kind: "nav.home" }, requiresConfirmation: false, readBack };
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((done) => (answer = done));
    const { render, streams, asked, pending, ran, notices } = harness([], async () => {
      await answered;
      return decision;
    });
    const reply = render().send("viết một câu trả lời thật dài");

    await render().send("/new");
    // Gone home before the node has answered, through the one executor, so what is typed next is the new conversation's.
    expect(ran).toEqual([{ kind: "intent", intent: { kind: "nav.home" }, requiresConfirmation: false, readBack: "" }]);
    expect(asked).toEqual([{ text: "/new", source: "chat", conversationId: "conv_1" }]);
    expect(notices).toEqual([]);

    answer();
    // The node's answer is its record and its read-back: said, and not carried out a second time.
    await vi.waitFor(() => expect(notices).toEqual([readBack]));
    expect(ran).toHaveLength(1);
    expect(pending).toEqual([]);

    streams[0]?.();
    await reply;
  });

  it("stays in the new conversation when the node cannot be told about /new, keeps a trace, and says itself what was kept", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const { render, streams, ran, notices } = harness([], async () => {
        throw new Error("offline");
      });
      const reply = render().send("viết một câu trả lời thật dài");

      await render().send("/new");
      expect(ran).toHaveLength(1);
      await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
      // The node's read-back will not come, so the page says what it knows: leaving did not stop that reply, and the
      // conversation is kept for /sessions. Not "could not ask the node": nothing the person asked for failed.
      expect(notices).toEqual(["intents.newConversationKeptReplying"]);

      streams[0]?.();
      await reply;
    } finally {
      warn.mockRestore();
    }
  });

  it("says a slash command waits when the first message is still on its way and there is no conversation yet", async () => {
    const { render, streams, asked, pending, notices, cleared } = harness([], undefined, { firstMessage: true });
    const first = render().send("viết một câu trả lời thật dài");
    expect(render().busy).toBe(true);

    await render().send("/settings");
    expect(asked).toEqual([]);
    expect(pending).toEqual([]);
    expect(cleared).toHaveLength(1);
    expect(notices).toEqual(["intents.commandWaits"]);

    // An ordinary sentence still waits without a remark.
    await render().send("và thêm một ví dụ nữa");
    expect(notices).toEqual(["intents.commandWaits"]);

    await vi.waitFor(() => expect(streams).toHaveLength(1));
    streams[0]?.();
    await first;
  });
});
describe("a new conversation asked for during a reply, answered late", () => {
  const HOME = { kind: "intent", intent: { kind: "nav.home" }, requiresConfirmation: false, readBack: "Started a new conversation." } as const;

  /** An app-intent answer the test releases, so the person can act in between. */
  function held<T>(outcome: () => T) {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((done) => (release = done));
    return { answer: async () => { await gate; return outcome(); }, release };
  }

  it("keeps a draft edited after Enter on a sentence, rather than the late restart emptying it", async () => {
    const node = held(() => HOME);
    const { render, streams, ran, pending, draft } = harness([], node.answer, { goHome: true });
    const reply = render().send("viết một câu trả lời thật dài");

    draft.value = "về trang chủ";
    const asking = render().send("về trang chủ");
    // Before the node has read the sentence, the person starts the next message in the composer.
    draft.value = "câu tiếp theo";
    node.release();
    await asking;

    // Home, through the one executor, and the edited draft is still there after the restart.
    expect(ran).toEqual([HOME]);
    expect(pending).toEqual([]);
    expect(draft.value).toBe("câu tiếp theo");
    expect(render().busy).toBe(false);

    streams[0]?.();
    await reply;
  });

  it("still clears the sentence itself when it was not edited", async () => {
    const node = held(() => HOME);
    const { render, streams, pending, draft } = harness([], node.answer);
    const reply = render().send("viết một câu trả lời thật dài");

    draft.value = "về trang chủ";
    const asking = render().send("về trang chủ");
    node.release();
    await asking;

    expect(draft.value).toBe("");
    expect(pending).toEqual([HOME]);

    streams[0]?.();
    await reply;
  });

  it("drops /new's late read-back once a message was sent in the new conversation, and says only that the one left is kept", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      const node = held(() => HOME);
      const { render, streams, notices, screen } = harness([], node.answer, { goHome: true, live: true });
      const reply = render().send("viết một câu trả lời thật dài");

      await render().send("/new");
      expect(render().busy).toBe(false);
      // The person's first message in the new conversation, sent before the node answered /new.
      const next = render().send("câu hỏi mới");
      await vi.waitFor(() => expect(streams).toHaveLength(2));
      expect(screen.conversationId).toBe("conv_2");
      node.release();
      await vi.waitFor(() => expect(info).toHaveBeenCalledTimes(1));
      // Not "Started a new conversation" over the message just sent: where the earlier reply went, which still holds.
      expect(notices).toEqual(["intents.leftConversationKept"]);

      streams[0]?.();
      streams[1]?.();
      await Promise.all([reply, next]);
    } finally {
      info.mockRestore();
    }
  });

  it("drops what the page would say when the node cannot be told, once the person has moved on", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      const node = held(() => {
        throw new Error("offline");
      });
      const { render, streams, notices } = harness([], node.answer, { goHome: true, live: true });
      const reply = render().send("viết một câu trả lời thật dài");

      await render().send("/new");
      // Another restart (the logo) before the failure lands: the remark belongs to a start the page has left.
      render().restartSession();
      node.release();
      await vi.waitFor(() => expect(info).toHaveBeenCalledTimes(1));
      expect(warn).toHaveBeenCalledTimes(1);
      expect(notices).toEqual(["intents.leftConversationKept"]);

      streams[0]?.();
      await reply;
    } finally {
      warn.mockRestore();
      info.mockRestore();
    }
  });

  it("still says the read-back while the new conversation is untouched", async () => {
    const node = held(() => HOME);
    const { render, streams, notices, draft } = harness([], node.answer, { goHome: true });
    const reply = render().send("viết một câu trả lời thật dài");

    await render().send("/new");
    // A draft typed but not sent leaves the person on the same start.
    draft.value = "một câu chưa gửi";
    node.release();
    await vi.waitFor(() => expect(notices).toEqual([HOME.readBack]));
    expect(draft.value).toBe("một câu chưa gửi");

    streams[0]?.();
    await reply;
  });

  it("keeps a file attached after Enter along with the kept text, stored again in the new conversation", async () => {
    const node = held(() => HOME);
    const { render, streams, ran, draft, screen, carried } = harness([], node.answer, { goHome: true });
    const reply = render().send("viết một câu trả lời thật dài");

    draft.value = "cuộc trò chuyện mới";
    const asking = render().send("cuộc trò chuyện mới");
    // While the node reads the sentence, the person attaches a file and starts the message about it.
    screen.chips = [FILE];
    draft.value = "xem file này";
    node.release();
    await asking;

    expect(ran).toEqual([HOME]);
    expect(draft.value).toBe("xem file này");
    // The file was stored in the conversation left behind, where the node would refuse it: it goes with the text.
    expect(carried).toEqual([[FILE]]);

    streams[0]?.();
    await reply;
  });

  it("keeps a file attached after Enter even when the sentence was not edited, and clears the sentence", async () => {
    const node = held(() => HOME);
    const { render, streams, ran, pending, draft, screen, carried } = harness([], node.answer, { goHome: true });
    const reply = render().send("viết một câu trả lời thật dài");

    draft.value = "cuộc trò chuyện mới";
    const asking = render().send("cuộc trò chuyện mới");
    screen.chips = [FILE];
    node.release();
    await asking;

    expect(ran).toEqual([HOME]);
    expect(pending).toEqual([]);
    expect(draft.value).toBe("");
    expect(carried).toEqual([[FILE]]);

    streams[0]?.();
    await reply;
  });

  it("carries only the files attached after Enter, and none when the answer did not leave the conversation", async () => {
    const SETTINGS = { kind: "intent", intent: { kind: "settings.open" }, requiresConfirmation: false, readBack: "" } as const;
    const node = held(() => SETTINGS);
    const { render, streams, ran, draft, screen, carried } = harness([READY], node.answer, { goHome: true });
    const reply = render().send("viết một câu trả lời thật dài");

    draft.value = "mở cài đặt";
    const asking = render().send("mở cài đặt");
    screen.chips = [READY, FILE];
    node.release();
    await asking;

    // Settings opened over the same conversation, so the file is still stored where it is, and nothing moves.
    expect(ran).toEqual([SETTINGS]);
    expect(draft.value).toBe("");
    expect(carried).toEqual([]);

    streams[0]?.();
    await reply;
  });
});

describe("a conversation opened another way before /new's late answer", () => {
  const HOME = { kind: "intent", intent: { kind: "nav.home" }, requiresConfirmation: false, readBack: "Started a new conversation." } as const;

  /** `/new` during a reply on a live page, with the node's answer held until the test releases it. */
  function leftDuringReply() {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((done) => (release = done));
    const page = harness([], async () => {
      await gate;
      return HOME;
    }, { goHome: true, live: true });
    // The first render, as the page draws the conversation it starts on.
    page.render();
    return { ...page, release };
  }

  // Voice, a file dropped on the start screen and /sessions all put a conversation on screen the same way: the page sets
  // the conversation it shows, and the hook only sees that id change.
  for (const route of ["voice", "a file", "/sessions"]) {
    it(`says that the conversation left is kept, not the read-back, once ${route} opened another one`, async () => {
      const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
      try {
        const { render, streams, notices, screen, open, release } = leftDuringReply();
        const reply = render().send("viết một câu trả lời thật dài");

        await render().send("/new");
        // The page draws the start screen the restart left it on, then the other conversation.
        render();
        expect(screen.conversationId).toBeUndefined();
        open(`conv_${route}`);
        release();
        await vi.waitFor(() => expect(info).toHaveBeenCalledTimes(1));
        expect(notices).toEqual(["intents.leftConversationKept"]);

        streams[0]?.();
        await reply;
      } finally {
        info.mockRestore();
      }
    });
  }

  it("says nothing once /sessions reopened the very conversation left behind", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      const { render, streams, notices, open, release } = leftDuringReply();
      const reply = render().send("viết một câu trả lời thật dài");

      await render().send("/new");
      render();
      open("conv_1");
      release();
      await vi.waitFor(() => expect(info).toHaveBeenCalledTimes(1));
      // The reply is on screen again, and answers for itself.
      expect(notices).toEqual([]);

      streams[0]?.();
      await reply;
    } finally {
      info.mockRestore();
    }
  });
});

describe("a reply cut off after the node took the message", () => {
  const cut = (cause: unknown) => harness([READY], undefined, { live: true, stream: async () => Promise.reject(cause) });

  it.each([
    ["the connection dropped", new GatewayError(200, "STREAM_INCOMPLETE", "the connection dropped before the answer was finished")],
    ["this browser was signed out", new GatewayError(200, "SESSION_ENDED", "this browser was signed out")],
  ])("does not offer the text again when %s, and goes on looking for the answer", async (_why, cause) => {
    const { render, draft, dispatched, cutOff, screen } = cut(cause);
    draft.value = "xoá thư mục tạm";
    await render().send(draft.value);

    // Sending it again would ask for the same thing twice.
    expect(draft.value).toBe("");
    expect(dispatched).toContainEqual({ type: "sent", chipIds: [READY.id] });
    expect(cutOff).toEqual([1]);
    expect(render()).toMatchObject({ busy: false, pendingUser: { text: "xoá thư mục tạm" }, error: "webAccess.reply.cutOff" });

    // The node's own record of the message takes over from what stood in for it.
    screen.timeline = { conversationId: "conv_1", messages: [] } as unknown as Timeline;
    render();
    const settled = render();
    expect(settled.pendingUser).toBeUndefined();
    expect(settled.error).toBeUndefined();
  });

  it("still gives the text back when the message never arrived, or the node refused it", async () => {
    for (const cause of [new TypeError("Failed to fetch"), new GatewayError(401, "SESSION_ENDED", "sign in again")]) {
      const { render, draft, cutOff } = cut(cause);
      draft.value = "xoá thư mục tạm";
      await render().send(draft.value);
      expect(draft.value).toBe("xoá thư mục tạm");
      expect(cutOff).toEqual([]);
    }
  });
});

describe("a message about a file on the person's own device", () => {
  it("says in their language that the path is not on the node, and keeps the text", async () => {
    const refused = new GatewayError(422, "LOCAL_PATH_NOT_ON_NODE", "that path is on the browser's own computer");
    const { render, draft } = harness([], undefined, { stream: async () => Promise.reject(refused) });
    draft.value = "C:\\Users\\an\\bao-cao.docx";
    await render().send(draft.value);
    expect(render().error).toBe("webAccess.path.notOnNode");
    expect(draft.value).toBe("C:\\Users\\an\\bao-cao.docx");
  });
});

describe("a file that has not left this browser", () => {
  const LOCAL: Chip = { id: "chip_3", filename: "rieng.txt", mime: "text/plain", sizeBytes: 3, state: "local" };

  it("is never dropped from a message without a word", async () => {
    for (const state of ["local", "again"] as const) {
      const { render, messages, draft } = harness([{ ...LOCAL, state }]);
      draft.value = "đọc giúp";
      await render().send("đọc giúp");
      expect(messages).toEqual([]);
      expect(draft.value).toBe("đọc giúp");
    }
  });

  it("goes with a message a surface sent about it, and leaves the composer once that message is taken", async () => {
    const { render, messages, dispatched, streams, cleared } = harness([READY]);
    const sending = render().send("Add this screenshot to the Atlas README.", { references: [], withFiles: true });
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    streams[0]?.();
    await sending;
    expect(messages[0]?.attachmentIds).toEqual([(READY as { attachmentId?: string }).attachmentId]);
    expect(dispatched).toContainEqual({ type: "sent", chipIds: [READY.id] });
    // What the person was typing is theirs and stays.
    expect(cleared).toEqual([]);
  });

  it("waits beside the composer while a command that carries no files runs", async () => {
    const { render, messages, dispatched, streams } = harness([LOCAL, READY]);
    const sending = render().send("/changelog", { leaveFiles: true });
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    streams[0]?.();
    await sending;
    expect(messages).toHaveLength(1);
    expect(messages[0]?.attachmentIds ?? []).toEqual([]);
    expect(dispatched.filter((action) => (action as { type: string }).type === "sent" && (action as { chipIds: string[] }).chipIds.length > 0)).toEqual([]);
  });
});

describe("leaving a reply behind", () => {
  it("stops reading it on a restart", async () => {
    let signal: AbortSignal | undefined;
    const { render, streams } = harness([], undefined, {
      stream: async (handlers) => {
        signal = handlers.signal;
        await new Promise<void>((done) => streams.push(done));
      },
    });
    const sending = render().send("kể chuyện dài");
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    expect(signal?.aborted).toBe(false);
    render().restartSession();
    expect(signal?.aborted).toBe(true);
    streams[0]?.();
    await sending;
  });
});

describe("files with no words", () => {
  it("are a message of their own", async () => {
    const { render, streams, messages, dispatched } = harness([READY]);
    const sending = render().send("");
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    expect(render().pendingUser).toMatchObject({ text: "", files: ["a.png"] });
    streams[0]?.();
    await sending;
    expect(messages[0]).toMatchObject({ attachmentIds: ["att_1"] });
    expect(dispatched).toContainEqual({ type: "sent", chipIds: ["chip_1"] });
  });

  it("send nothing without a file that is ready", async () => {
    for (const chips of [[], [{ ...READY, state: "failed" } as Chip], [{ ...READY, pinned: true }]]) {
      const { render, messages } = harness(chips);
      await render().send("  ");
      expect(messages).toEqual([]);
    }
  });
});

describe("a file kept for every message", () => {
  it("goes with the words, and with another file, but is no message by itself", async () => {
    const kept: Chip = { ...READY, pinned: true };
    for (const [chips, text] of [[[kept], "tóm tắt"], [[kept, FILE], ""]] as const) {
      const { render, streams, messages } = harness(chips);
      const sending = render().send(text);
      await vi.waitFor(() => expect(streams).toHaveLength(1));
      streams[0]?.();
      await sending;
      expect(messages[0]?.attachmentIds).toContain("att_1");
    }
  });
});

describe("a send that fails after more was typed", () => {
  const refused = async (): Promise<void> => {
    throw new GatewayError(503, "E2E_REFUSED", "the node refused this send");
  };

  it.each([
    ["files alone leave the newer text", [READY], "", "gõ tiếp", "gõ tiếp"],
    ["a text keeps both, the older one first", [], "câu đầu", "gõ tiếp", "câu đầu\ngõ tiếp"],
    ["a text returns to an empty composer", [], "câu đầu", "", "câu đầu"],
  ] as const)("%s", async (_name, chips, text, typed, left) => {
    let fail: () => void = () => {};
    const { render, draft, streams } = harness(chips, undefined, {
      stream: async () => {
        await new Promise<void>((done) => streams.push((fail = done)));
        await refused();
      },
    });
    const sending = render().send(text);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    draft.value = typed;
    fail();
    await sending;
    expect(draft.value).toBe(left);
  });
});

describe("the row a reply is written in", () => {
  it("goes when the stored reply arrives, though the stream is still open", async () => {
    let done: () => void = () => undefined;
    let close: () => void = () => undefined;
    const { render } = harness([], undefined, {
      stream: (handlers) => {
        done = () => handlers.onDone({ resolution: "model", timeline: { messages: [] } });
        return new Promise<void>((resolve) => (close = resolve));
      },
    });
    const sending = render().send("xem diff");
    await vi.waitFor(() => expect(render().writing).toBe(true));
    done();
    expect(render()).toMatchObject({ busy: true, writing: false });
    close();
    await sending;
    expect(render()).toMatchObject({ busy: false, writing: false });
  });
});
