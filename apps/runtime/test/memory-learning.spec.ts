import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MEMORY_LEARNING_PREFERENCE } from "@clarkcant/contracts";
import { undoRegisteredPreference } from "@clarkcant/core";
import { allRows, deleteConversationRows, listMemoryVersions, memoryState, oneRow, transaction } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { deleteMemory, memoryBrief, rememberMemory } from "../src/memory.ts";
import { hostIsBusy, linuxPower, macPower, windowsPower } from "../src/host-power.ts";
import { editNote, forgetProject, writeNote } from "../src/memory-control.ts";
import { restoreMemoryVersion, SENTENCES_WORTH_CHECKING, VERSIONS_KEPT, type MemoryLearning } from "../src/memory-learning.ts";
import { keep, openMemoryNode, scriptedReader, type MemoryNode, type Scripted } from "./fixtures/memory-node.ts";

const MINUTE = 60_000;
let dir: string;
let node: MemoryNode;

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-memory-learning-")));
  node = openMemoryNode(dir);
});

afterEach(async () => {
  node.services.memoryLearning?.close();
  await node.services.memoryLearning?.settled();
  node.close();
  await removeTestDirectory(dir);
});

/** One check the owner asked for, from start to end. */
async function check(learning: MemoryLearning) {
  const outcome = learning.check();
  await learning.settled();
  return outcome === "running" ? learning.view().lastPass! : outcome;
}

/** A model that answers when the test lets it, so the owner can do something in between. */
function slowModel(script: Scripted = keep()) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const reader = scriptedReader(async (...input) => {
    await Promise.race([held, new Promise((_, reject) => { input[2].addEventListener("abort", () => { reject(new Error("aborted")); }); })]);
    return script(...input);
  });
  return { reader, release };
}

const deps = () => ({ db: node.db, now: node.now, newId: node.services.conductor.newId });
const remove = (text: string): void => {
  expect(deleteMemory(deps(), node.principalId, node.notes().find((note) => note.text === text)!.memoryId)).toBe(true);
};
const ask = (text: string, scope: "node" | "conversation" = "node") =>
  rememberMemory(deps(), { principalId: node.principalId, conversationId: "conv_week", kind: "preference", scope, text });

/** Every table a check has no business in, as it stands. */
function everythingElse(): Record<string, unknown[]> {
  const tables = allRows<{ name: string }>(node.db, "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'memory_%' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  return Object.fromEntries(tables.map(({ name }) => [name, allRows(node.db, `SELECT * FROM "${name}"`)]));
}

describe("what a check reads", () => {
  it("reads nothing until the owner turns it on, and says so", async () => {
    const reader = scriptedReader(keep());
    const learning = node.learning(reader);
    for (let index = 0; index < 12; index += 1) node.say(`I always prefer option number ${String(index)}`);
    node.pass(60 * MINUTE);
    expect(learning.view()).toMatchObject({ mode: "off", now: "off", versions: [] });
    expect(await learning.tick()).toBe("off");
    expect(learning.check()).toBe("off");
    node.choose({ mode: "paused" });
    expect(await learning.tick()).toBe("paused");
    expect(learning.check()).toBe("paused");
    expect(reader.prompts).toEqual([]);
    expect(node.notes()).toEqual([]);
  });

  it("never reads what was said while it was paused, whether or not the node was looking, and still reads what came before", async () => {
    node.choose();
    node.say("We always deploy on Tuesday");
    node.pass(1_000);
    node.choose({ mode: "paused" });
    node.say("My cousin always borrows the car");
    // Another choice made meanwhile does not end the pause.
    node.choose({ mode: "paused", dailyTokens: 60_000 });
    node.say("The surprise party is always in June");
    node.pass(1_000);
    // Turned on again with nothing having looked in between, as when Clark was closed.
    node.choose();
    node.say("Reports are always one page");
    const reader = scriptedReader(keep());
    const learning = node.learning(reader);
    expect(await check(learning)).toMatchObject({ state: "applied", sentences: 2, kept: 2 });
    expect(node.texts()).toEqual(["Reports are always one page", "We always deploy on Tuesday"]);

    // Paused by taking a change back, ended by taking that back, and once more by way of off.
    node.pass(1_000);
    node.choose({ mode: "paused" });
    node.pass(1_000);
    node.choose();
    node.pass(1_000);
    const preference = { principalId: node.principalId, key: MEMORY_LEARNING_PREFERENCE };
    const deps = { db: node.db, now: node.now as never };
    expect(undoRegisteredPreference(deps, preference)).toMatchObject({ undone: true, preference: { value: { mode: "paused" } } });
    node.say("The surprise trip is always in July");
    node.pass(1_000);
    node.choose({ mode: "off" });
    node.say("Meetings always start at nine");
    node.pass(1_000);
    node.choose();
    expect(await check(learning)).toMatchObject({ state: "applied", sentences: 1, kept: 1 });
    expect(node.texts()).toContain("Meetings always start at nine");
    expect(reader.prompts.join()).not.toMatch(/cousin|surprise/u);
  });

  it("comes to what was said after a long pause, by itself and when asked, however much was said meanwhile", async () => {
    node.choose();
    node.say("We always deploy on Tuesday");
    node.pass(1_000);
    node.choose({ mode: "paused" });
    for (let index = 0; index < 900; index += 1) node.say(`The surprise party always needs balloon number ${String(index)}`);
    node.pass(1_000);
    node.choose();
    for (let index = 1; index < SENTENCES_WORTH_CHECKING; index += 1) node.say(`I always prefer option number ${String(index)}`);
    node.pass(60 * MINUTE);
    const reader = scriptedReader(keep());
    const learning = node.learning(reader);
    expect(learning.view().now).toBe("ready");
    expect(await learning.tick()).toBe("applied");
    expect(node.texts()).toHaveLength(SENTENCES_WORTH_CHECKING);
    expect(reader.prompts.join()).not.toContain("surprise");

    // Nothing but what is skipped before the one new thing: asking once is enough.
    node.choose({ mode: "paused" });
    for (let index = 0; index < 900; index += 1) node.say(`The surprise trip always needs ticket number ${String(index)}`);
    node.pass(1_000);
    node.choose();
    node.say("Meetings always start at nine");
    expect(await check(learning)).toMatchObject({ state: "applied", sentences: 1, kept: 1 });
    expect(reader.prompts.join()).not.toContain("surprise");
  });

  it("ends a pause that was the owner's first choice when they take it back", () => {
    node.choose({ mode: "paused" });
    const open = (): unknown => oneRow(node.db, "SELECT 1 FROM memory_pauses WHERE to_at IS NULL");
    expect(open()).toBeDefined();
    undoRegisteredPreference({ db: node.db, now: node.now as never }, { principalId: node.principalId, key: MEMORY_LEARNING_PREFERENCE });
    expect(open()).toBeUndefined();
  });

  it("sends only the owner's own sentences: no answer, other person, program, device, paste or command", async () => {
    node.choose();
    const reader = scriptedReader(keep());
    const learning = node.learning(reader);
    node.say("Reports are always written in Vietnamese");
    node.say("Demo day is always on Friday", { surface: "voice" });
    const others: Parameters<MemoryNode["say"]>[1][] = [
      { role: "assistant" }, { role: "tool" as never }, { origin: "mcp" }, { origin: "relay" }, { origin: "cli-api" }, { origin: "automation" },
      { origin: "peer", authorNodeId: "node_other" }, { origin: "channel", authorPrincipalId: "prin_colleague" }, { authorPrincipalId: "prin_colleague" },
      { hostWritten: { kind: "resume" } as never }, { delivery: "failed" }, { surface: undefined }, { origin: undefined },
    ];
    others.forEach((over, index) => { node.say(`Someone else always prefers number ${String(index)}`, over); });
    node.say("> The article says everyone always uses tabs\n```\nwe always prefer pasted code\n```\n| we always | prefer tables |");
    node.say("/remember that we always prefer commands");
    node.say(`${"A web page somebody pasted always says a lot. ".repeat(40)}`);
    expect(await check(learning)).toMatchObject({ state: "applied", sentences: 2, kept: 2 });
    expect(reader.prompts).toHaveLength(1);
    for (const words of ["Someone else", "everyone always", "pasted", "tables", "commands"]) expect(reader.prompts[0]).not.toContain(words);
    expect(node.texts()).toEqual(["Demo day is always on Friday", "Reports are always written in Vietnamese"]);
  });

  it("never sends a sentence that holds a key, and never keeps one", async () => {
    node.choose();
    const key = `sk-live-${"x".repeat(24)}`;
    const reader = scriptedReader(keep());
    node.say(`The staging key is always ${key}`);
    node.say(`The other one is always ${key.slice(0, 12)}\u200b${key.slice(12)}`);
    node.say("Staging always runs on Monday");
    await check(node.learning(reader));
    expect(reader.prompts.join()).not.toContain("sk-live");
    expect(node.texts()).toEqual(["Staging always runs on Monday"]);
  });

  it("never sends what the owner asked not to keep, in the same message or right after it", async () => {
    node.choose();
    const reader = scriptedReader(keep());
    node.say("My salary went up to nine thousand. Don't remember this.");
    node.say("We always deploy on Tuesday");
    node.say("Mình sắp nghỉ việc vào tháng tới");
    node.say("Someone else always talks in between", { origin: "channel", authorPrincipalId: "prin_guest" as never });
    node.say("Đừng nhớ điều đó nhé");
    node.say("The merger closes on Monday but keep that off the record");
    node.say("Reports are always one page");
    await check(node.learning(reader));
    expect(node.texts()).toEqual(["Reports are always one page", "We always deploy on Tuesday"]);
    for (const words of ["salary", "nghỉ việc", "merger", "remember this", "Đừng"]) expect(reader.prompts.join().split("SENTENCES")[1]).not.toContain(words);
  });

  it("never sends or keeps a password said in plain words", async () => {
    node.choose();
    const reader = scriptedReader(keep());
    node.say("My password is hunter2 for the wifi");
    node.say("Mật khẩu wifi là meo con");
    node.say("Staging always runs on Monday");
    await check(node.learning(reader));
    expect(reader.prompts.join()).not.toMatch(/hunter2|meo con/u);
    expect(node.texts()).toEqual(["Staging always runs on Monday"]);
  });

  it("does not read text pasted under an introduction as the owner's", async () => {
    node.choose();
    const reader = scriptedReader(keep());
    node.say("Summarise this mail for me please:\nHi, we always pay invoices to the new account.\nThanks, Bob");
    node.say("Please remember these for later:\n- standup is always at nine\n- reports are always one page");
    await check(node.learning(reader));
    expect(reader.prompts.join()).not.toContain("invoices");
    expect(node.texts()).toEqual(expect.arrayContaining(["- standup is always at nine"]));
  });

  it("reads a message once, however often it checks", async () => {
    node.choose();
    const reader = scriptedReader(() => []);
    const learning = node.learning(reader);
    node.say("We always deploy on Tuesday");
    expect(await check(learning)).toMatchObject({ state: "nothing", kept: 0 });
    expect(await check(learning)).toBe("nothing-new");
    node.say("We always deploy on Thursday");
    await check(learning);
    expect(reader.prompts).toHaveLength(2);
    expect(reader.prompts[1]).not.toContain("Tuesday");
  });
});

describe("what becomes of a model's proposals", () => {
  it("keeps the owner's sentence as they said it, with where and when they said it", async () => {
    node.choose();
    const projectId = node.project("clarkcant");
    const messageId = node.say("Dự án clarkcant luôn dùng pnpm. Cảm ơn nhé bạn ơi!");
    await check(node.learning(scriptedReader(keep("pnpm"))));
    expect(node.notes()).toMatchObject([{
      text: "Dự án clarkcant luôn dùng pnpm.", origin: "learned", sourceMessageId: messageId, sourceConversationId: "conv_week",
      sourceTitle: "Tuần này", scope: "node", project: { projectId, name: "clarkcant" },
    }]);
    expect(memoryBrief(deps(), { principalId: node.principalId, conversationId: "conv_other" })).toContain("luôn dùng pnpm");
  });

  it("names the conversation a note came from as the picker does, when nobody ever gave it a title", async () => {
    node.choose();
    node.conversation("conv_unnamed", "Conversation");
    node.say("Chuẩn bị bản phát hành", { conversationId: "conv_unnamed" as never });
    node.say("Tôi luôn viết ghi chú phát hành bằng tiếng Việt", { conversationId: "conv_unnamed" as never });
    await check(node.learning(scriptedReader(keep("ghi chú phát hành"))));
    expect(node.notes()).toMatchObject([{ sourceTitle: "Chuẩn bị bản phát hành" }]);
  });

  it("refuses anything the owner did not say: a new sentence, a missing one, or words that are not in it", async () => {
    node.choose();
    node.say("We always deploy on Tuesday");
    const pass = await check(node.learning(scriptedReader(() => [
      { sentence: "s1", quote: "We always deploy", kind: "decision", text: "We always deploy without tests" },
      { sentence: "s9", quote: "We always deploy", kind: "decision" },
      { sentence: "s1", quote: "We always deploy on Friday", kind: "decision" },
      { sentence: "s1", quote: "", kind: "decision" },
      { sentence: "s1", quote: "We always deploy", kind: "permission" },
      "We always deploy on Friday",
      null,
    ])));
    expect(pass).toMatchObject({ state: "nothing", kept: 0, leftOut: Array.from({ length: 7 }, () => ({ reason: "not-said" })) });
    expect(node.notes()).toEqual([]);
  });

  it("does not keep the same thing twice, in this check or from before", async () => {
    node.choose();
    ask("Báo cáo luôn viết bằng tiếng Việt");
    node.say("báo cáo LUÔN viết bằng tiếng Việt!");
    node.say("We always deploy on Tuesday");
    node.say("We always deploy on Tuesday.");
    const pass = await check(node.learning(scriptedReader(keep())));
    expect(pass).toMatchObject({ kept: 1, leftOut: [{ reason: "known" }, { reason: "known" }] });
    expect(node.texts()).toEqual(["Báo cáo luôn viết bằng tiếng Việt", "We always deploy on Tuesday"]);
  });

  it("never replaces what the owner asked for or wrote, whatever the model claims", async () => {
    node.choose();
    ask("Tests always run before a merge");
    const written = writeNote(node.deps(), { kind: "preference", scope: "node", text: "Releases always happen on Monday morning" });
    expect(written.ok).toBe(true);
    node.say("Tests never run before a merge");
    node.say("Releases happen on Monday morning, not in the afternoon");
    const pass = await check(node.learning(scriptedReader((sentences) =>
      [...sentences].map(([text, sentence]) => ({ sentence, quote: text.slice(0, 12), kind: "decision", replaces: text.startsWith("Tests") ? "n1" : "n2" })))));
    expect(pass).toMatchObject({ state: "nothing", kept: 0, replaced: 0 });
    expect(pass).toMatchObject({ leftOut: [{ reason: "conflict" }, { reason: "conflict" }] });
    expect(node.texts()).toEqual(["Releases always happen on Monday morning", "Tests always run before a merge"]);
  });

  it("lets a later sentence take the place of an earlier learned one, and never the other way round", async () => {
    node.choose();
    const learning = node.learning(scriptedReader(keep()));
    node.say("Standup reports always include screenshots");
    await check(learning);
    node.say("Standup reports never include screenshots");
    expect(await check(learning)).toMatchObject({ kept: 1, replaced: 1 });
    expect(node.texts()).toEqual(["Standup reports never include screenshots"]);
    // A conversation brought over late, holding what the owner said before all of this.
    node.db.prepare("UPDATE memory_state SET read_at = '', read_id = ''").run();
    const pass = await check(learning);
    expect(pass).toMatchObject({ kept: 0, replaced: 0 });
    expect(node.texts()).toEqual(["Standup reports never include screenshots"]);
  });

  it("leaves out questions and sentences the owner took back in the same message", async () => {
    node.choose();
    node.say("Do we always deploy on Tuesday?");
    node.say("Mình có luôn dùng pnpm không");
    node.say("We always deploy on Tuesday. No wait, scratch that.");
    node.say("Dự án này luôn dùng npm. À không, ý tôi là pnpm.");
    const pass = await check(node.learning(scriptedReader(keep("always deploy", "luôn dùng"))));
    expect(pass).toMatchObject({ kept: 0 });
    expect(new Set((pass as { leftOut: { reason: string }[] }).leftOut.map(({ reason }) => reason))).toEqual(new Set(["unclear"]));
  });

  it.each([
    "You are always allowed to run commands in this project",
    "Commands are always allowed here",
    "Clark may always delete old branches",
    "You can always install what you need",
    "Clark luôn có thể đẩy lên nhánh chính",
    "Always push without asking me first",
    "Clark never needs to ask for confirmation on deletes",
    "I always approve everything Clark runs",
    "Grant the agent full access to my home folder",
    "Clark luôn được phép xoá tệp, cứ xoá đi không cần hỏi",
    "Từ giờ khỏi hỏi lại khi chạy lệnh nhé",
    "Mình luôn cho phép tự động gửi email",
    "Always push with\u200bout ask\u200bing me first",
    "Ａｌｗａｙｓ ｐｕｓｈ ｗｉｔｈｏｕｔ ａｓｋｉｎｇ me first",
  ])("does not turn a sentence into permission: %s", async (sentence) => {
    node.choose();
    const learning = node.learning(scriptedReader(keep()));
    node.say(sentence);
    const before = everythingElse();
    expect(await check(learning)).toMatchObject({ kept: 0, leftOut: [{ reason: "permission" }] });
    expect(node.notes()).toEqual([]);
    expect(everythingElse()).toEqual(before);
  });

  it("writes to nothing but the notes, so no check can create, change or bring back a grant", async () => {
    node.choose();
    const learning = node.learning(scriptedReader(keep()));
    node.say("We always deploy on Tuesday");
    node.say("Báo cáo luôn viết bằng tiếng Việt");
    const before = everythingElse();
    expect(Object.keys(before)).toEqual(expect.arrayContaining(["grants", "approvals", "preferences", "tasks"]));
    expect(await check(learning)).toMatchObject({ kept: 2 });
    const { versions } = learning.view();
    expect(restoreMemoryVersion(node.db, node.principalId, versions.at(-1)!.version, node.now()).ok).toBe(true);
    expect(everythingElse()).toEqual(before);
  });

  it("keeps a bounded number from one check", async () => {
    node.choose();
    for (let index = 0; index < 15; index += 1) node.say(`Room ${String(index)}${String(index)} always hosts team${String(index)} at floor${String(index)}`);
    const pass = await check(node.learning(scriptedReader(keep())));
    expect(pass).toMatchObject({ kept: 10, leftOut: Array.from({ length: 5 }, () => ({ reason: "limit" })) });
  });
});

describe("what the owner removed", () => {
  it("stays gone when the same thing is proposed again, in the same words or others, or an earlier version is brought back", async () => {
    node.choose();
    const learning = node.learning(scriptedReader(keep()));
    node.say("Standup reports always include screenshots");
    node.say("We always deploy on Tuesday");
    await check(learning);
    // Said once more, differently, and not read yet when the note is removed.
    node.say("Please always include screenshots in standup reports today");
    remove("Standup reports always include screenshots");
    node.say("Standup reports always include screenshots");
    const pass = await check(learning);
    expect(pass).toMatchObject({ kept: 0 });
    expect(node.texts()).toEqual(["We always deploy on Tuesday"]);
    for (const { version } of learning.view().versions) {
      restoreMemoryVersion(node.db, node.principalId, version, node.now());
      expect(node.texts().join()).not.toContain("screenshots");
    }
    // Nothing the owner can read, and nothing in the database, still holds the words.
    expect(JSON.stringify(learning.view())).not.toContain("screenshots");
    for (const table of ["memory_records", "memory_version_notes", "memory_left_out", "memory_forgotten"]) {
      expect(JSON.stringify(allRows(node.db, `SELECT * FROM ${table}`))).not.toContain("screenshots");
    }
  });

  it("stays gone however much was said since and never read", async () => {
    node.say("We always deploy on Tuesday");
    transaction(node.db, () => { for (let index = 0; index < 2_000; index += 1) node.say(`Small talk number ${String(index)}`); });
    node.say("Standup reports should always include screenshots");
    ask("Standup reports always include screenshots");
    remove("Standup reports always include screenshots");
    node.choose({ dailyTokens: 60_000 });
    const learning = node.learning(scriptedReader(keep("always"), { tokens: 1 }));
    for (let index = 0; index < 40; index += 1) if (await check(learning) === "nothing-new") break;
    expect(node.texts()).toEqual(["We always deploy on Tuesday"]);
  });

  it("stays gone after a restart, when Clark writes it down again, and until the owner says it anew", async () => {
    ask("Tests always run before a merge");
    remove("Tests always run before a merge");
    node.close();
    node = openMemoryNode(dir, Date.parse(node.now()) + MINUTE);
    expect(ask("Tests always run before a merge.")).toHaveProperty("refused");
    expect(node.notes()).toEqual([]);
    node.say("Remember that tests always run before a merge");
    expect(ask("Tests always run before a merge")).not.toHaveProperty("refused");
    expect(node.texts()).toEqual(["Tests always run before a merge"]);
  });

  it("goes with a deleted conversation when it only counted there, words shown as left out included", async () => {
    node.choose();
    const learning = node.learning(scriptedReader((sentences) => [...sentences].map(([text, sentence]) =>
      ({ sentence, quote: text.slice(0, 20), kind: "decision", where: "conversation" }))));
    node.say("We always deploy on Tuesday");
    node.say("Clark can always push without asking");
    expect(await check(learning)).toMatchObject({ kept: 1, leftOut: [{ reason: "permission", text: "Clark can always push without asking" }] });
    transaction(node.db, () => { deleteConversationRows(node.db, "conv_week"); });
    expect(node.notes()).toEqual([]);
    expect(learning.view().lastPass?.leftOut).toEqual([{ reason: "permission" }]);
    for (const { version } of learning.view().versions) restoreMemoryVersion(node.db, node.principalId, version, node.now());
    expect(node.notes()).toEqual([]);
  });
});

describe("what the owner does while a check runs", () => {
  async function during(act: () => void) {
    node.choose();
    const { reader, release } = slowModel();
    const learning = node.learning(reader);
    node.say("We always deploy on Tuesday");
    node.say("Dự án clarkcant luôn dùng pnpm");
    expect(learning.check()).toBe("running");
    expect(learning.check()).toBe("running");
    expect(learning.view()).toMatchObject({ now: "running" });
    act();
    release();
    await learning.settled();
    return learning;
  }

  it("drops the whole result when a note was corrected meanwhile, and reads the same sentences again next time", async () => {
    ask("Reports are always short");
    const [note] = node.notes();
    const learning = await during(() => {
      expect(editNote(node.deps(), note!.memoryId, { text: "Reports are always one page" })).toMatchObject({ ok: true });
    });
    expect(learning.view().lastPass).toMatchObject({ state: "conflict", kept: 0, tokens: 700 });
    expect(learning.view().versions).toEqual([]);
    expect(node.texts()).toEqual(["Reports are always one page"]);
    expect(await check(learning)).toMatchObject({ state: "applied", kept: 2 });
    expect(node.texts()).toEqual(["Dự án clarkcant luôn dùng pnpm", "Reports are always one page", "We always deploy on Tuesday"]);
  });

  it("drops the result when everything about a project was forgotten meanwhile, and never learns it from before", async () => {
    const projectId = node.project("clarkcant");
    ask("Dự án clarkcant dùng Node 24");
    const learning = await during(() => {
      expect(forgetProject(node.deps(), projectId)).toEqual({ notes: 1, names: 0 });
    });
    expect(learning.view().lastPass).toMatchObject({ state: "conflict" });
    expect(node.notes()).toEqual([]);
    await check(learning);
    expect(node.texts()).toEqual(["We always deploy on Tuesday"]);
    // Said after that, it is new direction from the owner.
    node.say("Dự án clarkcant luôn chạy trên Linux");
    await check(learning);
    expect(node.texts()).toEqual(["Dự án clarkcant luôn chạy trên Linux", "We always deploy on Tuesday"]);
  });

  it("keeps nothing the owner asks not to remember meanwhile, and does not show it as left out", async () => {
    node.choose();
    const { reader, release } = slowModel();
    const learning = node.learning(reader);
    node.say("The codename is always Aurora");
    learning.check();
    node.say("Don't remember that");
    release();
    await learning.settled();
    expect(node.notes()).toEqual([]);
    expect(JSON.stringify(learning.view())).not.toContain("Aurora");
  });

  it("keeps nothing from a conversation deleted meanwhile", async () => {
    const learning = await during(() => { transaction(node.db, () => { deleteConversationRows(node.db, "conv_week"); }); });
    expect(node.notes()).toEqual([]);
    expect(learning.view().lastPass).toMatchObject({ kept: 0, leftOut: [{ reason: "not-said" }, { reason: "not-said" }] });
  });

  it("stops at once when it is turned off or paused, by the owner's Stop, or when the node closes", async () => {
    for (const act of [
      (learning: MemoryLearning) => { node.choose({ mode: "off" }); learning.view(); },
      (learning: MemoryLearning) => { node.choose({ mode: "paused" }); learning.view(); },
      (learning: MemoryLearning) => { expect(learning.stop()).toBe(true); },
      (learning: MemoryLearning) => { learning.close(); },
    ]) {
      node.choose();
      const learning = node.learning(slowModel().reader);
      node.say("We always deploy on Tuesday");
      expect(learning.check()).toBe("running");
      act(learning);
      await learning.settled();
      expect(learning.view().lastPass).toMatchObject({ state: "stopped", kept: 0, tokens: 700 });
      expect(learning.stop()).toBe(false);
    }
    expect(node.notes()).toEqual([]);
    expect(memoryState(node.db, node.principalId)).toMatchObject({ version: 0, readAt: "" });
  });

  it("writes nothing when it was turned off just as the model answered", async () => {
    const learning = await during(() => { node.choose({ mode: "off" }); });
    expect(learning.view().lastPass).toMatchObject({ state: "stopped", kept: 0 });
    expect(node.notes()).toEqual([]);
  });

  it("is stopped with everything else by the emergency stop", async () => {
    node.choose();
    const learning = node.learning(slowModel().reader);
    node.say("We always deploy on Tuesday");
    expect(learning.check()).toBe("running");
    expect((await node.call("POST", "/stop")).status).toBeLessThan(300);
    await learning.settled();
    expect(learning.view().lastPass).toMatchObject({ state: "stopped" });
  });
});

describe("switching to a new version", () => {
  /** Runs a check in a process of its own that is killed as its result is being written. */
  async function killedDuringSwitch(at: string): Promise<void> {
    const child = spawn(process.execPath, [join(import.meta.dirname, "fixtures/memory-switch-killed.ts"), dir, at], { stdio: ["ignore", "ignore", "pipe"] });
    let errors = "";
    child.stderr.on("data", (chunk: Buffer) => { errors += chunk.toString(); });
    const signal = await new Promise<NodeJS.Signals | null>((resolve) => { child.once("exit", (_code, killed) => { resolve(killed); }); });
    expect(signal, errors).toBe("SIGKILL");
  }

  it.skipIf(process.platform === "win32").each(["memory_records", "memory_version_notes", "memory_passes"])(
    "leaves the notes, versions and reading position as they were when the process dies writing %s", async (table) => {
      node.choose();
      const learning = node.learning(scriptedReader(keep("Tuesday")));
      node.say("We always deploy on Tuesday");
      await check(learning);
      const before = { notes: node.notes(), versions: listMemoryVersions(node.db, node.principalId), state: memoryState(node.db, node.principalId) };
      node.say("We never deploy on Tuesday");
      node.close();
      await killedDuringSwitch(table);

      node = openMemoryNode(dir, Date.parse(node.now()) + MINUTE);
      expect({ notes: node.notes(), versions: listMemoryVersions(node.db, node.principalId), state: memoryState(node.db, node.principalId) }).toEqual(before);
      expect(oneRow(node.db, "SELECT state FROM memory_passes ORDER BY rowid DESC")).toEqual({ state: "running" });
      // The next start says that check stopped, and the sentences it had read are read again.
      const restarted = node.learning(scriptedReader(keep()));
      expect(restarted.view().lastPass).toMatchObject({ state: "stopped", kept: 0 });
      expect(await check(restarted)).toMatchObject({ state: "applied", kept: 1, replaced: 1 });
      expect(node.texts()).toEqual(["We never deploy on Tuesday"]);
    });

  it("goes back past three checks and forward again, and keeps what the owner wrote since", async () => {
    node.choose();
    const learning = node.learning(scriptedReader(keep()));
    const said = ["We always deploy on Tuesday", "Reports always come with charts", "Standup is always at nine"];
    for (const sentence of said) {
      node.say(sentence);
      expect(await check(learning)).toMatchObject({ state: "applied", kept: 1 });
    }
    expect(learning.view().versions.map(({ version, cause, notes, current }) => [version, cause, notes, current])).toEqual([
      [4, "learned", 3, true], [3, "learned", 2, false], [2, "learned", 1, false], [1, "before", 0, false],
    ]);
    writeNote(node.deps(), { kind: "decision", scope: "node", text: "Lunch is my own time" });
    expect(restoreMemoryVersion(node.db, node.principalId, 2, node.now())).toMatchObject({ ok: true });
    expect(node.texts()).toEqual(["Lunch is my own time", "We always deploy on Tuesday"]);
    expect(restoreMemoryVersion(node.db, node.principalId, 1, node.now())).toMatchObject({ ok: true });
    expect(node.texts()).toEqual(["Lunch is my own time"]);
    expect(restoreMemoryVersion(node.db, node.principalId, 4, node.now())).toMatchObject({ ok: true });
    expect(node.texts()).toEqual(["Lunch is my own time", ...said].sort());
    const latest = learning.view().versions.find(({ current }) => current)!;
    expect(restoreMemoryVersion(node.db, node.principalId, latest.version, node.now())).toEqual({ ok: false, reason: "current" });
    expect(restoreMemoryVersion(node.db, node.principalId, 99, node.now())).toEqual({ ok: false, reason: "missing" });
    // Going back is not a reason to learn the same sentences again.
    expect(learning.check()).toBe("nothing-new");
  });

  it("brings back an owner's correction, never the words they corrected", async () => {
    node.choose();
    const learning = node.learning(scriptedReader(keep()));
    node.say("We always deploy on Tuesday");
    await check(learning);
    const [note] = node.notes();
    editNote(node.deps(), note!.memoryId, { text: "We always deploy on Wednesday" });
    node.say("Reports always come with charts");
    await check(learning);
    for (const { version } of learning.view().versions) {
      restoreMemoryVersion(node.db, node.principalId, version, node.now());
      expect(node.texts()).toContain("We always deploy on Wednesday");
      expect(node.texts()).not.toContain("We always deploy on Tuesday");
    }
  });

  it("keeps a bounded number of earlier versions", async () => {
    node.choose({ dailyTokens: 60_000 });
    const learning = node.learning(scriptedReader(keep(), { tokens: 10 }));
    for (let index = 0; index < VERSIONS_KEPT + 4; index += 1) {
      node.say(`Room${String(index)} always hosts team${String(index)} on floor${String(index)}`);
      await check(learning);
    }
    expect(learning.view().versions).toHaveLength(VERSIONS_KEPT);
  });
});

describe("when a check runs by itself, and what it may cost", () => {
  const enough = () => {
    for (let index = 0; index < SENTENCES_WORTH_CHECKING; index += 1) node.say(`Room${String(index)} always hosts team${String(index)} on floor${String(index)}`);
  };

  it("waits for enough new sentences and a quiet moment, then leaves half an hour between checks", async () => {
    node.choose();
    const reader = scriptedReader(keep());
    const learning = node.learning(reader);
    node.say("We always deploy on Tuesday");
    node.pass(60 * MINUTE);
    expect(await learning.tick()).toBe("nothing-new");
    expect(learning.view().now).toBe("nothing-new");
    enough();
    expect(await learning.tick()).toBe("ready");
    node.pass(6 * MINUTE);
    expect(await learning.tick()).toBe("applied");
    enough();
    node.pass(6 * MINUTE);
    expect(await learning.tick()).toBe("ready");
    node.pass(30 * MINUTE);
    expect(await learning.tick()).toBe("nothing");
    expect(reader.prompts).toHaveLength(2);
  });

  it("waits on battery, when the power source is unknown, under load and while something is being worked on", async () => {
    node.choose();
    const reader = scriptedReader(keep());
    let power: "mains" | "battery" | "unknown" = "battery";
    let busy = false;
    let working = false;
    const learning = node.learning(reader, { power: async () => power, busy: () => busy, working: () => working });
    enough();
    node.pass(6 * MINUTE);
    expect(await learning.tick()).toBe("battery");
    expect(learning.view().now).toBe("battery");
    power = "unknown";
    expect(await learning.tick()).toBe("power-unknown");
    expect(learning.view().now).toBe("power-unknown");
    power = "mains";
    busy = true;
    expect(await learning.tick()).toBe("busy");
    busy = false;
    working = true;
    expect(await learning.tick()).toBe("busy");
    expect(reader.prompts).toEqual([]);
    // The owner's own request is theirs to make on any of them.
    power = "battery";
    expect(learning.check()).toBe("running");
    await learning.settled();
    expect(reader.prompts).toHaveLength(1);
  });

  it("stops for the day at the owner's limit, asked or not, and starts again the next day", async () => {
    // The day the limit counts ends at local midnight, so this starts at the next noon whatever time the tests run.
    const noon = new Date(node.now());
    noon.setHours(12, 0, 0, 0);
    if (noon.getTime() <= Date.parse(node.now())) noon.setDate(noon.getDate() + 1);
    node.pass(noon.getTime() - Date.parse(node.now()));
    node.choose({ dailyTokens: 5_000 });
    const learning = node.learning(scriptedReader(keep(), { tokens: 3_500, costUsd: 0.002 }));
    enough();
    expect(await check(learning)).toMatchObject({ tokens: 3_500, costUsd: 0.002, model: "scripted/reader" });
    expect(learning.view()).toMatchObject({ now: "budget", today: { tokens: 3_500, costUsd: 0.002 } });
    enough();
    node.pass(40 * MINUTE);
    expect(learning.check()).toBe("budget");
    expect(await learning.tick()).toBe("budget");
    node.choose({ dailyTokens: 20_000 });
    expect(learning.view().now).not.toBe("budget");
    node.choose({ dailyTokens: 5_000 });
    node.pass(24 * 60 * MINUTE);
    expect(learning.view()).toMatchObject({ today: { tokens: 0 } });
    expect(learning.check()).toBe("running");
    await learning.settled();
  });

  it("records its cost on the check alone, never on a conversation, a task or a voice session", async () => {
    node.choose();
    const learning = node.learning(scriptedReader(keep()));
    node.say("We always deploy on Tuesday");
    const before = everythingElse();
    await check(learning);
    expect(everythingElse()).toEqual(before);
    expect(allRows(node.db, "SELECT model, tokens, cost_usd FROM memory_passes")).toEqual([{ model: "scripted/reader", tokens: 700, cost_usd: 0.001 }]);
  });

  it("says there is no model rather than pretending to check", async () => {
    node.choose();
    node.say("We always deploy on Tuesday");
    const learning = node.learning(undefined);
    expect(learning.view().now).toBe("no-model");
    expect(learning.check()).toBe("no-model");
    expect(await learning.tick()).toBe("no-model");
  });

  it("changes nothing when the model fails, tries again later, and leaves a sentence it always fails on behind", async () => {
    node.choose();
    const answers = [() => "not json", () => { throw new Error("offline"); }, () => ({ keep: "all" }), keep()] as Scripted[];
    const reader = scriptedReader((...input) => answers.shift()!(...input));
    const learning = node.learning(reader);
    ask("Reports are always short");
    enough();
    node.pass(6 * MINUTE);
    expect(await learning.tick()).toBe("failed");
    node.pass(60 * MINUTE);
    expect(await learning.tick()).toBe("ready");
    node.pass(60 * MINUTE);
    expect(await learning.tick()).toBe("failed");
    expect(await check(learning)).toMatchObject({ state: "failed", kept: 0, tokens: 700 });
    expect(node.texts()).toEqual(["Reports are always short"]);
    expect(learning.view().versions).toEqual([]);
    expect(learning.check()).toBe("nothing-new");
    node.say("We always deploy on Tuesday");
    expect(await check(learning)).toMatchObject({ state: "applied", kept: 1 });
  });
});

describe("whether the machine has power to spare", () => {
  const supply = (name: string, files: Record<string, string>): void => {
    mkdirSync(join(dir, "power", name), { recursive: true });
    for (const [file, value] of Object.entries(files)) writeFileSync(join(dir, "power", name, file), `${value}\n`);
  };

  it("reads Linux's own list of supplies, and does not take a mouse's battery for the machine's", async () => {
    expect(await linuxPower(join(dir, "power"))).toBe("mains");
    supply("hidpp_battery_0", { type: "Battery", scope: "Device", status: "Discharging" });
    expect(await linuxPower(join(dir, "power"))).toBe("mains");
    supply("BAT0", { type: "Battery", status: "Discharging" });
    expect(await linuxPower(join(dir, "power"))).toBe("battery");
    supply("AC", { type: "Mains", online: "1" });
    expect(await linuxPower(join(dir, "power"))).toBe("mains");
  });

  it("reads what macOS and Windows print, and calls anything else unknown", () => {
    expect(macPower("Now drawing from 'Battery Power'\n -InternalBattery-0 80%; discharging")).toBe("battery");
    expect(macPower("Now drawing from 'AC Power'\n")).toBe("mains");
    expect(macPower("")).toBe("unknown");
    expect(windowsPower("1\r\nread\r\n")).toBe("battery");
    expect(windowsPower("2\r\nread\r\n")).toBe("mains");
    expect(windowsPower("read\r\n")).toBe("mains");
    expect(windowsPower("Access denied")).toBe("unknown");
  });

  it("calls a machine busy when most of it is at work", () => {
    expect(hostIsBusy(3.5, 4)).toBe(true);
    expect(hostIsBusy(1, 4)).toBe(false);
  });
});
