import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { conversationIdSchema, DEFAULT_EXECUTION_POLICY_CONFIG, type ExecutionPolicyConfig } from "@clarkcant/contracts";
import { type ModelTurnReply, requestApproval, setPreference } from "@clarkcant/core";
import { FakePiAdapter } from "@clarkcant/pi-adapter";
import { appendMessage, createConversation, nextMessageSequence } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { SENSITIVE_ENDINGS, SENSITIVE_NAMES, isSensitiveFileName } from "../../desktop/src/desktop-handles.mjs";
import { createExecutionScopes } from "../src/execution-scope.ts";
import { searchFileSystem } from "../src/fs-search.ts";
import { createModelTurn } from "../src/model-turn.ts";
import { createNodeTools } from "../src/node-tools.ts";
import { ownedResources } from "../src/preflight.ts";
import { indexDirectoryPath } from "../src/project-finder.ts";
import { decideApprovalForNode } from "../src/routes/conversations.ts";
import { createSearchFilesTool, isMachineSearchPayload } from "../src/search-files-tool.ts";
import { SECRET_FILE_ENDINGS, SECRET_FILE_NAMES, isSecretFileName } from "../src/secret-files.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

const conversationId = conversationIdSchema.parse("conv_search_scope");
const NEEDLE = "kestrel";
/** A made-up value in the shape of a token, so the detector has something to notice. */
const FAKE_TOKEN = `ghp_${"a1B2c3D4e5".repeat(4)}`;

let home: string;
let project: string;
let outside: string;
let dataDir: string;
let services: NodeServices;

beforeEach(() => {
  home = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-search-scope-")));
  project = join(home, "work", "atlas");
  outside = join(home, "private-ledger");
  dataDir = join(home, "node-data");
  for (const folder of [join(project, "src"), outside, dataDir]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(project, "package.json"), "{}");
  writeFileSync(join(project, "src", "bird.ts"), `// the ${NEEDLE} flies\n`);
  writeFileSync(join(outside, `${NEEDLE}-salary.txt`), `the ${NEEDLE} budget\n`);
  services = bootNodeServices({ dataDir, label: "Search scope" });
  writeFileSync(join(dataDir, `${NEEDLE}-session.txt`), `a ${NEEDLE} conversation\n`);
  const { db, nodeId, now } = services.conductor;
  createConversation(db, { conversationId, homeNodeId: nodeId, at: now() });
});

afterEach(async () => {
  services.runtime.close();
  await removeTestDirectory(home);
});

/** What a model answers with, for a turn the host starts itself. */
const said = (text: string): ModelTurnReply => ({ text, segments: [{ kind: "text", text }], provider: "test-provider", model: "test-model", elapsedMs: 1 });

const scopesOver = (enrolled: readonly string[], projects: readonly string[], personalHome = home) =>
  createExecutionScopes({
    resources: () => ownedResources([...enrolled, dataDir]),
    enrolled: () => enrolled,
    projects: () => projects,
    dataDir,
    home: personalHome,
  });

const policy = (change: Partial<ExecutionPolicyConfig> = {}): ExecutionPolicyConfig => ({ ...DEFAULT_EXECUTION_POLICY_CONFIG, ...change });

function searchTool(enrolled: readonly string[], projects: readonly string[], options: { policy?: ExecutionPolicyConfig; language?: "vi" | "en" } = {}) {
  return createSearchFilesTool({
    places: () => scopesOver(enrolled, projects).searchable(),
    command: {
      approvals: () => services.conductor,
      autonomy: () => options.policy ?? policy(),
      language: () => options.language ?? "en",
    },
  });
}

describe("where a file search looks", () => {
  it("starts in the authorised folders and known projects, never in a home folder, a whole drive or the node's own data", () => {
    // What a node that was never configured has: the home folder, which holds everything a person owns.
    expect(scopesOver([home], [project]).searchable()).toEqual({ folders: [project], hidden: [dataDir] });
    expect(scopesOver([home, "/"], []).searchable().folders).toEqual([]);
    // A folder the person named is searched as a whole, and a project inside it is not searched twice.
    expect(scopesOver([join(home, "work")], [project], "/nowhere").searchable().folders).toEqual([join(home, "work")]);
    // A project whose folder is no longer an authorised one is not searched for having been known once.
    expect(scopesOver([join(home, "work")], [outside], "/nowhere").searchable().folders).toEqual([join(home, "work")]);
    expect(scopesOver([home], [join(dataDir, "sessions")]).searchable().folders).toEqual([]);
  });

  it("finds what is in a known project and says nothing about what is outside it", async () => {
    const { text } = await searchTool([home], [project]).execute({ query: NEEDLE });
    expect(text).toContain(join(project, "src", "bird.ts"));
    expect(text).toContain("flies");
    for (const name of ["private-ledger", "salary", "budget", "node-data", "session.txt"]) expect(text).not.toContain(name);
  });

  it("names no other folder when it finds nothing, in either language", async () => {
    for (const language of ["vi", "en"] as const) {
      const { text } = await searchTool([home], [project], { language }).execute({ query: "salary" });
      for (const name of [home, "private-ledger", "budget", "node-data"]) expect(text).not.toContain(name);
      expect(text).toContain("salary");
      expect(text).toContain("wholeMachine");
    }
    expect((await searchTool([home], []).execute({ query: "salary" })).text).toMatch(/no folder/i);
  });

  it("does not read through a link that leads out of a project", async () => {
    symlinkSync(join(outside, `${NEEDLE}-salary.txt`), join(project, "notes.txt"));
    symlinkSync(outside, join(project, "elsewhere"));
    const outcome = await searchFileSystem({ query: "budget" }, { roots: [project] });
    expect(outcome.hits).toEqual([]);
    const { text } = await searchTool([home], [project]).execute({ query: "budget" });
    expect(text).not.toContain("notes.txt");
    expect(text).not.toContain("private-ledger");
  });

  // A command confined to the project can still change what is in it while the search is running.
  it("does not follow a folder that becomes a link after the folder holding it was read", async () => {
    writeFileSync(join(project, "a.txt"), "first\n");
    const swapped = join(project, "src");
    let done = false;
    const outcome = await searchFileSystem({ query: "budget" }, {
      roots: [project],
      stat: async (path) => {
        if (!done) {
          renameSync(swapped, join(home, "moved"));
          symlinkSync(outside, swapped);
          done = true;
        }
        const info = await lstat(path);
        return { size: info.size, modifiedAt: info.mtime.toISOString() };
      },
    });
    expect(done).toBe(true);
    expect(outcome.hits).toEqual([]);
    expect((await searchFileSystem({ query: `${NEEDLE}-salary` }, { roots: [project] })).hits).toEqual([]);
  });

  it("does not read a file through a folder that becomes a link once it was listed", async () => {
    writeFileSync(join(project, "src", "ledger.txt"), "nothing here\n");
    writeFileSync(join(outside, "ledger.txt"), `the ${NEEDLE} budget\n`);
    const swapped = join(project, "src");
    let done = false;
    const outcome = await searchFileSystem({ query: "budget" }, {
      roots: [project],
      stat: async (path) => {
        const info = await lstat(path);
        if (path === join(swapped, "ledger.txt")) {
          renameSync(swapped, join(home, "moved"));
          symlinkSync(outside, swapped);
          done = true;
        }
        return { size: info.size, modifiedAt: info.mtime.toISOString() };
      },
    });
    expect(done).toBe(true);
    expect(outcome.hits).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("does not wait on a pipe that took the place of a file", async () => {
    const path = join(project, "notes.txt");
    writeFileSync(path, "later\n");
    const outcome = await searchFileSystem({ query: "budget" }, {
      roots: [project],
      stat: async (asked) => {
        const info = await lstat(asked);
        if (asked === path) {
          rmSync(path);
          execFileSync("mkfifo", [path]);
        }
        return { size: info.size, modifiedAt: info.mtime.toISOString() };
      },
    });
    expect(outcome.hits).toEqual([]);
  });

  it("still finds what is in a folder that was named through a link", async () => {
    symlinkSync(project, join(home, "shortcut"));
    const { hits } = await searchFileSystem({ query: NEEDLE }, { roots: [join(home, "shortcut")] });
    expect(hits.map((hit) => hit.path)).toEqual([join(home, "shortcut", "src", "bird.ts")]);
  });
});

describe("files that hold keys and passwords", () => {
  it("uses the same list the desktop app refuses to hand over", () => {
    expect([...SECRET_FILE_NAMES].sort()).toEqual([...SENSITIVE_NAMES].sort());
    expect([...SECRET_FILE_ENDINGS].sort()).toEqual([...SENSITIVE_ENDINGS].sort());
    const [first] = SECRET_FILE_NAMES;
    for (const name of [first!, first!.toUpperCase(), `server${SECRET_FILE_ENDINGS[0]!}`, "notes.txt", "environment.ts"]) {
      expect(isSecretFileName(name)).toBe(isSensitiveFileName(name));
    }
  });

  it("finds such a file by its name and never by a line in it", async () => {
    for (const name of [...SECRET_FILE_NAMES, `server${SECRET_FILE_ENDINGS[0]!}`]) writeFileSync(join(project, name), `user=${NEEDLE}\n`);
    const tool = searchTool([home], [project]);
    const inside = await tool.execute({ query: NEEDLE });
    expect(inside.text).toContain("bird.ts");
    expect(inside.text).not.toContain("user=");
    for (const name of SECRET_FILE_NAMES) expect(inside.text).not.toContain(join(project, name));
    expect((await tool.execute({ query: "id_rsa" })).text).toContain(join(project, "id_rsa"));
  });

  it("names an ordinary file whose matching line holds a secret, without the line", async () => {
    const body = Array.from({ length: 6 }, (_, row) => `${String(row)}Zm9vYmFyYmF6cXV4`.repeat(4)).join("\n");
    writeFileSync(join(project, "notes.md"), `intro\n${NEEDLE} uses ${FAKE_TOKEN}\n`);
    // Put together here, so the repository's own scan for keys does not find one in this file.
    const edge = (word: string) => `-----${word} ${"PRIVATE"} KEY-----`;
    writeFileSync(join(project, "dump.txt"), `${edge("BEGIN")}\n${body}\n${edge("END")}\n`);
    const tool = searchTool([home], [project]);
    const { text } = await tool.execute({ query: NEEDLE });
    expect(text).toContain(join(project, "notes.md"));
    expect(text).not.toContain(FAKE_TOKEN);
    // A line of a key looks like nothing in particular on its own; the whole file says what it is.
    const key = await tool.execute({ query: "3Zm9v" });
    expect(key.text).toContain(join(project, "dump.txt"));
    expect(key.text).not.toContain("Zm9vYmFyYmF6cXV4");
  });
});

describe("searching the whole computer", () => {
  const cardOf = (result: Record<string, unknown>) => result["hostCard"] as Record<string, unknown> | undefined;

  it("asks for that one search in every mode, even where reading is allowed without asking, and searches nothing yet", async () => {
    const reading = { rules: [{ effectCategory: "read" as const, decision: "execute" as const }] };
    for (const mode of ["ask", "guarded", "autonomous"] as const) {
      const result = await searchTool([home], [project], { policy: policy({ mode, ...reading }) }).execute({ query: NEEDLE, wholeMachine: true });
      const card = cardOf(result);
      expect(card).toMatchObject({ type: "approval-card", owner: "host", effectCategory: "read", decision: "pending" });
      expect(card!["operationDescription"]).toContain(NEEDLE);
      expect(JSON.parse(String(card!["payload"]))).toEqual({ kind: "search-machine", query: NEEDLE, namesOnly: false });
      for (const name of ["bird.ts", "salary", "private-ledger"]) expect(result.text).not.toContain(name);
    }
  });

  it("does not ask where the person refused it, and never widens an ordinary search", async () => {
    const refusals: Partial<ExecutionPolicyConfig>[] = [{ prohibition: "all" }, { rules: [{ effectCategory: "read", decision: "deny" }] }];
    for (const change of refusals) {
      const result = await searchTool([home], [project], { policy: policy(change) }).execute({ query: NEEDLE, wholeMachine: true });
      expect(cardOf(result)).toBeUndefined();
      expect(result.text).not.toContain("salary");
    }
    for (const wholeMachine of [false, "true", 1, undefined]) {
      const result = await searchTool([home], [project]).execute({ query: "salary", wholeMachine });
      expect(cardOf(result)).toBeUndefined();
      expect(result.text).not.toContain("private-ledger");
    }
  });

  it.each(["voice", "chat"] as const)("keeps a %s request inside, and only the person's answer on the card reaches further", async (channel) => {
    const { search, conductor, runtime } = services;
    const { db, nodeId, now, newId } = conductor;
    const projects = { ...services.projects, roots: () => [join(home, "work")] };
    expect(indexDirectoryPath(projects, project).ok).toBe(true);
    const search_ = (params: Record<string, unknown>) => ({ name: "search_files", params });
    const adapter = new FakePiAdapter({ script: [
      { callTools: [search_({ query: NEEDLE }), search_({ query: NEEDLE, wholeMachine: true })], reply: "Asked." },
      { callTools: [search_({ query: NEEDLE })], reply: "Done." },
    ] });
    const results: string[] = [];
    const turn = (await createModelTurn({
      env: { CC_MODEL_PROVIDER: "test-provider", CC_MODEL_ID: "test-model" }, cwd: project, adapter,
      extraTools: ({ origin, commandsForbidden }) => createNodeTools({
        search, projects, origin, commandsForbidden,
        command: {
          approvals: () => conductor, autonomy: () => policy({ mode: "autonomous" }),
          resources: () => ownedResources([join(home, "work")]), scopes: scopesOver([join(home, "work")], [project]),
          fallbackCwd: () => project, newId: () => newId("tool"), language: () => "en",
        },
      }),
    }))!;
    const answer = (text: string) => turn.answer({
      conversationId, text, channel, origin: "person", messageId: newId("msg"),
      principal: { kind: "user", nodeId: nodeId as never, principalId: runtime.identity.ownerPrincipalId as never },
      onEvent: (event) => { if (event.type === "tool-end") results.push(event.result); },
    });
    try {
      const reply = await answer(`Search this whole computer for files with ${NEEDLE}`);
      const cards = (reply.segments ?? []).flatMap((segment) => segment.kind === "host-card" ? [segment.block as Record<string, unknown>] : []);
      expect(cards).toHaveLength(1);
      expect(results.join("\n")).toContain("bird.ts");
      expect(results.join("\n")).not.toContain("private-ledger");
      const show = (card: Record<string, unknown>) => appendMessage(db, {
        messageId: newId("msg"), conversationId, role: "assistant", authorNodeId: nodeId, createdAt: now(), delivery: "accepted",
        blocks: [card as never],
      }, nextMessageSequence(db, conversationId));
      const heard: string[] = [];
      const node = {
        ...services, machineRoots: () => [home],
        conductor: { ...conductor, respondWithModel: async (input: { note?: string }) => { heard.push(input.note ?? ""); return said("I found it."); } },
      } as NodeServices;
      const decide = (card: Record<string, unknown>, decision: "granted" | "denied" = "granted") => decideApprovalForNode(node, {
        conversationId, approvalId: String(card["approvalId"]), decision, digest: String(card["operationDigest"]),
        principal: { principalId: runtime.identity.ownerPrincipalId, kind: "user", nodeId }, at: now(),
      });
      show(cards[0]!);

      // Another query under the same approval is not what the person read.
      const approval = requestApproval(conductor, {
        operationDigest: String(cards[0]!["operationDigest"]), operationDescription: "Search", effectCategory: "read", ttlMs: 60_000,
      });
      const forged = { ...cards[0]!, approvalId: approval.approvalId, payload: JSON.stringify({ kind: "search-machine", query: "budget", namesOnly: false }) };
      show(forged);
      expect(await decide(forged)).toMatchObject({ ok: false, code: "APPROVAL_FORGED" });
      expect(heard).toEqual([]);

      const granted = await decide(cards[0]!);
      expect(granted).toMatchObject({ ok: true });
      // What is said aloud or written as the outcome counts results; the names stay in the result itself.
      expect(granted.ok && granted.outcome).not.toContain("private-ledger");
      expect(heard).toHaveLength(1);
      expect(heard[0]).toContain(join(outside, `${NEEDLE}-salary.txt`));
      // The node's own conversations are not part of anybody's search.
      expect(heard[0]).not.toContain("node-data");
      expect((await decide(cards[0]!)).ok).toBe(false);
      expect(heard).toHaveLength(1);

      results.length = 0;
      await answer(`Search again for files with ${NEEDLE}`);
      expect(results.join("\n")).toContain("bird.ts");
      expect(results.join("\n")).not.toContain("private-ledger");
    } finally {
      await turn.dispose();
    }
  });

  it("runs nothing when the person refuses, or refused reading since the card was drawn", async () => {
    const { conductor, runtime } = services;
    const { db, nodeId, now, newId } = conductor;
    const heard: string[] = [];
    let walks = 0;
    const node = {
      ...services, machineRoots: () => { walks += 1; return [home]; },
      conductor: { ...conductor, respondWithModel: async (input: { note?: string }) => { heard.push(input.note ?? ""); return said("ok"); } },
    } as NodeServices;
    const decide = async (decision: "granted" | "denied") => {
      const card = cardOf(await searchTool([home], [project]).execute({ query: NEEDLE, wholeMachine: true }))!;
      expect(isMachineSearchPayload(String(card["payload"]))).toBe(true);
      appendMessage(db, {
        messageId: newId("msg"), conversationId, role: "assistant", authorNodeId: nodeId, createdAt: now(), delivery: "accepted", blocks: [card as never],
      }, nextMessageSequence(db, conversationId));
      return decideApprovalForNode(node, {
        conversationId, approvalId: String(card["approvalId"]), decision, digest: String(card["operationDigest"]),
        principal: { principalId: runtime.identity.ownerPrincipalId, kind: "user", nodeId }, at: now(),
      });
    };
    expect((await decide("denied")).ok).toBe(true);
    // The refusal is what the model hears; nothing was walked for it.
    expect(heard).toEqual([expect.stringContaining("TỪ CHỐI")]);
    setPreference({ db, now }, {
      principalId: runtime.identity.ownerPrincipalId, key: "execution.policy", scope: "global", source: "user",
      value: policy({ prohibition: "all" }),
    });
    const refused = await decide("granted");
    expect(refused).toMatchObject({ ok: true });
    expect(walks).toBe(0);
    expect(heard).toHaveLength(1);
  });
});

describe("search_files with a path", () => {
  it("searches only that folder, and never one outside the places it already looks", async () => {
    const tool = searchTool([join(home, "work")], [project]);
    writeFileSync(join(home, "work", `${NEEDLE}-notes.txt`), "beside the project\n");

    const narrowed = await tool.execute({ query: NEEDLE, path: join(project, "src") });
    expect(narrowed.text).toContain("bird.ts");
    expect(narrowed.text).not.toContain(`${NEEDLE}-notes.txt`);

    for (const path of [outside, dataDir, join(project, "src", "..", "..", "..", "private-ledger"), "src"]) {
      const refused = await tool.execute({ query: NEEDLE, path });
      expect(refused).toMatchObject({ isError: true });
      expect(refused.text).toContain("code=PATH_OUTSIDE_SEARCH");
      expect(refused.text).not.toContain("salary");
    }
  });

  it("refuses a link that leads out, and a path beside a search of the whole computer", async () => {
    const tool = searchTool([join(home, "work")], [project]);
    symlinkSync(outside, join(project, "ledger-link"), "junction");

    expect((await tool.execute({ query: NEEDLE, path: join(project, "ledger-link") })).text).toContain("code=PATH_OUTSIDE_SEARCH");
    const both = await tool.execute({ query: NEEDLE, path: project, wholeMachine: true });
    expect(both.text).toContain("code=PATH_WITH_WHOLE_MACHINE");
    expect(both).not.toHaveProperty("hostCard");
  });
});

describe("search_files refusals", () => {
  it("does not let a path reach a folder an ordinary search skips", async () => {
    const tool = searchTool([join(home, "work")], [project]);
    for (const name of [".git", ".aws", "node_modules"]) {
      const folder = join(project, name, "inner");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, `${NEEDLE}.txt`), NEEDLE);
      for (const path of [join(project, name), folder]) {
        expect((await tool.execute({ query: NEEDLE, path })).text).toContain("code=PATH_OUTSIDE_SEARCH");
      }
    }
  });

  it("marks a refused machine search as failed, in English, with a code", async () => {
    const tool = searchTool([project], [project], { language: "vi" });
    const long = await tool.execute({ query: "x".repeat(301), wholeMachine: true });
    expect(long).toMatchObject({ isError: true });
    expect(long.text).toContain("A search of the whole computer takes at most 300 characters.");
    const denied = await searchTool([project], [project], { language: "vi", policy: policy({ prohibition: "all" }) }).execute({ query: NEEDLE, wholeMachine: true });
    expect(denied).toMatchObject({ isError: true });
    expect(denied.text).toContain("code=SEARCH_REFUSED_BY_POLICY");
  });
});
