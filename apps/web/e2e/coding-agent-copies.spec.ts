import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

/**
 * The copies coding agents worked in, seen and removed by a person in Settings.
 *
 * The copies are real: Git worktrees of a made-up project, put where this suite's node keeps them, read and removed by
 * that node. No agent runs here, so what one was for is given in the second test. No folder is ever really opened,
 * because that would start a file manager on the machine that runs the suite.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const EVIDENCE = join(process.cwd(), "plans", "reports", "evidence");
const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error("CC_E2E_NODE_PORT is not set, so this suite does not know which node it is testing; run it through playwright.config.ts");
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;
const COPIES = `${GATEWAY}/coding-agents/copies`;

function token(): string {
  const parsed = JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string" || parsed.localToken === "") throw new Error("no local token");
  return parsed.localToken;
}

const git = (cwd: string, ...args: string[]): void => {
  execFileSync("git", ["-c", "user.name=Example", "-c", "user.email=example@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe" });
};

async function openCopies(page: Page): Promise<Locator> {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  await page.locator("[data-settings='true']").click();
  await page.locator("#cc-tab-control").click();
  const section = page.locator('[data-agent-copies="found"]');
  await expect(section).toBeVisible({ timeout: 20_000 });
  return section;
}

const said = (section: Locator, kind: string): Locator => section.locator(`[data-agent-copy-outcome="${kind}"]`);

test.describe("copies on disk", () => {
  let home: string;
  let atlas: string;
  let made: string[] = [];

  /** A copy as this node makes one: a worktree on a branch of its own, in the folder named after its task. */
  const copyOf = (digit: string): { copyId: string; path: string } => {
    const copyId = `task_agent_${digit.repeat(64)}`;
    const path = join(DATA_DIR, "worktrees", copyId, `atlas-${digit.repeat(8)}`);
    mkdirSync(dirname(path), { recursive: true });
    made.push(dirname(path));
    git(atlas, "worktree", "add", "-b", `clarkcant/task-${copyId}`, path);
    return { copyId, path };
  };

  test.beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "cc-copies-"));
    atlas = join(home, "atlas");
    mkdirSync(atlas);
    made = [];
    git(atlas, "init", "-b", "main");
    writeFileSync(join(atlas, "README.md"), "# Atlas\n");
    git(atlas, "add", ".");
    git(atlas, "commit", "-m", "Start");
  });
  test.afterEach(() => {
    for (const folder of made) rmSync(folder, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  test("a person removes a copy that holds nothing at once, and one that holds work only after reading what is lost", async ({ page }) => {
    const empty = copyOf("a");
    const work = copyOf("b");
    writeFileSync(join(work.path, "search.ts"), "export const search = 1;\n");

    const section = await openCopies(page);
    const emptyRow = section.locator(`[data-agent-copy="${empty.copyId}"]`);
    const workRow = section.locator(`[data-agent-copy="${work.copyId}"]`);
    await expect(emptyRow.locator('[data-agent-copy-holds="nothing"]')).toBeVisible();
    await expect(workRow.locator('[data-agent-copy-holds="work"]')).toContainText("1");
    await expect(workRow).toContainText("atlas");
    await expect(workRow).toContainText(work.path);

    await emptyRow.getByRole("button").nth(1).press("Enter");
    await expect(said(section, "removed")).toContainText("atlas");
    await expect(said(section, "removed")).toBeFocused();
    await expect(emptyRow).toHaveCount(0);
    expect(existsSync(empty.path)).toBe(false);

    // Asked first. The keyboard starts on keeping it, and keeping it goes back to where Remove was pressed.
    const remove = workRow.getByRole("button").nth(1);
    await remove.press("Enter");
    const question = workRow.locator("[data-agent-copy-asking]");
    await expect(question).toContainText("1");
    await expect(question.getByRole("button").first()).toBeFocused();
    await section.scrollIntoViewIfNeeded();
    await workRow.screenshot({ path: join(EVIDENCE, "coding-agent-copy-question.png") });
    await page.keyboard.press("Enter");
    await expect(question).toHaveCount(0);
    await expect(remove).toBeFocused();
    expect(existsSync(join(work.path, "search.ts"))).toBe(true);

    // The agent's copy changed while the question was on screen: what the person agreed to lose is not what is there now.
    await remove.press("Enter");
    writeFileSync(join(work.path, "later.ts"), "export const later = 1;\n");
    await question.getByRole("button").last().click();
    await expect(said(section, "COPY_CHANGED")).toBeVisible();
    expect(existsSync(join(work.path, "later.ts"))).toBe(true);
    await expect(workRow.locator('[data-agent-copy-holds="work"]')).toContainText("2");

    await remove.press("Enter");
    await question.getByRole("button").last().press("Enter");
    await expect(said(section, "removed")).toBeFocused();
    await expect(workRow).toHaveCount(0);
    expect(existsSync(work.path)).toBe(false);
    // The project itself, and the branch the agent worked on, are as they were.
    expect(existsSync(join(atlas, "README.md"))).toBe(true);
    git(atlas, "rev-parse", "--verify", `refs/heads/clarkcant/task-${work.copyId}`);
  });
});

test("a person reads what each copy was for, opens one, and cannot remove one an agent works in", async ({ page }) => {
  const copy = (id: string, more: object) => ({
    copyId: `task_agent_${id}`, project: "atlas", agent: "Agent One", path: `/srv/clark/worktrees/task_agent_${id}/atlas-1a2b3c4d`, branch: `clarkcant/task-${id}`,
    inUse: false, bytes: 48_234_496, bytesExact: true, changedAt: "2026-01-05T09:00:00.000Z", onlyHere: { files: 0, commits: 0, ignored: true }, digest: "a".repeat(64), ...more,
  });
  let opened = { status: 200, body: { opened: true } as object };
  await page.route(COPIES, (route) => route.fulfill({
    json: {
      copies: [
        copy("one", { goal: "Add a search box to the list of trips and test it with long place names", inUse: true, onlyHere: { files: 4, commits: 2, ignored: true } }),
        copy("two", { project: "a-project-with-a-rather-long-name-that-has-to-wrap", goal: "Tidy up the tests" }),
      ],
      omitted: 3,
    },
    headers: { "access-control-allow-origin": "*" },
  }));
  await page.route(`${COPIES}/*/open`, (route) => route.request().method() === "OPTIONS" ? route.fallback()
    : route.fulfill({ status: opened.status, json: opened.body, headers: { "access-control-allow-origin": "*" } }));
  let removals = 0;
  await page.route(`${COPIES}/*/remove`, (route) => { removals += 1; return route.abort(); });

  const section = await openCopies(page);
  const busy = section.locator('[data-agent-copy="task_agent_one"]');
  await expect(busy).toContainText("Add a search box");
  await expect(section.locator('[data-agent-copies-omitted="3"]')).toBeVisible();
  await expect(busy.getByRole("button").nth(1)).toBeDisabled();
  await busy.getByRole("button").nth(1).click({ force: true });
  await expect(section.locator("[data-agent-copy-asking]")).toHaveCount(0);
  expect(removals).toBe(0);

  const open = section.locator('[data-agent-copy="task_agent_two"]').getByRole("button").first();
  await open.click();
  await expect(said(section, "opened")).toBeVisible();
  opened = { status: 409, body: { code: "OPEN_UNAVAILABLE", message: "this machine has nothing that can show the folder" } };
  await open.click();
  await expect(said(section, "OPEN_UNAVAILABLE")).toBeVisible();
  await expect(section).not.toContainText("OPEN_UNAVAILABLE");

  await section.scrollIntoViewIfNeeded();
  await section.screenshot({ path: join(EVIDENCE, "coding-agent-copies.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await section.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await section.screenshot({ path: join(EVIDENCE, "coding-agent-copies-narrow.png") });
});
