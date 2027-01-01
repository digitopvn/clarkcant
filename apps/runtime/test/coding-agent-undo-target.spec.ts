import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect } from "vitest";

import { codingAgentChangesResponseSchema } from "@clarkcant/contracts";
import { trackedTests } from "../../../tools/test-cleanup.ts";
import { agentRunBinding } from "../src/git-observation.ts";
import { agentNode, git, type AgentNode } from "./fixtures/coding-agents/node.ts";

const { it, settled } = trackedTests(60_000);
let node: AgentNode | undefined;

afterEach(async () => {
  await settled();
  await node?.close();
  node = undefined;
});

it("only takes changes out of the checkout that received them, even when the bytes still match", async () => {
  const on = node = agentNode();
  const instructions = "[[write notes.md|only on main]]";
  const id = await on.started("Have Claude work on Atlas", { action: "start", agent: "claude", project: "Atlas", instructions });
  expect((await on.settled(id)).state).toBe("succeeded");
  const binding = agentRunBinding(on.services, id);
  const route = `/tasks/${id}/changes`;
  const view = codingAgentChangesResponseSchema.parse((await on.request("POST", route, { version: 2, binding })).body);
  if (view.status !== "available") throw new Error(view.status);
  const { headSha, digest, destination } = view;
  expect((await on.request("POST", route + "/bring", { version: 2, binding, headSha, digest, destination })).body).toMatchObject({ status: "done" });
  const undo = async () => (await on.request("POST", route + "/take-out", { version: 1, binding })).body;
  const text = () => readFileSync(join(on.project, "notes.md"), "utf8");
  git(on.project, "switch", "-q", "-c", "alternate");
  expect(await undo()).toEqual({ status: "changed" });
  expect(text()).toContain("only on main");
  git(on.project, "switch", "-q", "--detach");
  expect(await undo()).toEqual({ status: "changed" });
  git(on.project, "switch", "-q", "main");
  const record = join(on.services.runtime.dataDir, "brought-changes", `${id}.json`);
  const original = readFileSync(record, "utf8");
  const old = JSON.parse(original) as { version: number; destination?: unknown };
  old.version = 1;
  delete old.destination;
  writeFileSync(record, JSON.stringify(old));
  expect(await undo()).toEqual({ status: "changed" });
  expect(text()).toContain("only on main");
  writeFileSync(record, original);
  expect(await undo()).toMatchObject({ status: "done" });
  expect(git(on.project, "status", "--porcelain")).toBe("");
});
