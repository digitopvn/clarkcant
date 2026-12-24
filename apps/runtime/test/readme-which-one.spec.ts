import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { COMPOSER_SURFACE_HEADER, conversationIdSchema, DEFAULT_EXECUTION_POLICY_CONFIG, nodeIdSchema, principalIdSchema, type AttachmentRef, type MessageBlock } from "@clarkcant/contracts";
import { advanceResolving, applyTaskEvent, createTask, EXECUTION_POLICY_PREFERENCE_KEY, setPreference, writeRegisteredPreference } from "@clarkcant/core";
import { CONTROLLED_CODE_TASK, inspectReadmeSource, managedRepositoryId, managedWorktreePath } from "@clarkcant/project-work";
import { allRows, appendMessage, createConversation, getTask, messagesSince, nextMessageSequence, oneRow, README_RECOVERY_PREFIX } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { answerSpokenQuestion, answerSpokenSentence } from "../src/bootstrap/voice-bootstrap.ts";
import { handleRequest } from "../src/gateway.ts";
import { indexDirectoryPath, type ProjectFinderDeps } from "../src/project-finder.ts";
import { createReadmeImagesTool, readmeRequest } from "../src/readme-images-tool.ts";
import { previewReadmeDraft, readmeTaskCard, readmeUndoId, reviewReadmeDraft, undoReadmeDraft } from "../src/readme-review.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { createTaskDispatcher, type TaskDispatcher } from "../src/task-dispatch.ts";
import { taskDispatchReports } from "../src/task-reporting.ts";
import { png, storeSelectionFile } from "./fixtures/selected-images.ts";

/** Which README of a project gets the pictures, in which language and in which folder, from the sentence to the Undo. */
const { it, settled } = trackedTests(90_000);
const conversationId = "conv_which";
const english = "# Atlas\n\nMaps for the operations team, on your own computer.\n\n## Install\n\nRun the command below.\n";
const vietnamese = "# Bản đồ Atlas\n\nCông cụ xem bản đồ cho nhóm vận hành, chạy trên máy của bạn.\n\n## Cài đặt\n\nChạy lệnh bên dưới.\n";
let dir: string;
let repo: string;
let projectId: string;
let services: NodeServices;
let dispatcher: TaskDispatcher;

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, {
    cwd, windowsHide: true, encoding: "utf8",
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
}

/** The project as Git has it. Every file is one line of the set-up, so a case shows all that matters to it. */
function project(files: Record<string, string | Buffer>) {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), body);
  }
  git(repo, "add", ".");
  git(repo, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "initial");
  const indexed = indexDirectoryPath(services.projects, repo);
  if (!indexed.ok) throw new Error(indexed.message);
  ({ projectId } = indexed);
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-which-")));
  services = bootNodeServices({ dataDir: join(dir, "node"), label: "README test" });
  const { conductor, runtime } = services;
  const roots = [join(dir, "projects")];
  const projects: ProjectFinderDeps = { ...conductor, roots: () => roots, home: () => dir, ignore: () => [] };
  services.projects = projects;
  repo = join(dir, "projects", "Atlas");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "--initial-branch=main");
  git(repo, "config", "core.autocrlf", "false");
  const stored = writeRegisteredPreference(conductor, {
    principalId: runtime.identity.ownerPrincipalId, key: EXECUTION_POLICY_PREFERENCE_KEY, source: "user",
    value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [{ effectCategory: "local-write", decision: "execute" }] },
  });
  if (!stored.ok) throw new Error(stored.message);
  createConversation(runtime.db, { conversationId, homeNodeId: runtime.identity.nodeId, at: conductor.now() });
  const worktreesDir = join(runtime.dataDir, "worktrees");
  dispatcher = createTaskDispatcher({
    conductor, ownedRoots: projects.roots, worktreesDir: () => worktreesDir, ...taskDispatchReports(services),
    projectRoots: projects.roots, ownerPrincipalId: () => runtime.identity.ownerPrincipalId, readmeImages: { dataDir: runtime.dataDir, projects },
  });
  services.taskDispatch = dispatcher;
});

afterEach(async () => {
  await settled();
  try {
    dispatcher.close();
    dispatcher.stopAll();
    expect(await dispatcher.drain(30_000)).toBe(true);
  } finally {
    services.runtime.close();
    await removeTestDirectory(dir);
  }
}, 45_000);

function shots() {
  const { db, dataDir, identity: { ownerPrincipalId: principalId } } = services.runtime;
  return [["website-homepage", 40], ["man-hinh-ban-do", 90]].map(([name, shade]) => {
    const bytes = png(shade as number, 0, 400);
    return { bytes, ref: storeSelectionFile({ db, dataDir, principalId, conversationId }, name as string, bytes) };
  });
}
const settle = async () => expect(await dispatcher.drain(60_000)).toBe(true);
const post = async (path: string, body: object, surface = "composer") => (await handleRequest({ services }, {
  method: "POST", path: `/conversations/${conversationId}/${path}`, query: {},
  headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, [COMPOSER_SURFACE_HEADER]: surface }, body: JSON.stringify(body),
})) as { status: number; body: { code?: string; error?: { code: string; message: string }; note?: string } };
const send = (text: string, refs: readonly AttachmentRef[] = [], surface?: string) => post("messages", { text, attachmentIds: refs.map((ref) => ref.attachmentId) }, surface);
const blocks = () => messagesSince(services.runtime.db, conversationId, 0).flatMap((message) => message.blocks as MessageBlock[]);
const lastText = () => blocks().findLast((block) => block.type === "text")?.content;
const question = () => blocks().findLast((block) => block.type === "question-card") as Extract<MessageBlock, { type: "question-card" }> | undefined;
const taskIds = () => allRows<{ task_id: string }>(services.runtime.db, "SELECT task_id FROM tasks WHERE origin LIKE '%readmeImages%' ORDER BY created_at").map((row) => row.task_id);
const treeOf = (taskId: string) => managedWorktreePath(join(services.runtime.dataDir, "worktrees"), taskId, repo);
const inDraft = (taskId: string, file: string) => readFileSync(join(treeOf(taskId), file), "utf8");
const speakEnglish = () => setPreference(services.conductor, {
  principalId: services.runtime.identity.ownerPrincipalId, key: "experience.language", scope: "global", value: "en", source: "user",
});

/** The one draft there is, reviewed, previewed and taken back: nothing of it is left and the project was never touched. */
async function reviewAndUndo(taskId: string, files: string[], originals: Record<string, string>, pictures: string[]) {
  const card = readmeTaskCard(services, taskId, conversationId)!;
  expect(card.changes.map(({ target }) => target)).toEqual(files);
  const review = await reviewReadmeDraft(services, taskId, card.readmeReview!);
  expect(review).toMatchObject({ status: "current", undoAvailable: true });
  if (review.status !== "current") throw new Error("Expected a review.");
  expect(review.card.files.map(({ path }) => path)).toEqual([...files, ...pictures]);
  const preview = await previewReadmeDraft(services, taskId, card.readmeReview!);
  expect(await undoReadmeDraft(services, taskId, card.readmeReview!)).toMatchObject({ status: "undoing" });
  await settle();
  expect(getTask(services.runtime.db, readmeUndoId(taskId))?.state).toBe("succeeded");
  for (const [file, text] of Object.entries(originals)) expect(inDraft(taskId, file)).toBe(text);
  for (const path of pictures) expect(existsSync(join(treeOf(taskId), path))).toBe(false);
  expect(git(treeOf(taskId), "status", "--porcelain")).toBe("");
  expect(git(repo, "status", "--porcelain")).toBe("");
  return { card, preview };
}

describe("a README in another language", () => {
  it("gets a heading and descriptions in the language it is written in, whatever language Clark speaks", async () => {
    speakEnglish();
    project({ "README.md": vietnamese });
    await send("Add these images to the Atlas README.", shots().map(({ ref }) => ref));
    await settle();
    const [taskId] = taskIds() as [string];
    expect(inDraft(taskId, "README.md")).toBe(vietnamese.replace("## Cài đặt",
      "## Ảnh chụp màn hình\n\n![Trang chủ](docs/images/homepage.png)\n\n![Man hinh ban do](docs/images/man-hinh-ban-do.png)\n\n## Cài đặt"));
    const { card } = await reviewAndUndo(taskId, ["README.md"], { "README.md": vietnamese }, ["docs/images/homepage.png", "docs/images/man-hinh-ban-do.png"]);
    expect(card.goal).toBe("README.md draft · Atlas");
  });

  it("changes README.vi.md alone when asked for the Vietnamese one, and says nothing about the other", async () => {
    project({ "README.md": english, "README.vi.md": vietnamese, ".github/assets/logo.png": png(10) });
    await send("Thêm mấy ảnh này vào README tiếng Việt của Atlas", shots().map(({ ref }) => ref));
    expect(lastText()).toContain("bản nháp README.vi.md cho Atlas với 2 ảnh");
    await settle();
    const [taskId] = taskIds() as [string];
    expect(inDraft(taskId, "README.md")).toBe(english);
    expect(inDraft(taskId, "README.vi.md")).toContain("## Ảnh chụp màn hình\n\n![Trang chủ](.github/assets/homepage.png)");
    const { card } = await reviewAndUndo(taskId, ["README.vi.md"], { "README.vi.md": vietnamese },
      [".github/assets/homepage.png", ".github/assets/man-hinh-ban-do.png"]);
    expect(card.goal).toBe("Bản nháp README.vi.md · Atlas");
    expect(lastText()).toBe("Đã khôi phục README.vi.md và xóa các ảnh vừa thêm trong bản sao riêng. Thư mục gốc vẫn giữ nguyên.");
  });

  it("changes both in one draft with one copy of each picture, and one Undo restores both", async () => {
    project({ "README.md": english, "README.vi.md": vietnamese });
    const selected = shots();
    await send("Thêm mấy ảnh này vào cả hai README của Atlas", selected.map(({ ref }) => ref));
    await settle();
    const [taskId] = taskIds() as [string];
    expect(inDraft(taskId, "README.md")).toContain("## Screenshots\n\n![Homepage](docs/images/homepage.png)");
    expect(inDraft(taskId, "README.vi.md")).toContain("## Ảnh chụp màn hình\n\n![Trang chủ](docs/images/homepage.png)");
    const pictures = ["docs/images/homepage.png", "docs/images/man-hinh-ban-do.png"];
    expect(pictures.map((path) => readFileSync(join(treeOf(taskId), path)))).toEqual(selected.map(({ bytes }) => bytes));
    const { card, preview } = await reviewAndUndo(taskId, ["README.md", "README.vi.md"], { "README.md": english, "README.vi.md": vietnamese }, pictures);
    expect(card.goal).toBe("Bản nháp README.md và README.vi.md · Atlas");
    expect(preview).toMatchObject({ status: "current", images: pictures.map((path) => ({ path })) });
  });

  for (const [kind, shownAt] of [["an ordinary folder", "docs/images/old.png"], ["a folder named in Vietnamese", "docs/ảnh/cu.PNG"]] as const) {
    it(`is drafted, previewed and undone when only one of the two shows a picture already, from ${kind}`, async () => {
      const selected = shots();
      const shown = `${english}\n## Screenshots\n\n![Home](${shownAt})\n`;
      project({ "README.md": shown, "README.vi.md": vietnamese, [shownAt]: selected[0]!.bytes });
      await send("Thêm mấy ảnh này vào cả hai README của Atlas", selected.map(({ ref }) => ref));
      await settle();
      const [taskId] = taskIds() as [string];
      expect(getTask(services.runtime.db, taskId)?.state).toBe("succeeded");
      const second = shownAt.startsWith("docs/images/") ? shownAt : "docs/images/homepage.png";
      expect(inDraft(taskId, "README.vi.md")).toContain(`![Trang chủ](${second})`);
      const written = second === shownAt ? ["docs/images/man-hinh-ban-do.png"] : ["docs/images/man-hinh-ban-do.png", second];
      const { preview } = await reviewAndUndo(taskId, ["README.md", "README.vi.md"], { "README.md": shown, "README.vi.md": vietnamese }, written);
      expect(preview.status === "current" && preview.images.map(({ path }) => path).sort()).toEqual([...new Set([...written, second])].sort());
    });
  }

  it("adds to README.md when nobody named one, and says that the translation stays as it is", async () => {
    project({ "README.md": english, "README.vi.md": vietnamese });
    await send("Thêm mấy ảnh này vào README của Atlas", shots().map(({ ref }) => ref));
    expect(lastText()).toContain("README.vi.md vẫn giữ nguyên.");
    await settle();
    expect(inDraft(taskIds()[0]!, "README.vi.md")).toBe(vietnamese);
  });
});

describe("the README of a part of the project", () => {
  const monorepo = { "README.md": english, "packages/web/README.md": english.replace("# Atlas", "# Atlas web"), "packages/core/README.md": "# Core\n\nShared code.\n" };

  it("keeps its pictures in the part's own folder", async () => {
    project(monorepo);
    await send("Thêm mấy ảnh này vào README của gói web trong Atlas", shots().map(({ ref }) => ref));
    expect(question()).toBeUndefined();
    await settle();
    const [taskId] = taskIds() as [string];
    expect(inDraft(taskId, "README.md")).toBe(english);
    expect(inDraft(taskId, "packages/web/README.md")).toContain("![Homepage](docs/images/homepage.png)");
    await reviewAndUndo(taskId, ["packages/web/README.md"], { "packages/web/README.md": monorepo["packages/web/README.md"] },
      ["packages/web/docs/images/homepage.png", "packages/web/docs/images/man-hinh-ban-do.png"]);
  });

  it("is asked about once with the names when two fit, and a tap on one starts that draft", async () => {
    project({ ...monorepo, "apps/web/README.md": "# Web app\n\nThe app people open.\n" });
    const refs = shots().map(({ ref }) => ref);
    await send("Thêm mấy ảnh này vào README của web trong Atlas", refs);
    const asked = question()!;
    expect(asked.prompt).toBe("Có nhiều README khớp với lời bạn: apps/web và packages/web. Bạn muốn thêm ảnh vào README nào?");
    expect(asked.options.map(({ label }) => label)).toEqual(["apps/web", "packages/web"]);
    expect(taskIds()).toEqual([]);
    const { questionId, options } = asked;
    // Neither a program nor an answer nobody offered decides for the person, and the question stays open.
    expect((await post(`questions/${questionId}/answer`, { optionIds: [options[1]!.id] }, "mcp")).status).toBe(409);
    expect((await post(`questions/${questionId}/answer`, { optionIds: ["readme-9"] })).status).toBe(409);
    expect((await post(`questions/${questionId}/answer`, { text: "packages/web" })).status).toBe(409);
    expect(taskIds()).toEqual([]);
    const answered = await post(`questions/${questionId}/answer`, { optionIds: [options[1]!.id] });
    expect(answered.body.note).toContain("bản nháp packages/web/README.md cho Atlas với 2 ảnh");
    expect((await post(`questions/${questionId}/answer`, { optionIds: [options[0]!.id] })).status).toBe(409);
    await settle();
    expect(taskIds()).toHaveLength(1);
    expect(inDraft(taskIds()[0]!, "packages/web/README.md")).toContain("## Screenshots");
    expect(inDraft(taskIds()[0]!, "apps/web/README.md")).toBe("# Web app\n\nThe app people open.\n");
  });

  it("takes a typed answer as the answer, and any other message as a message", async () => {
    project({ ...monorepo, "apps/web/README.md": "# Web app\n\nThe app people open.\n" });
    await send("Thêm mấy ảnh này vào README của web trong Atlas", shots().map(({ ref }) => ref));
    await send("cái trong apps", [], "mcp");
    expect(taskIds()).toEqual([]);
    await send("cái trong apps");
    expect(lastText()).toContain("bản nháp apps/web/README.md cho Atlas");
    await settle();
    expect(inDraft(taskIds()[0]!, "apps/web/README.md")).toContain("## Screenshots");
    await send("cái trong apps");
    expect(taskIds()).toHaveLength(1);
  });

  it("leaves a number alone once another question was asked after it", async () => {
    project({ ...monorepo, "apps/web/README.md": "# Web app\n\nThe app people open.\n" });
    await send("Thêm mấy ảnh này vào README của web trong Atlas", shots().map(({ ref }) => ref));
    const { db, identity: { nodeId } } = services.runtime;
    const later = { ...question()!, questionId: "q_later", prompt: "Which colour?", options: [{ id: "a", label: "Red" }, { id: "b", label: "Blue" }] };
    appendMessage(db, {
      conversationId, messageId: "msg_later", authorNodeId: nodeIdSchema.parse(nodeId), role: "assistant", delivery: "accepted",
      createdAt: services.conductor.now(), blocks: [later],
    }, nextMessageSequence(db, conversationId));
    await send("2");
    expect(taskIds()).toEqual([]);
  });

  it("asks and hears the answer aloud, and a skipped question starts nothing", async () => {
    project({ ...monorepo, "apps/web/README.md": "# Web app\n\nThe app people open.\n" });
    const say = async () => answerSpokenSentence(services, {
      conversationId: conversationIdSchema.parse(conversationId), at: services.conductor.now(), attachmentRefs: files,
      text: "Thêm mấy ảnh này vào README của web trong Atlas",
    });
    const files = shots().map(({ ref }) => ref);
    const first = await say();
    expect(first).toMatchObject({ reply: "", pendingInteraction: { kind: "question", voicePrompt: expect.stringContaining("apps/web và packages/web") } });
    const commandLimit = { forbidden: false };
    expect(await answerSpokenQuestion(services, { conversationId: conversationId as never, questionId: question()!.questionId, commandLimit, cancel: true }))
      .toEqual({ ok: true, message: "Đã bỏ qua. Chưa chạy tác vụ." });
    await say();
    const { questionId, options } = question()!;
    const spoken = await answerSpokenQuestion(services, { conversationId: conversationId as never, questionId, commandLimit, optionIds: [options[0]!.id] });
    expect(spoken).toMatchObject({ ok: true, message: expect.stringContaining("bản nháp apps/web/README.md cho Atlas") });
    await settle();
    expect(taskIds()).toHaveLength(1);
  });

  it("says which parts have a README when none fits, and starts nothing", async () => {
    project(monorepo);
    await send("Thêm mấy ảnh này vào README của gói mobile trong Atlas", shots().map(({ ref }) => ref));
    expect(lastText()).toBe("Tôi không thấy README nào của “mobile” trong Atlas. Những phần có README là packages/core và packages/web. Tôi chưa làm gì cả.");
    expect(taskIds()).toEqual([]);
  });

  it("says how to ask for the part's own README when it has none in that language", async () => {
    project(monorepo);
    await send("Thêm mấy ảnh này vào README tiếng Việt của gói web trong Atlas", shots().map(({ ref }) => ref));
    expect(lastText()).toBe("Atlas chưa có README tiếng Việt cho “web”, còn packages/web/README.md viết bằng ngôn ngữ khác. Tôi chưa thêm gì. Nếu bạn muốn thêm ảnh vào đó, hãy nói “README của web trong Atlas”.");
    expect(taskIds()).toEqual([]);
  });

  it("is asked about with the same card when a model carries the request", async () => {
    project({ ...monorepo, "apps/web/README.md": "# Web app\n\nThe app people open.\n" });
    const { conductor, projects, runtime: { db, identity: { nodeId, ownerPrincipalId: principalId } } } = services;
    appendMessage(db, {
      conversationId, messageId: "msg_model", authorNodeId: nodeId, authorPrincipalId: principalId, role: "user",
      surface: "composer", origin: "person", delivery: "accepted", createdAt: conductor.now(),
      blocks: [{ type: "text", content: "Thêm mấy ảnh này vào README của web trong Atlas", format: "plain", streaming: false },
        ...shots().map(({ ref }) => ({ type: "attachment" as const, attachment: ref }))],
    }, nextMessageSequence(db, conversationId));
    const tool = createReadmeImagesTool({
      tasks: conductor, projects, conversationId, principalId, origin: () => "person", userMessageId: () => "msg_model",
      signal: () => new AbortController().signal, dispatcher: () => dispatcher,
    });
    const answer = await tool.execute({ project: "Atlas" });
    expect(answer.hostBlocks).toMatchObject([{ type: "question-card", questionId: "q_readme_msg_model", options: [{ label: "apps/web" }, { label: "packages/web" }] }]);
    expect(taskIds()).toEqual([]);
  });
});

describe("a README Clark does not write into", () => {
  it("is named with the line that has no certain end", async () => {
    project({ "README.md": "# Atlas\n\nMaps.\n\n<table>\n<tr><td>One</td></tr>\n\n## Install\n\nRun it.\n" });
    await send("Thêm mấy ảnh này vào README của Atlas", shots().map(({ ref }) => ref));
    expect(lastText()).toBe("Tôi không xác định được một phần của README.md kết thúc ở đâu. Phần đó bắt đầu từ dòng 5, nên tôi chưa ghi gì. Hãy đóng thẻ hoặc khối mã đó, commit rồi yêu cầu lại.");
    expect(taskIds()).toEqual([]);
  });

  it("is left alone when Git would not keep the pictures", async () => {
    project({ "README.md": english, ".gitignore": "*.png\n" });
    await send("Thêm mấy ảnh này vào README của Atlas", shots().map(({ ref }) => ref));
    expect(lastText()).toContain("Git bỏ qua ảnh PNG trong mọi thư mục tôi có thể dùng ở Atlas");
    expect(taskIds()).toEqual([]);
  });
});

/** What the first rules wrote. A request stored without `placement` keeps them for its draft, its review and its Undo. */
const FIRST_RULES = [
  ["an English README", english,
    "# Atlas\n\nMaps for the operations team, on your own computer.\n\n## Screenshots\n\n![website homepage](website-homepage-ID0.png)\n\n![man hinh ban do](man-hinh-ban-do-ID1.png)\n\n## Install\n\nRun the command below.\n"],
  ["a Vietnamese README", vietnamese,
    "# Bản đồ Atlas\n\nCông cụ xem bản đồ cho nhóm vận hành, chạy trên máy của bạn.\n\n## Screenshots\n\n![website homepage](website-homepage-ID0.png)\n\n![man hinh ban do](man-hinh-ban-do-ID1.png)\n\n## Cài đặt\n\nChạy lệnh bên dưới.\n"],
  ["a README with its own pictures, CRLF, a BOM and no last newline",
    "\uFEFF# Atlas\r\n\r\nMột công cụ nhỏ.\r\n\r\n## Ảnh chụp màn hình\r\n\r\n![Cũ](docs/images/old.png)\r\n\r\n## Dùng\r\n\r\nMở lên.",
    "\uFEFF# Atlas\r\n\r\nMột công cụ nhỏ.\r\n\r\n## Ảnh chụp màn hình\r\n\r\n![website homepage](docs/images/website-homepage-ID0.png)\r\n\r\n![man hinh ban do](docs/images/man-hinh-ban-do-ID1.png)\r\n\r\n![Cũ](docs/images/old.png)\r\n\r\n## Dùng\r\n\r\nMở lên."],
] as const;

describe("a request stored before its places were", () => {
  for (const [name, before, expected] of FIRST_RULES) it(`keeps its exact draft, review and Undo: ${name}`, async () => {
    project({ "README.md": before, "docs/images/old.png": png(200), "README.vi.md": vietnamese });
    const { conductor, runtime: { db, identity } } = services;
    const nodeId = nodeIdSchema.parse(identity.nodeId);
    const principalId = principalIdSchema.parse(identity.ownerPrincipalId);
    const selected = shots();
    const after = selected.reduce((text, { ref }, index) => text.replace(`ID${String(index)}`, ref.sha256.slice(7, 19)), expected as string);
    appendMessage(db, {
      conversationId, messageId: "msg_old", authorNodeId: nodeId, authorPrincipalId: principalId, role: "user",
      surface: "composer", origin: "person", delivery: "accepted", createdAt: conductor.now(),
      blocks: [{ type: "text", content: "Thêm mấy ảnh này vào README của Atlas.", format: "plain", streaming: false },
        ...selected.map(({ ref }) => ({ type: "attachment" as const, attachment: ref }))],
    }, nextMessageSequence(db, conversationId));
    const { taskId, selection } = readmeRequest(conductor, conversationId, "msg_old", principalId)!;
    const { repositoryId, head, branch } = await inspectReadmeSource(repo, taskId, AbortSignal.timeout(10_000));
    createTask(conductor, {
      taskId, conversationId: conversationIdSchema.parse(conversationId), goal: "Draft README.md",
      principal: { principalId, nodeId, kind: "user" }, resources: [{ kind: "repository", path: repo }],
      origin: { kind: "interactive", principalId, turnOrigin: "person",
        readmeImages: { version: 1, messageId: "msg_old", projectId, repositoryId, head, branch, selection, count: 2 } },
    });
    expect(applyTaskEvent(conductor, taskId, "resolve.start").ok && advanceResolving(conductor, taskId, { kind: "ready", executionNodeId: nodeId }).ok &&
      applyTaskEvent(conductor, taskId, "dispatch.acknowledged").ok).toBe(true);
    dispatcher.dispatch({ taskId, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: nodeId });
    await settle();
    expect(getTask(db, taskId)?.state).toBe("succeeded");
    expect(inDraft(taskId, "README.md")).toBe(after);

    // An Undo of a draft made earlier compares this digest. It is written out here so that no change to it goes unseen.
    const sha256 = (data: string) => `sha256:${createHash("sha256").update(data).digest("hex")}`;
    const links = [...after.matchAll(/!\[([^\]]+)\]\(([^)]+)\)/g)].slice(0, 2);
    const { body } = oneRow<{ body: string }>(db, "SELECT body FROM conditional_documents WHERE document_id = ?", README_RECOVERY_PREFIX + taskId)!;
    const [, heading] = /^## (Screenshots|Ảnh chụp màn hình)\r?$/m.exec(after)!;
    expect(JSON.parse(body)).toMatchObject({ version: 1, before, recoveryDigest: sha256(JSON.stringify([
      "readme-gallery:v1", taskId, managedRepositoryId(taskId, treeOf(taskId)), `git-diff:v1:${repositoryId}:${head}:${head}`,
      sha256(git(treeOf(taskId), "ls-files", "--stage", "-z", "--", "README.md")), before, heading, sha256(after),
      links.map(([, alt, path], index) => [path, alt, selected[index]!.ref.sha256]),
    ])) });
    expect(JSON.parse(body)).not.toHaveProperty("rest");

    const { card, preview } = await reviewAndUndo(taskId, ["README.md"], { "README.md": before }, links.map(([, , path]) => path!));
    expect(card.goal).toBe("Bản nháp README.md · Atlas");
    expect(preview).toMatchObject({ status: "current", images: links.map(([, alt, path], index) => ({ alt, path, sha256: selected[index]!.ref.sha256 })) });
  });
});
