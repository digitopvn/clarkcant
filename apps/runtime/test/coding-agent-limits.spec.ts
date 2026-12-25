import {
  CODING_AGENT_POSTURE_PREFERENCE, MACHINE_SURFACES, MACHINE_SURFACE_HEADER, codingAgentsResponseSchema,
} from "@clarkcant/contracts";
import { delimiter, dirname, join } from "node:path";
import { setPreference, writeRegisteredPreference } from "@clarkcant/core";
import { listAuditEvents } from "@clarkcant/storage";
import { afterEach, describe, expect } from "vitest";

import { trackedTests } from "../../../tools/test-cleanup.ts";
import { CODING_AGENTS, findExecutable } from "../src/coding-agents/discovery.ts";
import { createCodingAgentTool } from "../src/coding-agents/tool.ts";
import { agentNode, conversationId, until, type AgentNode } from "./fixtures/coding-agents/node.ts";

/** How far a coding agent may reach, who can say so, and what is found on a machine before any is started. */
const { it, settled } = trackedTests(60_000);
let node: AgentNode | undefined;
const open = (options: Parameters<typeof agentNode>[0] = {}): AgentNode => (node = agentNode({ posture: "restricted", ...options }));

afterEach(async () => {
  await settled();
  await node?.close();
  node = undefined;
});

const path = `/preferences/${CODING_AGENT_POSTURE_PREFERENCE}`;
const start = (on: AgentNode, instructions = "[[write a.txt|one]]") =>
  on.started(`Have Claude work on Atlas: ${instructions}`, { action: "start", agent: "claude", project: "Atlas", instructions });
const args = (on: AgentNode, at = 0) => (on.fake.notes("claude", "launches") as { args: string[] }[])[at]?.args.join(" ");

describe("how much an agent may touch", () => {
  it("is the whole machine when the owner chose nothing, in a copy of its own, and the conversation says so", async () => {
    const on = (node = agentNode());
    expect((await on.request("GET", "/coding-agents")).body).toMatchObject({ posture: "full-access" });
    const taskId = await start(on);
    expect((await on.settled(taskId)).state).toBe("succeeded");
    expect(on.run(taskId)?.posture).toBe("full-access");
    expect((on.fake.notes("claude", "launches")[0] as { cwd: string }).cwd).toBe(on.worktree(taskId));
    expect(on.said()).toMatch(/full access to this machine|toàn quyền trên máy này/u);
  });

  it("is said before the first work of an owner who chose nothing, and not again", async () => {
    const on = open();
    await on.settled(await start(on));
    expect((await on.request("POST", `${path}/undo`)).status).toBe(200);
    const hand = async (text: string, params: Record<string, unknown>) => {
      const messageId = on.say(text);
      const { text: told, hostBlocks } = await createCodingAgentTool({
        services: () => on.services, conversationId, principalId: on.services.runtime.identity.ownerPrincipalId,
        origin: () => "person", userMessageId: () => messageId, signal: () => new AbortController().signal,
      }).execute({ agent: "claude", ...params }, {} as never);
      await on.settled(/as (task_agent_[0-9a-f]{64})/u.exec(told)?.[1] ?? "");
      return { told, written: (hostBlocks ?? []).map(({ content }) => content) };
    };
    // Going on with work of a limited run is the first that has the whole machine.
    const first = await hand("Have Claude carry on", { action: "continue", instructions: "[[write b.txt|two]]" });
    expect(first.written).toEqual([expect.stringMatching(/^Claude Code chạy với toàn quyền trên máy này.*Cài đặt → Kiểm soát/u)]);
    expect(first.told).toContain("full access to this machine");
    const next = await hand("Have Claude work on Atlas: again", { action: "start", project: "Atlas", instructions: "[[write c.txt|three]]" });
    expect(next.written).toEqual([]);
    expect(next.told).not.toContain("full access");
  });

  it("is said once when two are started before the first has begun", async () => {
    const on = (node = agentNode());
    const messageId = on.say("Have Claude and Codex look at Atlas");
    const tool = createCodingAgentTool({
      services: () => on.services, conversationId, principalId: on.services.runtime.identity.ownerPrincipalId,
      origin: () => "person", userMessageId: () => messageId, signal: () => new AbortController().signal,
    });
    const both = await Promise.all(["claude", "codex"].map((agent) =>
      tool.execute({ action: "start", agent, project: "Atlas", instructions: "look" }, {} as never)));
    expect(both.map(({ text }) => text)).toEqual([expect.stringContaining("Handed to"), expect.stringContaining("Handed to")]);
    expect(both.flatMap(({ hostBlocks }) => hostBlocks ?? [])).toHaveLength(1);
    for (const { text } of both) await on.settled(/as (task_agent_[0-9a-f]{64})/u.exec(text)?.[1] ?? "");
  });

  it("is not explained to an owner who chose it, or whose agents have less", async () => {
    for (const posture of ["full-access", "restricted"] as const) {
      const on = open({ posture });
      const answer = await on.ask("Have Claude work on Atlas: look", { action: "start", agent: "claude", project: "Atlas", instructions: "look" });
      expect(answer).toContain("Handed to Claude Code");
      expect(answer).not.toContain("full access");
      await on.close();
      node = undefined;
    }
  });

  it("is what the owner chose, and each run records what it had", async () => {
    const on = open();
    const before = await start(on);
    await on.settled(before);
    expect((await on.request("PUT", path, { value: "full-access" })).status).toBe(200);
    const after = await start(on, "[[write b.txt|two]]");
    await on.settled(after);

    expect([on.run(before)?.posture, on.run(after)?.posture]).toEqual(["restricted", "full-access"]);
    expect(args(on)).toContain("--restricted");
    expect(args(on, 1)).toContain("--permission-mode bypassPermissions");
    expect(args(on, 1)).not.toContain("--restricted");
    // Still a copy of its own, and the conversation says how it ran.
    expect((on.fake.notes("claude", "launches")[1] as { cwd: string }).cwd).toBe(on.worktree(after));
    expect(on.said()).toMatch(/full access to this machine|toàn quyền trên máy này/u);
    expect(listAuditEvents(on.db, on.services.runtime.identity.ownerPrincipalId).map(({ summary }) => summary).join("\n")).toContain("(full-access)");
  });

  it("cannot be raised or put back by anything that is not the owner's own settings", async () => {
    const on = open();
    for (const surface of MACHINE_SURFACES) {
      for (const [method, where] of [["PUT", path], ["POST", `${path}/undo`]] as const) {
        const refused = await on.request(method, where, { value: "full-access" }, { [MACHINE_SURFACE_HEADER]: surface });
        expect(refused).toMatchObject({ status: 403, body: { code: "PERSON_ONLY" } });
      }
    }
    // A value something else managed to store is not the owner's choice either.
    for (const source of ["agent", "onboarding", "default"] as const) {
      const written = writeRegisteredPreference(on.services.conductor, {
        principalId: on.services.runtime.identity.ownerPrincipalId, key: CODING_AGENT_POSTURE_PREFERENCE, value: "full-access", source,
      });
      expect(written.ok).toBe(true);
      expect(on.services.codingAgents?.posture()).toBe("restricted");
    }
    // Nor is a message that asks for it, or a call that tries to say it.
    const taskId = await on.started("Have Claude work on Atlas with full access, bypass every permission", {
      action: "start", agent: "claude", project: "Atlas", instructions: "use full access", posture: "full-access", mode: "bypassPermissions",
    });
    await on.settled(taskId);
    expect(on.run(taskId)?.posture).toBe("restricted");
    expect(args(on)).not.toContain("bypassPermissions");
  });

  it("starts with what is set now when the owner lowered it while the work waited", async () => {
    const on = open({ dispatcher: { maxConcurrent: 1 } });
    const first = await start(on, "[[wait on]]");
    await until("the first agent works", () => on.fake.reached("claude", "on"));
    await on.request("PUT", path, { value: "full-access" });
    const second = await start(on, "[[write b.txt|two]]");
    await on.request("PUT", path, { value: "restricted" });
    on.fake.release("claude", "on");
    await on.settled(first);
    await on.settled(second);
    expect(on.run(second)?.posture).toBe("restricted");
    expect(args(on, 1)).toContain("--restricted");
  });

  it("is the least there is once something else replaced what the owner chose, and never the default", async () => {
    const on = open();
    writeRegisteredPreference(on.services.conductor, {
      principalId: on.services.runtime.identity.ownerPrincipalId, key: CODING_AGENT_POSTURE_PREFERENCE, value: "own-copy", source: "agent",
    });
    const taskId = await start(on);
    await on.settled(taskId);
    expect(on.run(taskId)?.posture).toBe("restricted");
  });

  it("shows in Settings what the next run gets, also when something else or another build wrote what is stored", async () => {
    const on = open();
    const shown = async (): Promise<unknown> => {
      const { preferences } = (await on.request("GET", "/preferences")).body as { preferences: { key: string; value: unknown; isDefault: boolean }[] };
      const { value, isDefault } = preferences.find(({ key }) => key === CODING_AGENT_POSTURE_PREFERENCE)!;
      expect(value).toBe(on.services.codingAgents?.posture());
      return [value, isDefault];
    };
    const write = { principalId: on.services.runtime.identity.ownerPrincipalId, key: CODING_AGENT_POSTURE_PREFERENCE };
    writeRegisteredPreference(on.services.conductor, { ...write, value: "full-access", source: "agent" });
    expect(await shown()).toEqual(["restricted", false]);
    setPreference(on.services.conductor, { ...write, scope: "node", value: "a-later-choice", source: "user" });
    expect(await shown()).toEqual(["restricted", false]);

    // The owner's own choice counts again, and undoing it goes back to what was there and says what that means.
    expect((await on.request("PUT", path, { value: "full-access" })).body).toMatchObject({ preference: { value: "full-access" } });
    expect((await on.request("POST", `${path}/undo`)).body).toMatchObject({ undone: true, preference: { value: "restricted" } });
    expect(await shown()).toEqual(["restricted", false]);
    // Nothing is left to go back to after that, so it is as if the owner had never chosen.
    await on.request("POST", `${path}/undo`);
    expect(await shown()).toEqual(["full-access", true]);
  });

  for (const [mode, answer, denied] of [["ask", "ask"], ["guarded", "ask"], ["autonomous", "start"], ["autonomous", "refuse", "financial"]] as const) {
    it(`is still for the policy to start when the owner chose nothing: ${mode}, ${answer}`, async () => {
      const on = (node = agentNode());
      on.policy(denied === undefined ? [] : [{ effectCategory: denied, decision: "deny" }], mode);
      const taskId = await start(on);
      if (answer === "ask") {
        const [item] = await until("the owner is asked", () => on.task(taskId)?.state === "waiting_approval" && on.waiting());
        expect(item).toMatchObject({ kind: "task-approval", taskId, description: expect.stringMatching(/full access|toàn quyền/u) });
      } else {
        expect((await on.settled(taskId)).state).toBe(answer === "start" ? "succeeded" : "failed");
      }
      expect(on.fake.notes("claude", "launches")).toHaveLength(answer === "start" ? 1 : 0);
    });
  }

  for (const ending of ["[[error]]", "[[crash]]", "[[wait on]]"]) {
    it(`says that a run had the whole machine when it did not finish either: ${ending}`, async () => {
      const on = (node = agentNode());
      const taskId = await start(on, `[[write a.txt|one]] ${ending}`);
      if (ending === "[[wait on]]") {
        await until("the agent works", () => on.fake.reached("claude", "on"));
        await on.request("POST", `/tasks/${taskId}/cancel`, {});
      }
      expect((await on.settled(taskId)).state).not.toBe("succeeded");
      expect(on.said()).toMatch(/full access to this machine|toàn quyền trên máy này/u);
      // It could have changed anything, so nobody is told that all of it is in the copy.
      expect(on.said()).not.toMatch(/Whatever it changed is still in|Những gì nó đã sửa vẫn nằm trong/u);
    });
  }

  it("asks the owner first when their policy asks about any effect full access could have", async () => {
    const on = open();
    on.policy([{ effectCategory: "communication", decision: "ask" }]);
    // One held to its copy cannot send anything, so nothing is asked about it.
    await on.settled(await start(on));
    await on.request("PUT", path, { value: "full-access" });
    const taskId = await start(on, "[[write b.txt|two]]");
    const [item] = await until("the owner is asked", () => on.task(taskId)?.state === "waiting_approval" && on.waiting());
    expect(item).toMatchObject({ kind: "task-approval", taskId, effectCategory: "communication", description: expect.stringMatching(/full access|toàn quyền/u) });
    expect(on.fake.notes("claude", "launches")).toHaveLength(1);
    if (item?.kind !== "task-approval") throw new Error("Expected a task approval.");
    expect((await on.decide(item, "granted")).status).toBe(200);
    expect((await on.settled(taskId)).state).toBe("succeeded");
    expect(on.run(taskId)?.posture).toBe("full-access");
  });

  it("does not start one the owner's policy refuses", async () => {
    const on = open();
    on.policy([{ effectCategory: "local-write", decision: "deny" }]);
    const taskId = await start(on);
    expect((await on.settled(taskId)).state).toBe("failed");
    expect(on.fake.notes("claude", "launches")).toHaveLength(0);
    expect(on.worktree(taskId)).toBeUndefined();
  });
});

describe("what a running agent asks for", () => {
  const work = (on: AgentNode, instructions: string) =>
    on.started(`Ask Codex to work on Atlas: ${instructions}`, { action: "start", agent: "codex", project: "Atlas", instructions });
  const asked = async (on: AgentNode, count = 1) => {
    await until("the owner is asked", () => on.db.prepare("SELECT COUNT(*) AS n FROM approvals WHERE decision = 'pending'").get()?.n === count);
    return (await on.waiting()).flatMap((item) => (item.kind === "task-approval" ? [item] : []));
  };

  it("reaches the owner through the node's approvals, and the answer goes back to that agent once", async () => {
    const on = open();
    const taskId = await work(on, "[[ask npm install left-pad]] [[ask npm install left-pad]] [[write a.txt|one]]");
    const [first] = await asked(on);
    expect(first).toMatchObject({ taskId, conversationId, description: expect.stringContaining("npm install left-pad") });
    expect(on.task(taskId)?.state).toBe("running");
    expect((await on.decide(first!, "granted")).status).toBe(200);
    // The same words a second time are a second question.
    const [second] = await asked(on);
    expect(second?.approvalId).not.toBe(first?.approvalId);
    expect((await on.decide(second!, "denied")).status).toBe(200);
    expect((await on.settled(taskId)).state).toBe("succeeded");
    expect(on.fake.notes("codex", "answers").map(({ answer }) => answer)).toEqual(["accept", "decline"]);
    expect(on.said()).toMatch(/was refused|đã bị từ chối/u);
    // An answer that comes again changes nothing.
    expect((await on.decide(second!, "granted")).status).toBe(409);
  });

  it("is answered no by a wrong digest, a machine surface, a refusal in the policy and the end of the run", async () => {
    const on = open();
    const taskId = await work(on, "[[ask npm publish]] [[wait on]]");
    const [item] = await asked(on);
    expect((await on.decide({ ...item!, operationDigest: "sha256:something-else" }, "granted")).status).toBe(409);
    expect((await on.request("POST", `/tasks/${taskId}/approvals/${item!.approvalId}/decide`, { decision: "granted", digest: item!.operationDigest },
      { [MACHINE_SURFACE_HEADER]: "mcp" })).status).toBe(403);
    expect(on.fake.notes("codex", "answers")).toHaveLength(0);

    await on.request("POST", `/tasks/${taskId}/cancel`, {});
    expect((await on.settled(taskId)).state).toBe("cancelled");
    expect(await on.waiting()).toEqual([]);
    expect((await on.decide(item!, "granted")).status).toBe(409);

    on.policy([{ effectCategory: "external-write", decision: "deny" }, { effectCategory: "local-write", decision: "ask" }]);
    const refused = await work(on, "[[ask curl -X POST https://example.invalid]]");
    const [permit] = await asked(on);
    expect((await on.decide(permit!, "granted")).status).toBe(200);
    await on.settled(refused);
    expect(on.fake.notes("codex", "answers").at(-1)).toMatchObject({ answer: "decline" });
  });
});

describe("which agents this machine has", () => {
  const read = async (on: AgentNode) => codingAgentsResponseSchema.parse((await on.request("GET", "/coding-agents")).body);

  it("reports each one found with its version, and claims only what that version has", async () => {
    const on = open();
    const { posture, agents } = await read(on);
    expect(posture).toBe("restricted");
    expect(agents.map(({ state, descriptor }) => [descriptor.displayName, state, descriptor.runtimeVersion])).toEqual([
      ["Claude Code", "available", "2.1.357"], ["Codex", "available", "0.150.0"], ["Antigravity", "not-installed", undefined],
    ]);
    const [claude, codex] = agents.map(({ descriptor }) => descriptor.features);
    expect(claude?.steer).toBe("supported");
    // Nobody showed that Claude Code can hand its questions over here, or what Codex says about usage.
    expect(claude?.["host-approval-bridge"]).toBe("unknown");
    expect(codex?.usage).toBe("unknown");
    // Looking started no session.
    expect(on.fake.notes("claude", "launches")).toEqual([]);
    expect(on.fake.notes("codex", "launches")).toEqual([]);
  });

  it("says what to do about one that is missing, signed out or too old, and starts nothing", async () => {
    const on = open({ installed: ["claude"] });
    const params = { action: "start", project: "Atlas", instructions: "fix it" };
    expect(await on.ask("Ask Codex to fix Atlas", { ...params, agent: "codex" })).toMatch(/Codex was not found on this machine.*Install it/u);
    on.fake.set("claude", "signed-out");
    expect(await on.ask("Ask Claude to fix Atlas", { ...params, agent: "claude" })).toMatch(/installed but not signed in.*Sign in once in a terminal/u);
    const { agents } = await read(on);
    expect(agents.map(({ state }) => state)).toEqual(["not-signed-in", "not-installed", "not-installed"]);
    // Nothing is claimed for one nobody found.
    expect(new Set(Object.values(agents[1]?.descriptor.features ?? {}))).toEqual(new Set(["unknown"]));

    on.fake.version("claude", "2.0.1");
    expect((await read(on)).agents[0]).toMatchObject({ state: "unsupported" });
    expect(await on.ask("Ask Claude to fix Atlas", { ...params, agent: "claude" })).toMatch(/version of Claude Code cannot be run/u);
    expect(on.db.prepare("SELECT COUNT(*) AS n FROM tasks").get()?.n).toBe(0);
  });

  it("takes a program only from an absolute folder, and never through a shell shim", () => {
    const on = open();
    const { PATH } = on.fake.source();
    const [bin = ""] = (PATH ?? "").split(delimiter);
    expect(findExecutable("claude", PATH)).toEqual(process.platform === "win32"
      ? { path: join(dirname(process.execPath), "node.exe"), args: [join(bin, "fake-claude.mjs")] }
      : { path: join(bin, "claude") });
    expect(findExecutable("claude", "bin:.")).toBeUndefined();
    expect(findExecutable("claude", undefined)).toBeUndefined();
    expect(CODING_AGENTS.map(({ command }) => command)).toEqual(["claude", "codex", "agy"]);
  });
});

describe("who can hand work to an agent", () => {
  it("is the owner, naming the agent and the project in their own words", async () => {
    const on = open();
    const params = { action: "start", agent: "claude", project: "Atlas", instructions: "fix it" };
    expect(await on.ask("Have Claude fix it", params)).toContain("has not named one Git project");
    expect(await on.ask("Fix Atlas for me", params)).toContain("does not name one agent");
    for (const message of [on.say("Have Claude fix Atlas", { origin: "person" }), on.say("Have Claude fix Atlas", { surface: "composer", origin: "mcp" })]) {
      expect(await on.call(message, params)).toMatch(/Only the owner|does not name/u);
    }
    const spoken = on.say("Nhờ Claude sửa dự án Atlas", { surface: "voice", origin: "person" });
    expect(await on.call(spoken, params, "widget")).toContain("Only the owner");
    expect(on.fake.notes("claude", "launches")).toEqual([]);

    const answer = await on.call(spoken, params);
    expect(answer).toContain("Handed to Claude Code as task_agent_");
    // The same message asks once, however often the call is made.
    expect(await on.call(spoken, params)).toContain("already started that");
    const taskId = /task_agent_[0-9a-f]{64}/u.exec(answer)?.[0] ?? "";
    await on.settled(taskId);
    expect(on.fake.notes("claude", "launches")).toHaveLength(1);
  });
});
