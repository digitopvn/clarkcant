import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { COMPOSER_SURFACE_HEADER, conversationIdSchema, type ComposerReference } from "@clarkcant/contracts";
import { setPreference } from "@clarkcant/core";
import { allRows, createConversation, getProject, messagesSince } from "@clarkcant/storage";
import { transcribeVocabulary } from "@clarkcant/voice-adapters";
import { afterEach, beforeEach, expect } from "vitest";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { answerSpokenSentence } from "../src/bootstrap/voice-bootstrap.ts";
import { handleRequest } from "../src/gateway.ts";
import { projectAliasTurn } from "../src/project-alias-turn.ts";
import { findProjectCandidates, indexDirectoryPath, refreshProjectIndex } from "../src/project-finder.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { captureTarget } from "../src/website-capture-tool.ts";
import { voiceRecognitionContext } from "../src/voice-vocabulary.ts";
import { storeSelectionFile } from "./fixtures/selected-images.ts";

const { it, settled } = trackedTests(30_000);
const conversationId = conversationIdSchema.parse("conv_alias");
const add = "@Atlas add project alias Đám Mây";
let dir: string;
let services: NodeServices;
let atlas: Extract<ComposerReference, { kind: "project" }>;

function git(path: string, args: string[]) {
  execFileSync("git", args, {
    cwd: path, windowsHide: true,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
}

function repository(label: string) {
  const path = join(dir, "projects", label);
  mkdirSync(path, { recursive: true });
  git(path, ["init", "--initial-branch=main"]);
  const result = indexDirectoryPath(services.projects, path);
  if (!result.ok) throw new Error(result.message);
  return { kind: "project" as const, projectId: result.projectId, label };
}

function boot() {
  services = bootNodeServices({ dataDir: join(dir, "node"), label: "Project aliases" });
  services.projects.roots = () => [join(dir, "projects")];
  const unexpected = (): never => { throw new Error("An alias request reached a model or interrupted another turn"); };
  services.conductor.respondWithModel = unexpected;
  services.turnControl = { running: () => [conversationId], interrupt: unexpected, steer: unexpected, runInBackground: unexpected };
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-alias-turn-")));
  boot();
  atlas = repository("Atlas");
  createConversation(services.runtime.db, { conversationId, homeNodeId: services.conductor.nodeId, at: services.conductor.now() });
});

afterEach(async () => {
  await settled();
  try {
    expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
    expect(allRows(services.runtime.db, "SELECT run_id FROM runs")).toEqual([]);
  } finally {
    services.runtime.close();
    await removeTestDirectory(dir);
  }
});

type Options = { stream?: boolean; items?: ComposerReference[]; surface?: string | null; attachmentIds?: string[] };

function request(text: string, { stream, items = [atlas], surface = "composer", attachmentIds }: Options = {}) {
  return handleRequest({ services }, {
    method: "POST", path: `/conversations/${conversationId}/messages${stream ? "/stream" : ""}`, query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, [COMPOSER_SURFACE_HEADER]: surface ?? undefined },
    // The body cannot promote a machine caller to a person.
    body: JSON.stringify({ text, references: { version: 1, items }, attachmentIds, surface: "composer", origin: "person" }),
  });
}

async function reply(response: Awaited<ReturnType<typeof request>>) {
  if (response.stream) {
    const chunks: string[] = [];
    await response.stream.run((chunk) => chunks.push(chunk));
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toMatch(/^event: delta/);
    expect(chunks[1]).toMatch(/^event: done/);
    expect(JSON.parse(chunks[1]!.split("data: ")[1]!)).toMatchObject({ resolution: "clarification", taskId: null });
  } else expect(response.body).toMatchObject({ resolution: "clarification", taskId: null });
  const last = messagesSince(services.runtime.db, conversationId, 0).at(-1);
  expect(last?.role).toBe("assistant");
  const block = last?.blocks[0];
  if (block?.type !== "text") throw new Error("Expected a local text reply");
  return block.content;
}

const aliases = () => getProject(services.runtime.db, atlas.projectId)?.aliases;

async function spoken(text: string) {
  const { reply } = await answerSpokenSentence(services, { conversationId, text, at: services.conductor.now() });
  return reply;
}

it("remembers only the spelling the owner supplies for a missed spoken project, then forgets it", async () => {
  const lookup = "Tìm dự án đám mây trên máy này.";
  expect(await spoken(lookup)).toContain("chưa xác minh");
  expect(aliases()).toEqual([]);
  const saved = await reply(await request("@Atlas nhớ dự án này là “Đám Mây”", { stream: true }));
  expect(saved).toContain("Đám Mây");
  expect(saved).toContain("bỏ tên gọi Đám Mây");
  expect(aliases()).toEqual(["Đám Mây"]);
  expect(await spoken(lookup)).toContain("Atlas");
  expect(await reply(await request("@Atlas xem tên gọi"))).toContain("Đám Mây");
  await reply(await request("@Atlas bỏ tên gọi Đám Mây"));
  expect(await spoken(lookup)).toContain("chưa xác minh");
  expect(aliases()).toEqual([]);
});

const search = "Find the local Git project Blue Cloud.";
const remember = '@Atlas remember this project as "Blue Cloud".';

it("binds the typed correction to the checkout across restarts and never relearns a removed name from replay", async () => {
  setPreference(services.conductor, {
    principalId: services.runtime.identity.ownerPrincipalId, key: "experience.language", scope: "global", value: "en", source: "user",
  });
  expect(await reply(await request(search, { items: [] }))).toContain("couldn't verify");
  const saved = await reply(await request(remember));
  expect(saved).toContain("Added “Blue Cloud” for Atlas");
  expect(saved).toContain("remove project alias Blue Cloud");
  services.runtime.close();
  git(join(dir, "projects", atlas.label), ["symbolic-ref", "HEAD", "refs/heads/dev"]);
  boot();
  expect(aliases()).toEqual(["Blue Cloud"]);
  expect(await spoken(search)).toContain("Atlas");
  await reply(await request("@Atlas remove project alias Blue Cloud"));
  expect(await reply(await request(remember))).toContain("No name saved");
  expect(aliases()).toEqual([]);
});

it("leaves a newer miss for the same name open when a delayed correction arrives", async () => {
  await spoken(search);
  const delayed = await request(remember, { stream: true });
  await spoken(search);
  const latest = messagesSince(services.runtime.db, conversationId, 0);
  const chunks: string[] = [];
  await delayed.stream!.run((chunk) => chunks.push(chunk));
  expect(chunks).toHaveLength(1);
  expect(chunks[0]).toMatch(/^event: error[\s\S]*TURN_FAILED/u);
  expect(messagesSince(services.runtime.db, conversationId, 0)).toEqual(latest);
  expect(aliases()).toEqual([]);
  await reply(await request(remember));
  expect(aliases()).toEqual(["Blue Cloud"]);
});

it("refuses guesses, partial names, combined requests, untrusted senders and ambiguous references", async () => {
  const east = repository("East");
  await spoken(search);
  expect(await reply(await request("@Atlas"))).toContain("Atlas");
  expect(aliases()).toEqual([]);
  for (const query of [
    "Find the local Git project Blue Cloud Lab.",
    "Find the local Git project Blue Cloud or Atlas.",
    "Find the local Git project Blue Cloud and run tests.",
    "In five minutes, edit the README in the local Git project Blue Cloud.",
    "Find the local Git project Atlas.",
  ]) {
    await spoken(query);
    await reply(await request(remember));
    expect(aliases()).toEqual([]);
  }
  for (const options of [
    { surface: "mcp" }, { items: [] }, { items: [atlas, east] }, { items: [atlas, atlas] },
    { items: [{ ...east, label: atlas.label }] },
  ]) {
    await spoken(search);
    await reply(await request(remember, options));
    expect(aliases()).toEqual([]);
    expect(getProject(services.runtime.db, east.projectId)?.aliases).toEqual([]);
  }
});

it("rechecks local scope and conflicts between selecting a project and saving its corrected name", async () => {
  await spoken(search);
  const revoked = await request(remember, { stream: true });
  services.projects.roots = () => [];
  await reply(revoked);
  expect(aliases()).toEqual([]);
  services.projects.roots = () => [join(dir, "projects")];
  await spoken(search);
  const pending = await request(remember, { stream: true });
  const other = repository("Blue Cloud");
  expect(await reply(pending)).toContain("Tên này đã được dùng");
  expect(aliases()).toEqual([]);
  expect(getProject(services.runtime.db, other.projectId)?.aliases).toEqual([]);
});

it("never transfers a pending correction to a replacement checkout with the same label and path", async () => {
  await spoken(search);
  const pending = await request(remember, { stream: true });
  renameSync(join(dir, "projects", atlas.label), join(dir, "original"));
  expect(repository(atlas.label)).toEqual(atlas);
  await reply(pending);
  expect(aliases()).toEqual([]);
});

it("adds, lists and removes the selected project's names on both routes and updates local recognition", async () => {
  const added = await reply(await request("@Atlas thêm tên gọi Đám Mây", { stream: true }));
  expect(added).toContain("Đã thêm tên gọi “Đám Mây” cho Atlas");
  expect(added).toContain("hẹn giờ");
  expect(added).toContain("bỏ tên gọi Đám Mây");
  expect(aliases()).toEqual(["Đám Mây"]);
  const context = await voiceRecognitionContext(services, { conversationId, projectId: atlas.projectId, locale: "vi" });
  expect(context.terms).toContainEqual(expect.objectContaining({ kind: "repository", text: "Đám Mây" }));
  expect(transcribeVocabulary(context)).not.toContain("Đám Mây");
  expect(await reply(await request("@Atlas xem tên gọi"))).toContain("Đám Mây");
  expect(await reply(await request("@Atlas bỏ tên gọi Đám Mây"))).toContain("thêm tên gọi Đám Mây");
  expect(aliases()).toEqual([]);

  setPreference(services.conductor, {
    principalId: services.runtime.identity.ownerPrincipalId, key: "experience.language", scope: "global", value: "en", source: "user",
  });
  const english = await reply(await request(add));
  expect(english).toContain("remove project alias Đám Mây");
  expect(english).toContain("including timers");
  expect(await reply(await request("@Atlas list project aliases", { stream: true }))).toContain("Đám Mây");
  expect(await reply(await request("@Atlas remove project alias Đám Mây", { stream: true }))).toContain("add project alias Đám Mây");
  expect(await reply(await request("@Atlas list project aliases"))).toContain("Atlas has no aliases");
  expect(aliases()).toEqual([]);
});

it("leaves ordinary discussion of aliases available for a normal turn", () => {
  for (const text of [
    "Explain how to add project aliases", "Trong ghi chú hãy thêm tên gọi ở dưới",
    "@Atlas explain how to add project aliases", "In @Atlas explain how to add project aliases",
    "@Atlas viết hướng dẫn thêm tên gọi", "Please add project alias in @Atlas",
  ]) {
    expect(projectAliasTurn(services, services.runtime.identity.ownerPrincipalId, conversationId, text, { version: 1, items: [atlas] }, true)).toBeUndefined();
  }
});

it("keeps malformed, conflicting, incomplete and unselected commands local without changing either project", async () => {
  const second = repository("East Lab");
  const { db, dataDir, identity } = services.runtime;
  const file = storeSelectionFile({ db, dataDir, conversationId, principalId: identity.ownerPrincipalId }, "note", Buffer.from("note"), "txt");
  for (const options of [
    { items: [] }, { items: [atlas, atlas] }, { items: [atlas, second] }, { items: [second] },
    { items: [{ ...second, label: "Atlas" }] }, { attachmentIds: [file.attachmentId] },
  ]) await reply(await request(add, options));
  for (const text of [
    "@atlas add project alias Cloud", "add project alias Cloud", "@Atlas add project alias", "@Atlas list project aliases Cloud",
    "@Atlas thêm tên gọi", "@Atlas thêm tên gọi @East Lab", "@Atlas thêm tên gọi East Lab", "@Atlas add project alias One or Two",
    "@Atlas add project alias private/path", "@Atlas add project alias First\nremove project alias First",
  ]) await reply(await request(text, { stream: true }));
  expect(aliases()).toEqual([]);
  expect(getProject(db, second.projectId)?.aliases).toEqual([]);
  await reply(await request("@East Lab add project alias Cloud", { items: [second] }));
  expect(getProject(db, second.projectId)?.aliases).toEqual(["Cloud"]);
});

it("does not accept a machine's edit, removal or list request, even if the body claims the composer", async () => {
  for (const surface of [null, "mcp", "relay", "cli-api", "composer, mcp"]) {
    await reply(await request(add, { surface }));
    expect(aliases()).toEqual([]);
  }
  await reply(await request(add));
  expect(await reply(await request("@Atlas xem tên gọi", { surface: "relay", stream: true }))).not.toContain("Đám Mây");
  await reply(await request("@Atlas remove project alias Đám Mây", { surface: "mcp", stream: true }));
  expect(aliases()).toEqual(["Đám Mây"]);
});

it("lets the owner release a retired name without making a homonym the new target by accident", async () => {
  const forget = "forget project alias Nimbus";
  await reply(await request("@Atlas add project alias Nimbus"));
  const forgetByText = (surface = "composer") => request(forget, { items: [], surface }).then(reply);
  await forgetByText();
  expect(aliases()).toEqual(["Nimbus"]);
  renameSync(join(dir, "projects", atlas.label), join(dir, "retired"));
  const nimbus = repository("Nimbus");
  await refreshProjectIndex(services.projects, { full: true });
  const site = () => captureTarget(services.projects, "Take a screenshot of the Nimbus website.");
  const lookup = () => request("Find the local Git project Nimbus.", { items: [] }).then(reply);
  expect(site()).toBeUndefined();
  expect(await lookup()).not.toContain("Nimbus");
  await forgetByText("mcp");
  await reply(await request(forget, { items: [nimbus] }));
  await reply(await request("quên tên gọi dự án nimbus", { items: [] }));
  expect(aliases()).toEqual(["Nimbus"]);
  const pending = await request(forget, { items: [], stream: true });
  renameSync(join(dir, "retired"), join(dir, "projects", atlas.label));
  await reply(pending);
  expect(aliases()).toEqual(["Nimbus"]);
  renameSync(join(dir, "projects", atlas.label), join(dir, "retired"));
  expect(await request("quên tên gọi dự án Nimbus", { items: [], stream: true }).then(reply)).toContain("Nimbus");
  expect(aliases()).toEqual([]);
  expect(site()).toMatchObject({ projectId: nimbus.projectId });
  expect(await lookup()).toContain("Nimbus");
});

it("keeps saved names through a complete scan while the checkout is offline", async () => {
  await reply(await request(add));
  const path = join(dir, "projects", atlas.label);
  const offline = join(dir, "offline");
  renameSync(path, offline);
  await refreshProjectIndex(services.projects, { full: true });
  expect(findProjectCandidates(services.projects, { query: "Đám Mây" }).candidates).toEqual([]);
  renameSync(offline, path);
  await refreshProjectIndex(services.projects, { full: true });
  expect(aliases()).toEqual(["Đám Mây"]);
  expect(await request("Tìm dự án Đám Mây trên máy này.", { items: [] }).then(reply)).toContain("Atlas");
});

it("suspends old names when the checkout is replaced and lets the owner explicitly bind the new one", async () => {
  await reply(await request(add));
  const find = () => findProjectCandidates(services.projects, { query: "Đám Mây" }).candidates;
  const lookup = () => request("Tìm dự án Đám Mây trên máy này.", { items: [] }).then(reply);
  expect(find()).toHaveLength(1);
  expect(await lookup()).toContain("Atlas");
  renameSync(join(dir, "projects", atlas.label), join(dir, "original"));
  expect(repository("Atlas")).toEqual(atlas);
  for (const rescan of [false, true]) {
    if (rescan) await refreshProjectIndex(services.projects);
    expect(find()).toEqual([]);
    expect(await lookup()).not.toContain("Atlas");
    expect(await request("Đám Mây", { items: [] }).then(reply)).not.toContain("Atlas");
    const context = await voiceRecognitionContext(services, { conversationId, projectId: atlas.projectId, locale: "vi" });
    expect(context.terms).not.toContainEqual(expect.objectContaining({ kind: "repository", text: "Đám Mây" }));
  }
  expect(await reply(await request("@Atlas xem tên gọi"))).toContain("tạm ngưng");
  expect(await reply(await request("@Atlas thêm tên gọi Blue Cloud"))).toContain("tạm ngưng");
  expect(aliases()).toEqual(["Đám Mây"]);
  expect(await reply(await request("@Atlas bỏ tên gọi Đám Mây"))).not.toContain("hoàn tác");
  expect(aliases()).toEqual([]);
  await reply(await request(add));
  expect(await lookup()).toContain("Atlas");
});

it("rechecks the approved root, the same Git checkout and local authority when a stream starts", async () => {
  const revoked = await request(add, { stream: true });
  services.projects.roots = () => [];
  await reply(revoked);
  expect(aliases()).toEqual([]);
  expect((await request(add)).body).toMatchObject({ code: "REFERENCE_NOT_AVAILABLE" });
  services.projects.roots = () => [join(dir, "projects")];
  const replaced = await request(add, { stream: true });
  renameSync(join(dir, "projects", atlas.label), join(dir, "original"));
  expect(repository("Atlas")).toEqual(atlas);
  await reply(replaced);
  expect(aliases()).toEqual([]);
  const moved = await request(add, { stream: true });
  services.runtime.db.prepare("UPDATE conversation_authority SET home_node_id = ? WHERE conversation_id = ?").run("node_peer", conversationId);
  await reply(moved);
  expect(aliases()).toEqual([]);
});
