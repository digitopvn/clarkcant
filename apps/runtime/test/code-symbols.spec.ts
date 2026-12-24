import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { TURN_SCENE_VERSION, resourceReferenceSchema, useOfReference, type ResourceReference } from "@clarkcant/contracts";
import { setPreference } from "@clarkcant/core";
import { allRows, listProjects, messagesSince } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { trackedTests } from "../../../tools/test-cleanup.ts";
import { answerSpokenSentence } from "../src/bootstrap/voice-bootstrap.ts";
import { createCodingAgentTool } from "../src/coding-agents/tool.ts";
import { meantByTurn } from "../src/scene-grounding/index.ts";
import { agentNode, conversationId, git, until, type AgentNode } from "./fixtures/coding-agents/node.ts";

/**
 * A piece of code pointed at from outside, as an editor does it: through the open route, checked against the project on
 * disk, and handed to a coding agent by the sentence that follows. The node, Git and the files are real; the model's one
 * call and the agent's program are scripted.
 */
const { it, settled } = trackedTests(60_000);
let node: AgentNode;

const FIRST = ["export function getUserId(name: string) {", "  return name.length;", "}"];
const SECOND = ["export function sendMail() {", "  return true;", "}"];
const write = (path: string, ...parts: string[][]) => writeFileSync(join(node.project, path), `${parts.map((lines) => lines.join("\n")).join("\n\n")}\n`);
const digest = (lines: readonly string[]) => `sha256:${createHash("sha256").update(lines.join("\n")).digest("hex")}`;

beforeEach(() => {
  node = agentNode();
  const { runtime, conductor } = node.services;
  setPreference(conductor, { principalId: runtime.identity.ownerPrincipalId, key: "workspace.roots", scope: "global", value: [join(node.dir, "projects")], source: "user" });
  mkdirSync(join(node.project, "src"));
  write("src/user.ts", FIRST, SECOND);
  git(node.project, "add", "src");
  git(node.project, "commit", "-m", "two functions");
  node.say("Mình đang làm dự án Atlas");
});
afterEach(async () => {
  await settled();
  await node.close();
});

const projectId = () => listProjects(node.db, node.services.conductor.nodeId, 5)[0]?.projectId ?? "";
/** What an editor sends for one function. */
const point = (extra: object = {}) => node.request("POST", "/workspace/references", {
  v: 1, clientId: "client_editor", kind: "code-symbol", resourceId: projectId(), symbol: { path: "src/user.ts", name: "getUserId", lines: [1, 3] },
  revision: digest(FIRST), source: { surface: "other" }, ...extra,
});
const pointed = async (extra: object = {}): Promise<ResourceReference> => {
  const answer = await point(extra);
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return resourceReferenceSchema.parse((answer.body as { reference: unknown }).reference);
};
const second = { symbol: { path: "src/user.ts", name: "sendMail", lines: [5, 7] }, revision: digest(SECOND) };
const check = async (reference: ResourceReference) => node.request("POST", "/workspace/references/check", useOfReference(reference, "read"));

describe("a function pointed at from an editor", () => {
  it("is a reference like any other, and says nothing about where the project is", async () => {
    const reference = await pointed();
    expect(reference).toMatchObject({ kind: "code-symbol", label: "getUserId", revision: digest(FIRST), sensitivity: "confidential", operations: ["view", "read"] });
    expect(JSON.stringify(reference)).not.toContain(projectId());
    expect(JSON.stringify(reference)).not.toContain("user.ts");
    expect((await check(reference)).status).toBe(200);
  });

  it("stays what it was while other lines change, and is told apart as soon as its own do", async () => {
    const reference = await pointed();
    write("src/user.ts", FIRST, ["export const other = 1;"]);
    expect((await check(reference)).status).toBe(200);
    write("src/user.ts", ["// A new first line."], FIRST);
    expect(await check(reference)).toMatchObject({ status: 409, body: { code: "REFERENCE_STALE" } });
    write("src/user.ts", ["short"]);
    expect(await check(reference)).toMatchObject({ status: 410, body: { code: "REFERENCE_GONE" } });
  });

  it("is refused at once when the editor saw other text than the file holds", async () => {
    expect(await point({ revision: digest(SECOND) })).toMatchObject({ status: 409, body: { code: "REFERENCE_STALE" } });
  });

  it("may be given by the commit the editor shows, as long as those lines are still the same", async () => {
    const commit = `commit:${git(node.project, "rev-parse", "HEAD")}`;
    write("src/user.ts", FIRST, ["export function sendMail() {", "  return false;", "}"]);
    expect((await pointed({ revision: commit })).revision).toBe(digest(FIRST));
    expect(await point({ ...second, revision: commit })).toMatchObject({ status: 409, body: { code: "REFERENCE_STALE" } });
    expect(await point({ revision: `commit:${"0".repeat(40)}` })).toMatchObject({ status: 410, body: { code: "REFERENCE_GONE" } });
  });

  it("has the same digest whether the file ends its lines the Unix or the Windows way", async () => {
    writeFileSync(join(node.project, "src/user.ts"), `${FIRST.join("\r\n")}\r\n`);
    expect((await pointed()).revision).toBe(digest(FIRST));
  });

  it("can be nowhere but in a file of a project this computer knows", async () => {
    writeFileSync(join(node.dir, "outside.ts"), `${FIRST.join("\n")}\n`);
    symlinkSync(join(node.dir, "outside.ts"), join(node.project, "src/link.ts"));
    const at = (path: string) => ({ symbol: { path, name: "getUserId", lines: [1, 3] } });
    expect(await point(at("src/link.ts"))).toMatchObject({ status: 404, body: { code: "RESOURCE_NOT_FOUND" } });
    expect(await point(at("src/none.ts"))).toMatchObject({ status: 404, body: { code: "RESOURCE_NOT_FOUND" } });
    expect(await point(at("src"))).toMatchObject({ status: 404, body: { code: "RESOURCE_NOT_FOUND" } });
    expect(await point({ resourceId: "prj_unknown" })).toMatchObject({ status: 404, body: { code: "RESOURCE_NOT_FOUND" } });
    for (const path of ["../../outside.ts", join(node.dir, "outside.ts"), "src/../../outside.ts"]) expect((await point(at(path))).status, path).toBe(400);
  });

  it("is the person's to choose: a program on a machine surface cannot say which code their next words mean", async () => {
    await pointed();
    for (const surface of ["relay", "cli-api", "mcp"]) {
      const body = { v: 1, clientId: "client_editor", kind: "code-symbol", resourceId: projectId(), source: { surface: "other" }, ...second };
      expect(await node.request("POST", "/workspace/references", body, { "x-clarkcant-surface": surface })).toMatchObject({ status: 403, body: { code: "PERSON_ONLY", surface } });
    }
    const meant = meantByTurn(node.services, { conversationId, text: "sửa hàm này", source: "chat", evidence: undefined });
    expect(meant.kind === "data" && JSON.parse(meant.dataAtStart())).toMatchObject({ code: [{ name: "getUserId" }] });
    // Pointing at anything else changes nothing the person says, and stays open there.
    const other = { v: 1, clientId: "client_editor", kind: "conversation", resourceId: conversationId, source: { surface: "other" } };
    expect((await node.request("POST", "/workspace/references", other, { "x-clarkcant-surface": "relay" })).status).toBe(201);
  });

  it("is not what a sentence is about that only sounds like pointing at it", async () => {
    await pointed();
    for (const [text, about] of [
      ["what does the new interface do", false], ["what will each method do", false], ["make the login function do less", false], ["lớp này có 30 học sinh", false], ["lop nay co bao nhieu hoc sinh", false], ["this class has thirty students", false],
      ["sua interface do", true], ["giai thich ham do", true], ["what does this function do", true], ["lớp này có hai hàm trùng nhau", true], ["sửa lớp này để lưu học sinh", true], ["this class has a bug", true],
    ] as const) expect(meantByTurn(node.services, { conversationId, text, source: "chat", evidence: undefined }).kind, text).toBe(about ? "data" : "none");
  });

  it("is not taken without its lines' version, nor any other thing with lines", async () => {
    expect((await point({ revision: undefined })).status).toBe(400);
    expect((await point({ revision: "commit:HEAD" })).status).toBe(400);
    expect((await point({ symbol: undefined })).status).toBe(400);
    expect((await point({ symbol: { path: "src/user.ts", name: "getUserId", lines: [3, 1] } })).status).toBe(400);
    expect((await point({ kind: "artifact" })).status).toBe(400);
  });
});

const LOOK = "[[run cat .clark-inputs-*/*]] [[write a.txt|one]]";
/** Stands in for the model's turn: what the host gave it, and one call to a coding agent. */
function modelCalls(): { given: string[]; answers: string[] } {
  const given: string[] = [];
  const answers: string[] = [];
  node.services.conductor.composeFromIntent = async (turn) => {
    given.push(`${turn.note ?? ""} ${turn.dataAtStart?.() ?? ""}`);
    const { text } = await createCodingAgentTool({
      services: () => node.services, conversationId, principalId: node.services.runtime.identity.ownerPrincipalId,
      origin: () => turn.origin, userMessageId: () => turn.userMessageId, signal: () => new AbortController().signal, pointedAt: () => turn.pointedAt?.() ?? [],
    }).execute({ action: "start", agent: "Claude", project: "Atlas", instructions: LOOK }, {} as never);
    answers.push(text);
    return { text: "—", block: { type: "text", format: "plain", content: "—", streaming: false } };
  };
  return { given, answers };
}

const nothing = { v: TURN_SCENE_VERSION, clientId: "client_page", surface: "chat", settled: true, things: [], selection: [], focus: null, recent: [], pinned: [] } as const;
async function tell(how: "typed" | "spoken", text: string): Promise<void> {
  if (how === "typed") {
    expect([200, 202]).toContain((await node.request("POST", `/conversations/${conversationId}/messages`, { text }, { "x-clarkcant-surface": "composer" })).status);
    return;
  }
  const meant = meantByTurn(node.services, { conversationId, text, source: "voice", evidence: { snapshot: nothing as never, pressed: [], lost: false } });
  if (meant.kind === "say") throw new Error(meant.say);
  await answerSpokenSentence(node.services, {
    conversationId, text, at: node.services.conductor.now(),
    ...(meant.kind === "data" && { pointed: { note: meant.note, data: meant.dataAtStart, things: meant.pointedAt } }),
  });
}
const tasks = () => allRows<{ task_id: string }>(node.db, "SELECT task_id FROM tasks").map(({ task_id }) => task_id);
const onlyTask = async (): Promise<string> => {
  await until("work starts", () => tasks().length > 0);
  expect(tasks()).toHaveLength(1);
  await node.settled(tasks()[0] ?? "");
  return tasks()[0] ?? "";
};

describe.skipIf(process.platform === "win32")("“sửa hàm này” after a function was pointed at in an editor", () => {
  for (const [how, said] of [["typed", "Giao Claude sửa hàm này"], ["spoken", "Giao Claude sửa hàm này"], ["typed", "Have Claude fix this function"]] as const) {
    it(`hands the agent exactly those lines when “${said}” is ${how}`, async () => {
      await pointed(second);
      await pointed();
      const { given, answers } = modelCalls();
      await tell(how, said);
      const taskId = await onlyTask();
      expect(given.join()).toContain("src/user.ts");
      expect(given.join()).toContain("getUserId");
      expect(given.join()).not.toContain("sendMail");
      expect(node.task(taskId)?.origin).toMatchObject({ codingAgent: { inputs: [{ kind: "code-symbol", label: "getUserId" }] } });
      const read = node.fake.notes("claude", "ran").map(({ said: heard }) => heard).join("\n");
      expect(read).toContain("Atlas: src/user.ts, 1-3");
      expect(read).toContain(FIRST.join("\n"));
      expect(read).not.toContain("sendMail");
      expect(answers.join()).not.toContain(node.dir);
    });
  }

  it("tells Clark which code “sửa hàm này” means when no agent is named", async () => {
    await pointed();
    const { given } = modelCalls();
    await tell("typed", "Sửa hàm này để nhận email");
    await until("Clark is asked", () => given.length > 0);
    expect(given[0]).toContain('"name":"getUserId","project":"Atlas"');
    expect(given[0]).toContain('"file":"src/user.ts","lines":"1-3","now":"there"');
  });

  it("hands over all of them for “mấy hàm này”", async () => {
    await pointed();
    await pointed(second);
    modelCalls();
    await tell("typed", "Giao Claude sửa mấy hàm này");
    expect(node.task(await onlyTask())?.origin).toMatchObject({ codingAgent: { inputs: [{ label: "getUserId" }, { label: "sendMail" }] } });
  });

  it("starts nothing and says so when the code changed after it was pointed at", async () => {
    await pointed();
    write("src/user.ts", ["export function getUserId() {", "  return 2;", "}"], SECOND);
    const { given } = modelCalls();
    await tell("typed", "Giao Claude sửa hàm này");
    await until("Clark answers", () => node.said() !== "");
    expect(node.said()).toContain("“getUserId” đã thay đổi");
    expect(given).toEqual([]);
    expect(tasks()).toEqual([]);
  });

  it("gives no agent code that holds a key", async () => {
    // Built here, so that no key-shaped text stands in the repository.
    const held = [`const key = "${"sk-ant-" + "api03-"}${"A1b2C3d4".repeat(10)}";`];
    write("src/user.ts", held);
    expect((await pointed({ symbol: { path: "src/user.ts", name: "key", lines: [1, 1] }, revision: digest(held) })).sensitivity).toBe("secret");
    const { answers } = modelCalls();
    await tell("typed", "Giao Claude sửa đoạn mã này");
    await until("the call was made", () => answers.length > 0);
    expect(answers[0]).toContain("Nothing");
    expect(tasks()).toEqual([]);
  });

  it("leaves the sentence as it was when nothing was pointed at, or the pointing was taken back", async () => {
    const reference = await pointed();
    expect((await node.request("DELETE", `/workspace/references/${reference.handle}`)).status).toBe(200);
    const { given } = modelCalls();
    await tell("typed", "Giao Claude sửa hàm này");
    await onlyTask();
    expect(given.join()).not.toContain("src/user.ts");
  });
});

describe("the example that points at code from an editor or a shell", () => {
  let server: Server;
  let url: string;
  beforeEach(async () => {
    server = createServer((incoming, outgoing) => {
      const chunks: Buffer[] = [];
      incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
      incoming.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        void node.request(incoming.method ?? "GET", decodeURI(incoming.url ?? "/"), body === "" ? undefined : JSON.parse(body), { authorization: incoming.headers.authorization ?? "" })
          .then((answer) => outgoing.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(answer.body)));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });
  afterEach(() => new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  }));

  const script = fileURLToPath(new URL("../../../docs/examples/point-at-code.mjs", import.meta.url));
  const run = (...args: string[]) => new Promise<{ code: number; out: string }>((resolve) => {
    execFile(process.execPath, [script, ...args], {
      cwd: node.project, windowsHide: true,
      env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, CLARKCANT_URL: url, CLARKCANT_DATA_DIR: join(node.dir, "node") },
    }, (error, stdout, stderr) => resolve({ code: error === null ? 0 : 1, out: stdout + stderr }));
  });

  it("sends the lines it was given, which the next sentence then means, and never shows the token", async () => {
    const sent = await run("src/user.ts", "1-3", "getUserId");
    expect(sent).toEqual({ code: 0, out: "Clark has getUserId for 10 minutes.\n" });
    const meant = meantByTurn(node.services, { conversationId, text: "sửa hàm này", source: "voice", evidence: { snapshot: nothing as never, pressed: [], lost: false } });
    expect(meant.kind === "data" && JSON.parse(meant.dataAtStart())).toMatchObject({ code: [{ name: "getUserId", project: "Atlas", file: "src/user.ts", lines: "1-3", now: "there" }] });
    expect(await run("src/user.ts", "1-900")).toEqual({ code: 1, out: "src/user.ts has no line 900.\n" });
    expect(messagesSince(node.db, conversationId, 0)).toHaveLength(1);
  });

  it("counts a byte order mark as no part of the first line, as the node does", async () => {
    writeFileSync(join(node.project, "src/user.ts"), `\uFEFF${FIRST.join("\r\n")}\r\n`);
    expect(await run("src/user.ts", "1-3", "getUserId")).toEqual({ code: 0, out: "Clark has getUserId for 10 minutes.\n" });
  });
});
