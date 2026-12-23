import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";

import { installFakeAgents } from "../../../runtime/test/fixtures/coding-agents/index.ts";
import { paintMarked, rgbaPng, startFakeImageService, type FakeImageService } from "../../../runtime/src/test-support/fake-image-service.ts";
import { audit, readNode, type Asked, type NodeRecord } from "../../../../tools/evidence/ledger-audit.ts";
import { removeTestDirectory } from "../../../../tools/test-cleanup.ts";
import { startOwnNode, type OwnNode } from "../own-node.ts";

/**
 * Everything one person needs for an afternoon's work, on one machine: a node with a project, two coding agents, an
 * image service and a signed-in browser. The model, the voice, the agents and the service are scripted; the node, the
 * browser and what the node writes down are real.
 */
export interface ReleaseBench {
  node: OwnNode;
  page: Page;
  service: FakeImageService;
  agents: ReturnType<typeof installFakeAgents>;
  /** The Git project the agents are sent to. */
  project: string;
  api: <T>(method: string, path: string, body?: unknown) => Promise<T>;
  /** Say one sentence, in the way this journey is worked in, and wait until it stands in the conversation. */
  tell: (sentence: string) => Promise<void>;
  /** The photo editor's own command, in the same way. */
  tellEditor: (sentence: string) => Promise<void>;
  record: () => NodeRecord;
  /** How a piece of work stands in the node's own table. */
  taskState: (taskId: string) => string | undefined;
  close: () => Promise<void>;
}

export type Way = "voice" | "chat";

const SIZE = { width: 240, height: 160 };
/** The thing to remove: a red block on a blue scene. */
const BIN = { x: 150, y: 90, width: 30, height: 40 };
const BLUE = [40, 100, 160, 255];
const RED = [200, 30, 30, 255];
const GREEN = [20, 180, 40, 255];
/** One second of 16 kHz PCM16: as much as the scripted recogniser needs to hear one sentence, and no second one. */
const ONE_SENTENCE = 32_000;

const photo = (): { name: string; mimeType: string; buffer: Buffer } => {
  const pixels = new Uint8Array(SIZE.width * SIZE.height * 4);
  for (let y = 0; y < SIZE.height; y++) {
    for (let x = 0; x < SIZE.width; x++) {
      const inBin = x >= BIN.x && x < BIN.x + BIN.width && y >= BIN.y && y < BIN.y + BIN.height;
      pixels.set(inBin ? RED : BLUE, (y * SIZE.width + x) * 4);
    }
  }
  return { name: "bai-bien.png", mimeType: "image/png", buffer: rgbaPng(SIZE.width, SIZE.height, pixels) };
};

const git = (cwd: string, ...args: string[]): void => {
  execFileSync("git", ["-c", "user.name=Example", "-c", "user.email=example@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe" });
};

export async function openBench(browser: Browser, way: Way, workspace: boolean): Promise<ReleaseBench> {
  const directory = mkdtempSync(join(tmpdir(), "clarkcant-release-"));
  const agents = installFakeAgents(directory);
  const service = await startFakeImageService({ render: (submission) => paintMarked(submission, GREEN, [1, 2, 3, 255]) });
  const { PATH: stands = "", ...home } = agents.source() as Record<string, string>;
  // Only the stand-ins and the system's own tools: an agent somebody has installed on this machine cannot be started.
  // `CC_SESSION_FIXTURE` would leave every task waiting for a worker that never starts; here the workers are the stand-ins.
  const node = await startOwnNode("release", {
    ...home, CC_SESSION_FIXTURE: "0", PATH: [stands, "/usr/bin", "/bin"].join(delimiter), CC_IMAGE_EDIT_FIXTURE: "1", CC_IMAGE_EDIT_FIXTURE_ORIGIN: service.origin,
  });
  let context: BrowserContext | undefined;
  const close = async (): Promise<void> => {
    await context?.close();
    await node.stop();
    await service.close();
    await removeTestDirectory(directory);
  };
  try {
    const headers = { authorization: `Bearer ${node.localToken}`, "content-type": "application/json" };
    const api: ReleaseBench["api"] = async (method, path, body) => {
      const response = await fetch(`${node.origin}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const answer = await response.text();
      if (!response.ok) throw new Error(`${method} ${path} answered ${String(response.status)}: ${answer}`);
      return JSON.parse(answer) as never;
    };
    if (!workspace) await api("PUT", "/preferences/experience.canvas", { value: false });

    // The project every fixture node comes with, made into the Git project the agents work on copies of.
    const project = demoProject(node.dataDir);
    writeFileSync(join(project, "account.ts"), "export function getUserId() { return 1; }\n");
    git(project, "init", "--initial-branch=main");
    git(project, "add", ".");
    git(project, "commit", "-m", "Start");

    context = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 }, permissions: ["microphone"] });
    context.setDefaultTimeout(20_000);
    const page = await context.newPage();
    await page.routeWebSocket((url) => url.pathname === "/voice", (socket) => {
      const server = socket.connectToServer();
      let left = ONE_SENTENCE;
      socket.onMessage((frame) => {
        if (typeof frame === "string") return server.send(frame);
        if (left === 0) return;
        const heard = frame.subarray(0, left);
        left -= heard.byteLength;
        server.send(heard);
      });
    });
    const { links } = (await node.cli("web", "code")) as { links: string[] };
    await page.goto(links[0] ?? "");
    const start = page.locator("[data-onboarding-start]");
    await expect(start.or(composer(page))).toBeVisible({ timeout: 20_000 });
    if (await start.isVisible()) await start.click();
    await expect(composer(page)).toBeVisible();

    const script = (sentence: string): Promise<unknown> => api("POST", "/voice-fixture/words", { words: sentence });
    const tell = async (sentence: string): Promise<void> => {
      if (way === "voice") {
        await script(sentence);
        await page.locator('button[data-voice-open="true"]').click();
      } else {
        await composer(page).fill(sentence);
        await composer(page).press("Enter");
      }
      await expect.poll(() => said(readNode(node.dataDir)), { timeout: 30_000 }).toContain(sentence);
      if (way === "voice") await page.locator("[data-voice-end]").click();
    };
    const tellEditor = async (sentence: string): Promise<void> => {
      if (way === "voice") {
        await script(sentence);
        await page.locator("[data-photo-edit]").click();
        await page.locator("[data-photo-editor] [data-photo-voice]").press("Enter");
      } else {
        await composer(page).fill(sentence);
        await composer(page).press("Enter");
      }
      await expect(page.locator("[data-photo-editor] [data-photo-brightness]")).toHaveValue("10", { timeout: 30_000 });
    };
    const taskState = (taskId: string): string | undefined => {
      const db = new DatabaseSync(join(node.dataDir, "node.sqlite"), { readOnly: true, timeout: 5_000 });
      try {
        return (db.prepare("SELECT state FROM tasks WHERE task_id = ?").get(taskId) as { state: string } | undefined)?.state;
      } finally {
        db.close();
      }
    };
    return { node, page, service, agents, project, api, tell, tellEditor, record: () => readNode(node.dataDir), taskState, close };
  } catch (cause) {
    await close();
    throw cause;
  }
}

function demoProject(dataDir: string): string {
  const found = readdirSync(dataDir, { recursive: true, encoding: "utf8" }).find((path) => /(?:^|[\\/])demo-app$/u.test(path));
  if (found === undefined) throw new Error("the fixture node has no demo project");
  mkdirSync(join(dataDir, found), { recursive: true });
  return join(dataDir, found);
}

export const composer = (page: Page): Locator => page.locator("[data-composer]");

/** Everything people said, in order. */
export const said = (record: NodeRecord): string[] => record.messages.filter(({ byPerson }) => byPerson).map(({ text }) => text);

/** Choose the photo in the composer and wait until the node holds it. Answers with its id. */
export async function attachPhoto({ page }: ReleaseBench): Promise<string> {
  await page.locator("[data-attachment-input]").setInputFiles(photo());
  const chip = page.locator("[data-attachment-chip]");
  await expect(chip).toHaveAttribute("data-attachment-state", /local|ready/u);
  const uploaded = page.waitForResponse((response) => new URL(response.url()).pathname === "/attachments" && response.request().method() === "POST");
  await page.locator("[data-transfer-upload]").click();
  const { attachmentRef } = (await (await uploaded).json()) as { attachmentRef: { attachmentId: string } };
  await expect(chip).toHaveAttribute("data-attachment-state", "ready");
  return attachmentRef.attachmentId;
}

export async function enterServiceKey({ page }: ReleaseBench): Promise<void> {
  const editor = page.locator("[data-photo-editor]");
  await editor.locator("[data-photo-service-settings]").click();
  const settings = page.locator('[data-photo-edits-settings="true"]');
  await settings.locator("[data-photo-edits-key]").fill("stand-in-key");
  await settings.locator("[data-photo-edits-save-key]").click();
  await expect(settings.locator('[data-photo-edits-key="saved"]')).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await page.locator("[data-photo-edit]").click();
}

export async function markBin({ page }: ReleaseBench): Promise<void> {
  for (const [key, value] of Object.entries({ width: BIN.width, height: BIN.height, x: BIN.x, y: BIN.y })) {
    const input = page.locator(`[data-photo-editor] [data-photo-region="${key}"]`);
    await input.fill(String(value));
    await input.press("Enter");
    await expect(input).toHaveValue(String(value));
  }
}

export { audit, type Asked, type NodeRecord };
