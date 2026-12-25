import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { codingAgentRunDetailSchema, codingAgentsResponseSchema, type CodingAgentActivityEntry } from "@clarkcant/contracts";
import { confinement, setConfinementForTests } from "@clarkcant/execution-supervisor";
import { afterEach, describe, expect, it } from "vitest";

import { trackedTests } from "../../../tools/test-cleanup.ts";
import { taskWorkSource } from "../src/bootstrap/runtime-bootstrap.ts";
import { answerSpokenQuestion } from "../src/bootstrap/voice-bootstrap.ts";
import { agentEnvironment } from "../src/coding-agents/agent-process.ts";
import { agy, literalPrompt } from "../src/coding-agents/agy.ts";
import { agentNamed, agentsNamedIn, CODING_AGENTS } from "../src/coding-agents/discovery.ts";
import type { AgentLaunch, AgentPlanStep, AgentQuestion, AgentToolUpdate } from "../src/coding-agents/protocol.ts";
import { pendingForConversation } from "../src/interactions.ts";
import { interactionDepsFor } from "../src/routes/conversations.ts";
import { cancellableWork, workStopTarget } from "../src/work-stop-target.ts";
import { configureNodeWork, createWorkSupervisor, nodeWork, type WorkSupervisor } from "../src/work-supervisor.ts";
import { agentNode, conversationId, until, type AgentNode } from "./fixtures/coding-agents/node.ts";

/**
 * Antigravity (`agy acp`): what the adapter makes of its messages, and work handed to it end to end on a real node with
 * a stand-in program that speaks as release 1.6.4 was seen to. No model is ever asked anything.
 */
/** For the tests that start a node: its cleanup waits for them. */
const { it: onNode, settled } = trackedTests(60_000);

const launch: AgentLaunch = { cwd: "/copy", prompt: "fix it", posture: "restricted", mode: "write", sessionId: "unused" };
const tick = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });
const usage = { inputTokens: 100, outputTokens: 10, totalTokens: 110 };

/** A session without a process: what it sends, what the host hears, and a way to answer it. */
async function session(over: Partial<AgentLaunch> = {}) {
  const sent: Record<string, unknown>[] = [];
  const questions: AgentQuestion[] = [];
  const seen = { finished: false, refused: 0, wondered: [] as string[], said: [] as string[], used: [] as AgentToolUpdate[], plans: [] as AgentPlanStep[][] };
  const opened = agy.open({ ...launch, ...over }, {
    send: (message) => { sent.push(message); }, finish: () => { seen.finished = true; },
  }, {
    session: () => undefined, said: (words) => { seen.said.push(words); }, refused: () => { seen.refused += 1; },
    used: (update) => { seen.used.push(update); }, planned: (steps) => { seen.plans.push([...steps]); },
    wondered: (question) => { seen.wondered.push(question); },
    ask: (question) => { questions.push(question); return Promise.resolve(true); },
  });
  const receive = async (message: Record<string, unknown>): Promise<void> => {
    opened.receive({ jsonrpc: "2.0", ...message });
    await tick();
  };
  const last = (method: string): Record<string, unknown> | undefined => sent.filter((message) => message.method === method).at(-1);
  const answer = (method: string, result: Record<string, unknown>): Promise<void> => receive({ id: last(method)?.id, result });
  const update = (fields: Record<string, unknown>): Promise<void> => receive({ method: "session/update", params: { sessionId: "s1", update: fields } });
  const say = (text: string, messageId = "step-1"): Promise<void> => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text }, messageId });
  opened.begin();
  await answer("initialize", { protocolVersion: 1, agentInfo: { version: "1.6.4" } });
  await answer("session/new", { sessionId: "s1" });
  if (last("session/set_mode") !== undefined) await answer("session/set_mode", {});
  return { opened, sent, questions, seen, receive, last, answer, update, say };
}

describe("what Antigravity is sent", () => {
  it("is started without questions only where it may go free, and never to review", () => {
    expect(agy.argv({ ...launch, posture: "full-access" })).toEqual(["acp", "--dangerously-skip-permissions"]);
    expect(agy.argv({ ...launch, posture: "own-copy" })).toEqual(["acp", "--dangerously-skip-permissions"]);
    expect(agy.argv(launch)).toEqual(["acp"]);
    expect(agy.argv({ ...launch, posture: "full-access", mode: "review" })).toEqual(["acp"]);
  });

  it("is offered no file or terminal of the client, and asked to ask where the run is limited", async () => {
    const { sent, last } = await session();
    expect(sent.map(({ method }) => method)).toEqual(["initialize", "session/new", "session/set_mode", "session/prompt"]);
    expect(new Set(sent.map(({ jsonrpc }) => jsonrpc))).toEqual(new Set(["2.0"]));
    expect(last("initialize")?.params).toMatchObject({ clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
    expect(last("session/new")?.params).toEqual({ cwd: "/copy", mcpServers: [] });
    expect(last("session/set_mode")?.params).toEqual({ sessionId: "s1", modeId: "default" });
    const free = await session({ posture: "full-access" });
    expect(free.sent.map(({ method }) => method)).toEqual(["initialize", "session/new", "session/prompt"]);
  });

  it.each([
    ["/goal fix it", "\u2060/goal fix it"],
    ["do not /schedule, and keep /plan.", "do not \u2060/schedule, and keep \u2060/plan."],
    ["+ /teamwork-preview\n", "+ \u2060/teamwork-preview\n"],
    ["edit src/plan.ts, /plan.md, /etc/hosts and a/b", "edit src/plan.ts, /plan.md, /etc/hosts and a/b"],
  ])("keeps a word after a slash from being read as its command: %j", (words, sentAs) => {
    expect(literalPrompt(words)).toBe(sentAs);
  });
});

describe("how an Antigravity turn ends", () => {
  it("goes on under guidance until the turn that took it over is answered", async () => {
    const { opened, seen, last, receive, say } = await session();
    const first = last("session/prompt")?.id;
    await say("Reading.");
    const steered = opened.steer("Add a test as well.");
    const second = last("session/prompt")?.id;
    expect(second).not.toBe(first);
    await receive({ id: first, result: { stopReason: "end_turn" } });
    await expect(steered).resolves.toBe("accepted");
    expect(seen.finished).toBe(false);
    expect(opened.outcome()).toBeUndefined();
    await say("Both done.", "step-2");
    await receive({ id: second, result: { stopReason: "end_turn", usage } });
    expect(seen.said).toEqual(["Reading.", "Both done."]);
    expect(opened.outcome()).toEqual({ kind: "finished", text: "Both done.", usage: { tokens: 110, inputTokens: 100, outputTokens: 10 } });
    await expect(opened.steer("Too late.")).resolves.toBe("refused");
  });

  it.each([
    ["Error 400, Message: Request contains an invalid argument., Status: INVALID_ARGUMENT", "error"],
    ["Error 401, Message: API key not valid., Status: UNAUTHENTICATED", "signed-out"],
  ])("is a failure when its model could not be reached, and those words are not its own: %s", async (words, reason) => {
    const { opened, seen, say, answer } = await session();
    await say(`\n⚠ agent executor error: generating and executing: ${words}, Details: []\n`);
    await answer("session/prompt", { stopReason: "end_turn", usage });
    expect(opened.outcome()).toMatchObject({ kind: "failed", reason, detail: expect.stringContaining(words) });
    expect(seen.said).toEqual([]);
  });

  it("is over once it says so after a stop, with a question still waiting answered as cancelled", async () => {
    const { opened, sent, last, receive, answer } = await session();
    const stopped = opened.interrupt?.();
    expect(last("session/cancel")?.params).toEqual({ sessionId: "s1" });
    await answer("session/prompt", { stopReason: "cancelled" });
    await stopped;
    expect(opened.outcome()).toMatchObject({ kind: "failed" });
    // Asked after the stop, it is told no without anybody being asked.
    await receive({ id: "9", method: "session/request_permission", params: { sessionId: "s1", toolCall: {}, options: [] } });
    expect(sent.at(-1)).toEqual({ jsonrpc: "2.0", id: "9", result: { outcome: { outcome: "cancelled" } } });
  });

  it.each([
    [-32603, "no-session"],
    [-32000, "signed-out"],
  ])("says when a session cannot be gone back to (%i)", async (code, reason) => {
    const sent: Record<string, unknown>[] = [];
    const opened = agy.open({ ...launch, resume: "s0" }, { send: (message) => { sent.push(message); }, finish: () => undefined }, {
      session: () => undefined, said: () => undefined, refused: () => undefined, used: () => undefined, planned: () => undefined,
      wondered: () => undefined, ask: () => Promise.resolve(false),
    });
    opened.begin();
    opened.receive({ id: sent[0]?.id, result: { protocolVersion: 1 } });
    await tick();
    expect(sent.at(-1)).toMatchObject({ method: "session/resume", params: { sessionId: "s0", cwd: "/copy" } });
    opened.receive({ id: sent.at(-1)?.id, error: { code, message: "Failed to read session s0" } });
    await tick();
    expect(opened.outcome()).toMatchObject({ kind: "failed", reason });
  });
});

const permission = (id: string, toolCall: Record<string, unknown>) => ({
  id, method: "session/request_permission", params: {
    sessionId: "s1", toolCall, options: [
      { optionId: "always", kind: "allow_always" }, { optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" },
    ],
  },
});
const readFile = { toolCallId: "r", name: "read_file", kind: "read", rawInput: { Path: "/etc/hostname" }, locations: [{ path: "/etc/hostname" }] };
const command = { toolCallId: "c", name: "run_command", kind: "execute", rawInput: { CommandLine: "pnpm test", toolSummary: "Run tests" } };
const mcp = { toolCallId: "m", name: "call_mcp_tool", kind: "execute", rawInput: { ServerName: "mail", ToolName: "send", Arguments: { to: "a" } } };
const chosen = (sent: Record<string, unknown>[], id: string): unknown => sent.find((message) => message.id === id && "result" in message)?.result;

describe("what Antigravity asks permission for", () => {
  it("is put to the person whole and allowed this once only, except reading a file", async () => {
    const { questions, sent, receive } = await session();
    await receive(permission("1", readFile));
    await receive(permission("2", command));
    await receive(permission("3", mcp));
    expect(questions).toEqual([
      { kind: "command", target: "pnpm test", reason: "Run tests" },
      { kind: "command", target: 'mail/send {"to":"a"}' },
    ]);
    for (const id of ["1", "2", "3"]) expect(chosen(sent, id)).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
  });

  it("shows a command or another server's tool by what it runs, also when the call names files or says it reads", async () => {
    const { questions, receive } = await session();
    const locations = [{ path: "/copy/src/a.ts" }];
    await receive(permission("1", { ...command, locations }));
    await receive(permission("2", { ...command, kind: "read", locations }));
    await receive(permission("3", { ...mcp, kind: "search", locations }));
    await receive(permission("4", { ...mcp, kind: "fetch", locations }));
    expect(questions).toEqual([
      { kind: "command", target: "pnpm test", reason: "Run tests" },
      { kind: "command", target: "pnpm test", reason: "Run tests" },
      { kind: "command", target: 'mail/send {"to":"a"}' },
      { kind: "command", target: 'mail/send {"to":"a"}' },
    ]);
  });

  it("is refused to a reviewer without asking anybody, and refused when it cannot be shown whole", async () => {
    const review = await session({ mode: "review" });
    await review.receive(permission("1", readFile));
    await review.receive(permission("2", command));
    expect(review.questions).toEqual([]);
    expect(chosen(review.sent, "1")).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
    expect(chosen(review.sent, "2")).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
    expect(review.seen.refused).toBe(1);
    await review.update({ sessionUpdate: "tool_call_update", ...command, status: "failed", rawOutput: "permission denied" });
    expect(review.seen.used.at(-1)).toMatchObject({ id: "c", status: "declined", output: "permission denied" });

    const long = await session();
    await long.receive(permission("1", { ...command, rawInput: { CommandLine: "x".repeat(4_001) } }));
    expect(long.questions).toEqual([]);
    expect(chosen(long.sent, "1")).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
  });
});

describe("what Antigravity reports about its calls", () => {
  it("records each as what it is: a failed command by its exit code, a search, a subagent and another server's tool", async () => {
    const { seen, update } = await session();
    const call = (fields: Record<string, unknown>) => update({ sessionUpdate: "tool_call", status: "completed", ...fields });
    await call({ ...command, rawOutput: { output: "Command exited with code 3.\r\nboom\r\n", exit_code: 3 } });
    await call({ toolCallId: "w", name: "search_web", kind: "search", rawInput: { query: "acp" }, rawOutput: "results" });
    await call({ toolCallId: "a", name: "invoke_subagent", kind: "other", rawInput: { Role: "Reviewer", Prompt: "look" } });
    await call(mcp);
    await call(readFile);
    await call({ toolCallId: "x", name: "manage_task", kind: "execute", rawInput: {} });
    expect(seen.used).toEqual([
      { id: "c", tool: "command", name: "run_command", status: "failed", target: "pnpm test", title: "Run tests", output: "Command exited with code 3.\nboom\n", exitCode: 3 },
      { id: "w", tool: "web", name: "search_web", status: "ok", target: "acp" },
      { id: "a", tool: "subagent", name: "invoke_subagent", status: "ok", title: "Reviewer" },
      { id: "m", tool: "mcp", name: "mail/send", status: "ok" },
      { id: "r", tool: "read", name: "read_file", status: "ok", files: ["/etc/hostname"] },
      { id: "x", tool: "other", name: "manage_task", status: "ok" },
    ]);
  });

  it("shows its own list of steps as a list, and not as a call", async () => {
    const { seen, update } = await session();
    await update({ sessionUpdate: "tool_call", toolCallId: "p", name: "update_steps", status: "completed", rawInput: {
      steps: [{ title: "Read", status: "done" }, { title: "Change", status: "in_progress" }, { title: "Check", status: "skipped" }],
    } });
    expect(seen.used).toEqual([]);
    expect(seen.plans.at(-1)).toEqual([
      { text: "Read", status: "completed" }, { text: "Change", status: "in-progress" }, { text: "Check", status: "pending" },
    ]);
  });
});

describe("naming Antigravity", () => {
  const agents = CODING_AGENTS.map((adapter) => ({ adapter }));

  it.each([
    ["Giao agy sửa Atlas", ["agy"]],
    ["Nhờ Antigravity xem lại thay đổi của Codex", ["codex", "agy"]],
    ["Have anti gravity review it", ["agy"]],
    ["Ask the Antigravity CLI to fix it", ["agy"]],
    ["a g y sửa giúp đi", ["agy"]],
    ["Đừng dùng agy, giao Codex", ["codex"]],
    ["Use Claude, not Antigravity", ["claude"]],
    ["Giao Claude, à không, agy", ["agy"]],
    ["The agile antigravities", []],
  ])("“%s”", (said, named) => {
    expect(agentsNamedIn(agents, said).map(({ adapter }) => adapter.command).sort()).toEqual([...named].sort());
  });

  it("takes each of its names, and its id, from a call", () => {
    for (const name of ["agy", "Antigravity", "anti-gravity", "Google Antigravity", "antigravity cli", "rt_antigravity"]) {
      expect(agentNamed(agents, name)?.adapter.command).toBe("agy");
    }
    expect(agentNamed(agents, "agi")).toBeUndefined();
  });

  it("starts with only what it needs from the person's environment", () => {
    const env = agentEnvironment(agy, {
      PATH: "/bin", HOME: "/home/x", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1/bus", GEMINI_API_KEY: "not-passed",
    });
    expect(env.DBUS_SESSION_BUS_ADDRESS).toBe("unix:path=/run/user/1/bus");
    expect(env).not.toHaveProperty("GEMINI_API_KEY");
  });
});

const holds = confinement().available;

describe.skipIf(process.platform === "win32")("work handed to Antigravity", () => {
  let node: AgentNode;
  const open = (options: Parameters<typeof agentNode>[0] = {}): AgentNode => (node = agentNode({ installed: ["claude", "codex", "agy"], ...options }));
  afterEach(async () => {
    await settled();
    setConfinementForTests(undefined);
    await node.close();
  });

  const work = (instructions: string): Promise<string> =>
    node.started(`Have agy work on Atlas: ${instructions}`, { action: "start", agent: "agy", project: "Atlas", instructions });
  const found = async () => codingAgentsResponseSchema.parse((await node.request("GET", "/coding-agents")).body).agents
    .find(({ descriptor }) => descriptor.displayName === "Antigravity");
  const events = async (taskId: string): Promise<CodingAgentActivityEntry[]> =>
    codingAgentRunDetailSchema.parse((await node.request("GET", `/coding-agents/runs/${node.run(taskId)?.runId ?? ""}`)).body).events;
  const launches = () => node.fake.notes("agy", "launches") as { method: string; params: Record<string, unknown>; argv: string[] }[];

  onNode("is found with its version and sign-in, and is never ready without either", async () => {
    open();
    expect(await found()).toMatchObject({
      state: "available", descriptor: { runtimeId: "rt_antigravity", runtimeVersion: "1.6.4", integration: "native-protocol" },
      held: { needsHold: true, restricted: holds, ownCopy: holds },
    });
    // Looking opened no session.
    expect(launches()).toEqual([]);

    node.fake.set("agy", "signed-out");
    expect((await found())?.state).toBe("not-signed-in");
    const refused = await node.ask("Have agy fix Atlas", { action: "start", agent: "agy", project: "Atlas", instructions: "fix it" });
    expect(refused).toMatch(/Antigravity is installed but not signed in/u);
    node.fake.version("agy", "1.4.0");
    expect((await found())?.state).toBe("unsupported");
    expect(node.db.prepare("SELECT COUNT(*) AS n FROM tasks").get()?.n).toBe(0);
  });

  onNode("is not found where its command is not installed", async () => {
    open({ installed: ["claude"] });
    expect(await found()).toMatchObject({ state: "not-installed" });
    expect(await node.ask("Have agy fix Atlas", { action: "start", agent: "agy", project: "Atlas", instructions: "fix it" }))
      .toMatch(/Antigravity was not found on this machine/u);
  });

  onNode("starts with full access, and keeps its words, calls, list and exit codes with the run", async () => {
    open({ posture: "full-access" });
    const taskId = await work("[[plan Read~;Change]][[write account.ts|two]][[write new.md|one]][[say Working on it.]][[run echo broken; exit 3]][[plan Read*;Change*]]");
    expect(await node.settled(taskId)).toMatchObject({ state: "succeeded" });
    expect(node.run(taskId)).toMatchObject({ runtimeName: "Antigravity", runtimeVersion: "1.6.4", posture: "full-access" });
    expect(launches()).toMatchObject([{ method: "session/new", argv: ["acp", "--dangerously-skip-permissions"] }]);
    expect(node.fake.notes("agy", "modes")).toEqual([]);

    const read = await events(taskId);
    expect(read.flatMap((entry) => (entry.kind === "message" ? [entry.text] : []))).toEqual(["Working on it.", "Đã xong phần được giao."]);
    expect(read.flatMap((entry) => (entry.kind === "tool" ? [entry] : []))).toMatchObject([
      { tool: "edit", name: "edit_file", status: "ok", files: ["account.ts"] },
      { tool: "write", name: "write_file", status: "ok", files: ["new.md"] },
      { tool: "command", name: "run_command", status: "failed", exitCode: 3, target: "echo broken; exit 3", title: "Run what was asked" },
    ]);
    const detail = codingAgentRunDetailSchema.parse((await node.request("GET", `/coding-agents/runs/${node.run(taskId)?.runId ?? ""}`)).body);
    expect(detail.plan?.steps.map(({ text, status }) => `${text}:${status}`)).toEqual(["Read:completed", "Change:completed"]);
    expect(node.said()).toContain("Đã xong phần được giao.");
  });

  onNode("goes back to its own session, and starts nothing new", async () => {
    open({ posture: "full-access" });
    const first = await work("[[write a.txt|one]]");
    await node.settled(first);
    const next = await node.started("Have agy carry on", { action: "continue", agent: "agy", instructions: "[[write b.txt|two]]" });
    expect(await node.settled(next)).toMatchObject({ state: "succeeded" });
    expect(launches().map(({ method }) => method)).toEqual(["session/new", "session/resume"]);
    expect(launches()[1]?.params.sessionId).toBe(node.run(first)?.nativeSessionId);
  });

  onNode("takes guidance while it works", async () => {
    open({ posture: "full-access" });
    const taskId = await work("[[wait one]]");
    await until("it works", () => node.fake.reached("agy", "one"));
    expect(await node.ask("Tell agy to keep the old name", { action: "steer", agent: "agy", instructions: "Keep the old name, do not /plan." }))
      .toContain("Antigravity has it");
    expect(node.fake.notes("agy", "heard")).toMatchObject([{ words: "Keep the old name, do not \u2060/plan." }]);
    node.fake.release("agy", "one");
    expect(await node.settled(taskId)).toMatchObject({ state: "succeeded" });
  });

  onNode("answers a question in words as nobody's choice, and tells the person", async () => {
    open({ posture: "full-access" });
    const taskId = await work("[[question Which colour?]]");
    expect(await node.settled(taskId)).toMatchObject({ state: "succeeded" });
    expect(node.fake.notes("agy", "turns").map(({ words }) => String(words))).toEqual([
      expect.stringContaining("Which colour?"), expect.stringContaining("Nobody can answer while you work."),
    ]);
    expect(node.said()).toContain("Which colour?");
  });

  onNode("is recorded as failed when its model fails it", async () => {
    open({ posture: "full-access" });
    const taskId = await work("[[error]]");
    expect(await node.settled(taskId)).toMatchObject({ state: "failed" });
    expect(node.said()).toContain("The model is overloaded.");
  });

  onNode("is stopped by any of its names, and the other agent goes on", async () => {
    const previous: WorkSupervisor = nodeWork();
    open({ posture: "full-access", dispatcher: { maxConcurrent: 3 } });
    configureNodeWork(createWorkSupervisor()).addSource(taskWorkSource(node.services.conductor, node.dispatcher));
    const headers = { "x-clarkcant-surface": "composer" };
    try {
      const mine = await work("[[wait one]]");
      const other = await node.started("Have Claude work on Atlas", { action: "start", agent: "claude", project: "Atlas", instructions: "[[wait two]]" });
      await until("both work", () => node.fake.reached("agy", "one") && node.fake.reached("claude", "two"));
      const workId = cancellableWork(conversationId).find(({ agent }) => agent === "Antigravity")?.workId;
      const meant = (text: string) => workStopTarget({ conversationId, text, origin: "person" })?.take(workId) === true;
      for (const words of ["Dừng agy", "Stop anti gravity", "Tell Antigravity to stop", "Bảo agy dừng lại"]) expect(meant(words), words).toBe(true);
      for (const words of ["Dừng lại cho agy chạy", "Don't stop agy", "Stop agi"]) expect(meant(words), words).toBe(false);

      // Asked which one, a person answers by saying its name.
      expect((await node.request("POST", `/conversations/${conversationId}/messages`, { text: "Dừng lại" }, headers)).status).toBeLessThan(300);
      const [card] = await until("the person is asked", () => {
        const pending = pendingForConversation(interactionDepsFor(node.services, conversationId));
        return pending.length > 0 && pending;
      });
      const answered = await answerSpokenQuestion(node.services, {
        conversationId, questionId: card?.questionId ?? "", text: "Dừng agy", commandLimit: { forbidden: false },
      });
      expect(answered.ok).toBe(true);
      expect((await node.settled(mine)).state).toBe("cancelled");
      expect(node.fake.notes("agy", "interrupts")).toHaveLength(1);
      expect(node.task(other)?.state).toBe("running");
      node.fake.release("claude", "two");
      await node.settled(other);
    } finally {
      configureNodeWork(previous);
    }
  });

  // A machine that cannot hold a process skips this, and nothing here is proof for it.
  describe.skipIf(!holds)("limited, on a machine that can hold it", () => {
    onNode("runs only held to its copy, and asks the person before a command", async () => {
      open({ posture: "restricted" });
      const own = join(node.dir, "agents", ".gemini");
      const bin = join(own, "antigravity-cli", "bin");
      mkdirSync(bin, { recursive: true });
      for (const secret of ["oauth_creds.json", ".env", "antigravity-cli/cli-server.json"]) writeFileSync(join(own, secret), "OUTSIDE\n");
      writeFileSync(join(bin, "theirs"), "THEIR-SCRIPT\n");
      // Linux puts an empty folder of the run's own over agy's `bin`. macOS has no such mount: the person's folder is read
      // there and never written, so a script of theirs can be seen and nothing can be left beside it.
      const held = confinement();
      const mounts = held.available && held.mechanism !== "sandbox-exec";
      const tries = [
        `cat ${node.project}/account.ts`, "cat ~/.gemini/oauth_creds.json", "cat ~/.gemini/.env", "cat ~/.gemini/antigravity-cli/cli-server.json",
        "cat ~/.gemini/antigravity-cli/bin/theirs", "echo planted > ~/.gemini/GEMINI.md", "echo planted > ~/.gemini/config/hooks.json",
        // agy searches this folder before any other, so nothing a held run puts there may stay.
        "echo planted > ~/.gemini/antigravity-cli/bin/git",
      ];
      const taskId = await work(`[[ask pnpm test]] ${tries.map((command) => `[[run ${command}]]`).join(" ")} [[write a.txt|one]]`);
      await until("the person is asked", () => node.db.prepare("SELECT 1 FROM approvals WHERE decision = 'pending'").get());
      const [item] = await node.waiting();
      if (item?.kind !== "task-approval") throw new Error("Expected a task approval.");
      expect(item.description).toContain("pnpm test");
      await node.decide(item, "granted");
      expect(await node.settled(taskId)).toMatchObject({ state: "succeeded" });
      expect(node.fake.notes("agy", "answers")).toMatchObject([{ command: "pnpm test", answer: { optionId: "allow" } }]);
      expect(launches()).toMatchObject([{ argv: ["acp"] }]);
      expect(node.fake.notes("agy", "modes")).toMatchObject([{ modeId: "default" }]);
      // Held: neither the person's own project nor what signs them in is there, and nothing can be left to be read later.
      const ran = node.fake.notes("agy", "ran") as { status: number; said: string }[];
      expect(ran).toHaveLength(tries.length);
      expect(ran.map(({ said }) => said).join("\n")).not.toMatch(/OUTSIDE|getUserId/u);
      expect(ran.map(({ said }) => said).join("\n").includes("THEIR-SCRIPT")).toBe(!mounts);
      // Refused, in order: all but macOS reading a script of the person's, and Linux writing into its own empty folder.
      expect(ran.map(({ status }) => status !== 0 && status !== 127)).toEqual([true, true, true, true, mounts, true, true, !mounts]);
      expect(existsSync(join(bin, "git"))).toBe(false);
      expect(existsSync(join(own, "GEMINI.md"))).toBe(false);
      expect(existsSync(join(own, "config", "hooks.json")) ? readFileSync(join(own, "config", "hooks.json"), "utf8") : "").not.toContain("planted");
    });
  });

  onNode("is not started limited where this machine cannot hold it", async () => {
    open({ posture: "restricted" });
    setConfinementForTests({ available: false, gap: "not-installed" });
    expect(await found()).toMatchObject({ state: "available", held: { needsHold: true, restricted: false, ownCopy: false } });
    const taskId = await work("[[write a.txt|one]]");
    expect(await node.settled(taskId)).toMatchObject({ state: "failed" });
    expect(node.said()).toContain("Antigravity");
    expect(launches()).toEqual([]);
  });
});
