import { readFileSync } from "node:fs";

import { COMPOSER_SURFACE_HEADER } from "@clarkcant/contracts";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { trackedTests } from "../../../tools/test-cleanup.ts";
import { publishImprovement } from "../src/core-improvement-publish.ts";
import { agentNode, conversationId, git, type AgentNode } from "./fixtures/coding-agents/node.ts";

/**
 * A finding handed to an installed coding agent: a real node, repository, worktree and adapter, with a stand-in agent
 * program, a stand-in `gh` and a `git` whose push goes nowhere.
 */
const { it, settled } = trackedTests(60_000);
let node: AgentNode;
let pushed: string[][];
let calls: string[][];
let bodies: string[];
let pullRequest: Record<string, unknown>;

// The finding's label is the refused tool's name, so the stand-in agent reads these steps in what it is told.
const TOOL = "cap_post[[write note.txt|better]]";

beforeEach(() => {
  pushed = [];
  calls = [];
  bodies = [];
  pullRequest = {
    url: "https://github.com/digitopvn/clarkcant/pull/7", isDraft: true, state: "OPEN", body: "", statusCheckRollup: [], reviews: [], reviewDecision: "",
  };
  node = agentNode({
    posture: "restricted",
    dispatcher: {
      runGit: async (args, cwd) => {
        if (args[0] !== "push") return git(cwd, ...args);
        pushed.push([...args]);
        return "";
      },
      runGh: async (args) => {
        calls.push([...args]);
        if (args[1] !== "create") return JSON.stringify([pullRequest]);
        const body = readFileSync(args[args.indexOf("--body-file") + 1] ?? "", "utf8");
        bodies.push(body);
        pullRequest.body = body;
        return "";
      },
    },
  });
  git(node.project, "remote", "add", "origin", "https://github.com/digitopvn/clarkcant.git");
  const now = new Date().toISOString();
  for (const index of [0, 1, 2]) {
    const id = `apr_no_${String(index)}`;
    node.db.prepare(
      `INSERT INTO approvals (approval_id, operation_digest, operation_description, effect_category, decider,
         decision, requested_at, expires_at) VALUES (?, 'd', 'x', 'communication', 'user', 'denied', ?, ?)`,
    ).run(id, now, now);
    node.db.prepare("INSERT INTO permission_grant_offers (approval_id, principal_id, document) VALUES (?, ?, ?)")
      .run(id, node.services.runtime.identity.ownerPrincipalId, JSON.stringify({ subject: { kind: "capability", capabilityRef: TOOL } }));
  }
});
afterEach(async () => {
  await settled();
  await node.close();
});

const say = (text: string) =>
  node.request("POST", `/conversations/${conversationId}/messages`, { text }, { [COMPOSER_SURFACE_HEADER]: "composer" });
const taskId = (): string =>
  (node.db.prepare("SELECT task_id FROM tasks WHERE task_id LIKE 'task_agent_%'").get() as { task_id: string } | undefined)?.task_id ?? "";
const notices = () => node.db.prepare("SELECT title, body FROM notifications WHERE dedup_key LIKE 'core-pr:%'").all() as { body: string }[];

describe("a finding handed to an installed coding agent", () => {
  it("is published by the host as a draft pull request, and its checks and review are followed", async () => {
    const ref = `approval-refused:${TOOL}`;
    expect((await say(`/improvements work ${ref} with Claude Code`)).status).toBeLessThan(300);
    const id = taskId();
    expect(id, node.said()).not.toBe("");
    const done = await node.settled(id);
    expect(done, node.said()).toMatchObject({ state: "succeeded" });

    expect(pushed, node.said()).toEqual([["push", "origin", expect.stringMatching(/^HEAD:refs\/heads\/.+/u)]]);
    expect(calls.find((args) => args[1] === "create")).toEqual(expect.arrayContaining(["--draft", "--repo", "digitopvn/clarkcant"]));
    expect(bodies[0]).toContain(`- hypothesis: ${ref}`);
    expect(bodies[0]).toContain("The node ran no check of its own");
    expect(node.said()).toContain("https://github.com/digitopvn/clarkcant/pull/7");

    await node.dispatcher.followPullRequests();
    expect(notices()).toHaveLength(0);
    pullRequest.statusCheckRollup = [{ conclusion: "FAILURE" }];
    pullRequest.reviews = [{ state: "CHANGES_REQUESTED", body: "do not read me" }];
    pullRequest.reviewDecision = "CHANGES_REQUESTED";
    await node.dispatcher.followPullRequests();
    await node.dispatcher.followPullRequests();
    expect(notices()).toHaveLength(1);
    expect(notices()[0]?.body).toContain("pull/7");
    expect(notices()[0]?.body).not.toContain("do not read me");
  });

  it("pushes nothing when the policy refuses leaving the node", async () => {
    node.policy([{ effectCategory: "external-write", decision: "deny" }]);
    await say(`/improvements work approval-refused:${TOOL} with claude code`);
    const id = taskId();
    expect(id, node.said()).not.toBe("");
    await node.settled(id);
    expect(pushed).toEqual([]);
  });

  it("starts nothing for an agent that is not here", async () => {
    await say(`/improvements work approval-refused:x with Nobody`);
    expect(taskId()).toBe("");
    expect(node.said()).toMatch(/Nobody/u);
  });
});

describe("what the host will not publish", () => {
  const publish = (changed: string, added: string, remote = "https://github.com/digitopvn/clarkcant.git") => {
    const pushes: string[] = [];
    return publishImprovement({
      path: "/copy", head: "abc", branch: "b", repository: "digitopvn/clarkcant", hypothesisId: "h", evidence: "- hypothesis: h", agent: "Codex", said: "", env: {},
      gh: async () => "",
      git: async (args) => {
        if (args[0] === "push") pushes.push("push");
        if (args[0] === "diff") return changed;
        if (args[0] === "log") return args.includes("-p") ? added : "done";
        return args[0] === "remote" ? remote : "";
      },
    }).then((result) => ({ result, pushes }));
  };

  test.each([
    ["nothing", "", "", undefined, "nothing-changed"],
    ["a workflow", ".github/workflows/x.yml", "+x", undefined, "workflows-changed"],
    ["a secret", "a.ts", `+const key = "${["ghp", "a1B2".repeat(9)].join("_")}";`, undefined, "secret-in-changes"],
    ["another remote", "a.ts", "+x", "https://github.com/someone/else.git", "wrong-remote"],
  ] as const)("holds %s", async (_, changed, added, remote, reason) => {
    expect(await publish(changed, added, remote)).toEqual({ result: { kind: "held", reason }, pushes: [] });
  });
});
