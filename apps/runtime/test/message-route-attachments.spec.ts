import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { COMPOSER_SURFACE_HEADER, WIDGET_PERFORM_HEADER, WIDGET_PERFORM_VERSION, type ConversationId, type Principal } from "@clarkcant/contracts";
import { FakePiAdapter, type ScriptedTurn } from "@clarkcant/pi-adapter";
import { latestMessages } from "@clarkcant/storage";

import { attachmentRefsForLastUserMessage, attachmentRefsForMessage } from "../src/attachments.ts";
import { referenceBrief, referencesForMessage } from "../src/composer-references.ts";
import { handleRequest, type GatewayDeps } from "../src/gateway.ts";
import { createModelTurn } from "../src/model-turn.ts";
import { createReadAttachmentTool } from "../src/node-tools.ts";
import { createSearchFilesTool } from "../src/search-files-tool.ts";
import { createFindProjectTool, indexDirectoryPath } from "../src/project-finder.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { installTaskRunner } from "./fixtures/project-task-runner.ts";

/**
 * A message with files on the plain and streaming message routes: while a turn is answering, and when its words are a
 * command the host answers.
 *
 * The decider is a model call, so it is replaced here by one whose answer each test sets: what is under test is what the
 * route does with the message's files for each answer, not what the decider would choose.
 */
const decision: { action: "steer" | "interrupt" | "background" } = { action: "steer" };
vi.mock("../src/jev-decider.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/jev-decider.ts")>()),
  decideTurnAction: async () => ({ status: "decided", action: decision.action, confidence: 0.9, model: "test-decider" }),
}));

const ENV = { CC_MODEL_PROVIDER: "test-provider", CC_MODEL_ID: "test-model" } satisfies NodeJS.ProcessEnv;
const AT = "2026-10-07T08:00:00.000Z";
const FILE_TEXT = "Nội dung chỉ tệp này mang theo.";

let dir: string;
let services: NodeServices;

afterEach(() => {
  services.runtime.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A node whose model turn runs on the fake adapter, wired the way the node wires it. */
async function node(
  script: readonly ScriptedTurn[],
  surface?: "composer",
  options: Pick<Parameters<typeof createModelTurn>[0], "extraTools" | "references"> = {},
) {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-route-attachments-"));
  services = bootNodeServices({ dataDir: dir, label: "test node" });
  const deps: GatewayDeps = { services, now: () => AT, newConversationId: () => "conv_route_attachments" };
  const adapter = new FakePiAdapter({ script: [...script] });
  const promptedIds: (string | undefined)[] = [];
  const turn = await createModelTurn({
    ...options,
    env: ENV,
    cwd: process.cwd(),
    adapter,
    model: () => ({ provider: "fake", id: "fake-model" }),
    attachments: {
      dataDir: dir,
      refsFor: (id, messageId) => {
        promptedIds.push(messageId);
        return messageId === undefined
          ? attachmentRefsForLastUserMessage({ db: services.runtime.db, conversationId: id })
          : attachmentRefsForMessage({ db: services.runtime.db, conversationId: id, messageId });
      },
    },
  });
  if (turn === undefined) throw new Error("the model turn was not built");
  services.conductor.respondWithModel = (input) => turn.answer(input);
  const steered = vi.fn((conversationId: string, text: string, origin?: Parameters<typeof turn.steer>[2]) =>
    turn.steer(conversationId, text, origin),
  );
  const interrupted = vi.fn((conversationId: string) => turn.interrupt(conversationId));
  const backgrounded = vi.fn((input: Parameters<typeof turn.runInBackground>[0]) => turn.runInBackground(input));
  services.turnControl = {
    running: () => turn.running(),
    answering: () => turn.answering(),
    interrupt: interrupted,
    steer: steered,
    runInBackground: backgrounded,
    runningMs: (conversationId) => turn.runningMs(conversationId),
  };
  const call = (method: string, path: string, body?: unknown) =>
    handleRequest(deps, {
      method,
      path,
      query: {},
      headers: {
        authorization: `Bearer ${services.runtime.identity.localToken}`,
        ...(surface ? { [COMPOSER_SURFACE_HEADER]: surface } : {}),
      },
      body: body === undefined ? "" : JSON.stringify(body),
    });
  const created = await call("POST", "/conversations", { title: "tệp đính kèm" });
  const conversationId = (created.body as { conversationId: string }).conversationId;
  const upload = async (content = FILE_TEXT): Promise<string> => {
    const uploaded = await call("POST", "/attachments", {
      conversationId,
      filename: "ghi-chu.md",
      mime: "text/markdown",
      contentBase64: Buffer.from(`# Ghi chú\n${content}\n`).toString("base64"),
    });
    expect(uploaded.status).toBe(201);
    return (uploaded.body as { attachmentRef: { attachmentId: string } }).attachmentRef.attachmentId;
  };
  const send = (body: Record<string, unknown>) => call("POST", `/conversations/${conversationId}/messages`, body);
  /** The streaming route the composer uses: its status, and the frames it sends when it streams. */
  const sendStreamed = async (body: Record<string, unknown>) => {
    const response = await call("POST", `/conversations/${conversationId}/messages/stream`, body);
    const chunks: string[] = [];
    await response.stream?.run((chunk) => chunks.push(chunk));
    const frames = chunks.map((chunk) => {
      const lines = chunk.split("\n");
      const event = (lines.find((line) => line.startsWith("event: ")) ?? "event: unknown").slice(7).trim();
      const data = (lines.find((line) => line.startsWith("data: ")) ?? "data: {}").slice(6);
      return { event, data: JSON.parse(data) as Record<string, unknown> };
    });
    return {
      status: response.status,
      body: response.body,
      deltas: frames.filter((frame) => frame.event === "delta").map((frame) => frame.data.text),
      done: frames.find((frame) => frame.event === "done")?.data,
    };
  };
  const storedFiles = () =>
    attachmentRefsForLastUserMessage({ db: services.runtime.db, conversationId }).map((ref) => ref.attachmentId);
  return { adapter, turn, steered, interrupted, backgrounded, conversationId, upload, send, sendStreamed, storedFiles, promptedIds };
}

describe("named local project lookups sent through the API", () => {
  it("only reads a file from the current lookup even with an earlier valid id in this conversation", async () => {
    const earlier = { attachmentId: "" };
    const current = { attachmentId: "" };
    const { send, upload } = await node(["OK", { callTools: [
      { name: "read_attachment", params: earlier }, { name: "read_attachment", params: current },
    ], reply: "Checked the selected file" }], undefined, {
      extraTools: ({ conversationId }) => [createReadAttachmentTool({
        db: services.search.db, principalId: services.search.principalId, conversationId, dataDir: dir,
      })],
    });
    earlier.attachmentId = await upload("old-file-only");
    await send({ text: "Read this file", attachmentIds: [earlier.attachmentId] });
    installTaskRunner(services.conductor);
    current.attachmentId = await upload("current-file-only");
    const result = await send({ text: "Find the Atlas project in this attachment", attachmentIds: [current.attachmentId] });
    expect(result.status).toBe(200);
    expect(JSON.stringify(result.body)).toContain("current-file-only");
    expect(JSON.stringify(result.body)).not.toContain("old-file-only");
  });

  it.each([
    ["plain", "Locate the Atlas project", "file"],
    ["streaming", "Tìm dự án Atlas trên máy", "file"],
    ["plain", "Locate the Atlas project", "project reference"],
  ] as const)("blocks wider searches on the %s route for “%s” with a %s", async (route, text, context) => {
    const search = { name: "search_files", params: { query: "outside-canary", namesOnly: true } };
    const roots = vi.fn(() => [join(dir, "approved"), join(dir, "other")]);
    const { adapter, upload, send, sendStreamed, storedFiles } = await node([
      { callTools: [search, { name: "find_project", params: { query: "Atlas" } }, search], reply: "Found Atlas" },
      { callTool: search, reply: "Search complete" },
    ], undefined, {
      extraTools: ({ beginProjectLookup }) => [
        createFindProjectTool(services.projects, beginProjectLookup),
        createSearchFilesTool({ places: () => ({ folders: roots(), hidden: [] }) }),
      ],
      references: {
        briefFor: (conversationId, skillBody, messageId) => referenceBrief({
          blocks: messageId ? referencesForMessage({ db: services.runtime.db, conversationId, messageId }) : [],
          projects: services.projects, skillBody,
        }),
      },
    });
    const approved = join(dir, "approved");
    mkdirSync(join(approved, "Atlas", ".git"), { recursive: true });
    mkdirSync(join(dir, "other"));
    writeFileSync(join(dir, "other", "outside-canary.txt"), "outside");
    services.projects.roots = () => [approved];
    const indexed = indexDirectoryPath(services.projects, join(approved, "Atlas"));
    if (!indexed.ok) throw new Error(indexed.message);
    // Exercise host enforcement even if the provider keeps the wider tool list.
    vi.spyOn(adapter, "setActiveTools").mockRejectedValue(new Error("the SDK refused"));
    const attachmentIds = context === "file" ? [await upload()] : [];
    const body = context === "file" ? { text, attachmentIds } : {
      text, references: { version: 1, items: [{ kind: "project", projectId: indexed.projectId, label: "Atlas" }] },
    };
    const result = route === "plain" ? (await send(body)).body : (await sendStreamed(body)).done;
    expect(result).toMatchObject({ resolution: "model" });
    expect(storedFiles()).toEqual(attachmentIds);
    expect(adapter.allPrompts()[0]).toContain(context === "file" ? FILE_TEXT : indexed.projectId);
    expect(JSON.stringify(result)).toContain("1 match(es)");
    expect(roots).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("outside-canary.txt");

    const wider = await send({ text: "Search for the Atlas project on all drives" });
    expect(roots).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(wider.body)).toContain("outside-canary.txt");
  });
});

describe("messages that need their own turn while another is answering", () => {
  /** A node with a first typed turn held answering until `open` is called. */
  async function start(action: (typeof decision)["action"], surface?: "composer") {
    decision.action = action;
    const built = await node(["câu trả lời đầu", "câu trả lời cho tin có tệp"], surface);
    let open: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      open = resolve;
    });
    const run = built.adapter.run.bind(built.adapter);
    vi.spyOn(built.adapter, "run").mockImplementationOnce(async (sessionId, text) => {
      await held;
      return await run(sessionId, text);
    });
    const principal: Principal = {
      principalId: services.runtime.identity.ownerPrincipalId,
      kind: "user",
      nodeId: services.runtime.identity.nodeId,
    };
    // A typed turn of the same origin as the plain route's message, which would take a steer of bare words.
    const first = built.turn.answer({
      conversationId: built.conversationId as ConversationId,
      principal,
      text: "kể cho tôi nghe",
      messageId: "msg_first",
      origin: surface ? "person" : "cli-api",
    });
    await vi.waitFor(() => expect(built.turn.answering()).toEqual([built.conversationId]));
    return { ...built, first, open: () => open() };
  }

  it.each([["plain", "steer"], ["plain", "background"], ["streaming", "steer"]] as const)(
    "keeps a website capture on its own accepted composer message (%s, %s)",
    async (route, action) => {
      const { adapter, promptedIds, send, sendStreamed, conversationId, backgrounded, interrupted, first, open } =
        await start(action, "composer");
      const text = "Screenshot the Atlas website.";
      const sending = route === "plain" ? send({ text }) : sendStreamed({ text });
      const acceptedId = await vi.waitFor(() => {
        const [message] = latestMessages(services.runtime.db, conversationId, 1);
        expect(message).toMatchObject({
          role: "user", surface: "composer", origin: "person", delivery: "accepted", blocks: [{ type: "text", content: text }],
        });
        return message!.messageId;
      }).finally(open);
      expect((await first).stopped).toBeUndefined();
      expect((await sending).status).toBe(200);
      expect(interrupted).not.toHaveBeenCalled();
      expect(backgrounded).not.toHaveBeenCalled();
      expect(promptedIds).toEqual([undefined, acceptedId]);
      expect(adapter.allPrompts()[1]).toContain("capture_project_homepage");
    },
  );

  it("refuses an attachment list that is not a list without joining the running turn", async () => {
    const { steered, interrupted, turn, conversationId, send, first, open } = await start("steer");
    const sent = await send({ text: "thêm nữa", attachmentIds: "tep" });
    expect(sent.status).toBe(400);
    expect(sent.body).toMatchObject({ code: "ATTACHMENT_NOT_AVAILABLE" });
    expect(steered).not.toHaveBeenCalled();
    expect(interrupted).not.toHaveBeenCalled();
    expect(turn.answering()).toEqual([conversationId]);
    open();
    expect((await first).stopped).toBeUndefined();
  });

  it("refuses a file that is not available without cutting off the running answer", async () => {
    const { interrupted, turn, conversationId, send, first, open } = await start("interrupt");
    const sent = await send({ text: "làm cái này thay đi", attachmentIds: ["att_khong_co"] });
    expect(sent.status).toBe(400);
    expect(sent.body).toMatchObject({ code: "ATTACHMENT_NOT_AVAILABLE" });
    expect(interrupted).not.toHaveBeenCalled();
    expect(turn.answering()).toEqual([conversationId]);
    open();
    expect((await first).stopped).toBeUndefined();
  });

  it("answers a message with files in a turn of its own instead of sending it to the background", async () => {
    const { adapter, backgrounded, interrupted, turn, conversationId, upload, send, storedFiles, first, open } =
      await start("background");
    const file = await upload();

    const typed = send({ text: "xem tệp này", attachmentIds: [file] });
    // Stored with its file once the route has decided, which is before it waits for the running turn.
    await vi.waitFor(() => expect(storedFiles()).toEqual([file]));
    // Not run beside the turn without its file, and not put in the running turn's place.
    expect(backgrounded).not.toHaveBeenCalled();
    expect(interrupted).not.toHaveBeenCalled();
    expect(turn.answering()).toEqual([conversationId]);

    open();
    expect((await first).stopped).toBeUndefined();
    const answered = await typed;
    expect(answered.status).toBe(200);
    expect(JSON.stringify(answered.body)).toContain("câu trả lời cho tin có tệp");
    // The turn it waited for reads the file.
    const prompt = adapter.allPrompts().find((text) => text.includes("xem tệp này")) ?? "";
    expect(prompt).toContain(FILE_TEXT);
  });

  it.each(["plain", "streaming"] as const)(
    "stops the running turn at once for a typed stop sent with files on the %s route",
    async (route) => {
      const { adapter, send, sendStreamed, upload, storedFiles, first, open } = await start("steer");
      const file = await upload();
      const body = { text: "dừng lại", attachmentIds: [file] };
      let ended = false;
      void first.finally(() => {
        ended = true;
      });
      const sending = route === "plain" ? send(body) : sendStreamed(body);
      try {
        // The running turn ends because it was stopped, not because it was let go.
        await vi.waitFor(() => expect(ended).toBe(true));
      } finally {
        open();
      }
      expect((await first).stopped).toBeDefined();
      // Answered by the host as the stop it is, not held as a turn behind the one it stopped.
      const sent = await sending;
      expect(sent.status).toBe(200);
      const decision = route === "plain" ? sent.body : (sent as { done?: unknown }).done;
      expect(decision).toMatchObject({ appIntent: { kind: "intent", intent: { kind: "turn.stop" } } });
      // No turn follows the stop, and the files are attached to no message.
      expect(adapter.allPrompts().some((prompt) => prompt.includes("dừng lại"))).toBe(false);
      expect(storedFiles()).toEqual([]);
    },
  );

  it.each(["plain", "streaming"] as const)(
    "keeps a host command the host turns down, sent with files, as its refusal on the %s route",
    async (route) => {
      const { adapter, interrupted, turn, conversationId, send, sendStreamed, upload, storedFiles, first, open } =
        await start("interrupt");
      const file = await upload();
      const body = { text: "xoá hội thoại này", attachmentIds: [file] };
      let answered = false;
      const sending = route === "plain" ? send(body) : sendStreamed(body);
      void sending.finally(() => {
        answered = true;
      });
      try {
        // Answered at once: a delete while a reply is running is refused by the host, never decided as a turn.
        await vi.waitFor(() => expect(answered).toBe(true));
      } finally {
        open();
      }
      const sent = await sending;
      expect(sent.status).toBe(200);
      const decided = route === "plain" ? sent.body : (sent as { done?: unknown }).done;
      expect(decided).toMatchObject({ appIntent: { kind: "refused" } });
      expect(interrupted).not.toHaveBeenCalled();
      expect((await first).stopped).toBeUndefined();
      expect(adapter.allPrompts().some((prompt) => prompt.includes("xoá hội thoại này"))).toBe(false);
      expect(storedFiles()).toEqual([]);
      expect(turn.answering()).not.toContain(conversationId);
    },
  );

  it("still sends bare words the decider chose for the background to the background", async () => {
    const { backgrounded, interrupted, turn, conversationId, send, first, open } = await start("background");
    const sent = await send({ text: "tra giúp thời tiết mai" });
    expect(sent.status).toBe(202);
    expect(sent.body).toMatchObject({ accepted: true, resolution: "background" });
    expect(backgrounded).toHaveBeenCalledTimes(1);
    expect(interrupted).not.toHaveBeenCalled();
    expect(turn.answering()).toEqual([conversationId]);
    open();
    expect((await first).stopped).toBeUndefined();
    await vi.waitFor(() => expect(backgrounded.mock.results[0]?.value).toBeDefined());
    await backgrounded.mock.results[0]?.value.catch(() => undefined);
  });
});

describe("a message with files whose words the host would answer", () => {
  it("answers /background with files as a turn that reads them, not as a background run without them", async () => {
    const { adapter, backgrounded, upload, send, storedFiles } = await node(["đã đọc tệp"]);
    const file = await upload();
    const sent = await send({ text: "/background tóm tắt tệp này", attachmentIds: [file] });
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ resolution: "model" });
    expect(backgrounded).not.toHaveBeenCalled();
    expect(storedFiles()).toEqual([file]);
    expect(adapter.allPrompts().join("\n")).toContain(FILE_TEXT);
  });

  it("answers a typed app command sent with files as the host command it is", async () => {
    const { adapter, upload, send, storedFiles } = await node(["không dùng tới"]);
    const file = await upload();
    const sent = await send({ text: "mở settings", attachmentIds: [file] });
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ accepted: true, appIntent: { kind: "intent", intent: { kind: "settings.open" } } });
    expect(adapter.allPrompts()).toEqual([]);
    expect(storedFiles()).toEqual([]);
  });

  it("answers a slash command other than /background sent with files as the host command it is", async () => {
    const { adapter, upload, send, storedFiles } = await node(["không dùng tới"]);
    const file = await upload();
    const sent = await send({ text: "/thinking", attachmentIds: [file] });
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ accepted: true, messageId: expect.any(String) });
    expect(sent.body).not.toHaveProperty("resolution");
    expect(adapter.allPrompts()).toEqual([]);
    expect(storedFiles()).toEqual([]);
  });

  it("answers a command-shaped sentence the host cannot place, sent with files, as a turn that reads them", async () => {
    const { adapter, upload, send, storedFiles } = await node(["đã đọc tệp"]);
    const file = await upload();
    const sent = await send({ text: "chuyển sang tiếng Anh", attachmentIds: [file] });
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ resolution: "model" });
    expect(storedFiles()).toEqual([file]);
    expect(adapter.allPrompts().join("\n")).toContain(FILE_TEXT);
  });

  it("refuses a slash command or app command naming a file that is not available", async () => {
    const { backgrounded, send } = await node(["không dùng tới"]);
    for (const text of ["/background tóm tắt tệp này", "mở settings"]) {
      const sent = await send({ text, attachmentIds: ["att_khong_co"] });
      expect(sent.status, text).toBe(400);
      expect(sent.body).toMatchObject({ code: "ATTACHMENT_NOT_AVAILABLE" });
    }
    expect(backgrounded).not.toHaveBeenCalled();
  });
});

describe("a bare /background sent with files", () => {
  it.each(["plain", "streaming"] as const)("is answered with its usage hint on the %s route", async (route) => {
    const { adapter, backgrounded, upload, send, sendStreamed, storedFiles } = await node(["không dùng tới"]);
    const file = await upload();
    const body = { text: "/background", attachmentIds: [file] };
    const sent = route === "plain" ? await send(body) : await sendStreamed(body);
    expect(sent.status).toBe(200);
    if (route === "plain") {
      expect(sent.body).toMatchObject({ accepted: true, messageId: expect.any(String) });
      expect(sent.body).not.toHaveProperty("resolution");
    } else {
      expect((sent as { done?: unknown }).done).toMatchObject({ resolution: "app-intent" });
      expect((sent as { deltas: unknown[] }).deltas).toEqual([expect.stringContaining("/background")]);
    }
    expect(backgrounded).not.toHaveBeenCalled();
    expect(adapter.allPrompts()).toEqual([]);
    expect(storedFiles()).toEqual([]);
  });
});

describe("a message with files on the streaming route the composer uses", () => {
  it("answers /background with files as a turn that reads them, not as a background run without them", async () => {
    const { adapter, backgrounded, upload, sendStreamed, storedFiles } = await node(["đã đọc tệp"]);
    const file = await upload();
    const sent = await sendStreamed({ text: "/background tóm tắt tệp này", attachmentIds: [file] });
    expect(sent.status).toBe(200);
    expect(sent.done).toMatchObject({ resolution: "model" });
    expect(backgrounded).not.toHaveBeenCalled();
    expect(storedFiles()).toEqual([file]);
    expect(adapter.allPrompts().join("\n")).toContain(FILE_TEXT);
  });

  it("answers a typed app command sent with files as the host command it is", async () => {
    const { adapter, upload, sendStreamed, storedFiles } = await node(["không dùng tới"]);
    const file = await upload();
    const sent = await sendStreamed({ text: "mở settings", attachmentIds: [file] });
    expect(sent.status).toBe(200);
    expect(sent.done).toMatchObject({ resolution: "app-intent", appIntent: { kind: "intent", intent: { kind: "settings.open" } } });
    expect(adapter.allPrompts()).toEqual([]);
    expect(storedFiles()).toEqual([]);
  });

  it("answers a slash command other than /background sent with files as the host command it is", async () => {
    const { adapter, upload, sendStreamed, storedFiles } = await node(["không dùng tới"]);
    const file = await upload();
    const sent = await sendStreamed({ text: "/thinking", attachmentIds: [file] });
    expect(sent.status).toBe(200);
    expect(sent.done).toMatchObject({ resolution: "app-intent", messageIds: [expect.any(String)] });
    expect(adapter.allPrompts()).toEqual([]);
    expect(storedFiles()).toEqual([]);
  });

  it("answers a command-shaped sentence the host cannot place, sent with files, as a turn that reads them", async () => {
    const { adapter, upload, sendStreamed, storedFiles } = await node(["đã đọc tệp"]);
    const file = await upload();
    const sent = await sendStreamed({ text: "chuyển sang tiếng Anh", attachmentIds: [file] });
    expect(sent.status).toBe(200);
    expect(sent.done).toMatchObject({ resolution: "model" });
    expect(storedFiles()).toEqual([file]);
    expect(adapter.allPrompts().join("\n")).toContain(FILE_TEXT);
  });

  it("still answers a command-shaped sentence the host cannot place, without files, as not understood", async () => {
    const { adapter, sendStreamed } = await node(["không dùng tới"]);
    const sent = await sendStreamed({ text: "đóng widget gì đó" });
    expect(sent.done).toMatchObject({ resolution: "app-intent", appIntent: { kind: "refused" } });
    expect(adapter.allPrompts()).toEqual([]);
  });

  it("refuses a slash command or app command naming a file that is not available", async () => {
    const { backgrounded, sendStreamed } = await node(["không dùng tới"]);
    for (const text of ["/background tóm tắt tệp này", "mở settings"]) {
      const sent = await sendStreamed({ text, attachmentIds: ["att_khong_co"] });
      expect(sent.status, text).toBe(400);
      expect(sent.body).toMatchObject({ code: "ATTACHMENT_NOT_AVAILABLE" });
    }
    expect(backgrounded).not.toHaveBeenCalled();
  });

  it("still answers a slash command or app command without files as the host", async () => {
    const { adapter, sendStreamed } = await node(["không dùng tới"]);
    const slash = await sendStreamed({ text: "/thinking" });
    expect(slash.done).toMatchObject({ resolution: "app-intent", messageIds: [expect.any(String)] });
    expect(slash.deltas).toEqual([expect.stringMatching(/\S/)]);
    const intent = await sendStreamed({ text: "mở settings" });
    expect(intent.done).toMatchObject({
      resolution: "app-intent",
      messageIds: [expect.any(String)],
      appIntent: { kind: "intent", intent: { kind: "settings.open" } },
    });
    expect(intent.deltas).toEqual([expect.stringMatching(/\S/)]);
    expect(adapter.allPrompts()).toEqual([]);
  });

  it.each(["plain", "streaming"] as const)("sends files with no words on the %s route as a turn that reads them", async (route) => {
    const { adapter, upload, send, sendStreamed } = await node(["đã đọc tệp"]);
    const body = { text: "", attachmentIds: [await upload()] };
    const sent = route === "plain" ? await send(body) : await sendStreamed(body);
    expect(sent.status).toBe(200);
    expect(adapter.allPrompts().join("\n")).toContain(FILE_TEXT);
    const users = latestMessages(services.runtime.db, "conv_route_attachments" as ConversationId, 10).filter((message) => message.role === "user");
    // The file is the whole message: no empty bubble beside it.
    expect(users.map((message) => message.blocks.map((block) => block.type))).toEqual([["attachment"]]);
  });

  it("refuses a message with no words and no file that is available", async () => {
    const { send } = await node([]);
    for (const body of [{ text: "" }, { text: " ", attachmentIds: [] }, { text: "", attachmentIds: ["att_missing"] }]) {
      expect((await send(body)).status).toBe(400);
    }
    expect(latestMessages(services.runtime.db, "conv_route_attachments" as ConversationId, 10)).toEqual([]);
  });
});

describe("a page that stopped listening to its reply", () => {
  it.each([
    [false, ["widget-perform"], "timeout"],
    [true, [], "no-surface"],
  ] as const)("asks its screen to perform only while it is there (gone: %s)", async (gone, sent, awaited) => {
    const { call } = await plainNode();
    services.conductor.respondWithModel = async (input) => {
      input.onEvent?.({ type: "widget-perform", request: { performId: "perform_1" } as never });
      return { text: "xong", segments: [] } as never;
    };
    const response = await call("/conversations/conv_route_attachments/messages/stream", { text: "đổi định dạng" });
    const frames: string[] = [];
    await response.stream?.run((chunk) => frames.push(chunk), () => gone);
    expect(frames.filter((frame) => frame.startsWith("event: widget-perform")).map(() => "widget-perform")).toEqual(sent);
    expect(await services.widgetPerforms.wait("perform_1", 5)).toBe(awaited);
  });
});

/** A node with no decider and no turn control, reached as the composer that runs widget performs. */
async function plainNode() {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-route-gone-"));
  services = bootNodeServices({ dataDir: dir, label: "test node" });
  const deps: GatewayDeps = { services, now: () => AT, newConversationId: () => "conv_route_attachments" };
  const call = (path: string, body: unknown) =>
    handleRequest(deps, {
      method: "POST",
      path,
      query: {},
      headers: {
        authorization: `Bearer ${services.runtime.identity.localToken}`,
        [COMPOSER_SURFACE_HEADER]: "composer",
        [WIDGET_PERFORM_HEADER]: String(WIDGET_PERFORM_VERSION),
      },
      body: JSON.stringify(body),
    });
  await call("/conversations", { title: "rời trang" });
  return { call };
}

describe("files with no words on a node with no model", () => {
  it("are answered with the setup card and a task named after the files", async () => {
    const { call } = await plainNode();
    const uploaded = await call("/attachments", {
      conversationId: "conv_route_attachments",
      filename: "ghi-chu.md",
      mime: "text/markdown",
      contentBase64: Buffer.from("# Ghi chú\n").toString("base64"),
    });
    const attachmentId = (uploaded.body as { attachmentRef: { attachmentId: string } }).attachmentRef.attachmentId;
    const sent = await call("/conversations/conv_route_attachments/messages", { text: "", attachmentIds: [attachmentId] });
    expect(sent.status).toBe(202);
    expect(sent.body).toMatchObject({ resolution: "task-parked" });
  });
});
