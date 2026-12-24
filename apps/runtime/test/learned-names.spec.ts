import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import { COMPOSER_SURFACE_HEADER, conversationIdSchema, type ComposerReference, type LearnedName, type MemoryRevision } from "@clarkcant/contracts";
import { setPreference } from "@clarkcant/core";
import {
  allRows, createConversation, deleteConversationRows, getProject, latestHeardName, listProjects, messagesSince, transaction, upsertProject,
} from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { answerSpokenSentence } from "../src/bootstrap/voice-bootstrap.ts";
import { handleRequest } from "../src/gateway.ts";
import { learnedNameDeps, nameOfferTurn } from "../src/heard-name-offer.ts";
import { adoptSavedAliases, changeName, correctHeardName, forgetName, listNames, writeName } from "../src/learned-names.ts";
import { projectCorrection } from "../src/local-project-turn.ts";
import { exportMemory, importMemory } from "../src/memory-control.ts";
import { projectAliases } from "../src/project-aliases.ts";
import { indexDirectoryPath } from "../src/project-finder.ts";
import { projectTarget } from "../src/project-name.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

const here = conversationIdSchema.parse("conv_names");
const elsewhere = conversationIdSchema.parse("conv_other");
let dir: string;
let services: NodeServices;
let clock: number;

const deps = () => learnedNameDeps(services);

function repository(label: string, parent = "projects") {
  const path = join(dir, parent, label);
  mkdirSync(join(path, ".git"), { recursive: true });
  const result = indexDirectoryPath({ ...services.projects, roots: () => [join(dir, parent)] }, path);
  if (!result.ok) throw new Error(result.message);
  return result.projectId;
}

function boot() {
  services = bootNodeServices({ dataDir: join(dir, "node"), label: "Learned names" });
  services.projects.roots = () => [join(dir, "projects")];
  services.projects.now = () => new Date(clock).toISOString() as never;
  // Nothing here may start work: a correction, an offer and its answer are all the host's own replies.
  services.conductor.respondWithModel = () => { throw new Error("a corrected name reached a model"); };
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-learned-names-")));
  clock = Date.now();
  boot();
  for (const [conversationId, title] of [[here, "Tuần này"], [elsewhere, "Khác"]] as const) {
    createConversation(services.runtime.db, { conversationId, homeNodeId: services.conductor.nodeId, title, at: services.conductor.now() });
  }
});

afterEach(async () => {
  expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
  services.runtime.close();
  await removeTestDirectory(dir);
});

/** One spoken turn the way the voice session sends it: names put right first, then answered with what was heard. */
async function say(heard: string, { conversationId = here, text = heard }: { conversationId?: typeof here; text?: string } = {}) {
  clock += 1_000;
  const corrected = correctHeardName(deps(), conversationId, text) ?? text;
  const { reply } = await answerSpokenSentence(services, {
    conversationId, text: corrected, at: services.conductor.now(), heard: { text: heard, revision: 4 },
  });
  return reply;
}

function call(method: string, path: string, body?: unknown, surface = "composer") {
  return handleRequest({ services }, {
    method, path, query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, [COMPOSER_SURFACE_HEADER]: surface },
    body: body === undefined ? "" : JSON.stringify(body),
  });
}

async function type(text: string, items: ComposerReference[] = []) {
  const response = await call("POST", `/conversations/${here}/messages`, { text, references: { version: 1, items } });
  expect(response.status).toBeLessThan(300);
  const block = messagesSince(services.runtime.db, here, 0).at(-1)?.blocks[0];
  return block?.type === "text" ? block.content : "";
}

/** A misheard name, then the owner's correction. */
async function teach(heard = "Clark Can", project = "clarkcant") {
  expect(await say(`Tìm dự án ${heard}.`)).toContain("chưa xác minh");
  return say(`Ý tôi là ${project}`);
}

describe("a name that was heard wrong", () => {
  it("works in this conversation at once after the correction, and nowhere else until it is kept", async () => {
    const projectId = repository("clarkcant");
    const reply = await teach();
    expect(reply).toContain("Trong cuộc trò chuyện này, “Clark Can” là clarkcant.");
    expect(reply).toContain("nhớ tên này");
    expect(listNames(deps())).toMatchObject([{
      heard: "Clark Can", project: { projectId, name: "clarkcant" }, scope: "conversation", state: "offered", works: "yes", origin: "voice",
      sourceConversationId: here, sourceTitle: "Tuần này",
    }]);
    // The next spoken turn finds the project without asking, and its words show the project's real name.
    expect(await say("Tìm dự án Clark Can.")).toContain("Đã tìm thấy dự án Git “clarkcant”");
    expect(messagesSince(services.runtime.db, here, 0).at(-2)?.blocks).toMatchObject([{ content: "Tìm dự án clarkcant." }]);
    expect(await say("Tìm dự án Clark Can.", { conversationId: elsewhere })).toContain("chưa xác minh");
    expect(getProject(services.runtime.db, projectId)?.aliases).toEqual([]);
  });

  it("finds it for typed words in the same conversation too, without changing what was typed", async () => {
    repository("clarkcant");
    await teach();
    expect(await type("tìm dự án clark can")).toContain("Đã tìm thấy dự án Git “Clark Can” tại “clarkcant”");
    expect(messagesSince(services.runtime.db, here, 0).at(-2)?.blocks).toMatchObject([{ content: "tìm dự án clark can" }]);
  });

  it("learns the recognizer's own words, never the text the vocabulary had already changed", async () => {
    repository("clarkcant");
    await say("Tìm dự án Clark Can giúp mình nhé.", { text: "Tìm dự án clark-cant-web." });
    expect(latestHeardName(services.runtime.db, deps().principalId, here, services.projects.now())).toMatchObject({ heard: "Clark Can", revision: 4 });
    await say("Ý tôi là clarkcant");
    expect(listNames(deps()).map((name) => name.heard)).toEqual(["Clark Can"]);
  });

  it("learns nothing from typed searches, from a model's turn, or from a correction to a later search", async () => {
    repository("clarkcant");
    repository("atlas");
    await type("tìm dự án clark can");
    expect(await type("ý tôi là clarkcant")).not.toContain("nhớ tên này");
    await say("Tìm dự án Clark Can.");
    await type("tìm dự án atlas");
    expect(await say("Ý tôi là clarkcant")).not.toContain("nhớ tên này");
    expect(listNames(deps())).toEqual([]);
  });

  it("follows the owner's second correction instead of keeping the first", async () => {
    repository("clarkcant");
    repository("clarkcant-web");
    await teach("Clark Can Web", "clarkcant");
    expect(await say("Không phải, dự án clarkcant-web")).toContain("“Clark Can Web” là clarkcant-web");
    expect(listNames(deps())).toMatchObject([{ heard: "Clark Can Web", project: { name: "clarkcant-web" } }]);
  });

  it("answers in English when that is the owner's language, and keeps the spelling's own letters", async () => {
    setPreference({ db: services.runtime.db, now: () => services.conductor.now() }, {
      principalId: deps().principalId, key: "experience.language", value: "en", scope: "global", source: "user",
    });
    repository("đám-mây");
    expect(await say("Find the project Dam May.")).toContain("couldn't verify");
    expect(await say("I meant đám-mây")).toContain("In this conversation, “Dam May” now means đám-mây. Say “remember this name”");
    expect(correctHeardName(deps(), here, "Sửa README trong dự án DAM MAY.")).toBe("Sửa README trong dự án đám-mây.");
  });

  it.each([
    ["Tìm dự án này", "Sửa lỗi trong dự án này"], ["Tìm dự án của tôi", "Đọc README trong dự án của tôi"], ["Tìm dự án hiện tại", "Đọc README trong dự án hiện tại"],
    ["Find project here", "Read the README in here"], ["Find project main", "Fix the bug in main"], ["Find project settings", "Change the theme in settings"],
  ])("never learns words that point at whatever is meant now: %s", async (search, later) => {
    repository("clarkcant");
    await say(search);
    expect(await say("Ý tôi là clarkcant")).toContain("Đã xác minh “clarkcant”");
    expect(listNames(deps())).toEqual([]);
    expect(correctHeardName(deps(), here, later)).toBeUndefined();
  });

  it("lets a heard name and an unanswered offer run out after a day", async () => {
    repository("clarkcant");
    await say("Tìm dự án Clark Can.");
    clock += 25 * 60 * 60_000;
    expect(await say("Ý tôi là clarkcant")).not.toContain("nhớ tên này");
    await teach();
    expect(listNames(deps())).toHaveLength(1);
    clock += 25 * 60 * 60_000;
    expect(listNames(deps())).toEqual([]);
    expect(correctHeardName(deps(), here, "Tìm dự án Clark Can")).toBeUndefined();
  });
});

describe("answering the offer", () => {
  it.each(["Nhớ tên này nhé.", "remember this name"])("keeps the name for every conversation on this device when told “%s”", async (words) => {
    const projectId = repository("clarkcant");
    await teach();
    const before = messagesSince(services.runtime.db, here, 0).length;
    expect(await say(words)).toContain("Đã ghi nhớ. Trên máy này, “Clark Can” là clarkcant");
    // One message and one reply: the earlier search is not run again.
    expect(messagesSince(services.runtime.db, here, 0)).toHaveLength(before + 2);
    expect(listNames(deps())).toMatchObject([{ scope: "node", state: "kept", works: "yes" }]);
    expect(listNames(deps())[0]).not.toHaveProperty("expiresAt");
    expect(getProject(services.runtime.db, projectId)?.aliases).toEqual(["Clark Can"]);
    expect(await say("Tìm dự án clark can.", { conversationId: elsewhere })).toContain("Đã tìm thấy dự án Git “Clark Can” tại “clarkcant”");
  });

  it("keeps it for this conversation only, typed as well as said, and past the day an offer lasts", async () => {
    repository("clarkcant");
    await teach();
    expect(await type("chỉ nhớ tên này ở đây")).toContain("chỉ trong cuộc trò chuyện này");
    clock += 48 * 60 * 60_000;
    expect(listNames(deps())).toMatchObject([{ scope: "conversation", state: "kept", works: "yes" }]);
    expect(await say("Tìm dự án Clark Can.", { conversationId: elsewhere })).toContain("chưa xác minh");
  });

  it("drops it when told to forget, and an old correction cannot bring it back", async () => {
    repository("clarkcant");
    await teach();
    expect(await say("Quên tên này đi")).toContain("Đã quên");
    expect(listNames(deps())).toEqual([]);
    expect(await say("Ý tôi là clarkcant")).not.toContain("“Clark Can”");
    // Misheard and corrected anew, it helps here again, but nobody is asked a second time to keep it.
    const again = await teach();
    expect(again).toContain("Trong cuộc trò chuyện này, “Clark Can” là clarkcant.");
    expect(again).not.toContain("nhớ tên này");
  });

  it.each([
    "nhầm rồi, clarkcant", "ý là clarkcant", "không phải Clark Can mà là clarkcant", "mình nói clarkcant cơ", "clarkcant chứ không phải Clark Can",
    "y toi la clarkcant", "no, I said clarkcant", "sorry, clarkcant", "not Clark Can, clarkcant",
  ])("takes “%s” as the correction it is", async (words) => {
    repository("clarkcant");
    expect(await say("Tìm dự án Clark Can.")).toContain("chưa xác minh");
    expect(await say(words)).toContain("Trong cuộc trò chuyện này, “Clark Can” là clarkcant.");
  });

  it("does not verify the very project it is told is wrong", () => {
    repository("clarkcant");
    const at = services.conductor.now();
    const input = { text: "không phải clarkcant", principal: { kind: "user", principalId: services.runtime.identity.ownerPrincipalId, nodeId: services.conductor.nodeId }, origin: "person", surface: "voice" } as const;
    const prompt = { scope: "msg_project_retry", messageId: `msg_project_retry_${at}`, explicitOnly: false } as const;
    expect(projectCorrection(services.projects, services.runtime.identity.ownerPrincipalId, here, input, prompt)).toBeUndefined();
    expect(projectCorrection(services.projects, services.runtime.identity.ownerPrincipalId, here, { ...input, text: "không phải, clarkcant" }, prompt)).toMatchObject({ name: "clarkcant" });
  });

  it.each([
    ["Ừ, nhớ đi", { scope: "node", state: "kept" }], ["Nhớ tên này giùm mình nhé", { scope: "node", state: "kept" }], ["yes, remember it", { scope: "node", state: "kept" }],
    ["Chỉ ở đây thôi", { scope: "conversation", state: "kept" }], ["Dùng tên này ở đây thôi", { scope: "conversation", state: "kept" }],
  ])("keeps it as “%s” says, said right after the offer", async (words, kept) => {
    repository("clarkcant");
    await teach();
    await say(words);
    expect(listNames(deps())).toMatchObject([kept]);
  });

  it.each(["Thôi khỏi nhớ", "Quên đi", "Đừng nhớ", "forget it", "quên cái tên này đi", "đừng gọi clarkcant là Clark Can nữa"])("drops it at “%s”", async (words) => {
    repository("clarkcant");
    await teach();
    expect(await say(words)).toContain("Đã quên. “Clark Can” không còn là clarkcant.");
    expect(listNames(deps())).toEqual([]);
  });

  it("goes from kept everywhere to only here to forgotten, by its name and from another conversation, said or typed", async () => {
    repository("clarkcant");
    await teach();
    await say("nhớ tên này");
    expect(await say("Chỉ dùng tên Clark Can ở đây thôi", { conversationId: elsewhere })).toContain("chỉ trong cuộc trò chuyện này");
    expect(listNames(deps())).toMatchObject([{ heard: "Clark Can", scope: "conversation", sourceConversationId: elsewhere }]);
    expect(await say("Tìm dự án Clark Can.", { conversationId: elsewhere })).toContain("Đã tìm thấy");
    expect(await say("Tìm dự án Clark Can.")).toContain("chưa xác minh");
    expect(await type("quên tên Clark Can đi")).toBe("Đã quên. “Clark Can” không còn là clarkcant.");
    expect(listNames(deps())).toEqual([]);
    expect(await say("Tìm dự án Clark Can.", { conversationId: elsewhere })).toContain("chưa xác minh");
  });

  it("learns a name the owner spells out, for the one project that has the other name", async () => {
    repository("clarkcant");
    expect(await type("nhớ Clark Can là clarkcant")).toContain("Đã ghi nhớ. Trên máy này, “Clark Can” là clarkcant");
    expect(listNames(deps())).toMatchObject([{ heard: "Clark Can", scope: "node", state: "kept", works: "yes" }]);
    // No such project: the sentence is for Clark, who may keep it as a note.
    expect(nameOfferTurn(services, here, "nhớ Lan là kế toán")).toEqual({});
  });

  it("says which names it keeps, and what each one is worth now", async () => {
    repository("clarkcant");
    expect(await say("Bạn nhớ những tên nào?")).toContain("Mình chưa nhớ tên nào");
    await teach();
    await say("nhớ tên này");
    const said = await say("Bạn nhớ những tên nào?", { conversationId: elsewhere });
    expect(said).toContain("“Clark Can” là clarkcant (mọi cuộc trò chuyện)");
    expect(said).toContain("Cài đặt");
    services.projects.roots = () => [];
    expect(await type("liệt kê các tên bạn đã nhớ")).toContain("hiện không dùng được");
  });

  it("takes a bare “nhớ đi” only for a name that was just offered", async () => {
    repository("clarkcant");
    expect(nameOfferTurn(services, here, "ừ nhớ đi")).toEqual({});
    await teach();
    await say("Tìm dự án clarkcant.");
    expect(nameOfferTurn(services, here, "ừ nhớ đi")).toEqual({});
    expect(nameOfferTurn(services, here, "quên đi")).toEqual({});
  });

  it("leaves the same words to Clark when no name was corrected here", () => {
    expect(nameOfferTurn(services, here, "nhớ tên này")).toEqual({});
    expect(nameOfferTurn(services, here, "remember this name for my colleague Nam")).toEqual({});
  });
});

describe("a name whose project is not there any more", () => {
  const sentence = "Tìm dự án Clark Can";

  it.each(["its folder is no longer approved", "it moved", "another checkout took its place"])("does nothing when %s", async (change) => {
    repository("clarkcant");
    await teach();
    expect(correctHeardName(deps(), here, sentence)).toBe("Tìm dự án clarkcant");
    const path = join(dir, "projects", "clarkcant");
    if (change.startsWith("its folder")) services.projects.roots = () => [];
    else renameSync(path, join(dir, "moved"));
    if (change.startsWith("another")) mkdirSync(join(path, ".git"), { recursive: true });
    expect(listNames(deps())).toMatchObject([{ works: "unavailable" }]);
    expect(correctHeardName(deps(), here, sentence)).toBeUndefined();
    const [name] = listNames(deps());
    expect(changeName(deps(), name!.nameId, { scope: "node" })).toEqual({ ok: false, reason: "no-project" });
    // It can still be forgotten.
    expect(forgetName(deps(), name!.nameId)).toBe(true);
  });

  it("still means the same project after its branch changes, and says nothing about which branch", async () => {
    const projectId = repository("clarkcant");
    const { path } = getProject(services.runtime.db, projectId)!;
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", path, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { stdio: "pipe" });
    git("init", "--initial-branch=main");
    git("commit", "--allow-empty", "-m", "initial");
    await teach();
    await say("nhớ tên này");
    git("switch", "-c", "feature/other");
    expect(repository("clarkcant")).toBe(projectId);
    expect(listNames(deps())).toMatchObject([{ heard: "Clark Can", scope: "node", works: "yes", project: { projectId, name: "clarkcant" } }]);
    expect(await say("Tìm dự án Clark Can.", { conversationId: elsewhere })).toContain("Đã tìm thấy dự án Git “Clark Can” tại");
    expect(JSON.stringify(listNames(deps()))).not.toMatch(/main|feature/u);
  });

  it("works again only once the same folder is approved again", async () => {
    repository("clarkcant");
    await teach();
    services.projects.roots = () => [];
    expect(correctHeardName(deps(), here, sentence)).toBeUndefined();
    services.projects.roots = () => [join(dir, "projects")];
    expect(correctHeardName(deps(), here, sentence)).toBe("Tìm dự án clarkcant");
  });
});

describe("two projects that could be meant", () => {
  it("leaves the words as heard and lets the lookup ask while both are there", async () => {
    repository("clarkcant");
    const other = repository("atlas");
    await teach();
    const live = getProject(services.runtime.db, other)!;
    upsertProject(services.runtime.db, { ...live, aliases: ["Clark Can"] });
    expect(listNames(deps())).toMatchObject([{ works: "ambiguous" }]);
    expect(correctHeardName(deps(), here, "Tìm dự án Clark Can")).toBeUndefined();
    expect(changeName(deps(), listNames(deps())[0]!.nameId, { scope: "node" })).toEqual({ ok: false, reason: "name-taken" });
    // Once the other one is gone there is nothing left to ask about.
    renameSync(live.path, join(dir, "gone"));
    expect(correctHeardName(deps(), here, "Tìm dự án Clark Can")).toBe("Tìm dự án clarkcant");
  });

  it("never takes the way another project's name is said, with or without its hyphens", async () => {
    repository("payments");
    repository("payments-api");
    await teach("Payments API", "payments");
    expect(listNames(deps())).toEqual([]);
    expect(correctHeardName(deps(), here, "Sửa lỗi trong dự án payments api")).toBeUndefined();
  });

  it("never gives one spelling to two projects", () => {
    const first = repository("clarkcant");
    const second = repository("atlas");
    expect(writeName(deps(), { heard: "Phòng Lab", projectId: first, scope: "node", origin: "typed" }).ok).toBe(true);
    expect(writeName(deps(), { heard: "phòng  lab", projectId: second, scope: "node", origin: "typed" })).toEqual({ ok: false, reason: "name-taken" });
    expect(writeName(deps(), { heard: "atlas", projectId: first, scope: "node", origin: "typed" })).toEqual({ ok: false, reason: "name-taken" });
    expect(getProject(services.runtime.db, second)?.aliases).toEqual([]);
  });
});

describe("the owner's names in settings", () => {
  const names = async () => ((await call("GET", "/memory/names")).body as { names: LearnedName[] }).names;

  it("narrows, corrects, forgets and puts back a name, and a file cannot return what was forgotten", async () => {
    const projectId = repository("clarkcant");
    await teach();
    await say("nhớ tên này");
    const file = exportMemory(deps());
    expect(file.names).toMatchObject([{ heard: "Clark Can", project: "clarkcant", scope: "node" }]);
    expect(JSON.stringify(file)).not.toContain(dir);

    const [kept] = await names();
    expect((await call("PUT", `/memory/names/${kept!.nameId}`, { scope: "conversation" })).body).toMatchObject({ name: { scope: "conversation" } });
    expect(getProject(services.runtime.db, projectId)?.aliases).toEqual([]);
    expect((await call("PUT", `/memory/names/${kept!.nameId}`, { heard: "Clark Kan", scope: "node" })).body)
      .toMatchObject({ name: { heard: "Clark Kan", scope: "node", editedAt: expect.any(String) } });
    expect(getProject(services.runtime.db, projectId)?.aliases).toEqual(["Clark Kan"]);
    // The spelling it replaced was the owner's to drop, and stays dropped.
    expect(await importMemory(deps(), file)).toEqual({ notes: 0, names: 0, skipped: [{ reason: "forgotten", count: 1 }] });

    const current = (await names())[0]!;
    expect((await call("DELETE", `/memory/names/${current.nameId}`)).status).toBe(200);
    expect(await names()).toEqual([]);
    expect(getProject(services.runtime.db, projectId)?.aliases).toEqual([]);
    const undone = await call("POST", "/memory/names", { heard: current.heard, projectId, scope: current.scope, conversationId: here });
    expect(undone).toMatchObject({ status: 201, body: { name: { heard: "Clark Kan", state: "kept", works: "yes", origin: "typed" } } });
  });

  it("shows the spellings a name has had, and goes back to one only while it still means that project", async () => {
    const projectId = repository("clarkcant");
    const other = repository("atlas");
    await teach();
    await say("nhớ tên này");
    const { nameId } = (await names())[0]!;
    // Keeping an offer is where a name begins: nothing came before it.
    expect((await names())[0]).not.toHaveProperty("earlier");
    await call("PUT", `/memory/names/${nameId}`, { heard: "Clark Kan" });
    await call("PUT", `/memory/names/${nameId}`, { scope: "conversation" });
    const revisions = async () => ((await call("GET", `/memory/names/${nameId}/revisions`)).body as { revisions: MemoryRevision[] }).revisions
      .map(({ revision, cause, text, scope, sourceTitle, current }) => [revision, cause, text, scope, sourceTitle, current]);
    expect(await revisions()).toEqual([
      [3, "changed", "Clark Kan", "conversation", "Tuần này", true],
      [2, "changed", "Clark Kan", "node", "Tuần này", false],
      [1, "kept", "Clark Can", "node", "Tuần này", false],
    ]);
    const goBack = (revision: number) => call("POST", `/memory/names/${nameId}/revisions/${String(revision)}/restore`);
    expect(await goBack(1)).toMatchObject({ status: 200, body: { name: { heard: "Clark Can", scope: "node", earlier: 3, works: "yes" } } });
    expect(getProject(services.runtime.db, projectId)?.aliases).toEqual(["Clark Can"]);
    expect(await goBack(4)).toMatchObject({ status: 409, body: { code: "NAME_CURRENT" } });
    expect(await goBack(9)).toMatchObject({ status: 404, body: { code: "NAME_NOT_FOUND" } });
    // Somebody else's by now, so it cannot be taken back.
    expect(writeName(deps(), { heard: "Clark Kan", projectId: other, scope: "node", origin: "typed" }).ok).toBe(true);
    expect(await goBack(2)).toMatchObject({ status: 409, body: { code: "NAME_NAME_TAKEN" } });
    expect(getProject(services.runtime.db, projectId)?.aliases).toEqual(["Clark Can"]);

    await call("DELETE", `/memory/names/${nameId}`);
    expect((await call("GET", `/memory/names/${nameId}/revisions`)).status).toBe(404);
    expect(JSON.stringify(allRows(services.runtime.db, "SELECT * FROM memory_revisions"))).not.toContain("Clark Can");
  });

  it.each([
    { heard: "Đê Mô Áp", project: "demo-app", other: "đê-mô", said: "Tìm dự án Đê Mô Áp.", asks: "Tìm dự án đê-mô." },
    { heard: "Clark Can", project: "clarkcant", other: "clark-can-docs", said: "Find the project Clark Can.", asks: "Find the project clark-can-docs." },
  ])("gives “$heard” to the one project the owner chose and leaves a similar project's own name alone", async ({ heard, project, other, said, asks }) => {
    const chosen = repository(project);
    repository(other);
    await teach(heard, project);
    await say("nhớ tên này");
    // Said in the other conversation too, the reply names the chosen project and starts nothing.
    expect(await say(said, { conversationId: elsewhere })).toContain(project);
    expect(await say(asks, { conversationId: elsewhere })).toContain(other);
    expect(listNames(deps())).toMatchObject([{ heard, project: { projectId: chosen }, works: "yes" }]);
    // The same spelling cannot be given to the other one while the first has it.
    expect(writeName(deps(), { heard: heard.toUpperCase(), projectId: listProjects(services.runtime.db, services.conductor.nodeId, -1)
      .find(({ name }) => name === other)!.projectId, scope: "node", origin: "typed" })).toEqual({ ok: false, reason: "name-taken" });
  });

  it("keeps a removed name gone after a restart and in the next conversation", async () => {
    repository("clarkcant");
    await teach();
    await say("nhớ tên này");
    const file = exportMemory(deps());
    forgetName(deps(), listNames(deps())[0]!.nameId);
    services.runtime.close();
    boot();
    adoptSavedAliases(deps());
    expect(listNames(deps())).toEqual([]);
    expect((await importMemory(deps(), file)).names).toBe(0);
    expect(await say("Tìm dự án Clark Can.", { conversationId: elsewhere })).toContain("chưa xác minh");
  });

  it("lists the names saved with a typed command, and either place removes them from both", async () => {
    const projectId = repository("clarkcant");
    const reference = { kind: "project" as const, projectId, label: "clarkcant" };
    await type("@clarkcant thêm tên gọi Phòng Lab", [reference]);
    expect(await names()).toMatchObject([{ heard: "Phòng Lab", scope: "node", state: "kept", origin: "typed", sourceTitle: "Tuần này" }]);
    await type("@clarkcant bỏ tên gọi Phòng Lab", [reference]);
    expect(await names()).toEqual([]);
    await type("@clarkcant thêm tên gọi Phòng Lab", [reference]);
    await call("DELETE", `/memory/names/${(await names())[0]!.nameId}`);
    expect(getProject(services.runtime.db, projectId)?.aliases).toEqual([]);
  });

  it("lists names saved before their source was kept, without inventing a date for them", () => {
    const projectId = repository("clarkcant");
    const project = getProject(services.runtime.db, projectId)!;
    upsertProject(services.runtime.db, { ...project, aliases: ["Tên Cũ"] });
    adoptSavedAliases(deps());
    adoptSavedAliases(deps());
    const listed = listNames(deps());
    expect(listed).toMatchObject([{ heard: "Tên Cũ", origin: "typed", state: "kept", works: "yes" }]);
    expect(listed[0]).not.toHaveProperty("at");
    expect(listed[0]).not.toHaveProperty("sourceConversationId");
  });

  it("refuses spellings that are a path, a choice, a secret or a project's own name", () => {
    const projectId = repository("clarkcant");
    for (const heard of ["../clarkcant", "atlas hoặc lab", "sk-ant-api03-abcdefghijklmnop", "ab"]) {
      expect(writeName(deps(), { heard, projectId, scope: "node", origin: "typed" })).toEqual({ ok: false, reason: "unclear" });
    }
    expect(writeName(deps(), { heard: "ClarkCant", projectId, scope: "node", origin: "typed" })).toEqual({ ok: false, reason: "name-taken" });
    expect(writeName(deps(), { heard: "Phòng Lab", projectId, scope: "conversation", conversationId: "conv_gone", origin: "typed" }))
      .toEqual({ ok: false, reason: "no-conversation" });
  });

  it.each(["mcp", "relay", "cli-api"])("lets %s read the names and change none of them", async (surface) => {
    const projectId = repository("clarkcant");
    writeName(deps(), { heard: "Phòng Lab", projectId, scope: "node", origin: "typed" });
    expect((await call("GET", "/memory/names", undefined, surface)).status).toBe(200);
    const [name] = listNames(deps());
    for (const [method, path, body] of [
      ["POST", "/memory/names", { heard: "Clark Can", projectId, scope: "node" }],
      ["PUT", `/memory/names/${name!.nameId}`, { heard: "Clark Can" }],
      ["DELETE", `/memory/names/${name!.nameId}`, undefined],
    ] as const) expect(await call(method, path, body, surface)).toMatchObject({ status: 403 });
    expect(listNames(deps())).toEqual([name]);
  });

  it("removes a conversation's own names with the conversation, and keeps the device's", async () => {
    repository("clarkcant");
    const lab = repository("atlas");
    await teach();
    await say("chỉ nhớ tên này ở đây");
    writeName(deps(), { heard: "Phòng Lab", projectId: lab, scope: "node", conversationId: here, origin: "typed" });
    transaction(services.runtime.db, () => deleteConversationRows(services.runtime.db, here));
    expect(listNames(deps()).map((name) => name.heard)).toEqual(["Phòng Lab"]);
    expect(allRows(services.runtime.db, "SELECT message_id FROM heard_names")).toEqual([]);
  });
});

describe("how often a spelling is put right, and how fast", () => {
  it("changes every sentence that asks for the project and none that only sounds like it", () => {
    const { db } = services.runtime;
    const projectId = repository("clarkcant");
    const base = getProject(db, projectId)!;
    for (let index = 0; index < 400; index += 1) {
      const path = join(dir, "projects", `project-${String(index)}`);
      upsertProject(db, { ...base, projectId: `proj_${String(index)}`, path, name: `project-${String(index)}`, aliases: [`du an so ${String(index)}`] });
    }
    const spellings = ["Clark Can", "Klark Kant", "Clác Can", "Cờ Lác Căn"];
    for (const heard of spellings) expect(writeName(deps(), { heard, projectId, scope: "conversation", conversationId: here, origin: "typed" }).ok).toBe(true);

    const asks = spellings.flatMap((name) => [
      `Tìm dự án ${name}`, `find the project ${name}`, `Update the README in project ${name.toUpperCase()}`,
      `kiểm tra lỗi trong ${name}`, `Chạy kiểm thử trong kho git ${name}.`,
    ]);
    // Not read as naming a project even when the name is exact, so a heard name is left alone in them as well.
    const unread = (name: string) => [`Sửa README trong dự án ${name} nhé`, `mở dự án ${name} giúp mình`];
    for (const text of unread("clarkcant")) expect(projectTarget(text.toLowerCase(), listProjects(db, base.nodeId, -1))).toBeUndefined();
    for (const text of spellings.flatMap(unread)) expect(correctHeardName(deps(), here, text)).toBeUndefined();
    const others = spellings.flatMap((name) => [
      `${name} là ai vậy?`, `Gọi cho ${name} giúp mình`, `Tìm dự án ${name} Web`, `Tìm dự án ${name}-web`, `Tìm dự án project-12, đừng tìm ${name}`,
      `Tìm dự án ${name} hoặc project-3`, `Hôm qua ${name} nói gì`, `Tìm dự án không phải ${name}`,
    ]).concat(["Tìm dự án project-12", "Sửa dự án du an so 7", "Clark, mở cài đặt", "Can you find the project project-1?"]);

    const times: number[] = [];
    const run = (text: string) => {
      const began = performance.now();
      const result = correctHeardName(deps(), here, text);
      times.push(performance.now() - began);
      return result;
    };
    run(asks[0]!);
    times.length = 0;
    let exact = 0;
    let wrong = 0;
    for (let round = 0; round < 5; round += 1) {
      for (const text of asks) if (run(text)?.includes("clarkcant") === true) exact += 1;
      for (const text of others) if (run(text) !== undefined) wrong += 1;
    }
    times.sort((a, b) => a - b);
    const p95 = times[Math.ceil(times.length * 0.95) - 1]!;
    process.stdout.write(`corrected names: ${String(exact)}/${String(asks.length * 5)} exact, ${String(wrong)}/${String(others.length * 5)} false, ` +
      `p95 ${p95.toFixed(2)} ms over ${String(times.length)} lookups in an index of 401 projects\n`);
    expect(asks.filter((text) => run(text)?.includes("clarkcant") !== true)).toEqual([]);
    expect(exact).toBe(asks.length * 5);
    expect(wrong).toBe(0);
    expect(p95).toBeLessThan(30);
  });

  it("looks only at the names of the conversation it is in, however many are kept elsewhere", () => {
    const { db } = services.runtime;
    const projectId = repository("clarkcant");
    for (const heard of ["Clark Can", "Klark Kant"]) {
      expect(writeName(deps(), { heard, projectId, scope: "conversation", conversationId: here, origin: "typed" }).ok).toBe(true);
    }
    const [kept] = allRows<Record<string, unknown>>(db, "SELECT * FROM learned_names LIMIT 1");
    const columns = Object.keys(kept!);
    const copy = db.prepare(`INSERT INTO learned_names (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`);
    transaction(db, () => {
      for (let index = 0; index < 600; index += 1) {
        const other = { ...kept, name_id: `name_kept_${String(index)}`, heard: `tên số ${String(index)}`, heard_key: `ten so ${String(index)}` };
        // Names kept for the whole device and names that count only there, all of them from another conversation.
        const row: Record<string, unknown> = { ...other, scope: index % 2 === 0 ? "node" : "conversation", conversation_id: elsewhere };
        copy.run(...columns.map((name) => row[name] as string | number | null));
      }
    });

    // What the lookup really asks of the database, with the values it asks it with.
    const asked: { sql: string; values: unknown[] }[] = [];
    const prepare = db.prepare.bind(db);
    const watched = new Proxy(db, {
      get(target, name) {
        if (name !== "prepare") {
          const value: unknown = Reflect.get(target, name, target);
          return typeof value === "function" ? (value as (...values: unknown[]) => unknown).bind(target) : value;
        }
        return (sql: string) => {
          const statement = prepare(sql);
          return new Proxy(statement, {
            get(of, member) {
              const value: unknown = Reflect.get(of, member, of);
              if (typeof value !== "function") return value;
              return (...values: unknown[]) => {
                asked.push({ sql, values });
                return (value as (...values: unknown[]) => unknown).apply(of, values);
              };
            },
          });
        };
      },
    });
    const watching = { ...deps(), projects: { ...deps().projects, db: watched } };
    expect(correctHeardName(watching, here, "Tìm dự án Clark Can")).toBe("Tìm dự án clarkcant");

    const lookups = asked.filter(({ sql }) => /FROM learned_names/u.test(sql));
    expect(lookups).toHaveLength(1);
    const [{ sql, values }] = lookups as [{ sql: string; values: (string | number)[] }];
    // Two rows are read, not two chosen out of six hundred: the way in is the conversation.
    expect(prepare(sql).all(...values)).toHaveLength(2);
    expect(prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...values).map((step) => step["detail"])).toEqual([
      "SEARCH learned_names USING INDEX idx_learned_names_conversation (conversation_id=?)",
    ]);
  });

  it("does not rewrite an alias that already finds its project by itself", () => {
    const projectId = repository("clarkcant");
    const project = getProject(services.runtime.db, projectId)!;
    expect(writeName(deps(), { heard: "Phòng Lab", projectId, scope: "node", origin: "typed" }).ok).toBe(true);
    expect(correctHeardName(deps(), here, "Tìm dự án Phòng Lab")).toBeUndefined();
    expect(projectAliases(services.projects, { ...project, repositoryId: getProject(services.runtime.db, projectId)!.aliasRepositoryId! }, { kind: "list" }))
      .toMatchObject({ aliases: ["Phòng Lab"] });
  });
});
