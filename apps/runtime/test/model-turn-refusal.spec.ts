import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { type ConversationId, type DataClass, type Principal, ContractViolation } from "@clarkcant/contracts";
import { type ModelTurnEvent } from "@clarkcant/core";
import { FakePiAdapter, type ToolDefinition, type WorkerBrief, type WorkerEvent, type WorkerSessionHandle } from "@clarkcant/pi-adapter";
import { createConversation, getWorkRun, latestMessages } from "@clarkcant/storage";

import { readInbox } from "../src/inbox.ts";
import { createModelTurn } from "../src/model-turn.ts";
import { createAskUserTool } from "../src/ask-user-question.ts";
import { createSearchFilesTool } from "../src/search-files-tool.ts";
import { createFindProjectTool, indexDirectoryPath } from "../src/project-finder.ts";
import { startBackgroundWork } from "../src/routes/conversations.ts";
import { bootNodeServices } from "../src/services.ts";
import { planToolDisclosure } from "../src/tool-disclosure.ts";
import { VoiceWebsiteRequest } from "../src/voice-website-request.ts";
import { createWorkJournal } from "../src/work-journal.ts";
import { WorkAbort, configureNodeWork, createWorkSupervisor, nodeWork } from "../src/work-supervisor.ts";

/**
 * A turn the provider refused, told the way a person can act on — and answered on another model when one is usable.
 *
 * Pi settles a refused turn as it settles an answer and reports the refusal as an error event. The runtime must name the
 * model that actually ran, carry the provider's reason, and either answer on a fallback (saying so on the reply) or, when
 * nothing else can answer, say that the message is kept and what to do next.
 */
class RefusingAdapter extends FakePiAdapter {
  readonly #listeners = new Map<string, ((event: WorkerEvent) => void)[]>();
  readonly #models = new Map<string, string>();
  /** The models whose provider refuses every turn, by `provider/id`, with what it says. */
  readonly refusing = new Map<string, string>();
  partialReply = "";
  /** Every model a turn was prompted on, in order. */
  readonly prompted: string[] = [];

  override async createWorkerSession(brief: WorkerBrief): Promise<WorkerSessionHandle> {
    const handle = await super.createWorkerSession(brief);
    this.#models.set(handle.sessionId, brief.model === undefined ? "" : `${brief.model.provider}/${brief.model.id}`);
    return handle;
  }

  override subscribe(sessionId: string, listener: (event: WorkerEvent) => void): () => void {
    this.#listeners.set(sessionId, [...(this.#listeners.get(sessionId) ?? []), listener]);
    return super.subscribe(sessionId, listener);
  }

  override async prompt(sessionId: string, text: string): Promise<void> {
    const model = this.#models.get(sessionId) ?? "";
    this.prompted.push(model);
    const refusal = this.refusing.get(model);
    if (refusal === undefined) return await super.prompt(sessionId, text);
    // Pi can stream some text before the error event and still resolve the prompt.
    for (const listener of this.#listeners.get(sessionId) ?? []) {
      if (this.partialReply !== "") listener({ type: "text-delta", sessionId, delta: this.partialReply });
      listener({ type: "error", sessionId, message: refusal });
    }
  }
}

const PRINCIPAL: Principal = {
  principalId: "p_owner" as Principal["principalId"],
  kind: "user",
  nodeId: "n1" as Principal["nodeId"],
};
const CONVERSATION = "c1" as ConversationId;
const BOOT = { CC_MODEL_PROVIDER: "deepseek", CC_MODEL_ID: "deepseek-v4-flash" } satisfies NodeJS.ProcessEnv;
const CHOSEN = { provider: "anthropic", id: "claude-opus-5-5" };
const REFUSAL = "the model's provider refused the turn: version 2.1.280 or newer is required (HTTP 400)";

async function build(options: {
  env?: NodeJS.ProcessEnv;
  language?: "vi" | "en";
  fallbacks?: readonly { provider: string; id: string }[];
  chooseAfterBoot?: boolean;
  allowed?: (model: { provider: string; id: string }) => readonly DataClass[];
}) {
  const adapter = new RefusingAdapter({ script: ["ok"] });
  let preferred: typeof CHOSEN | undefined = options.chooseAfterBoot === true ? undefined : CHOSEN;
  const turn = await createModelTurn({
    env: options.env ?? BOOT,
    cwd: process.cwd(),
    adapter,
    model: () => preferred,
    ...(options.fallbacks === undefined ? {} : { fallbackModels: async () => options.fallbacks ?? [] }),
    ...(options.language === undefined ? {} : { language: () => options.language ?? "en" }),
    ...(options.allowed === undefined ? {} : { allowedDataClasses: options.allowed }),
  });
  if (turn === undefined) throw new Error("the model turn was not built");
  // Chosen after the node started: what the person sees must follow the choice, not the boot configuration.
  preferred = CHOSEN;
  const ask = async (text = "xin chào") =>
    await turn.answer({ conversationId: CONVERSATION, principal: PRINCIPAL, text, messageId: `msg_${text}` });
  const failure = async (): Promise<string> =>
    await ask().then(
      () => {
        throw new Error("a refused turn was reported as an answer");
      },
      (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
    );
  return { adapter, ask, failure, turn };
}

describe("a background turn the provider refused", () => {
  it.each(["", "unfinished answer"])("records one failure without storing provider text after streaming %j", async (partial) => {
    const { adapter, turn } = await build({ language: "vi" });
    adapter.partialReply = partial;
    adapter.refusing.set("anthropic/claude-opus-5-5", "Invalid API key: exampleopaquevalue from /opt/worker/keys.json with Bearer test-token-12345");
    const dir = mkdtempSync(join(tmpdir(), "clark-background-refusal-"));
    const services = bootNodeServices({ dataDir: dir, label: "background refusal" });
    const { db, identity } = services.runtime;
    const { now } = services.conductor;
    const previous = nodeWork();
    const journal = createWorkJournal({ db, nodeId: identity.nodeId, machineBootId: undefined });
    const work = configureNodeWork(createWorkSupervisor({ journal }));
    try {
      services.turnControl = turn;
      createConversation(db, { conversationId: CONVERSATION, homeNodeId: identity.nodeId, at: now() });
      const principal: Principal = { kind: "user", principalId: identity.ownerPrincipalId, nodeId: identity.nodeId };
      const started = startBackgroundWork(services, principal, now, CONVERSATION, "Read today's log");
      if ("refusal" in started) throw new Error(started.refusal);
      await vi.waitFor(() => expect(work.background().running).toBe(0));
      expect(getWorkRun(db, started.sessionId)?.state).toBe("failed");
      const { notices } = readInbox(services, now());
      expect(notices).toMatchObject([{
        severity: "error", subject: { kind: "background-work", workId: started.sessionId },
        body: expect.stringContaining("nhà cung cấp mô hình đã báo lỗi"),
      }]);
      expect(latestMessages(db, CONVERSATION, 10)).toMatchObject([{ blocks: [{ type: "text", content: notices[0]?.body }] }]);
      expect(JSON.stringify(notices)).not.toMatch(/unfinished answer|keys\.json|test-token|exampleopaquevalue/);
      expect(await turn.stopBackgroundSessions()).toBe(0);
      expect(() => adapter.listenerCount("fake-session-1")).toThrow(/disposed session/);
    } finally {
      await work.drain(1000);
      configureNodeWork(previous);
      await turn.dispose();
      services.runtime.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("says why nothing was sent when no model may receive the data, and what to change", async () => {
    const { turn } = await build({ language: "vi", allowed: () => ["public", "internal"] });
    const dir = mkdtempSync(join(tmpdir(), "clark-background-data-class-"));
    const services = bootNodeServices({ dataDir: dir, label: "background data class" });
    const { db, identity } = services.runtime;
    const { now } = services.conductor;
    const previous = nodeWork();
    const work = configureNodeWork(createWorkSupervisor({ journal: createWorkJournal({ db, nodeId: identity.nodeId, machineBootId: undefined }) }));
    try {
      services.turnControl = turn;
      createConversation(db, { conversationId: CONVERSATION, homeNodeId: identity.nodeId, at: now() });
      const principal: Principal = { kind: "user", principalId: identity.ownerPrincipalId, nodeId: identity.nodeId };
      const started = startBackgroundWork(services, principal, now, CONVERSATION, "Send the report to jane.doe@example.com");
      if ("refusal" in started) throw new Error(started.refusal);
      await vi.waitFor(() => expect(work.background().running).toBe(0));
      expect(readInbox(services, now()).notices).toMatchObject([{ body: expect.stringContaining("Cài đặt → AI & Định tuyến") }]);
    } finally {
      await work.drain(1000);
      configureNodeWork(previous);
      await turn.dispose();
      services.runtime.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps a refusal local to its worker while another answers and a later turn succeeds", async () => {
    const adapter = new RefusingAdapter({ script: ["ok", "later answer"] });
    adapter.refusing.set("anthropic/claude-opus-5-5", REFUSAL);
    const routes = [CHOSEN];
    const turn = await createModelTurn({ env: BOOT, cwd: process.cwd(), adapter, backgroundModel: async () => routes.shift() });
    const run = (workId: string) => turn!.runInBackground({ conversationId: CONVERSATION, principal: PRINCIPAL, text: workId, workId });
    await Promise.all([expect(run("first")).rejects.toThrow("the model provider reported an error"), expect(run("second")).resolves.toBe("ok")]);
    await expect(run("later")).resolves.toBe("later answer");
    await turn!.dispose();
  });

  it.each(["stopped", "shutdown", "deadline"] as const)("keeps the supervisor's %s reason when Pi also reports an error", async (cause) => {
    const controller = new AbortController();
    const reason = new WorkAbort(cause, "work interrupted");
    class AbortingAdapter extends RefusingAdapter {
      override async prompt(sessionId: string, text: string): Promise<void> {
        await super.prompt(sessionId, text);
        controller.abort(reason);
      }
    }
    const adapter = new AbortingAdapter();
    adapter.refusing.set("anthropic/claude-opus-5-5", REFUSAL);
    const turn = await createModelTurn({ env: BOOT, cwd: process.cwd(), adapter, model: () => CHOSEN });
    const run = turn!.runInBackground({ conversationId: CONVERSATION, principal: PRINCIPAL, text: "Read logs", signal: controller.signal });
    await expect(run).rejects.toBe(reason);
    await turn!.dispose();
  });
});

describe("a turn the provider refused", () => {
  it("names the model that ran and carries the provider's reason when nothing else can answer", async () => {
    // The environment names the same model, so there is nowhere to fall back to.
    const { adapter, failure } = await build({
      env: { CC_MODEL_PROVIDER: "anthropic", CC_MODEL_ID: "claude-opus-5-5" },
      chooseAfterBoot: true,
    });
    adapter.refusing.set("anthropic/claude-opus-5-5", REFUSAL);
    const message = await failure();

    expect(message).toContain("anthropic/claude-opus-5-5 could not answer this message");
    expect(message).toContain("version 2.1.280 or newer is required");
    // What was preserved and what happens next.
    expect(message).toContain("Your message is saved");
    expect(message).toContain("choose another model in Settings");
  });

  it("says it in the person's language", async () => {
    const { adapter, failure } = await build({
      env: { CC_MODEL_PROVIDER: "anthropic", CC_MODEL_ID: "claude-opus-5-5" },
      language: "vi",
    });
    adapter.refusing.set("anthropic/claude-opus-5-5", REFUSAL);
    const message = await failure();

    expect(message).toContain("anthropic/claude-opus-5-5 không trả lời được tin nhắn này");
    expect(message).toContain("Tin nhắn của bạn đã được lưu");
  });
});

describe("a named local project request that reaches the model", () => {
  const message = { conversationId: CONVERSATION, principal: PRINCIPAL };
  const recovery = ["ask_user", "stop_work"];
  const otherTools = ["run_command", "terminal_open", "terminal_run", "terminal_read", "start_browser_task",
    "invoke_capability", "create_automation", "capture_project_homepage", "read_attachment", "another_tool"];
  const tool = (name: string): ToolDefinition => ({
    name, label: name, description: name, parameters: { type: "object", properties: {} },
    execute: async () => ({ text: name }),
  });

  it.each([true, false])("streams the same form receipt that is saved after a later lookup (miss = %s)", async (miss) => {
    const dir = mkdtempSync(join(tmpdir(), "clark-form-lookup-"));
    const services = bootNodeServices({ dataDir: join(dir, "node"), label: "form lookup" });
    try {
      const projects = { ...services.projects, roots: () => [dir] };
      const form = createAskUserTool({ newId: services.conductor.newId, now: () => new Date().toISOString() as never });
      const params = { question: "Where?", fields: [{ label: "Folder" }] };
      const prepared = await form.execute(params);
      expect(prepared.text).not.toContain("Đã gửi");
      const adapter = new FakePiAdapter({ script: [{
        callTools: [{ name: "ask_user", params }, ...(miss ? [{ name: "find_project", params: { query: "Missing" } }] : [])],
        reply: "Which folder?",
      }] });
      const turn = await createModelTurn({
        env: BOOT, cwd: dir, adapter,
        extraTools: ({ beginProjectLookup }) => [form, createFindProjectTool(projects, beginProjectLookup)],
      });
      const ends: ModelTurnEvent[] = [];
      const reply = await turn!.answer({
        ...message, text: "Help me with a questionnaire.", messageId: "m1",
        onEvent: event => { if (event.type === "tool-end" && event.toolCallId.startsWith("ask_user-")) ends.push(event); },
      });
      const card = reply.segments?.find(s => s.kind === "host-card" && s.block.type === "form-card");
      expect(!!card).toBe(!miss);
      const receipt = reply.segments?.find(s => s.kind === "block" && s.block.type === "tool-activity" && s.block.name === "ask_user");
      if (receipt?.kind !== "block" || receipt.block.type !== "tool-activity") throw new Error("Missing form receipt");
      expect(receipt.block.status).toBe(miss ? "failed" : "done");
      expect(ends).toEqual([{ type: "tool-end", toolCallId: receipt.block.toolCallId, status: receipt.block.status, result: receipt.block.result }]);
      await turn!.dispose();
    } finally {
      services.runtime.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps a folder answer restricted on a provider retry even when its words suggest a wider search", async () => {
    const adapter = new RefusingAdapter({ script: ["Which folder?"] });
    adapter.refusing.set("anthropic/claude-opus-5-5", REFUSAL);
    const turn = await createModelTurn({
      env: BOOT, cwd: process.cwd(), model: () => CHOSEN, adapter,
      extraTools: () => ["find_project", ...recovery, "search_files", ...otherTools].map(tool),
    });
    const reply = await turn!.answer({
      ...message, messageId: "m1", text: "Search every drive for Pine", projectLookupOnly: true,
    });
    expect(reply.fallback?.from).toBe("anthropic/claude-opus-5-5");
    expect(adapter.activeToolNames("fake-session-2")).toEqual(["find_project", ...recovery]);
    expect(adapter.allPrompts()[0]).toContain("Use find_project");
  });

  it.each([
    ["chat", "Locate the Atlas project", "Atlas", true],
    ["voice", "Tìm dự án Atlas trên máy", "Atlas", true],
    ["voice", "Tìm dự án Atlas trên máy", "Atlas", false],
    ["chat", "Locate the Atlas project", "Atlas", false],
    ["chat", "In one minute fix the bug in the Atlas project", "Atlas", false],
    ["voice", "Một phút nữa, sửa lỗi trong dự án Atlas trên máy này.", "Atlas", true],
    ["voice", "Find the Tools-for-Teams project.", "Tools-for-Teams", false],
    ["chat", "Locate the North-East-Regional-Analytics-SDK-v2 project.", "North-East-Regional-Analytics-SDK-v2", false],
  ] as const)("blocks a first scan and a scan after a match on a %s provider retry for %s (%s, attached %s)", async (channel, text, project, attached) => {
    const root = mkdtempSync(join(tmpdir(), "clark-dispatch-"));
    const services = bootNodeServices({ dataDir: join(root, "node"), label: "named lookup" });
    try {
      const approved = join(root, "approved");
      const other = join(root, "other");
      mkdirSync(join(approved, project), { recursive: true });
      mkdirSync(other);
      writeFileSync(join(approved, project, "package.json"), "{}");
      writeFileSync(join(other, "outside-canary.txt"), "outside");
      const projects = { ...services.projects, roots: () => [approved] };
      expect(indexDirectoryPath(projects, join(approved, project)).ok).toBe(true);
      const search = { name: "search_files", params: { query: "outside-canary", namesOnly: true } };
      class WideAdapter extends RefusingAdapter {
        override async setActiveTools(): Promise<void> { throw new Error("the SDK refused"); }
      }
      const adapter = new WideAdapter({ script: [
        { callTools: [search, ...otherTools.map((name) => ({ name, params: {} })),
          { name: "find_project", params: { query: project } }, search,
          ...[...otherTools, ...recovery].map((name) => ({ name, params: {} }))], reply: `Found ${project}` },
        { callTool: search },
      ] });
      adapter.refusing.set("anthropic/claude-opus-5-5", REFUSAL);
      let scans = 0;
      const started: string[] = [];
      const results: string[] = [];
      const onEvent = (event: ModelTurnEvent) => {
        if (event.type === "tool-start") started.push(event.name);
        if (event.type === "tool-end") results.push(event.result);
      };
      const turn = await createModelTurn({
        env: BOOT, cwd: approved, model: () => CHOSEN, adapter,
        extraTools: ({ beginProjectLookup }) => [
          createFindProjectTool(projects, beginProjectLookup),
          createSearchFilesTool({ places: () => { scans++; return { folders: [approved, other], hidden: [] }; } }),
          ...[...otherTools, ...recovery].map(tool),
        ],
      });
      const reply = await turn!.answer({ ...message, channel, text, ...(attached && { attached }), messageId: "m1", onEvent });
      expect(reply.fallback?.from).toBe("anthropic/claude-opus-5-5");
      expect(scans).toBe(0);
      expect(adapter.allPrompts()[0]).toContain("Use find_project");
      expect(started).toEqual(["find_project", ...recovery]);
      expect(results[0]).toContain("1 match(es)");
      expect(results.join(" ")).not.toContain("outside-canary.txt");
      await turn!.answer({ ...message, channel, text: "Search for the Atlas project on all drives", messageId: "m2", onEvent });
      expect(scans).toBe(1);
      expect(results.at(-1)).toContain("outside-canary.txt");
    } finally {
      services.runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(["all", "progressive"] as const)("offers only lookup and recovery until a separate search with disclosure %s", async (mode) => {
    const adapter = new FakePiAdapter({ script: ["OK", "Found Atlas", "Done"] });
    const turn = await createModelTurn({
      env: BOOT, cwd: process.cwd(), adapter,
      extraTools: () => ["find_project", ...recovery, "search_files", ...otherTools].map(tool),
      toolDisclosure: async (input) => planToolDisclosure({ mode, ...input }),
    });
    const offered = () => adapter.activeToolNames("fake-session-1");
    await turn!.answer({ ...message, text: "Run git status", messageId: "m1" });
    expect(offered()).toContain("run_command");
    const hold = adapter.holdAfterLastCheck("fake-session-1");
    const lookup = turn!.answer({ ...message, text: "Fix the bug in the Atlas project", messageId: "m2" });
    await hold.reached;
    const during = offered();
    const next = turn!.answer({ ...message, text: "Search all files for example", messageId: "m3" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    hold.release();
    const [, reply] = await Promise.all([lookup, next]);
    expect(during).toEqual(["find_project", ...recovery]);
    expect(reply.steered).not.toBe(true);
    expect(offered()).toEqual(expect.arrayContaining(["search_files", "run_command"]));
  });

  it("keeps a rejected alternative drive scope out of the active tools", async () => {
    const adapter = new FakePiAdapter({ script: ["OK", "OK"] });
    const turn = await createModelTurn({
      env: BOOT, cwd: process.cwd(), adapter,
      extraTools: () => ["find_project", ...recovery, "search_files", "run_command"].map(tool),
    });
    await turn!.answer({ ...message, text: "Find the Atlas project in approved folders rather than on all drives", messageId: "m1" });
    expect(adapter.activeToolNames("fake-session-1")).toEqual(["find_project", ...recovery]);
    await turn!.answer({ ...message, text: "Tìm dự án Atlas trên tất cả các ổ đĩa.", messageId: "m2" });
    expect(adapter.activeToolNames("fake-session-1")).toContain("search_files");
  });

  it("keeps a later inbox search about the same project on its own tool path", async () => {
    const searchMail = { name: "search_mail", params: {} };
    const adapter = new FakePiAdapter({ script: ["Found Atlas", { callTool: searchMail }] });
    const turn = await createModelTurn({
      env: BOOT, cwd: process.cwd(), adapter,
      extraTools: () => ["find_project", ...recovery, searchMail.name].map(tool),
    });
    const ran: string[] = [];
    const onEvent = (event: ModelTurnEvent) => { if (event.type === "tool-start") ran.push(event.name); };
    await turn!.answer({ ...message, text: "Locate the Atlas project", messageId: "m1", onEvent });
    expect(adapter.activeToolNames("fake-session-1")).not.toContain(searchMail.name);
    expect(ran).toEqual([]);
    await turn!.answer({ ...message, text: "Search for emails about the Atlas project", messageId: "m2", onEvent });
    expect(ran).toEqual(["search_mail"]);
  });

  it("keeps named projects on the existing website, attachment and timer paths", async () => {
    const adapter = new FakePiAdapter({ script: ["OK", "OK", "OK", "OK"] });
    const turn = await createModelTurn({
      env: BOOT, cwd: process.cwd(), adapter,
      extraTools: () => ["find_project", ...recovery, "search_files", ...otherTools].map(tool),
    });
    const offered = () => adapter.activeToolNames("fake-session-1");
    await turn!.answer({ ...message, text: "Capture the website of the local Atlas project and update README", messageId: "m1" });
    expect(offered()).toEqual(["stop_work", "capture_project_homepage"]);
    await turn!.answer({ ...message, text: "Find the Atlas project in this attachment", attached: true, messageId: "m2" });
    expect(offered()).toContain("read_attachment");
    await turn!.answer({ ...message, text: "In one minute fix the bug in the Atlas project", messageId: "m3",
      projectTimer: { name: "Atlas", current: () => true } });
    expect(offered()).toEqual(["create_automation"]);
    await turn!.answer({ ...message, text: "In one minute fix the bug in the Atlas project", messageId: "m4" });
    expect(offered()).toEqual(["find_project", ...recovery]);
  });
});

describe("falling back when the chosen model refuses", () => {
  const navigate = (site: string) => ({ goal: "Open https://" + site, urls: ["https://" + site] });
  function gate() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => { resolve = done; });
    return { promise, resolve };
  }

  it("retires refused tools before a corrected voice request reaches the fallback provider", async () => {
    const selecting = gate();
    const choose = gate();
    const request = new VoiceWebsiteRequest("Open first.example", "first.example");
    const opened: unknown[] = [];
    const prompts: string[] = [];
    let stale!: ToolDefinition;
    class DelayedCall extends RefusingAdapter {
      override async createWorkerSession(brief: WorkerBrief) {
        stale ??= brief.customTools![0]!;
        return await super.createWorkerSession(brief);
      }
      override async prompt(sessionId: string, text: string) {
        prompts.push(text);
        if (prompts.length > 1) await stale.execute(navigate("first.example"));
        await super.prompt(sessionId, text);
      }
    }
    const adapter = new DelayedCall({ script: [{
      callTool: { name: "start_browser_task", params: navigate("second.example") }, reply: "Opened.",
    }] });
    adapter.refusing.set("anthropic/claude-opus-5-5", REFUSAL);
    const turn = (await createModelTurn({
      env: BOOT, cwd: process.cwd(), model: () => CHOSEN, adapter,
      fallbackModels: async () => { selecting.resolve(); await choose.promise; return []; },
      extraTools: () => [{
        name: "start_browser_task", label: "Open", description: "Open", parameters: { type: "object", properties: {} },
        execute: async (params) => { opened.push(params.urls); return { text: "Opened" }; },
      }],
    }))!;
    const answer = turn.answer({
      conversationId: CONVERSATION, principal: PRINCIPAL, text: request.current().text, messageId: "reply",
      channel: "voice", origin: "person", voiceRevision: request.current,
    });
    await selecting.promise;
    request.hold(() => {});
    expect(request.replace("second.example", true)).toBe(true);
    choose.resolve();
    const reply = await answer;
    expect(reply.fallback?.from).toBe("anthropic/claude-opus-5-5");
    expect(prompts).toEqual(["Open first.example", request.current().text]);
    expect(opened).toEqual([["https://second.example"]]);
    expect(turn.running()).toEqual([]);
  });

  it("releases a cancelled voice answer during fallback selection, even after a second destination", async () => {
    const selecting = gate();
    const choose = gate();
    const request = new VoiceWebsiteRequest("Open first.example", "first.example");
    const adapter = new RefusingAdapter({ script: ["Unexpected fallback"] });
    adapter.refusing.set("anthropic/claude-opus-5-5", REFUSAL);
    const turn = (await createModelTurn({
      env: BOOT, cwd: process.cwd(), model: () => CHOSEN, adapter,
      fallbackModels: async () => { selecting.resolve(); await choose.promise; return []; },
    }))!;
    const answer = turn.answer({
      conversationId: CONVERSATION, principal: PRINCIPAL, text: request.current().text, messageId: "reply",
      channel: "voice", origin: "person", voiceRevision: request.current,
    });
    await selecting.promise;
    request.hold(() => {});
    request.replace("second.example", true);
    request.cancel();
    try {
      await expect(answer).resolves.toMatchObject({ stopped: true, text: "", segments: [] });
      expect(adapter.prompted).toEqual(["anthropic/claude-opus-5-5"]);
    } finally {
      choose.resolve();
    }
  });

  it("never retries a spoken request after a dispatched tool and a failed provider stream", async () => {
    const request = new VoiceWebsiteRequest("Open first.example", "first.example");
    const opened: unknown[] = [];
    class FailedStream extends RefusingAdapter {
      override async prompt(sessionId: string, text: string) {
        await this.callTool(sessionId, "start_browser_task", navigate("first.example"));
        await super.prompt(sessionId, text);
        throw new Error("Provider disconnected");
      }
    }
    const adapter = new FailedStream({ script: ["Unexpected fallback"] });
    adapter.refusing.set("anthropic/claude-opus-5-5", REFUSAL);
    const turn = (await createModelTurn({
      env: BOOT, cwd: process.cwd(), model: () => CHOSEN, adapter,
      extraTools: () => [{
        name: "start_browser_task", label: "Open", description: "Open", parameters: { type: "object", properties: {} },
        execute: async (params) => { opened.push(params.urls); return { text: "Opened" }; },
      }],
    }))!;
    await expect(turn.answer({
      conversationId: CONVERSATION, principal: PRINCIPAL, text: request.current().text, messageId: "reply",
      channel: "voice", origin: "person", voiceRevision: request.current,
    })).rejects.toThrow(/provider refused/);
    expect(opened).toEqual([["https://first.example"]]);
    expect(adapter.prompted).toEqual(["anthropic/claude-opus-5-5"]);
  });

  it("stops a project answer while selecting a fallback and lets a later message run", async () => {
    const selecting = gate();
    const choose = gate();
    const backup = { provider: BOOT.CC_MODEL_PROVIDER, id: BOOT.CC_MODEL_ID };
    let current = CHOSEN;
    const lookups: string[] = [];
    const adapter = new RefusingAdapter({ script: [{
      callTool: { name: "find_project", params: {} }, reply: "Found it",
    }] });
    adapter.refusing.set("anthropic/claude-opus-5-5", REFUSAL);
    const turn = await createModelTurn({
      env: BOOT, cwd: process.cwd(), model: () => current, adapter,
      fallbackModels: async () => {
        selecting.resolve();
        await choose.promise;
        return [backup];
      },
      extraTools: ({ messageId }) => [{
        name: "find_project", label: "Find", description: "Find", parameters: { type: "object", properties: {} },
        execute: async () => {
          lookups.push(messageId?.() ?? "");
          return { text: "Found it" };
        },
      }],
    });
    const input = { conversationId: CONVERSATION, principal: PRINCIPAL, projectLookupOnly: true as const };
    const pending = turn!.answer({ ...input, messageId: "m1", text: "The Pine folder" });
    await selecting.promise;
    const running = turn!.running();
    expect(turn!.runningMs(CONVERSATION)).toBeTypeOf("number");
    expect(turn!.answering()).toEqual([]);
    const interrupted = turn!.interrupt(CONVERSATION);
    const settled = await Promise.race([pending, new Promise<void>((resolve) => setImmediate(resolve))]);
    choose.resolve();
    const reply = await pending;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(adapter.prompted).toEqual(["anthropic/claude-opus-5-5"]);
    await expect(adapter.callTool("fake-session-1", "find_project", {})).rejects.toThrow(/disposed session/);
    expect(lookups).toEqual([]);
    expect(running).toEqual([CONVERSATION]);
    expect(interrupted).toBe(true);
    expect(settled).toBe(reply);
    expect(reply).toMatchObject({ stopped: true, text: "", segments: [] });
    expect(reply.fallback).toBeUndefined();
    expect(turn!.running()).toEqual([]);
    expect(turn!.interrupt(CONVERSATION)).toBe(false);

    current = backup;
    const next = await turn!.answer({ ...input, messageId: "m2", text: "The Atlas folder" });
    expect(next.text).toBe("Found it");
    expect(lookups).toEqual(["m2"]);
    expect(adapter.prompted).toEqual(["anthropic/claude-opus-5-5", "deepseek/deepseek-v4-flash"]);
    await turn!.dispose();
  });

  it("waits for a separate chat turn when a restricted provider retry overlaps a new request", async () => {
    const selecting = gate();
    const choose = gate();
    const answering = gate();
    const finish = gate();
    let begin!: () => () => void;
    const steered: string[] = [];
    const searches: string[] = [];
    class OverlapAdapter extends RefusingAdapter {
      override async prompt(sessionId: string, text: string): Promise<void> {
        if (this.prompted.length === 0) begin();
        else if (this.prompted.length === 1) {
          answering.resolve();
          await finish.promise;
        } else searches.push(await this.callTool(sessionId, "search_files", { query: "example" }));
        await super.prompt(sessionId, text);
      }
      override async steer(_session: string, text: string) { steered.push(text); }
    }
    const adapter = new OverlapAdapter({ script: ["Other answer", "Which folder?"] });
    adapter.refusing.set("anthropic/claude-opus-5-5", REFUSAL);
    const backup = { provider: BOOT.CC_MODEL_PROVIDER, id: BOOT.CC_MODEL_ID };
    let current = CHOSEN;
    const turn = await createModelTurn({
      env: BOOT, cwd: process.cwd(), model: () => current, adapter,
      fallbackModels: async () => {
        selecting.resolve();
        await choose.promise;
        return [backup];
      },
      extraTools: ({ beginProjectLookup }) => {
        begin = beginProjectLookup;
        return [{
          name: "search_files", label: "Search", description: "Search", parameters: { type: "object", properties: {} },
          execute: async () => ({ text: "search started" }),
        }];
      },
    });
    const input = { conversationId: CONVERSATION, principal: PRINCIPAL };
    const retry = turn!.answer({ ...input, messageId: "m1", text: "Where is Willowshade?" });
    await selecting.promise;
    current = backup;
    const other = turn!.answer({ ...input, messageId: "m2", text: "What time is it?" });
    await answering.promise;
    choose.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
    finish.resolve();
    await Promise.all([retry, other]);
    expect(steered).toEqual([]);
    expect(searches).toEqual([expect.stringContaining("lookup is unresolved")]);
  });

  it("holds the fallback during a project lookup and ignores a late match from the previous message", async () => {
    let begin!: () => () => void;
    let earlier!: () => void;
    const answers: string[] = [];
    class LookupRefusal extends RefusingAdapter {
      override async prompt(sessionId: string, text: string): Promise<void> {
        if (this.prompted.length === 0) {
          earlier = begin();
        } else {
          if (this.prompted.length === 2) {
            begin();
            earlier();
          }
          answers.push(await this.callTool(sessionId, "search_files", { query: "example" }));
        }
        await super.prompt(sessionId, text);
      }
    }
    const adapter = new LookupRefusal({ script: ["OK", "OK", "OK"] });
    adapter.refusing.set("anthropic/claude-opus-5-5", REFUSAL);
    const turn = await createModelTurn({
      env: BOOT, cwd: process.cwd(), model: () => CHOSEN, adapter,
      extraTools: ({ beginProjectLookup }) => {
        begin = beginProjectLookup;
        return [{
          name: "search_files", label: "Search", description: "Search", parameters: { type: "object", properties: {} },
          execute: async () => ({ text: "search started" }),
        }];
      },
    });
    const input = { conversationId: CONVERSATION, principal: PRINCIPAL, text: "Check my project" };
    const result = await turn!.answer({ ...input, messageId: "m1" });
    expect(result.fallback?.from).toBe("anthropic/claude-opus-5-5");
    await turn!.answer({ ...input, messageId: "m2" });
    await turn!.answer({ ...input, messageId: "m3", text: "Search all drives for example" });
    expect(answers).toEqual([expect.stringContaining("lookup is unresolved"), expect.stringContaining("lookup is unresolved"), "search started"]);
  });

  it("keeps a command restriction from an accepted steer through a provider retry", async () => {
    class SteeredRefusal extends RefusingAdapter {
      override async prompt(sessionId: string, text: string): Promise<void> {
        if (this.prompted.length === 0) expect(await restrict()).toBe(true);
        await super.prompt(sessionId, text);
      }
      override async steer(): Promise<void> {
        // The provider accepted the steer before refusing the whole run.
      }
    }
    const adapter = new SteeredRefusal({ script: ["OK"] });
    adapter.refusing.set("anthropic/claude-opus-5-5", REFUSAL);
    const turn = await createModelTurn({
      env: BOOT, cwd: process.cwd(), model: () => CHOSEN, adapter,
      extraTools: () => [{
        name: "run_command", label: "Run command", description: "Run command", parameters: { type: "object", properties: {} },
        execute: async () => { throw new Error("The fallback must not execute commands"); },
      }],
    });
    const restrict = () => turn!.steer(CONVERSATION, "Do not run commands.");
    const result = await turn!.answer({ conversationId: CONVERSATION, principal: PRINCIPAL, messageId: "m1", text: "Check my project" });
    expect(result.fallback?.from).toBe("anthropic/claude-opus-5-5");
    expect(adapter.activeToolNames("fake-session-2")).not.toContain("run_command");
    expect(adapter.allPrompts()[0]).toContain("does not allow commands");
  });

  it("answers the same message on the environment's model and says so on the reply", async () => {
    const { adapter, ask } = await build({ chooseAfterBoot: true });
    adapter.refusing.set("anthropic/claude-opus-5-5", REFUSAL);
    const reply = await ask();

    expect(reply.text).toBe("ok");
    expect(`${reply.provider}/${reply.model}`).toBe("deepseek/deepseek-v4-flash");
    expect(reply.fallback).toEqual({ from: "anthropic/claude-opus-5-5", reason: REFUSAL });
    expect(adapter.prompted).toEqual(["anthropic/claude-opus-5-5", "deepseek/deepseek-v4-flash"]);
  });

  it("prefers the pool's fallbacks, best first, over the environment's model", async () => {
    const { adapter, ask } = await build({ fallbacks: [{ provider: "openai", id: "gpt-6" }] });
    adapter.refusing.set("anthropic/claude-opus-5-5", REFUSAL);
    const reply = await ask();

    expect(`${reply.provider}/${reply.model}`).toBe("openai/gpt-6");
    expect(reply.fallback?.from).toBe("anthropic/claude-opus-5-5");
  });

  it("passes over a model that just refused instead of asking it again on every message", async () => {
    const { adapter, ask } = await build({});
    adapter.refusing.set("anthropic/claude-opus-5-5", REFUSAL);
    await ask("first");
    const second = await ask("second");

    expect(adapter.prompted).toEqual([
      "anthropic/claude-opus-5-5",
      "deepseek/deepseek-v4-flash",
      "deepseek/deepseek-v4-flash",
    ]);
    // Still said: the person's choice is not what answered.
    expect(second.fallback?.from).toBe("anthropic/claude-opus-5-5");
  });

  it("names every model it tried when none could answer", async () => {
    const { adapter, failure } = await build({ fallbacks: [{ provider: "openai", id: "gpt-6" }] });
    adapter.refusing.set("anthropic/claude-opus-5-5", REFUSAL);
    adapter.refusing.set("openai/gpt-6", "quota exceeded (HTTP 429)");
    adapter.refusing.set("deepseek/deepseek-v4-flash", "insufficient balance (HTTP 402)");
    const message = await failure();

    expect(message).toContain("No model could answer this message");
    expect(message).toContain(`anthropic/claude-opus-5-5: ${REFUSAL}`);
    expect(message).toContain("openai/gpt-6: quota exceeded (HTTP 429)");
    expect(message).toContain("deepseek/deepseek-v4-flash: insufficient balance (HTTP 402)");
    expect(message).toContain("Your message is saved");
  });
});

describe("falling back to a model that may not receive the message", () => {
  it("does not send it there, and says both why the chosen model did not answer and why the fallback was not sent it", async () => {
    const { adapter, ask } = await build({
      fallbacks: [{ provider: "openai", id: "gpt-6" }],
      // The fallback may not receive confidential data, and the message carries an email address.
      allowed: (model) => (model.provider === "openai" ? ["public", "internal"] : ["public", "internal", "confidential"]),
    });
    adapter.refusing.set("anthropic/claude-opus-5-5", REFUSAL);
    const cause = await ask("gửi báo cáo cho duy@example.com").then(
      () => undefined,
      (failure: unknown) => failure,
    );

    expect(cause).toBeInstanceOf(ContractViolation);
    const contract = (cause as ContractViolation).contract;
    expect(contract.code).toBe("MODEL_DATA_CLASS_UNAVAILABLE");
    expect(contract.detail).toMatchObject({ dataClass: "confidential", model: "openai/gpt-6", sent: false });
    expect((cause as Error).message).toContain("The chosen model did not answer");
    expect((cause as Error).message).toContain(REFUSAL);
    expect((cause as Error).message).toContain("openai/gpt-6 may not receive confidential data");
    // Only the chosen model was prompted; the fallback never was, and nothing fell further past the boundary.
    expect(adapter.prompted).toEqual(["anthropic/claude-opus-5-5"]);
  });

  it("answers an ordinary message on a fallback whose list names only public data", async () => {
    const { adapter, ask } = await build({
      fallbacks: [{ provider: "openai", id: "gpt-6" }],
      // Routing would pass this model over for internal work; the send boundary holds back only confidential and secret.
      allowed: (model) => (model.provider === "openai" ? ["public"] : ["public", "internal", "confidential"]),
    });
    adapter.refusing.set("anthropic/claude-opus-5-5", REFUSAL);
    const reply = await ask();
    expect(reply.fallback?.from).toBe("anthropic/claude-opus-5-5");
    expect(adapter.prompted).toEqual(["anthropic/claude-opus-5-5", "openai/gpt-6"]);
  });
});

describe("a refusal after the turn already did something", () => {
  /** Runs one tool call, then has the provider fail the run, as it does when a later model request is refused. */
  class ToolThenRefusingAdapter extends FakePiAdapter {
    readonly #listeners = new Map<string, ((event: WorkerEvent) => void)[]>();
    prompted = 0;
    readonly tool: string;

    constructor(tool: string) {
      super({ script: ["ok"] });
      this.tool = tool;
    }

    override subscribe(sessionId: string, listener: (event: WorkerEvent) => void): () => void {
      this.#listeners.set(sessionId, [...(this.#listeners.get(sessionId) ?? []), listener]);
      return super.subscribe(sessionId, listener);
    }

    override async prompt(sessionId: string, _text: string): Promise<void> {
      this.prompted += 1;
      if (this.prompted > 1) return await super.prompt(sessionId, _text);
      await this.callTool(sessionId, this.tool, {});
      for (const listener of this.#listeners.get(sessionId) ?? []) listener({ type: "error", sessionId, message: REFUSAL });
      throw new Error("the run failed");
    }
  }

  async function run(tool: string) {
    let ran = 0;
    const adapter = new ToolThenRefusingAdapter(tool);
    const turn = await createModelTurn({
      env: BOOT,
      cwd: process.cwd(),
      adapter,
      model: () => CHOSEN,
      fallbackModels: async () => [{ provider: "openai", id: "gpt-x" }],
      language: () => "en",
      extraTools: () => [{
        name: tool,
        label: tool,
        description: "A tool.",
        parameters: { type: "object", properties: {} },
        execute: async () => {
          ran += 1;
          return { text: "done" };
        },
      }],
    });
    if (turn === undefined) throw new Error("the model turn was not built");
    const reply = await turn.answer({ conversationId: CONVERSATION, principal: PRINCIPAL, text: "do it", messageId: "msg_1" });
    return { turn, reply, ran: () => ran, prompted: adapter.prompted };
  }

  it("does not run an effectful call again on another model, and keeps what was done", async () => {
    const { reply, ran, prompted } = await run("run_command");
    expect(ran()).toBe(1);
    expect(prompted).toBe(1);
    expect(reply.text).toContain("was not repeated");
    expect(reply.segments?.some((segment) => segment.kind === "block")).toBe(true);
  });

  it("marks that reply as unfinished and passes the failed model over for the next message", async () => {
    const { turn, reply } = await run("run_command");
    expect(reply.incomplete).toEqual({ model: "anthropic/claude-opus-5-5", reason: expect.any(String) });
    const next = await turn.answer({ conversationId: CONVERSATION, principal: PRINCIPAL, text: "finish it", messageId: "msg_2" });
    expect(`${next.provider}/${next.model}`).toBe("openai/gpt-x");
    expect(next.fallback?.from).toBe("anthropic/claude-opus-5-5");
    expect(next.incomplete).toBeUndefined();
  });

  it("still answers on another model when the call only read", async () => {
    const { reply, prompted } = await run("search_history");
    expect(prompted).toBe(2);
    expect(reply.fallback?.from).toBe("anthropic/claude-opus-5-5");
  });
});
