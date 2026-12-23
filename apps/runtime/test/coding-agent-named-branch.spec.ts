import { describe, expect, it } from "vitest";

import { agentsNamedIn, CODING_AGENTS } from "../src/coding-agents/discovery.ts";
import { branchCalled, branchNamedIn, saysBranch } from "../src/coding-agents/named-branch.ts";

const HEADS = ["main", "dev", "feature/login-form", "release-1.2", "test", "login"];

describe("the branch a person's words name", () => {
  it.each([
    ["Giao Claude sửa get user ID trên main, à không, nhánh dev", "dev"],
    ["giao Claude sửa get user ID trên main à không nhánh dev", "dev"],
    ["trên main, à không phải, nhánh dev", "dev"],
    ["sửa Atlas trên dev, không phải main", "dev"],
    ["trên main không phải dev", "main"],
    ["trên dev không phải là nhánh main", "dev"],
    ["sửa Atlas trên dev chứ không phải main", "dev"],
    ["sửa nhánh dev, đừng đụng main", "dev"],
    ["tạo từ main, làm trên dev", "dev"],
    ["Fix it on main. No, wait, dev.", "dev"],
    ["fix it on main, I mean dev", "dev"],
    ["fix it on dev, not main", "dev"],
    ["don't touch main, work on dev", "dev"],
    ["compare dev with main and fix on dev", "dev"],
    ["on branch feature slash login dash form", "feature/login-form"],
    ["trên nhánh release 1.2", "release-1.2"],
    ["fix the test on dev", "dev"],
    ["on DEV", "dev"],
  ])("“%s” is %s", (said, branch) => {
    expect(branchNamedIn(said, HEADS)).toEqual({ kind: "one", branch });
  });

  it.each(["fix the login test", "fix login on main page", "merge dev into main", "chi nhánh Hà Nội", "review the branch protection rules"])(
    "“%s” names none", (said) => {
      expect(branchNamedIn(said, HEADS)).toEqual({ kind: "none" });
    });

  it.each(["trên main hoặc dev", "on main or dev", "trên main, à dev", "trên dev à không phải main"])(
    "“%s” could be either, so neither is taken", (said) => {
      expect(branchNamedIn(said, HEADS)).toMatchObject({ kind: "several" });
    });

  it("keeps the name of a branch the project does not have", () => {
    expect(branchNamedIn("nhánh staging", HEADS)).toEqual({ kind: "unknown", name: "staging" });
    expect(branchCalled("staging", HEADS)).toBeUndefined();
  });

  it("tells a branch that is asked for from one that is ruled out", () => {
    expect(saysBranch("start from dev and fix it", "dev", HEADS)).toBe("yes");
    expect(saysBranch("work on dev, not main", "main", HEADS)).toBe("not-that-one");
    expect(saysBranch("sửa trên dev, không phải main", "main", HEADS)).toBe("not-that-one");
    expect(saysBranch("fix it", "dev", HEADS)).toBe("no");
  });
});

describe("the agent a person's words name", () => {
  const agents = CODING_AGENTS.map((adapter) => ({ adapter }));
  it.each([
    ["Giao Claude, à không, Codex sửa Atlas", ["codex"]],
    ["Giao Claude à không Codex sửa Atlas", ["codex"]],
    ["Have Claude Code, no, sorry, Codex fix Atlas", ["codex"]],
    ["Giao Codex, không phải Claude, sửa Atlas", ["codex"]],
    ["Have Codex, not Claude, fix Atlas", ["codex"]],
    ["Have Codex review Claude's changes", ["claude", "codex"]],
    ["Giao Claude à không phải Codex sửa Atlas", ["claude", "codex"]],
    ["ask claudette", []],
  ])("“%s”", (said, named) => {
    expect(agentsNamedIn(agents, said).map(({ adapter }) => adapter.spokenNames.at(-1)).sort()).toEqual(named);
  });
});
