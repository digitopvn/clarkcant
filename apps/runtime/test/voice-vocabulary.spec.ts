import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { type Instant, instantSchema, nodeIdSchema } from "@clarkcant/contracts";
import { recordVoiceTranscript } from "@clarkcant/core";
import { createConversation, getProject, migrate, openDatabase, upsertProject } from "@clarkcant/storage";
import { normalizeTranscript, transcribeVocabulary } from "@clarkcant/voice-adapters";
import { afterEach, describe, expect, it } from "vitest";

import type { NodeServices } from "../src/services.ts";
import { conversationProject, languageHintsFor, voiceRecognitionContext } from "../src/voice-vocabulary.ts";

/**
 * The session vocabulary, from what the node actually holds: its projects, the active project's manifest and branch,
 * the conversation, its skills and its model. The local term list excludes absolute project paths and sentences.
 */

const AT = instantSchema.parse("2026-10-06T03:00:00.000Z") as Instant;
const NODE = nodeIdSchema.parse("node_vocabulary");
const CONVERSATION = "conv_vocabulary" as never;

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temporaryDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cc-vocabulary-"));
  made.push(dir);
  return dir;
}

function projectDir(dir = temporaryDir()): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "@acme/voice-lab", dependencies: { zod: "4.0.0" }, devDependencies: { vitest: "5.0.0" } }),
  );
  mkdirSync(join(dir, ".git"));
  writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/feat/468-code-switching\n");
  return dir;
}

function servicesWith(dir: string, extra: Partial<NodeServices> = {}, said = "trong voice-lab, "): NodeServices {
  const db = openDatabase({ path: ":memory:" });
  migrate(db);
  createConversation(db, { conversationId: CONVERSATION, homeNodeId: NODE, title: "vocabulary", at: AT });
  upsertProject(db, {
    projectId: "project_1",
    nodeId: NODE,
    path: dir,
    name: "voice-lab",
    aliases: ["phòng lab"],
    gitRemote: undefined,
    markers: ["package.json"],
    kind: "code",
    mtime: 0,
    lastUsedAt: AT,
    indexedAt: AT,
  });
  // Used more recently than voice-lab, and not what this conversation is about.
  const elsewhere = temporaryDir();
  writeFileSync(join(elsewhere, "package.json"), JSON.stringify({ name: "@acme/unrelated-shop", dependencies: { stripe: "1.0.0" } }));
  upsertProject(db, {
    projectId: "project_2",
    nodeId: NODE,
    path: elsewhere,
    name: "unrelated-shop",
    aliases: [],
    gitRemote: undefined,
    markers: ["package.json"],
    kind: "code",
    mtime: 0,
    lastUsedAt: "2026-10-06T04:00:00.000Z",
    indexedAt: AT,
  });
  let counter = 0;
  const conductor = { db, nodeId: NODE, now: () => AT, newId: (prefix: string) => `${prefix}_${String(++counter).padStart(6, "0")}` };
  // Assembled at run time, so the repository's own secret scan does not read a test fixture as a leaked key.
  const secret = ["sk", "ant", "api03", "abcdefghijklmnopqrstuvwxyz0123456789"].join("-");
  recordVoiceTranscript(conductor as never, {
    conversationId: CONVERSATION,
    userText: `${said}sửa \`useVoiceSession\` trong packages/voice-adapters/src/index.ts cho issue #468, token ${secret}`,
    assistantText: "",
    at: AT,
  });
  return {
    runtime: { db, identity: { nodeId: NODE, ownerPrincipalId: "owner" } },
    conductor,
    projects: { roots: () => [dir, elsewhere] },
    skills: { list: async () => [{ name: "code-review", description: "", source: "personal", revision: "1" }], body: async () => ({}) as never },
    currentModel: () => ({ provider: "anthropic", id: "claude-opus-5-5" }),
    ...extra,
  } as unknown as NodeServices;
}

async function vocabulary(services: NodeServices): Promise<string[]> {
  const context = await voiceRecognitionContext(services, { conversationId: CONVERSATION, locale: "vi" });
  return context.terms.map((term) => term.text);
}

function appendTurn(services: NodeServices, userText: string): void {
  recordVoiceTranscript(services.conductor, { conversationId: CONVERSATION, userText, assistantText: "", at: AT });
}

function linkedProject(workspace: string) {
  const git = (...args: string[]) => execFileSync("git", args, {
    cwd: workspace,
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: workspace,
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(workspace, "empty-config"),
    },
  });
  git("init", "-q", "-b", "main", "main");
  git("-C", "main", "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-qm", "initial");
  git("-C", "main", "worktree", "add", "-q", "-b", "feat/linked-worktree", "../checkout");
  const dir = join(workspace, "checkout");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@acme/voice-lab" }));
  const dotGit = join(dir, ".git");
  const gitDir = join(workspace, "main", ".git", "worktrees", "checkout");
  const services = servicesWith(dir);
  services.projects.roots = () => [workspace];
  return { services, dir, dotGit, gitDir };
}

describe("the session vocabulary", () => {
  it("keeps redacted assignments out of project selection and local symbol hints", async () => {
    const services = servicesWith(projectDir(), {}, "password=" + "voice-lab, password=" + "ChangeMeNOW, getUserID ");
    const terms = await vocabulary(services);
    expect(terms).toContain("getUserID");
    expect(terms).not.toContain("ChangeMeNOW");
    expect(terms).not.toContain("@acme/voice-lab");
    expect(terms).not.toContain("feat/468-code-switching");
  });

  it("leaves a spoken identifier ambiguous when conversation text names two case variants", async () => {
    const services = servicesWith(projectDir(), {}, "src/auth.ts getUserId và src/auth-v2.ts getUserID. ");
    const context = await voiceRecognitionContext(services, { conversationId: CONVERSATION, locale: "vi" });
    const text = "Giao Claude sửa get user ID trên main, à không, nhánh dev.";
    const result = normalizeTranscript(text, context);
    expect(result.text).toBe(text);
    expect(result.changes).toEqual([]);
    expect(result.abstained).toEqual([{ start: 16, end: 27, text: "get user ID", candidates: ["getUserId", "getUserID"] }]);
    expect(context.terms.map((term) => term.text)).toEqual(expect.arrayContaining(["src/auth.ts", "src/auth-v2.ts"]));
    expect(transcribeVocabulary(context).join(" ")).not.toMatch(/getuserid|src\/auth/i);
  });

  it("does not reintroduce a split pair from the glossary when the conversation fills the symbol list", async () => {
    const names = Array.from({ length: 30 }, (_, index) => `fieldName${index}`);
    const services = servicesWith(projectDir(), {}, `useEffect ${names.join(" ")} useEFFECT. `);
    const context = await voiceRecognitionContext(services, { conversationId: CONVERSATION, locale: "vi" });
    expect(normalizeTranscript("sửa use effect", context).text).toBe("sửa use effect");
    expect(context).not.toHaveProperty("incompleteSpellings");
  });

  it("withholds an independent package spelling when competing identifiers occur past the symbol limit", async () => {
    const dir = projectDir();
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "getUserId" }));
    const names = Array.from({ length: 30 }, (_, index) => `fieldName${index}`);
    const services = servicesWith(dir, {}, `trong voice-lab, ${names.join(" ")} getUserId getUserID. `);
    const context = await voiceRecognitionContext(services, { conversationId: CONVERSATION, locale: "vi" });
    expect(normalizeTranscript("sửa get user ID", context).text).toBe("sửa get user ID");
  });

  it("draws on projects, the manifest, the branch, the conversation, skills and the model", async () => {
    const dir = projectDir();
    const context = await voiceRecognitionContext(servicesWith(dir), { conversationId: CONVERSATION, locale: "vi" });
    const texts = context.terms.map((term) => term.text);

    expect(context.languageHints).toEqual(["vi-VN", "en-US"]);
    for (const expected of ["voice-lab", "@acme/voice-lab", "zod", "vitest", "feat/468-code-switching", "useVoiceSession", "packages/voice-adapters/src/index.ts", "#468", "code-review", "claude-opus-5-5", "anthropic"]) {
      expect(texts).toContain(expected);
    }
  });

  it("reads the manifest of the project the conversation is about, not the node's most recently used one", async () => {
    const dir = projectDir();
    const texts = (await voiceRecognitionContext(servicesWith(dir), { conversationId: CONVERSATION, locale: "vi" })).terms.map((term) => term.text);
    expect(texts).toContain("@acme/voice-lab");
    expect(texts).not.toContain("@acme/unrelated-shop");
    expect(texts).not.toContain("stripe");
  });

  it("uses only the selected project for metadata while preserving conversation spellings and locale", async () => {
    const services = servicesWith(projectDir(), {}, "trong unrelated-shop, getUserId và getUserID. ");
    const context = await voiceRecognitionContext(services, { conversationId: CONVERSATION, locale: "en", projectId: "project_1" });
    const terms = context.terms.map((term) => term.text);
    expect(context.languageHints).toEqual(["en-US", "vi-VN"]);
    expect(terms).toEqual(expect.arrayContaining(["voice-lab", "phòng lab", "@acme/voice-lab", "zod", "feat/468-code-switching"]));
    for (const hint of ["unrelated-shop", "@acme/unrelated-shop", "stripe"]) expect(terms).not.toContain(hint);
    expect(normalizeTranscript("fix get user ID", context).abstained).toEqual([
      { start: 4, end: 15, text: "get user ID", candidates: ["getUserId", "getUserID"] },
    ]);
  });

  it("finds an explicitly selected project outside the recent project search window", async () => {
    const services = servicesWith(projectDir());
    const { db } = services.runtime;
    const newer = getProject(db, "project_2")!;
    for (let id = 3; id <= 202; id += 1) {
      upsertProject(db, { ...newer, projectId: `project_${id}`, path: join(newer.path, String(id)), name: `other-${id}` });
    }
    const context = await voiceRecognitionContext(services, { conversationId: undefined, locale: "vi", projectId: "project_1" });
    expect(context.terms.map((term) => term.text)).toEqual(expect.arrayContaining(["voice-lab", "@acme/voice-lab", "feat/468-code-switching"]));
  });

  it.each([
    { reason: "missing", projectId: "project_missing" },
    { reason: "on a different node", projectId: "project_remote" },
    { reason: "revoked", projectId: "project_2" },
  ])("never falls back to history when the selected project is $reason", async ({ projectId, reason }) => {
    const dir = projectDir();
    const services = servicesWith(dir);
    const { db } = services.runtime;
    upsertProject(db, { ...getProject(db, "project_2")!, nodeId: "node_elsewhere", projectId: "project_remote" });
    if (reason === "revoked") services.projects.roots = () => [dir];
    const context = await voiceRecognitionContext(services, { conversationId: CONVERSATION, locale: "vi", projectId });
    const terms = context.terms.map((term) => term.text);
    expect(terms).toContain("useVoiceSession");
    for (const hint of ["voice-lab", "phòng lab", "@acme/voice-lab", "feat/468-code-switching", "unrelated-shop", "@acme/unrelated-shop", "stripe"]) {
      expect(terms).not.toContain(hint);
    }
  });

  it("uses the latest stored project mention and ignores later redacted values", async () => {
    const services = servicesWith(projectDir(), {}, "trong unrelated-shop, ");
    appendTurn(services, "chuyển về phòng lab");
    appendTurn(services, "sửa getUserID, password=" + "unrelated-shop");
    const terms = await vocabulary(services);
    expect(terms).toEqual(expect.arrayContaining(["@acme/voice-lab", "feat/468-code-switching", "getUserID"]));
    expect(terms).not.toContain("@acme/unrelated-shop");
    expect(terms).not.toContain("stripe");
  });

  it.each([
    { kind: "ambiguous", mention: "so sánh voice-lab và unrelated-shop", revoked: false },
    { kind: "revoked", mention: "chuyển sang unrelated-shop", revoked: true },
  ])("does not fall back to an earlier project after a newer $kind mention", async ({ mention, revoked }) => {
    const dir = projectDir();
    const services = servicesWith(dir);
    appendTurn(services, mention);
    if (revoked) services.projects.roots = () => [dir];
    const terms = await vocabulary(services);
    expect(terms).toContain("voice-lab");
    expect(terms.includes("unrelated-shop")).toBe(!revoked);
    for (const hint of ["@acme/voice-lab", "feat/468-code-switching", "@acme/unrelated-shop", "stripe"]) {
      expect(terms).not.toContain(hint);
    }
  });

  it("keeps the newest symbols when an older turn could fill the entire list", async () => {
    const older = Array.from({ length: 30 }, (_, index) => `olderSymbol${index}`);
    const services = servicesWith(projectDir(), {}, `${older.join(" ")}. `);
    appendTurn(services, "sửa getUserID");
    const terms = await vocabulary(services);
    expect(terms).toContain("getUserID");
    expect(terms).toContain("olderSymbol0");
    expect(terms).not.toContain("olderSymbol29");
  });

  it("reads no manifest or branch when the conversation names no project", async () => {
    const dir = projectDir();
    const texts = (await voiceRecognitionContext(servicesWith(dir, {}, ""), { conversationId: CONVERSATION, locale: "vi" })).terms.map((term) => term.text);
    for (const unsaid of ["@acme/voice-lab", "@acme/unrelated-shop", "stripe", "feat/468-code-switching"]) expect(texts).not.toContain(unsaid);
    // Project names are still words this node expects to hear.
    expect(texts).toEqual(expect.arrayContaining(["voice-lab", "unrelated-shop"]));
  });

  it("drops a revoked project's name, alias, packages and branch but retains independent hints", async () => {
    const dir = projectDir();
    const services = servicesWith(dir, {}, "trong phòng lab, ");
    const roots = services.projects.roots();
    const hints = ["voice-lab", "phòng lab", "@acme/voice-lab", "zod", "feat/468-code-switching"];
    expect(await vocabulary(services)).toEqual(expect.arrayContaining(hints));
    services.projects.roots = () => roots.filter((root) => root !== dir);
    const terms = await vocabulary(services);
    for (const hint of hints) expect.soft(terms).not.toContain(hint);
    expect(terms).toEqual(expect.arrayContaining(["unrelated-shop", "useVoiceSession", "#468", "code-review"]));
    expect(terms).not.toContain("stripe");
  });

  it("withholds project hints if the configured roots cannot be read", async () => {
    const services = servicesWith(projectDir(), {}, "trong voice-lab, fix/spoken-branch, ");
    services.projects.roots = () => { throw new Error("roots unavailable"); };
    const terms = await vocabulary(services);
    expect(terms).toEqual(expect.arrayContaining(["fix/spoken-branch", "useVoiceSession"]));
    for (const hint of ["voice-lab", "unrelated-shop", "@acme/voice-lab", "feat/468-code-switching"]) {
      expect.soft(terms).not.toContain(hint);
    }
  });

  it("drops a root released while the session vocabulary is being assembled", async () => {
    const dir = projectDir();
    const services = servicesWith(dir);
    const roots = services.projects.roots();
    const pending = vocabulary(services);
    services.projects.roots = () => roots.filter((root) => root !== dir);
    const terms = await pending;
    expect(terms).not.toContain("voice-lab");
    expect(terms).not.toContain("@acme/voice-lab");
    expect(terms).toContain("unrelated-shop");
  });

  it("excludes missing directories and paths that are now files", async () => {
    const dir = join(temporaryDir(), "missing");
    const services = servicesWith(dir);
    expect(await vocabulary(services)).not.toContain("voice-lab");
    writeFileSync(dir, "no longer a directory");
    const terms = await vocabulary(services);
    expect(terms).not.toContain("phòng lab");
    expect(terms).toContain("unrelated-shop");
  });

  it("rejects a project redirected through a junction even into a second approved root", async () => {
    const root = temporaryDir();
    const parent = join(root, "team");
    const elsewhere = temporaryDir();
    const services = servicesWith(projectDir(join(parent, "lab")));
    services.projects.roots = () => [root, elsewhere];
    renameSync(parent, join(elsewhere, "team"));
    symlinkSync(join(elsewhere, "team"), parent, process.platform === "win32" ? "junction" : "dir");
    const terms = await vocabulary(services);
    const selected = await voiceRecognitionContext(services, { conversationId: CONVERSATION, locale: "vi", projectId: "project_1" });
    const selectedTerms = selected.terms.map((term) => term.text);
    for (const hint of ["voice-lab", "phòng lab", "@acme/voice-lab", "feat/468-code-switching"]) {
      expect.soft(terms).not.toContain(hint);
      expect.soft(selectedTerms).not.toContain(hint);
    }
  });

  it("does not follow a manifest or HEAD into another project, keeping the other source", async () => {
    const dir = projectDir();
    const services = servicesWith(dir);
    const other = services.projects.roots()[1]!;
    const manifest = join(dir, "package.json");
    const head = join(dir, ".git", "HEAD");
    renameSync(manifest, join(dir, "saved-manifest"));
    symlinkSync(join(other, "package.json"), manifest, "file");
    let terms = await vocabulary(services);
    expect.soft(terms).not.toContain("stripe");
    expect(terms).toContain("feat/468-code-switching");

    rmSync(manifest);
    renameSync(join(dir, "saved-manifest"), manifest);
    writeFileSync(join(other, "HEAD"), "ref: refs/heads/feat/unrelated-head\n");
    rmSync(head);
    symlinkSync(join(other, "HEAD"), head, "file");
    terms = await vocabulary(services);
    expect(terms).not.toContain("feat/unrelated-head");
    expect(terms).toContain("@acme/voice-lab");
  });

  it("does not use an unrelated .git directory linked within the same approved workspace", async () => {
    const root = temporaryDir();
    const dir = projectDir(join(root, "lab"));
    const services = servicesWith(dir);
    services.projects.roots = () => [root];
    const other = join(root, "other");
    renameSync(join(dir, ".git"), other);
    symlinkSync(other, join(dir, ".git"), process.platform === "win32" ? "junction" : "dir");
    const terms = await vocabulary(services);
    expect(terms).not.toContain("feat/468-code-switching");
    expect(terms).toContain("@acme/voice-lab");
  });

  it("requires worktree metadata to share the checkout's root and point back to that checkout", async () => {
    const root = temporaryDir();
    const { services, dir, dotGit, gitDir } = linkedProject(root);
    expect(await vocabulary(services)).toContain("feat/linked-worktree");
    // Git for Windows marks .git hidden, so opening it with a create flag can fail.
    renameSync(dotGit, join(root, "original-pointer"));
    writeFileSync(dotGit, `gitdir: ${relative(dir, gitDir)}\n`);
    writeFileSync(join(gitDir, "gitdir"), `${relative(gitDir, dotGit)}\n`);
    expect(await vocabulary(services)).toContain("feat/linked-worktree");
    services.projects.roots = () => [dir, join(root, "main")];
    expect.soft(await vocabulary(services)).not.toContain("feat/linked-worktree");
    services.projects.roots = () => [root];
    writeFileSync(join(gitDir, "gitdir"), `${join(root, "other", ".git")}\n`);
    const terms = await vocabulary(services);
    expect(terms).not.toContain("feat/linked-worktree");
    expect(terms).toContain("@acme/voice-lab");
  });

  it("does not follow a worktree directory redirected out of its approved root", async () => {
    const { services, gitDir } = linkedProject(temporaryDir());
    const relocated = join(temporaryDir(), "relocated");
    renameSync(gitDir, relocated);
    symlinkSync(relocated, gitDir, process.platform === "win32" ? "junction" : "dir");
    const terms = await vocabulary(services);
    expect(terms).not.toContain("feat/linked-worktree");
    expect(terms).toContain("voice-lab");
  });

  it("finds a project by name or alias as a whole word, the newest mention winning", () => {
    const projects = [
      { name: "voice-lab", aliases: ["phòng lab"] },
      { name: "shop", aliases: [] },
    ];
    expect(conversationProject(projects, ["mở voice-lab", "giờ qua shop"])?.name).toBe("shop");
    expect(conversationProject(projects, ["giờ qua shop", "quay lại phòng lab"])?.name).toBe("voice-lab");
    expect(conversationProject(projects, ['"voice-lab", phòng lab, phòng lab'])?.name).toBe("voice-lab");
    expect(conversationProject(projects, ["voice-labs và workshop"])).toBeUndefined();
    expect(conversationProject(projects, [])).toBeUndefined();
  });

  it("abstains on an ambiguous latest mention instead of choosing by recency or a shorter name", () => {
    const projects = [
      { name: "voice", aliases: ["studio"] },
      { name: "voice lab", aliases: ["studio"] },
    ];
    expect.soft(conversationProject(projects, ["voice", "mở studio"])).toBeUndefined();
    expect(conversationProject(projects, ['mở "voice lab"'])).toBeUndefined();
  });

  it("treats equivalent Vietnamese aliases as one spelling and keeps filename extensions distinct", () => {
    const alias = "phòng lab";
    const projects = [
      { name: "alpha", aliases: [alias] },
      { name: "beta", aliases: [alias.normalize("NFD")] },
    ];
    expect.soft(conversationProject(projects, [alias])).toBeUndefined();
    expect.soft(conversationProject(projects, [alias.normalize("NFD")])).toBeUndefined();
    expect.soft(conversationProject(projects, ["alpha.ts"])).toBeUndefined();
    expect(conversationProject(projects, ["alpha."])).toBe(projects[0]);
  });

  it("withholds metadata if another match could fall outside the search window", async () => {
    const dir = projectDir();
    const services = servicesWith(dir);
    const index = (id: number, aliases: string[]) => upsertProject(services.runtime.db, {
      projectId: `project_${id}`,
      nodeId: NODE,
      path: join(dir, String(id)),
      name: `other-${String(id).padStart(3, "0")}`,
      aliases,
      gitRemote: undefined,
      markers: [],
      kind: "code",
      mtime: 0,
      lastUsedAt: undefined,
      indexedAt: AT,
    });
    for (let id = 3; id <= 200; id += 1) index(id, []);
    expect(await vocabulary(services)).toContain("@acme/voice-lab");
    index(201, ["voice-lab"]);
    const terms = await vocabulary(services);
    expect(terms).toContain("voice-lab");
    expect.soft(terms).not.toContain("@acme/voice-lab");
    expect(terms).not.toContain("feat/468-code-switching");
  });

  it("keeps both projects' names but neither project's metadata when the conversation names both", async () => {
    const services = servicesWith(projectDir(), {}, 'đổi từ "voice-lab" sang "unrelated-shop", ');
    const terms = await vocabulary(services);
    expect(terms).toEqual(expect.arrayContaining(["voice-lab", "unrelated-shop"]));
    for (const hint of ["stripe", "zod", "@acme/voice-lab", "feat/468-code-switching"]) expect.soft(terms).not.toContain(hint);
  });

  it("never sends a secret, a project's absolute path, or the conversation text", async () => {
    const dir = projectDir();
    const context = await voiceRecognitionContext(servicesWith(dir), { conversationId: CONVERSATION, locale: "vi" });
    const serialized = JSON.stringify(context);

    expect(serialized).not.toContain("sk-ant");
    expect(serialized).not.toContain(dir);
    expect(serialized).not.toContain("sửa");
  });

  it("still answers when a source is slow or broken: the glossary alone is a valid vocabulary", async () => {
    const services = servicesWith(join(temporaryDir(), "missing-project"), {
      skills: { list: () => new Promise(() => undefined), body: async () => ({}) as never } as never,
      extensions: async () => {
        throw new Error("extensions unavailable");
      },
      currentModel: () => {
        throw new Error("no model");
      },
    } as Partial<NodeServices>);

    const started = Date.now();
    const context = await voiceRecognitionContext(services, { conversationId: undefined, locale: "en" });

    expect(Date.now() - started).toBeLessThan(2500);
    expect(context.languageHints).toEqual(["en-US", "vi-VN"]);
    expect(context.terms.map((term) => term.text)).toContain("TypeScript");
  });

  it("puts the person's language first and English second", () => {
    expect(languageHintsFor("vi")).toEqual(["vi-VN", "en-US"]);
    expect(languageHintsFor("en")).toEqual(["en-US", "vi-VN"]);
  });
});
