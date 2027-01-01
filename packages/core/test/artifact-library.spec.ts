import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ArtifactKindDeclaration } from "@clarkcant/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { matchAppIntent } from "../src/app-intents.ts";
import { artifactKindForFile, artifactKindRegistry } from "../src/artifact-kinds.ts";
import { ARTIFACT_KIND_DOCUMENT_MAX_BYTES, installedArtifactKinds } from "../src/installed-artifact-kinds.ts";

/**
 * The kind registry and what an installed package may add to it, and the sentences that open the library.
 */

const PACKAGE_ID = "com.example.ledger";
const WIDGET = "com.example.ledger.main@1";

let base: string;
let root: string;

function write(relative: string, value: unknown): void {
  const path = join(root, relative);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
}

function declaration(id: string, override: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id,
    names: { en: "Ledger", vi: "Sổ cái" },
    icon: "sheet",
    recognise: [{ type: "widget", definitionIds: [WIDGET] }],
    create: { prompt: { en: "Make a ledger of ", vi: "Lập sổ cái " }, widget: WIDGET },
    ...override,
  };
}

/** A package shipping one widget and one artifact kind per id. */
function writePackage(documents: Record<string, unknown>): void {
  write("clarkcant.json", {
    schemaVersion: 2,
    id: PACKAGE_ID,
    version: "1.0.0",
    displayName: "Example ledger",
    description: "A kind a package declares.",
    hostApi: { min: 1, max: 1 },
    facets: [
      { kind: "ui", id: WIDGET, entry: "widgets/main/index.html", definition: "widgets/main/widget.json", isolation: "isolated-ui" },
      ...Object.keys(documents).map((id) => ({ kind: "artifact-kinds", id, entry: `kinds/${id}.json`, isolation: "declarative" })),
    ],
    requestedCapabilities: [],
    permissions: { networkOrigins: [], filesystem: [], microphone: false, camera: false, lifecycleScripts: [] },
    platforms: ["web"],
  });
  for (const [id, document] of Object.entries(documents)) write(`kinds/${id}.json`, document);
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "cc-artifact-kinds-"));
  root = join(base, "package");
  mkdirSync(root, { recursive: true });
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const read = () => installedArtifactKinds({ source: { kind: "local", path: root } });

describe("installedArtifactKinds", () => {
  it("reads a kind that speaks for the package's own widget", () => {
    writePackage({ ledger: declaration("ledger") });

    const outcome = read();

    expect(outcome).toMatchObject({ ok: true, manifestId: PACKAGE_ID, problems: [] });
    expect(outcome.ok && outcome.kinds.map((kind) => kind.id)).toEqual(["ledger"]);
  });

  it.each([
    ["another package's widget", { recognise: [{ type: "widget", definitionIds: ["com.clarkcant.reference.spreadsheet.main@1"] }] }, "does not ship"],
    ["the person's saved tools", { recognise: [{ type: "saved-tool" }] }, "saved tools"],
    ["a create that opens another package's widget", { create: { prompt: { en: "a ", vi: "a " }, widget: "com.example.other@1" } }, "does not ship"],
    ["a create that names no widget", { create: { prompt: { en: "a ", vi: "a " } } }, "must name one of this package's widgets"],
    ["an id the manifest did not give it", { id: "other" }, "does not match"],
    ["a whole family of file types", { recognise: [{ type: "file", mimeTypes: ["application/*"] }] }, "names each file type exactly"],
    ["a field the contract does not have", { script: "run.js" }, "script"],
  ])("refuses a kind that claims %s, and keeps the package's other kinds", (_, override, reason) => {
    writePackage({ ledger: declaration("ledger", override), journal: declaration("journal") });

    const outcome = read();

    expect(outcome.ok && outcome.kinds.map((kind) => kind.id)).toEqual(["journal"]);
    expect(outcome.ok && outcome.problems.map((problem) => problem.message).join(" ")).toContain(reason);
    expect(outcome.ok && outcome.problems.map((problem) => problem.kindId)).toEqual(["ledger"]);
  });

  it("refuses an oversized declaration unread", () => {
    writePackage({ ledger: `${" ".repeat(ARTIFACT_KIND_DOCUMENT_MAX_BYTES)}{}` });

    const outcome = read();

    expect(outcome.ok && outcome.kinds).toEqual([]);
    expect(outcome.ok && outcome.problems).toEqual([expect.objectContaining({ code: "too-large", kindId: "ledger" })]);
  });

  it("reads nothing from bytes this node does not hold", () => {
    expect(installedArtifactKinds({ source: { kind: "git", url: "https://example.com/p.git", ref: "v1" } as never })).toMatchObject({
      ok: false,
      code: "NOT_LOCAL",
    });
  });
});

describe("artifactKindRegistry", () => {
  const added = { ...(declaration("ledger") as object), open: { type: "source" } } as ArtifactKindDeclaration;

  it("puts a package's kind after the host's own and before the one that takes what is left", () => {
    const { kinds, problems } = artifactKindRegistry([{ packageId: PACKAGE_ID, widgets: [WIDGET], declaration: added }]);

    expect(kinds.map((kind) => kind.id)).toEqual(["document", "design-canvas", "spreadsheet", "slides", "dashboard", "mini-app", "image", "ledger", "file"]);
    expect(problems).toEqual([]);
  });

  it("lets no package replace a kind that is already registered", () => {
    const { kinds, problems } = artifactKindRegistry([
      { packageId: PACKAGE_ID, widgets: [WIDGET], declaration: { ...added, id: "document" } },
      { packageId: PACKAGE_ID, widgets: [WIDGET], declaration: added },
      { packageId: "com.example.second", widgets: [], declaration: added },
    ]);

    expect(kinds.filter((kind) => kind.id === "document")).toHaveLength(1);
    expect(kinds.filter((kind) => kind.id === "ledger")).toHaveLength(1);
    expect(problems.map((problem) => problem.packageId)).toEqual([PACKAGE_ID, "com.example.second"]);
  });
});

describe("the kind of a file", () => {
  const ledger = {
    ...(declaration("ledger") as object),
    recognise: [{ type: "file", mimeTypes: ["application/json"] }],
    open: { type: "source" },
  } as ArtifactKindDeclaration;
  const registry = artifactKindRegistry([{ packageId: PACKAGE_ID, widgets: [WIDGET], declaration: ledger }]);

  it("may be a package's for a file the person brought or the package's own widget made", () => {
    expect(artifactKindForFile(registry, { mimeType: "application/json" })?.id).toBe("ledger");
    expect(artifactKindForFile(registry, { mimeType: "application/json", madeBy: WIDGET })?.id).toBe("ledger");
  });

  it("is not a package's for a file another widget made", () => {
    expect(artifactKindForFile(registry, { mimeType: "application/json", madeBy: "com.example.other.main@1" })?.id).toBe("file");
    // The host's kinds are not a package's: they list whatever made the file.
    expect(artifactKindForFile(registry, { mimeType: "text/markdown", madeBy: "com.example.other.main@1" })?.id).toBe("document");
  });
});

describe("opening the library by saying so", () => {
  it.each([
    "open my documents",
    "Show my documents, please.",
    "open artifacts",
    "show me what we made",
    "mở tài liệu của tôi",
    "Mở thư viện nhé",
    "xem những gì tôi đã tạo",
    "mo tai lieu cua toi",
  ])("takes %j", (sentence) => {
    expect(matchAppIntent(sentence)).toEqual({ kind: "intent", intent: { kind: "artifacts.open" } });
  });

  it.each([
    "open my documents folder in the terminal",
    "delete my documents",
    "mở tài liệu giúp tôi",
    "tóm tắt tài liệu của tôi",
    "write a document about my library",
  ])("leaves %j for Clark to work on", (sentence) => {
    expect(matchAppIntent(sentence)).not.toEqual({ kind: "intent", intent: { kind: "artifacts.open" } });
  });
});

describe("the three words a person calls themselves", () => {
  it.each([
    "mở thư viện của mình", "mở thư viện của tui", "mở thư viện giúp tui", "mở thư viện cho tui", "xem thiết kế của tui",
    "mở bảng tính của tui giúp mình",
  ])("opens the library for “%s”", (said) => {
    expect(matchAppIntent(said)).toEqual(matchAppIntent("mở thư viện của tôi"));
  });

  it.each(["mình", "tui", "tôi"])("reads a polite “giúp %s” after a command", (word) => {
    expect(matchAppIntent(`chuyển sang nền tối giúp ${word}`)).toEqual(matchAppIntent("chuyển sang nền tối"));
    expect(matchAppIntent(`mở hộp thư cho ${word}`)).toEqual(matchAppIntent("mở hộp thư"));
    expect(matchAppIntent(`mở hộp thư của ${word}`)).toEqual(matchAppIntent("mở hộp thư"));
  });
});
