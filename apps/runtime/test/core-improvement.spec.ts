import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { checkPullRequest, pullRequestText } from "../src/core-improvement-pull-request.ts";
import { coreImprovementCommandRefusal } from "../src/core-improvement.ts";

const input = { branch: "clarkcant/task-abc", hypothesisId: "assistant-failed:rt_one", platform: "linux" as const };
const allowed = (command: string, secretRef?: string): boolean => coreImprovementCommandRefusal(command, secretRef, input) === undefined;

describe("what core-improvement work may do outside this node", () => {
  it("pushes its own branch by full refspec and opens a draft pull request that carries the evidence", () => {
    expect(allowed("git push origin HEAD:refs/heads/clarkcant/task-abc", "github_token")).toBe(true);
    expect(allowed("git push -u origin HEAD:refs/heads/clarkcant/task-abc")).toBe(true);
    expect(allowed("gh pr create --draft --title 'fix' --body 'Evidence\n- hypothesis: assistant-failed:rt_one\n## Verification\npnpm test passed'", "github_token")).toBe(true);
    expect(allowed("pnpm test")).toBe(true);
    expect(allowed("git add -A && git commit -m 'fix: x'")).toBe(true);
    expect(allowed("git branch --show-current")).toBe(true);
    expect(allowed("gh pr view 12")).toBe(true);
  });

  const push = "git push origin HEAD:refs/heads/clarkcant/task-abc";
  const body = "--body 'Evidence: assistant-failed:rt_one\nVerification: pnpm test passed'";

  it.each([
    "gh pr merge 12 --squash",
    "gh -R o/r pr merge 1",
    "gh workflow run release.yml",
    "gh repo sync o/r --force",
    "gh secret set TOKEN -b x",
    "gh alias set co 'pr merge'",
    "gh release create v1.0.0",
    "gh api -X PUT repos/digitopvn/clarkcant/pulls/1/merge",
    "gh pr review 1 --approve",
    "bash -c 'gh pr merge 1'",
    "sh -c 'git push origin HEAD:main'",
    "env gh pr merge 1",
    "X=1 gh pr merge 1",
    "echo 1 | xargs gh pr merge",
    "find . -exec gh pr merge 1 +",
    "npx gh pr merge 1",
    "(gh pr merge 1)",
    "echo $(gh pr merge 1)",
    "pnpm test && gh pr merge 1",
    "git send-pack origin HEAD:main",
    "git grep -O'gh pr merge 1' x",
    "busybox sh -c 'gh pr merge 1'",
    "git-push origin main",
    "git-send-pack origin HEAD:main",
    "ash -c 'gh pr merge 1'",
    "tcsh -c 'gh pr merge 1'",
    "flock /tmp/lock gh pr merge 1",
    "pnpm exec sh -c 'gh pr merge 1'",
    "npx -c 'gh pr merge 1'",
    "git -c alias.x='!gh pr merge 1' x",
    "git config push.default upstream",
    "git branch --set-upstream-to=origin/main",
    "git remote set-url origin https://example.invalid/x.git",
    "git checkout -B other --track origin/main",
    "git push origin main",
    "git push origin HEAD",
    "git push -u origin clarkcant/task-abc",
    "git push origin HEAD:refs/heads/main",
    `${push} --force`,
    `${push} --tags`,
    `${push} && gh pr merge 1`,
    "gh pr create --fill",
    "gh pr create --draft --title x --body 'no evidence'",
    "gh pr create --draft --title x --body 'Evidence: assistant-failed:rt_one'",
    "gh pr create --draft --title x --body 'Evidence: assistant-failed:rt_one\n## Verification\n'",
    "gh pr create --draft --title x --body 'Verification: pnpm test passed assistant-failed:rt_one'",
    `gh pr create --draft --draft=false ${body}`,
    `gh pr create -d -fR other/repo ${body}`,
    `gh pr create --draft --repo other/repo ${body}`,
    `gh pr create --title --draft ${body}`,
    `gh pr create --draft ${body} --body other`,
    "npm publish",
    "curl -X POST https://api.github.com/repos/x/y/merges -d x=y",
  ])("refuses %s", (command) => {
    expect(allowed(command)).toBe(false);
  });

  it("reads the description from its own file only, and on Windows refuses single quotes cmd.exe would not honour", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cc-pr-body-"));
    try {
      const create = 'gh pr create --draft --title "fix it" --body-file pr-body.md';
      const ask = (command: string, platform: NodeJS.Platform) =>
        coreImprovementCommandRefusal(command, "github_token", { ...input, platform, cwd }) === undefined;
      expect(ask(create, "win32")).toBe(false);
      writeFileSync(join(cwd, "pr-body.md"), "Evidence: assistant-failed:rt_one\nVerification: pnpm test passed\n");
      writeFileSync(join(cwd, "other.md"), "Evidence: assistant-failed:rt_one\nVerification: pnpm test passed\n");
      expect(ask(create, "win32")).toBe(true);
      expect(ask(create, "linux")).toBe(true);
      expect(ask(create.replace("pr-body.md", "other.md"), "linux")).toBe(false);
      expect(ask(`${create} --body x`, "linux")).toBe(false);
      expect(ask(create.replace('"fix it"', "'x --draft=false'"), "win32")).toBe(false);
      // Quoting that cmd.exe and gh split differently could smuggle in another description file.
      for (const title of ['"a\\" --body-file pr-body.md --base "x --body-file other.md"', '"a""b"', "%VAR%", '"a ^ b"']) {
        expect(ask(create.replace('"fix it"', title), "win32"), title).toBe(false);
      }
      expect(ask(`${create} --base=dev`, "win32")).toBe(true);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("never hands a secret to any other command", () => {
    expect(allowed("node release.js", "github_token")).toBe(false);
    expect(allowed("git status", "github_token")).toBe(false);
  });
});

describe("what the host says about the pull request, whatever the worker said", () => {
  const ask = (answer: string | Error) => {
    const calls: (readonly string[])[] = [];
    const check = checkPullRequest({
      repository: "digitopvn/clarkcant", branch: input.branch, hypothesisId: input.hypothesisId, env: {},
      run: (args) => {
        calls.push(args);
        if (answer instanceof Error) return Promise.reject(answer);
        return Promise.resolve(args[0] === "api" ? JSON.stringify({ default_branch: "main" }) : answer);
      },
    });
    return { check, calls };
  };

  it("asks for this branch only, and reports the draft, its checks and what its description lacks", async () => {
    const { check, calls } = ask(JSON.stringify([{
      url: "https://github.com/digitopvn/clarkcant/pull/42", isCrossRepository: false, baseRefName: "main", isDraft: true, state: "OPEN",
      body: "Evidence: assistant-failed:rt_one",
      statusCheckRollup: [{ conclusion: "SUCCESS" }, { conclusion: "FAILURE" }, { state: "PENDING" }],
    }]));
    const found = await check;
    expect(calls[1]?.slice(0, 8)).toEqual(["pr", "list", "--repo", "digitopvn/clarkcant", "--head", input.branch, "--base", "main"]);
    expect(found).toMatchObject({ kind: "found", draft: true, body: "incomplete", checks: { passed: 1, failed: 1, pending: 1 } });
    expect(pullRequestText(found, input.branch, "en")).toContain("https://github.com/digitopvn/clarkcant/pull/42");
  });

  it("says there is none, or that it could not ask, and never takes another repository's address", async () => {
    expect(await ask("[]").check).toEqual({ kind: "none" });
    expect(await ask(new Error("gh is not installed")).check).toEqual({ kind: "unchecked" });
    expect(await ask(JSON.stringify([{ url: "https://github.com/someone/else/pull/1", isCrossRepository: false, baseRefName: "main" }])).check).toEqual({ kind: "unchecked" });
  });
});
