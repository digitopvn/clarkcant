import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { COMPOSER_SURFACE_HEADER, conversationIdSchema, DEFAULT_EXECUTION_POLICY_CONFIG, isPersonOnlyRoute, type MessageRecord, taskRecordSchema, websiteReviewSchema } from "@clarkcant/contracts";
import { EXECUTION_POLICY_PREFERENCE_KEY, setPreference, writeRegisteredPreference } from "@clarkcant/core";
import { appendMessage, createConversation, getTask, listNotifications, messageById, nextMessageSequence, oneRow } from "@clarkcant/storage";
import { afterEach, beforeEach, expect } from "vitest";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { cancelActionRuns } from "../src/application/action-runs.ts";
import { answerSpokenSentence } from "../src/bootstrap/voice-bootstrap.ts";
import { readDashboardConfig, reportDashboardReview } from "../src/dashboard-review.ts";
import { handleRequest } from "../src/gateway.ts";
import { createNodeTools } from "../src/node-tools.ts";
import { recordNodeNotice, workerSettledNotice } from "../src/notices.ts";
import { indexDirectoryPath, type ProjectFinderDeps } from "../src/project-finder.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { websiteCaptureTurn } from "../src/website-capture-turn.ts";
import { createTaskDispatcher, decideTaskApprovalForNode, type TaskDispatcher } from "../src/task-dispatch.ts";
import {
  acceptedWebsiteReviewIntent, captureRequest, createWebsiteCaptureTool, websiteCaptureGoal, websiteCaptureRequested, websiteRetakeRequested,
} from "../src/website-capture-tool.ts";

const { it, settled } = trackedTests(45_000);
const conversationId = conversationIdSchema.parse("conv_website");
const request = "Chụp một vài screenshot của Multix website và Multix dashboard để đưa vào README.";
const paused = "Chụp một vài screenshot của Multix website, và Multix dashboard, để đưa vào Read Me.";
const sharedName = "Chụp vài ảnh website và dashboard của Multix để đưa vào README.";
const sharedNameVi = "Chụp vài ảnh trang web và bảng điều khiển của Multix để đưa vào README.";
let root: string;
let services: NodeServices;
let projects: ProjectFinderDeps;
let dispatcher: TaskDispatcher;
let principalId: string;

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-website-tool-")));
  services = bootNodeServices({ dataDir: join(root, "node"), label: "Homepage tool" });
  const { conductor, runtime } = services;
  principalId = runtime.identity.ownerPrincipalId;
  projects = { ...conductor, roots: () => [root], home: () => root, ignore: () => [] };
  createConversation(runtime.db, { conversationId, homeNodeId: conductor.nodeId, at: conductor.now() });
  dispatcher = createTaskDispatcher({
    conductor, projectRoots: projects.roots, ownedRoots: projects.roots, ownerPrincipalId: () => principalId,
    websiteProjects: projects, onSettled: () => undefined,
  });
});

afterEach(async () => {
  await settled();
  try {
    dispatcher.close();
    dispatcher.stopAll();
    expect(await dispatcher.drain(20_000)).toBe(true);
  } finally {
    services.runtime.close();
    await removeTestDirectory(root);
  }
}, 45_000);

function message(text: string, fields: Partial<MessageRecord> = {}) {
  const messageId = projects.newId("msg");
  appendMessage(projects.db, {
    messageId, conversationId, role: "user", authorNodeId: projects.nodeId, createdAt: projects.now(),
    origin: "person", surface: "composer", delivery: "accepted",
    blocks: [{ type: "text", format: "plain", content: text, streaming: false }], ...fields,
  }, nextMessageSequence(projects.db, conversationId));
  return messageId;
}

function index(name = "Multix", group = "first", git = false, readme = "# Multix\n") {
  const path = join(root, group, name);
  mkdirSync(path, { recursive: true });
  if (git) {
    const run = (...args: string[]) => execFileSync("git", args, {
      cwd: path, windowsHide: true, env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
        GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ALLOW_PROTOCOL: "", GIT_TERMINAL_PROMPT: "0",
      },
    });
    run("init", "--initial-branch=main");
    run("remote", "add", "origin", "https://github.com/example/multix.git");
    writeFileSync(join(path, "README.md"), readme);
    run("add", "README.md");
    run("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "initial");
  }
  const indexed = indexDirectoryPath(projects, path);
  if (!indexed.ok) throw new Error(indexed.message);
  return indexed.projectId;
}

function requested(id: string, name = "Multix") {
  return websiteCaptureRequested(projects, conversationId, principalId, id, name);
}

function policy(effectCategory: "read" | "media-capture", decision: "ask" | "deny") {
  const saved = writeRegisteredPreference(services.conductor, {
    principalId, key: EXECUTION_POLICY_PREFERENCE_KEY, source: "user",
    value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [{ effectCategory, decision }] },
  });
  if (!saved.ok) throw new Error(saved.message);
}

function inputs(messageId: string) {
  const signal = new AbortController().signal;
  return {
    tasks: services.conductor, projects, conversationId, principalId, origin: () => "person" as const,
    userMessageId: () => messageId, signal: () => signal, dispatcher: () => dispatcher,
  };
}

const review = websiteReviewSchema.parse({
  version: 1, taskId: "task_source", cardId: "run_source", conversationId, revision: "r1",
  shots: [{ slot: "section", digest: "sha256:" + "a".repeat(64) }, { slot: "overview", digest: "sha256:" + "b".repeat(64) }],
});
const retakeText = "Chụp lại hình thứ hai, bỏ sidebar.";

it("notifies the original conversation when review ends after public capture was already reported", () => {
  const taskId = services.conductor.newId("task");
  const at = services.conductor.now();
  recordNodeNotice(services, workerSettledNotice({ taskId, conversationId, outcome: "succeeded", message: "Captured", at }));
  const [first] = listNotifications(projects.db, principalId);
  reportDashboardReview(services, taskId, conversationId, "vi");
  const notices = listNotifications(projects.db, principalId);
  expect(notices).toHaveLength(2);
  const notice = notices.find((item) => item.noticeId !== first!.noticeId);
  expect(notice).toMatchObject({ conversationId, title: "Đã kết thúc duyệt ảnh dashboard" });
  expect(notice?.body).toBeUndefined();
});

it("requires a local accepted text request from the owner before retrying a dashboard review", () => {
  const requestRetry = (fields: Partial<MessageRecord>, target: string = conversationId) =>
    acceptedWebsiteReviewIntent(services.conductor, conversationId, principalId, message("Retry the dashboard screenshot.", fields), target);
  expect(requestRetry({})).toEqual({ dashboardRetry: true });
  expect(requestRetry({ surface: "voice" })).toEqual({ dashboardRetry: true });
  expect(requestRetry({ authorNodeId: "node_foreign" as never })).toBeUndefined();
  expect(requestRetry({ authorPrincipalId: "prin_other" as never })).toBeUndefined();
  expect(requestRetry({ origin: "mcp" })).toBeUndefined();
  expect(requestRetry({ role: "assistant" })).toBeUndefined();
  expect(requestRetry({}, "conv_elsewhere")).toBeUndefined();
});

it("reads the dashboard crop preference only from the local owner's accepted text", () => {
  const text = "Thử lại ảnh dashboard, bỏ thanh bên.";
  const accepted = (fields: Partial<MessageRecord>, target: string = conversationId) =>
    acceptedWebsiteReviewIntent(services.conductor, conversationId, principalId, message(text, fields), target);
  for (const surface of ["voice", "composer"] as const) {
    expect(accepted({ surface })).toEqual({ dashboardRetry: true, withoutSidebar: true });
  }
  expect(accepted({ authorNodeId: "node_foreign" as never })).toBeUndefined();
  expect(accepted({ origin: "mcp" })).toBeUndefined();
  expect(accepted({}, "conv_elsewhere")).toBeUndefined();
  expect(websiteReviewSchema.safeParse({ ...review, preferWithoutSidebar: true }).success).toBe(false);
});

it("reports one outcome per dashboard attempt even if the same completion is delivered twice", () => {
  const taskId = services.conductor.newId("task");
  reportDashboardReview(services, taskId, conversationId, "vi");
  reportDashboardReview(services, taskId, conversationId, "vi", undefined, "retry");
  reportDashboardReview(services, taskId, conversationId, "vi", undefined, "retry");
  expect(listNotifications(projects.db, principalId)).toHaveLength(2);
});

for (const surface of ["composer", "stream", "voice"] as const) {
  it("enforces capture denial before discovery without a chat model on " + surface, async () => {
    services.taskDispatch = dispatcher;
    services.projects.roots = projects.roots;
    index("Multix", "first", true);
    policy("media-capture", "deny");
    const denied = "Quyền hiện tại không cho phép tra cứu trang chủ hoặc chụp ảnh";
    expect(services.conductor.respondWithModel).toBeUndefined();
    if (surface === "voice") {
      const answer = await answerSpokenSentence(services, { conversationId, text: request, at: services.conductor.now() });
      expect(answer.reply).toContain(denied);
    } else {
      const response = await handleRequest({ services }, {
        method: "POST", path: `/conversations/${conversationId}/messages${surface === "stream" ? "/stream" : ""}`, query: {},
        body: JSON.stringify({ text: request }),
        headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, [COMPOSER_SURFACE_HEADER]: "composer" },
      });
      if (surface === "stream") {
        const chunks: string[] = [];
        await response.stream?.run((chunk) => chunks.push(chunk));
        expect(chunks.join("")).toContain(denied);
      } else expect(response.body).toMatchObject({ resolution: "clarification", taskId: null });
    }
    expect(projects.db.prepare("SELECT task_id FROM tasks").all()).toEqual([]);
    expect(projects.db.prepare("SELECT run_id FROM runs").all()).toEqual([]);
  });
}

it("keeps dashboard retries on both message routes and voice out of the model without a live original pair", async () => {
  services.taskDispatch = dispatcher;
  for (const [stream, binding] of [[false, undefined], [true, review], [false, { ...review, granted: true }]] as const) {
    const response = await handleRequest({ services }, {
      method: "POST", path: `/conversations/${conversationId}/messages${stream ? "/stream" : ""}`, query: {},
      body: JSON.stringify({ text: "Retry the dashboard screenshot.", websiteReview: binding }),
      headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, [COMPOSER_SURFACE_HEADER]: "composer" },
    });
    if (stream) {
      const chunks: string[] = [];
      await response.stream?.run((chunk) => chunks.push(chunk));
      expect(chunks.join("")).toContain("chưa thử lại ảnh dashboard");
    } else expect(response.body).toMatchObject({ resolution: "clarification", taskId: null });
  }
  for (const text of [
    "Thử lại ảnh dashboard.", "Retry the dashboard screenshot and share it.",
    "Thử lại ảnh dashboard, bỏ sidebar.", "Retry the dashboard screenshot without the sidebar.",
  ]) {
    const answer = await answerSpokenSentence(services, {
      conversationId, text, at: services.conductor.now(), websiteReview: review,
    });
    expect(answer.reply).toContain("chưa thử lại ảnh dashboard");
  }
  expect(projects.db.prepare("SELECT task_id FROM tasks").all()).toEqual([]);
  expect(projects.db.prepare("SELECT run_id FROM runs").all()).toEqual([]);
});

it("stops a direct lookup before it can dispatch or leave an action waiting", async () => {
  index("Multix", "first", true);
  const turn = websiteCaptureTurn({ ...services, projects, taskDispatch: dispatcher }, principalId, request);
  const accepted = messageById(projects.db, conversationId, message(request, { surface: "voice" }));
  if (!turn.resolveAccepted || !accepted) throw new Error("Missing direct capture turn");
  const resolving = turn.resolveAccepted(accepted);
  expect(cancelActionRuns(conversationId)).toBe(1);
  expect((await resolving).text).toContain("Đã dừng tra cứu");
  expect(cancelActionRuns(conversationId)).toBe(0);
  expect(projects.db.prepare("SELECT task_id FROM tasks").all()).toEqual([]);
});

it("keeps a previously accepted alias when a shorter form names the same project only", () => {
  const projectId = index("Atlas");
  projects.db.prepare("UPDATE project_index SET aliases = ? WHERE project_id = ?")
    .run(JSON.stringify(["Project Atlas"]), projectId);
  const id = message("Take a screenshot of the website of Project Atlas.");
  const byName = requested(id, "Atlas");
  expect(byName).toBeDefined();
  expect(requested(id, "Project Atlas")).toBe(byName);
  expect(captureRequest(projects, conversationId, principalId, id, "Atlas", "another-project")).toBeUndefined();
  index("Project Atlas", "other");
  expect(requested(id, "Atlas")).toBeUndefined();
  expect(requested(id, "Project Atlas")).toBeUndefined();
});

it("enables a private handoff only for the original explicit dashboard request", () => {
  index("Multix");
  function asks(text: string, fields?: Partial<MessageRecord>) {
    return captureRequest(projects, conversationId, principalId, message(text, fields), "Multix")?.dashboard;
  }
  expect(asks(request, { surface: "voice" })).toBe(true);
  expect(asks("Take a screenshot of the Multix website and dashboard.")).toBe(true);
  expect(asks("Chụp vài ảnh trang web của Multix.")).toBe(false);
  expect(asks("Take a screenshot of the Multix website for the README.")).toBe(false);
  expect(asks("Take a screenshot of the Multix website and another dashboard.")).toBeUndefined();
  expect(asks("Take a screenshot of the Multix website but not the dashboard.")).toBeUndefined();
  expect(asks(retakeText)).toBeUndefined();
  expect(asks(request, { hostWritten: { kind: "host-continuation", version: 1 } })).toBeUndefined();
  expect(asks(request, { origin: "mcp" })).toBeUndefined();
  expect(asks(request, { delivery: "failed" })).toBeUndefined();
  expect(asks(request, { authorNodeId: "node_other" as never })).toBeUndefined();
  index("Multix", "second");
  expect(asks(request)).toBeUndefined();
});

it("keeps the same capture scope across pauses between complete clauses", () => {
  index();
  index("Atlas");
  for (const surface of ["voice", "composer"] as const) {
    for (const text of [
      paused,
      "Chụp vài ảnh web site, và bảng điều khiển của Multix, để thêm vào README.",
      "Take a few screen shots of the Multix web site, and the dashboard, for the README.",
    ]) {
      const id = message(text, { surface });
      expect(captureRequest(projects, conversationId, principalId, id, "Multix"), text)
        .toMatchObject({ multiple: true, dashboard: true, readme: true });
      expect(requested(id, "Atlas")).toBeUndefined();
    }
  }
  for (const text of [
    "Chụp vài ảnh Multix website, và Atlas dashboard, để đưa vào README.",
    "Chụp vài ảnh Multix website, không chụp dashboard, để đưa vào README.",
    "Chụp vài ảnh Multix website, và Multix dashboard? Để đưa vào README.",
    "Chụp vài ảnh Multix website, và Multix dashboard, để đưa vào README, rồi chia sẻ.",
    "Take screenshots of Multix web site, or the dashboard, for the README.",
    "Take screenshots of Multix web site, and the dashboard, for the README?",
    "Take screenshots of Mul,tix website, and the dashboard.",
  ]) expect(requested(message(text)), text).toBeUndefined();
  index("Multix Web");
  expect(requested(message("Take a screenshot of the Multix web site."))).toBeUndefined();
});

it("binds both views to one exact trailing Vietnamese project name in voice and chat", () => {
  index();
  index("Atlas");
  for (const surface of ["voice", "composer"] as const) {
    for (const text of [sharedName, sharedNameVi]) {
      const id = message(text, { surface });
      expect(captureRequest(projects, conversationId, principalId, id, "Multix"), text)
        .toMatchObject({ multiple: true, dashboard: true, readme: true });
      expect(requested(id, "Atlas")).toBeUndefined();
    }
  }
  const id = message("Chụp ảnh trang web và dashboard của Atlas.");
  expect(captureRequest(projects, conversationId, principalId, id, "Atlas"))
    .toMatchObject({ multiple: false, dashboard: true, readme: false });
  for (const text of [
    "Chụp vài ảnh website của Atlas và dashboard của Multix để đưa vào README.",
    "Chụp vài ảnh website và dashboard của Multix hoặc Atlas.",
    "Chụp vài ảnh trang web và bảng điều khiển của Multix và Atlas.",
    "Đừng chụp vài ảnh website và dashboard của Multix.",
    "Chụp vài ảnh website và không chụp dashboard của Multix.",
    "Chụp vài ảnh website và dashboard của Multix tại https://other.invalid.",
    "Chụp vài ảnh website và dashboard của Multix.invalid.",
    "Chụp vài ảnh website và dashboard để đưa vào README.",
  ]) {
    const invalid = message(text);
    expect(requested(invalid), text).toBeUndefined();
    expect(requested(invalid, "Atlas"), text).toBeUndefined();
  }
  index("Multix", "second");
  expect(requested(message(sharedNameVi))).toBeUndefined();
});

it("accepts only a local, credential-free startup binding outside the target checkout", async () => {
  index();
  const config = {
    projectDirectory: join(root, "first", "Multix"), repository: "example/multix",
    signInUrl: "http://127.0.0.1:8123/login", documentUrl: "http://127.0.0.1:8123/reports",
    accountSelector: "header strong", signedOutSelector: "form",
  };
  const file = join(root, "binding.json");
  const inside = join(config.projectDirectory, "settings.json");
  writeFileSync(file, JSON.stringify(config));
  writeFileSync(inside, JSON.stringify(config));
  expect(await readDashboardConfig(file)).toEqual(config);
  expect(await readDashboardConfig(inside)).toBeUndefined();
  expect(await readDashboardConfig("binding.json")).toBeUndefined();
  expect(await readDashboardConfig(config.projectDirectory)).toBeUndefined();
  for (const extra of [
    { projectDirectory: "." }, { projectDirectory: file }, { repository: "../multix" },
    { expectedAccount: "do not store" }, { token: "do not store" }, { captureAllowed: true },
    { signInUrl: config.signInUrl + "?key=avoid" }, { accountSelector: " " },
    { signInUrl: "http://name@127.0.0.1:8123/start" }, { signInUrl: config.documentUrl },
    { documentUrl: config.documentUrl + "#private" }, { documentUrl: "http://127.0.0.1:8124/reports" },
    { documentUrl: "https://example.org/dashboard" },
  ]) {
    writeFileSync(file, JSON.stringify({ ...config, ...extra }));
    expect(await readDashboardConfig(file)).toBeUndefined();
  }
  writeFileSync(file, " ".repeat(16_384) + JSON.stringify(config));
  expect(await readDashboardConfig(file)).toBeUndefined();
  writeFileSync(file, "{");
  expect(await readDashboardConfig(file)).toBeUndefined();
});

it("binds a correction to the exact person request and deduplicates across surfaces and reopened reviews", () => {
  const change = { review, index: 1 as const, withoutSidebar: true };
  const resolve = (id: string, retake: Parameters<typeof websiteRetakeRequested>[4] = change) =>
    websiteRetakeRequested(services.conductor, conversationId, principalId, id, retake);
  const id = message(retakeText);
  const taskId = resolve(id);
  expect(taskId).toMatch(/^task_[a-f0-9]{64}$/u);
  expect(resolve(message("Chụp lại hình thứ hai, bỏ Side Bar.", { surface: "voice" }))).toBe(taskId);
  expect(resolve(message("Retake the second screenshot without the sidebar.", { surface: "voice" }),
    { ...change, review: { ...review, revision: "reopened" } })).toBe(taskId);
  expect(resolve(id, { ...change, index: 0 })).toBeUndefined();
  expect(resolve(id, { ...change, withoutSidebar: false })).toBeUndefined();
  expect(resolve(message(retakeText, { authorNodeId: "node_remote" as never }))).toBeUndefined();
  expect(resolve(message(retakeText, { authorPrincipalId: "prin_other" as never }))).toBeUndefined();
  expect(resolve(message(retakeText, { origin: "mcp" }))).toBeUndefined();
  expect(resolve(message(request))).toBeUndefined();
  expect(websiteRetakeRequested(services.conductor, "conv_other", principalId, id, change)).toBeUndefined();
  const goal = websiteCaptureGoal("Project", "https://example.org", "en", "/guide", change);
  expect(goal).toContain("screenshot 2");
  expect(goal).toContain("without the sidebar");
  expect(goal).not.toContain("/guide");
});

it("requires the person to request the exact chart crop on the selected public shot", () => {
  const plain = { review, index: 1 as const, withoutSidebar: true };
  const chart = { ...plain, chartOnly: true as const };
  const resolve = (id: string, retake: Parameters<typeof websiteRetakeRequested>[4]) =>
    websiteRetakeRequested(services.conductor, conversationId, principalId, id, retake);
  const spoken = message("Chụp lại số 2, chỉ lấy biểu đồ, bỏ sidebar", { surface: "voice" });
  const ordinary = message(retakeText);
  expect(resolve(spoken, plain)).toBeUndefined();
  expect(resolve(ordinary, chart)).toBeUndefined();
  expect(resolve(spoken, { ...chart, index: 0 })).toBeUndefined();
  const taskId = resolve(spoken, chart);
  expect(taskId).toMatch(/^task_[a-f0-9]{64}$/u);
  expect(resolve(ordinary, plain)).toBe(taskId);
  expect(resolve(message("Retake screenshot 2, only the chart, without the sidebar."), chart)).toBe(taskId);
  expect(websiteCaptureGoal("Project", "https://example.org", "en", "/guide", chart)).toContain("only the chart");
  expect(websiteCaptureGoal("Project", "https://example.org", "vi", "/guide", chart)).toContain("chỉ lấy biểu đồ");
});

it("clarifies missing, malformed and unknown selections on both message routes and voice without a model or capture", async () => {
  services.taskDispatch = dispatcher;
  for (const [stream, binding] of [[false, undefined], [true, review], [false, { ...review, granted: true }]] as const) {
    const response = await handleRequest({ services }, {
      method: "POST", path: `/conversations/${conversationId}/messages${stream ? "/stream" : ""}`, query: {},
      body: JSON.stringify({ text: retakeText, websiteReview: binding }),
      headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, [COMPOSER_SURFACE_HEADER]: "composer" },
    });
    if (stream) {
      const chunks: string[] = [];
      await response.stream?.run((chunk) => chunks.push(chunk));
      expect(chunks.join("")).toContain("chưa chụp lại");
      expect(chunks.join("")).toContain('"resolution":"clarification"');
    } else expect(response.body).toMatchObject({ resolution: "clarification", taskId: null });
  }
  const answer = await answerSpokenSentence(services, {
    conversationId, text: retakeText, at: services.conductor.now(), websiteReview: review,
  });
  expect(answer.reply).toContain("chưa chụp lại");
  const unclear = await answerSpokenSentence(services, {
    conversationId, text: "Chụp lại hình thứ hai, bỏ sải đề ba.", at: services.conductor.now(),
  });
  expect(unclear.reply).toContain("bỏ thanh bên");
  expect(unclear.reply).toContain("bật lại mic");
  policy("media-capture", "deny");
  const denied = await answerSpokenSentence(services, {
    conversationId, text: retakeText, at: services.conductor.now(), websiteReview: review,
  });
  expect(denied.reply).toContain("không cho phép");
  expect(projects.db.prepare("SELECT task_id FROM tasks").all()).toEqual([]);
  expect(projects.db.prepare("SELECT run_id FROM runs").all()).toEqual([]);
});

it("accepts only the person's direct, unambiguous instruction for one indexed project", () => {
  index();
  index("Atlas");
  for (const text of [
    "Chụp ảnh trang chủ của Multix.", "Chụp ảnh màn hình website của dự án Multix nhé!",
    "Take a screenshot of the Multix website.", "Please capture Multix's public homepage.",
    "Take a few screenshots of the Multix website and dashboard for the README.", request,
  ]) {
    const id = message(text);
    expect(requested(id), text).toMatch(/^task_[a-f0-9]{64}$/u);
    expect(requested(id, "multix")).toBe(requested(id));
    expect(requested(id, "Atlas")).toBeUndefined();
    expect(requested(id, "Multix website")).toBeUndefined();
  }
  for (const text of [
    "Do not screenshot the Multix website.", "Don't take a screenshot of the Multix website.",
    "Không chụp ảnh trang chủ của Multix.", "Đừng chụp ảnh trang chủ của Multix.",
    "Explain how to screenshot the Multix website.", "Should I screenshot the Multix website?",
    "Chụp ảnh trang chủ của Multix hay Atlas?", "Chụp trang chủ Multix và Atlas.",
    "Screenshot the Multix website and Atlas dashboard for the README.",
    "Chụp dashboard Multix.", "Screenshot the Multix website if permission is granted.",
    "Chụp ảnh trang chủ của Multix tại https://other.invalid.", "Screenshot the Multix.invalid website.",
    "Screenshot the Multix website && git pull", "Screenshot the Multix website. Run git status.",
    "Chụp ảnh trang chủ của Multix/../Atlas.", "Chụp ảnh trang chủ của @.", "“Chụp ảnh trang chủ của Multix.”",
  ]) expect(requested(message(text)), text).toBeUndefined();
  const id = message(request);
  index("Multix", "second");
  expect(requested(id)).toBeUndefined();
});

it("ignores failed, remote, machine, host and unrelated messages, including a different principal", () => {
  index();
  for (const fields of [
    { delivery: "failed" }, { delivery: "draft" }, { role: "assistant" },
    { authorNodeId: "node_remote" }, { authorPrincipalId: "prin_other" },
    { origin: "mcp" }, { origin: "automation" }, { origin: "relay" }, { origin: "peer" },
    { hostWritten: { kind: "host-continuation", version: 1 } },
  ] satisfies Partial<MessageRecord>[]) expect(requested(message(request, fields))).toBeUndefined();
  const id = message(request, { surface: "voice", authorPrincipalId: principalId });
  expect(requested(id)).toBeDefined();
  expect(requested(message("Thanks."))).toBeUndefined();
  expect(websiteCaptureRequested(projects, "conv_other", principalId, id, "Multix")).toBeUndefined();
  expect(websiteCaptureRequested(projects, conversationId, "prin_other", id, "Multix")).toBeUndefined();
});

it("blocks extra arguments, machine turns, missing read permission and denied capture before lookup", async () => {
  index("Multix", "first", true);
  const deps = inputs(message(request));
  const tools = createNodeTools({ search: services.search, projects, readmeImages: deps });
  expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["draft_readme_images", "capture_project_homepage"]));
  const lookedUp: string[] = [];
  const lookup = async (repo: string) => { lookedUp.push(repo); return "https://multix.invalid"; };
  const tool = createWebsiteCaptureTool(deps, lookup);
  const params = { project: "Multix" };
  for (const bad of [
    { project: "../Multix" }, { project: "Multix; git push" }, { project: "https://multix.invalid" },
    { ...params, url: "https://other.invalid" }, { ...params, command: "git log" },
  ]) expect((await tool.execute(bad)).text).toContain("Chưa bắt đầu");
  await createWebsiteCaptureTool({ ...deps, origin: () => "mcp" }, lookup).execute(params);
  for (const [category, decision] of [["read", "ask"], ["read", "deny"], ["media-capture", "deny"]] as const) {
    policy(category, decision);
    expect((await tool.execute(params)).text).toContain("Quyền hiện tại");
  }
  expect(lookedUp).toEqual([]);
  expect(projects.db.prepare("SELECT task_id FROM tasks").all()).toEqual([]);
});

for (const [text, expected, other] of [
  ["Screenshot the Multix website for the README.", "README", "dashboard"],
  ["Screenshot the Multix website and dashboard.", "dashboard", "README"],
] as const) {
  it(`names only the requested unfinished step in ${text}`, async () => {
    index("Multix", "first", true);
    policy("media-capture", "ask");
    const tool = createWebsiteCaptureTool(inputs(message(text, { surface: "voice" })), async () => "https://multix.invalid/");
    const reply = await tool.execute({ project: "Multix" });
    expect(reply.text.toLowerCase()).toContain(expected.toLowerCase());
    expect(reply.text.toLowerCase()).not.toContain(other.toLowerCase());
    expect(await dispatcher.drain(20_000)).toBe(true);
  });
}

it("queues one review-only task for a mixed voice request, retaining neither a checkout resource nor a fallback URL", async () => {
  const projectId = index("Multix", "first", true);
  policy("media-capture", "ask");
  setPreference(services.conductor, { principalId, key: "experience.language", scope: "global", value: "en", source: "user" });
  const messageId = message(request, { surface: "voice" });
  const taskId = requested(messageId)!;
  const repos: string[] = [];
  const tool = createWebsiteCaptureTool(inputs(messageId), async (repo) => {
    repos.push(repo);
    return "https://multix.invalid/";
  });
  const reply = await tool.execute({ project: "Multix" });
  expect(reply.text).toContain("Queued one public homepage");
  expect(reply.text).toContain("Dashboard and README work is still pending");
  expect(await dispatcher.drain(20_000)).toBe(true);
  const stored = taskRecordSchema.parse(getTask(projects.db, taskId));
  expect(stored.state).toBe("waiting_approval");
  expect(stored.goal).toBe(websiteCaptureGoal("Multix", "https://multix.invalid", "en"));
  expect(stored.resources).toBeUndefined();
  expect(stored.origin).toMatchObject({
    kind: "interactive", principalId, turnOrigin: "person",
    websiteCapture: { version: 1, name: "Multix", messageId, projectId, repository: "example/multix", branch: "main", origin: "https://multix.invalid" },
  });
  expect((await tool.execute({ project: "multix" })).text).toContain("No duplicate");
  expect(repos).toEqual(["example/multix"]);
  expect(projects.db.prepare("SELECT task_id FROM tasks").all()).toEqual([{ task_id: taskId }]);
});

for (const [text, pair] of [
  [request, true], [paused, true], ["Chụp vài ảnh trang web của Multix.", true],
  [sharedName, true], [sharedNameVi, true], ["Chụp ảnh website và dashboard của Multix.", false],
  ["Chụp vài ảnh trang chủ và bảng điều khiển của dự án Multix.", false],
  ["Take some screenshots of the Multix website.", true],
  ["Take a screenshot of the Multix website.", false], ["Chụp vài ảnh trang chủ của Multix.", false],
  ["Take several screenshots of the Multix homepage.", false],
] as const) {
  it("restricts the second view to requests for multiple website images — " + text, async () => {
    const guide = "/guides/getting-started/";
    const origin = "https://multix.invalid";
    index("Multix", "first", true, "# Multix\n\n[Guide](" + origin + guide + ")\n");
    policy("media-capture", "ask");
    const id = message(text, { surface: "voice" });
    const taskId = requested(id)!;
    expect(websiteCaptureRequested(projects, conversationId, principalId, id, "Multix", true)).toBe(pair ? taskId : undefined);
    const tool = createWebsiteCaptureTool(inputs(id), async () => origin);
    expect((await tool.execute({ project: "Multix", guidePath: guide })).text).toContain("Chưa bắt đầu");
    const reply = await tool.execute({ project: "Multix" });
    expect(reply.text.includes("hướng dẫn")).toBe(pair);
    expect(await dispatcher.drain(20_000)).toBe(true);
    const task = taskRecordSchema.parse(getTask(projects.db, taskId));
    expect(task.state).toBe("waiting_approval");
    expect(task.goal).toBe(websiteCaptureGoal("Multix", origin, "vi", pair ? guide : undefined));
    expect(task.goal.includes(origin + guide)).toBe(pair);
    expect(task.origin?.kind === "interactive" && task.origin.websiteCapture?.guidePath).toBe(pair ? guide : undefined);
    expect(projects.db.prepare("SELECT task_id FROM tasks").all()).toEqual([{ task_id: taskId }]);
    expect(projects.db.prepare("SELECT run_id FROM runs").all()).toEqual([]);
  });
}

it("names one distinct eligible backup guide before approval and never accepts a model-supplied replacement", async () => {
  const origin = "https://" + "team-".repeat(10) + "docs.multix.invalid";
  const paths = ["/guide/intro", "/guide/intro", "/guide/delete-account", "/guide/tools/", "/guide/other"];
  index("Multix", "first", true, "# Multix\n\n" + paths.map((path) => "[Guide](" + origin + path + ")").join("\n\n"));
  policy("media-capture", "ask");
  const id = message("Take some screenshots of the Multix website.");
  const taskId = requested(id)!;
  const tool = createWebsiteCaptureTool(inputs(id), async () => origin);
  expect((await tool.execute({ project: "Multix", alternateGuidePath: "/guide/other" })).text).toContain("Chưa bắt đầu");
  await tool.execute({ project: "Multix" });
  expect(await dispatcher.drain(20_000)).toBe(true);
  const task = taskRecordSchema.parse(getTask(projects.db, taskId));
  expect(task.state).toBe("waiting_approval");
  expect(task.goal).toContain(origin + "/guide/intro");
  expect(task.goal).toContain(origin + "/guide/tools/");
  expect(task.goal).not.toMatch(/delete-account|other/);
  const approval = oneRow<{ operation_description: string }>(projects.db,
    "SELECT operation_description FROM approvals WHERE task_id = ? AND decision = 'pending'", taskId);
  expect(approval?.operation_description).toBe(task.goal);
  expect(task.parkedReason?.length).toBeLessThanOrEqual(500);
  expect(task.origin).toMatchObject({ websiteCapture: { guidePath: "/guide/intro", alternateGuidePath: "/guide/tools/" } });
  expect(projects.db.prepare("SELECT run_id FROM runs").all()).toEqual([]);
});

it("captures the pricing page somebody names in their own words, and says so in the goal they approve", async () => {
  const origin = "https://multix.invalid";
  index("Multix", "first", true, "# Multix\n\n[Guide](" + origin + "/guide/intro)\n");
  policy("media-capture", "ask");
  const id = message("chụp giùm trang chủ với trang giá của Multix rồi nhét vô README");
  const taskId = requested(id)!;
  const reply = await createWebsiteCaptureTool(inputs(id), async () => origin).execute({ project: "Multix" });
  expect(reply.text).toContain("trang giá");
  expect(await dispatcher.drain(20_000)).toBe(true);
  const task = taskRecordSchema.parse(getTask(projects.db, taskId));
  expect(task.goal).toContain("trang giá tại " + origin + "/pricing");
  expect(task.goal).not.toContain("hướng dẫn");
  expect(task.origin).toMatchObject({ websiteCapture: { guidePath: "/pricing" } });
});

it("takes the only project there is when none was named, and otherwise asks which with a sentence that works", async () => {
  index();
  const unnamed = "add a hero shot and the pricing page to the readme";
  expect(requested(message(unnamed))).toBeDefined();
  index("Atlas");
  const id = message(unnamed);
  expect(requested(id)).toBeUndefined();
  const { text } = await createWebsiteCaptureTool(inputs(id)).execute({ project: "Multix" });
  expect(text).toMatch(/Atlas, Multix|Multix, Atlas/u);
  const example = /“([^”]+)”/u.exec(text)?.[1] ?? "";
  expect(requested(message(example), text.includes("của Atlas") ? "Atlas" : "Multix")).toBeDefined();
});

for (const change of ["access", "capture", "project"] as const) {
  it(`refuses the parked capture if ${change} changes before approval`, async () => {
    index("Multix", "first", true);
    policy("media-capture", "ask");
    const messageId = message("Chụp ảnh trang chủ của Multix.");
    const taskId = requested(messageId)!;
    const tool = createWebsiteCaptureTool(inputs(messageId), async () => "https://multix.invalid");
    await tool.execute({ project: "Multix" });
    expect(await dispatcher.drain(20_000)).toBe(true);
    const { db, nodeId } = projects;
    const approval = oneRow<{ approval_id: string; operation_digest: string }>(
      db, "SELECT approval_id, operation_digest FROM approvals WHERE task_id = ? AND decision = 'pending'", taskId,
    );
    if (!approval) throw new Error("Missing capture approval");
    if (change === "access") policy("read", "deny");
    if (change === "capture") policy("media-capture", "deny");
    if (change === "project") index("Multix", "second");
    expect(decideTaskApprovalForNode({ coordination: services.conductor, dispatch: dispatcher.dispatch }, {
      taskId, approvalId: approval.approval_id, decision: "granted",
      decidingPrincipal: { kind: "user", principalId, nodeId }, seenOperationDigest: approval.operation_digest,
    })).toMatchObject({ ok: true, redispatched: true });
    expect(await dispatcher.drain(20_000)).toBe(true);
    expect(getTask(db, taskId)?.state).toBe("failed");
    expect(db.prepare("SELECT run_id FROM runs WHERE task_id = ?").all(taskId)).toEqual([]);
    const path = `/tasks/${taskId}/website-preview`;
    const read = (headers: Record<string, string>) => handleRequest({ services }, {
      method: "POST", path, query: {}, body: "{}", headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, ...headers },
    });
    expect(isPersonOnlyRoute("POST", path)).toBe(true);
    expect((await read({ "x-clarkcant-surface": "mcp" })).status).toBe(403);
    expect((await read({})).status).toBe(410);
  });
}

it("rechecks the active request and policy after the host returns metadata", async () => {
  index("Multix", "first", true);
  const deps = inputs(message(request));
  let active = deps.userMessageId();
  const changed = createWebsiteCaptureTool({ ...deps, userMessageId: () => active }, async () => {
    active = message("Stop.");
    return "https://multix.invalid";
  });
  expect((await changed.execute({ project: "Multix" })).text).toContain("Chưa bắt đầu");
  expect(active).not.toBe(deps.userMessageId());
  const denied = createWebsiteCaptureTool(deps, async () => {
    policy("media-capture", "deny");
    return "https://multix.invalid";
  });
  expect((await denied.execute({ project: "Multix" })).text).toContain("Quyền hiện tại");
  expect(projects.db.prepare("SELECT task_id FROM tasks").all()).toEqual([]);
});
