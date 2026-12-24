import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AttachmentChip } from "../src/attachments.ts";

/**
 * Files picked in a browser that is signed in to a node on another computer.
 *
 * Until the person says so, a picked file is only in the page. These hooks run against a small stand-in for React's
 * that keeps state between renders and runs an effect when what it watches changed.
 */
const hooks = {
  reducer: undefined as { state: unknown } | undefined,
  refs: [] as { current: unknown }[],
  watched: [] as (readonly unknown[] | undefined)[],
  ref: 0,
  effect: 0,
};

vi.mock("react", () => ({
  useReducer: (reducer: (state: unknown, action: unknown) => unknown, initial: unknown) => {
    const slot = (hooks.reducer ??= { state: initial });
    return [slot.state, (action: unknown) => (slot.state = reducer(slot.state, action))];
  },
  useState: (initial: unknown) => [initial, () => undefined],
  useCallback: (fn: unknown) => fn,
  useRef: (initial: unknown) => (hooks.refs[hooks.ref++] ??= { current: initial }),
  useEffectEvent: (fn: unknown) => fn,
  useEffect: (run: () => void, watched: readonly unknown[]) => {
    const index = hooks.effect++;
    const before = hooks.watched[index];
    hooks.watched[index] = watched;
    if (before === undefined || watched.some((value, at) => !Object.is(value, before[at]))) run();
  },
}));

const { useAttachmentComposer } = await import("../src/use-attachment-composer.ts");
const { useSendWithFiles } = await import("../src/use-send-with-files.ts");

beforeEach(() => {
  hooks.reducer = undefined;
  hooks.refs = [];
  hooks.watched = [];
});

interface Upload {
  conversationId: string;
  filename: string;
  contentBase64: string;
  uploadId: string;
}

function page(
  options: {
    remembered?: readonly AttachmentChip[];
    upload?: (input: Upload, signal: AbortSignal | undefined) => Promise<{ attachmentId: string }>;
  } = {},
) {
  const uploads: Upload[] = [];
  const cancelled: string[] = [];
  const sent: { text: string; options: unknown }[] = [];
  const notices: string[] = [];
  const draft = { value: "" };
  const client = {
    createConversation: async () => ({ conversationId: "conv_new" }),
    uploadAttachment: async (input: Upload, init: { signal?: AbortSignal } = {}) => {
      uploads.push(input);
      return options.upload === undefined ? { attachmentId: `att_${String(uploads.length)}` } : options.upload(input, init.signal);
    },
    cancelUpload: async (uploadId: string) => void cancelled.push(uploadId),
  };
  const render = () => {
    hooks.ref = 0;
    hooks.effect = 0;
    const composer = useAttachmentComposer({
      client: client as never,
      conversationId: "conv_1",
      onConversationCreated: () => undefined,
      onErrorCleared: () => undefined,
      t: (key) => key,
      holdFiles: true,
      ...(options.remembered === undefined ? {} : { remembered: options.remembered }),
    });
    const send = useSendWithFiles({
      chips: composer.chips,
      uploadHeld: composer.uploadHeld,
      send: async (text, sendOptions) => void sent.push({ text, options: sendOptions ?? {} }),
      busy: false,
      readDraft: () => draft.value,
      onPickFirst: () => void notices.push("pick first"),
    });
    return { ...composer, send };
  };
  const states = () => render().chips.map((chip) => chip.state);
  return { render, states, uploads, cancelled, sent, notices, draft };
}

const note = (name = "ghi-chu.txt", text = "nội dung riêng") => new File([text], name, { type: "text/plain" });

describe("a file picked in a browser on another computer", () => {
  it("stays in the page, with a look at it, until the person uploads it", async () => {
    const { render, states, uploads } = page();
    await render().addFiles([note()]);
    await vi.waitFor(() => expect(render().chips[0]?.localText).toBe("nội dung riêng"));
    expect(states()).toEqual(["local"]);
    expect(uploads).toEqual([]);

    await render().uploadHeld();
    expect(render().chips[0]).toMatchObject({ state: "ready", attachmentId: "att_1" });
    expect(uploads).toHaveLength(1);
    expect(uploads[0]).toMatchObject({ conversationId: "conv_1", filename: "ghi-chu.txt" });
    // What the node was sent is the file, and nothing about where it came from.
    expect(Object.keys(uploads[0] ?? {}).sort()).toEqual(["contentBase64", "conversationId", "filename", "mime", "uploadId"]);
  });

  it("says a file the node would refuse is refused before it is offered for upload", async () => {
    const { render, uploads } = page();
    await render().addFiles([new File(["x"], "setup.exe", { type: "application/x-msdownload" })]);
    expect(render().chips[0]?.state).toBe("failed");
    await render().uploadHeld();
    expect(uploads).toEqual([]);
  });

  it("cancels an upload here and on the node when the file is taken off the message", async () => {
    let aborted = false;
    const { render, states, uploads, cancelled } = page({
      upload: (_input, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new DOMException("aborted", "AbortError"));
          });
        }),
    });
    await render().addFiles([note()]);
    const uploading = render().uploadHeld();
    await vi.waitFor(() => expect(uploads).toHaveLength(1));
    const [chip] = render().chips;
    render().removeChip(chip?.id ?? "");
    await uploading;
    expect(aborted).toBe(true);
    expect(cancelled).toEqual([uploads[0]?.uploadId]);
    // Not a failed chip: the person took it off.
    expect(states()).toEqual([]);
  });

  it("does not start the next upload once its file is taken off too", async () => {
    let finishFirst = (): void => undefined;
    const { render, uploads } = page({
      upload: async (input) => {
        if (input.filename === "a.txt") await new Promise<void>((done) => (finishFirst = done));
        return { attachmentId: `att_${input.filename}` };
      },
    });
    await render().addFiles([note("a.txt"), note("b.txt")]);
    const uploading = render().uploadHeld();
    await vi.waitFor(() => expect(uploads).toHaveLength(1));
    render().removeChip(render().chips[1]?.id ?? "");
    finishFirst();
    await uploading;
    expect(uploads.map(({ filename }) => filename)).toEqual(["a.txt"]);
    expect(render().chips.map(({ filename, state }) => [filename, state])).toEqual([["a.txt", "ready"]]);
  });

  it("is still here to try again when the node could not be reached", async () => {
    let down = true;
    const { render } = page({
      upload: async () => {
        if (down) throw new TypeError("Failed to fetch");
        return { attachmentId: "att_1" };
      },
    });
    await render().addFiles([note()]);
    await render().uploadHeld();
    expect(render().chips[0]).toMatchObject({ state: "local", reason: "webAccess.files.notUploaded" });
    down = false;
    await render().uploadHeld();
    expect(render().chips[0]).toMatchObject({ state: "ready", attachmentId: "att_1" });
    expect(render().chips[0]?.reason).toBeUndefined();
  });
});

describe("a message that a surface sends about the files on the composer", () => {
  it("uploads them and goes with them, whatever the person is writing meanwhile", async () => {
    const { render, uploads, sent, draft } = page();
    await render().addFiles([note("trang-chu.txt")]);
    draft.value = "đang viết";
    await render().send("Thêm ảnh này vào README của demo-app.", { references: [], withFiles: true });
    draft.value = "đang viết dở";
    render();
    expect(uploads).toHaveLength(1);
    expect(sent.map(({ text }) => text)).toEqual(["Thêm ảnh này vào README của demo-app."]);
  });

  it("leaves them alone when the message is not about them", async () => {
    const { render, uploads, sent } = page();
    await render().addFiles([note()]);
    await render().send("Chụp lại ảnh số 1", { references: [] });
    expect(uploads).toEqual([]);
    expect(sent).toHaveLength(1);
  });
});

describe("a file a reopened page remembers only by name", () => {
  const REMEMBERED: AttachmentChip[] = [
    { id: "kept_1", filename: "bao-cao.txt", mime: "text/plain", sizeBytes: 9, state: "again" },
    { id: "kept_2", filename: "so-lieu.txt", mime: "text/plain", sizeBytes: 9, state: "again" },
  ];

  it("is never uploaded, and takes its place again when the person picks it", async () => {
    const { render, uploads } = page({ remembered: REMEMBERED });
    await render().uploadHeld();
    expect(uploads).toEqual([]);

    // The same name answers the file that was asked for, whichever button was pressed.
    await render().addFiles([note("so-lieu.txt")]);
    expect(render().chips.map(({ filename, state }) => [filename, state])).toEqual([["bao-cao.txt", "again"], ["so-lieu.txt", "local"]]);
  });

  it("can be answered with a file of another name, picked for it", async () => {
    const { render } = page({ remembered: REMEMBERED });
    await render().addFiles([note("bao-cao-moi.txt")], undefined, "kept_1");
    expect(render().chips.map(({ filename }) => filename)).toEqual(["bao-cao-moi.txt", "so-lieu.txt"]);
  });

  it("stops the message until it is picked or removed, and says so", async () => {
    const { render, sent, notices, draft } = page({ remembered: REMEMBERED });
    draft.value = "đọc giúp";
    await render().send("đọc giúp");
    expect(sent).toEqual([]);
    expect(notices).toEqual(["pick first"]);
  });
});

describe("an upload whose answer never came back", () => {
  /** The node may have stored the file before the connection dropped, and this page cannot tell. */
  const lostOnce = () => {
    let first = true;
    return () => {
      if (!first) return Promise.resolve({ attachmentId: "att_second" });
      first = false;
      return Promise.reject(new TypeError("Failed to fetch"));
    };
  };

  it("is taken back before the file is sent again, so the node never keeps two", async () => {
    const { render, states, uploads, cancelled } = page({ upload: lostOnce() });
    await render().addFiles([note()]);
    await render().uploadHeld();
    expect(states()).toEqual(["local"]);
    await render().uploadHeld();
    expect(states()).toEqual(["ready"]);
    expect(uploads).toHaveLength(2);
    expect(cancelled).toEqual([uploads[0]?.uploadId]);
  });

  it("is taken back when the file is taken off the message instead", async () => {
    const { render, uploads, cancelled } = page({ upload: lostOnce() });
    await render().addFiles([note()]);
    await render().uploadHeld();
    render().removeChip(render().chips[0]?.id ?? "");
    expect(cancelled).toEqual([uploads[0]?.uploadId]);
  });
});

describe("sending a message with files that are still only here", () => {
  it("uploads them first and then sends it once", async () => {
    const { render, sent, uploads, draft } = page();
    draft.value = "đọc giúp tệp này";
    await render().addFiles([note()]);
    await render().send("đọc giúp tệp này");
    expect(sent).toEqual([]);
    render();
    expect(uploads).toHaveLength(1);
    expect(sent).toEqual([{ text: "đọc giúp tệp này", options: {} }]);
    render();
    expect(sent).toHaveLength(1);
  });

  it.each([
    ["the node could not be reached", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["the node refused the file", () => Promise.reject(Object.assign(new Error("too large"), { code: "ATTACHMENT_TOO_LARGE" }))],
  ])("sends nothing when %s", async (_why, upload) => {
    const { render, sent, draft } = page({ upload });
    draft.value = "đọc giúp";
    await render().addFiles([note()]);
    await render().send("đọc giúp");
    render();
    expect(sent).toEqual([]);
    expect(draft.value).toBe("đọc giúp");
  });

  it("sends nothing when the person changed the message or took the file off meanwhile", async () => {
    const edited = page();
    edited.draft.value = "đọc giúp";
    await edited.render().addFiles([note()]);
    await edited.render().send("đọc giúp");
    edited.draft.value = "đọc giúp, khoan";
    edited.render();
    expect(edited.sent).toEqual([]);
  });

  it("runs a command without uploading what waits beside it", async () => {
    const { render, sent, uploads, states } = page();
    await render().addFiles([note()]);
    await render().send("/sessions");
    expect(uploads).toEqual([]);
    expect(sent).toEqual([{ text: "/sessions", options: { leaveFiles: true } }]);
    expect(states()).toEqual(["local"]);
  });
});
