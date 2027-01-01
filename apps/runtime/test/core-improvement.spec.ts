import { describe, expect, it } from "vitest";

import { coreImprovementCommandRefusal } from "../src/core-improvement.ts";

const input = { branch: "clarkcant/task-abc", hypothesisId: "assistant-failed:rt_one", platform: "linux" as const };
const allowed = (command: string, secretRef?: string): boolean => coreImprovementCommandRefusal(command, secretRef, input) === undefined;

describe("what core-improvement work may do outside this node", () => {
  it("pushes its own branch and opens a draft pull request that carries the evidence", () => {
    expect(allowed("git push origin clarkcant/task-abc", "github_token")).toBe(true);
    expect(allowed("git push -u origin clarkcant/task-abc")).toBe(true);
    expect(allowed("gh pr create --draft --title 'fix' --body 'Evidence\n- hypothesis: assistant-failed:rt_one'", "github_token")).toBe(true);
    expect(allowed("pnpm test")).toBe(true);
    expect(allowed("git commit -m 'fix: x'")).toBe(true);
  });

  it.each([
    "gh pr merge 12 --squash",
    "gh pr create --fill",
    "gh pr create --draft --title x --body 'no evidence'",
    "gh pr create --draft --repo other/repo --body assistant-failed:rt_one",
    "gh release create v1.0.0",
    "gh api -X PUT repos/digitopvn/clarkcant/pulls/1/merge",
    "gh pr review 1 --approve",
    "git push origin main",
    "git push origin HEAD",
    "git push origin clarkcant/task-abc:main",
    "git push --force origin clarkcant/task-abc",
    "git push origin clarkcant/task-abc --tags",
    "git push origin clarkcant/task-abc && gh pr merge 1",
    "npm publish",
    "curl -X POST https://api.github.com/repos/x/y/merges -d x=y",
  ])("refuses %s", (command) => {
    expect(allowed(command)).toBe(false);
  });

  it("never hands a secret to any other command", () => {
    expect(allowed("node release.js", "github_token")).toBe(false);
  });
});
