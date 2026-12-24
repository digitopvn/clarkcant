import { describe, expect, it } from "vitest";

import {
  artifactKindDeclarationSchema,
  artifactKindFor,
  artifactLibraryItemSchema,
  artifactLibraryQuerySchema,
  packageManifestSchema,
} from "../src/index.ts";

/**
 * The artifact-kind contract: a kind is bounded data in the host's own vocabulary, and the first kind that recognises
 * a thing is the one it belongs to.
 */

const kind = {
  schemaVersion: 1,
  id: "com.example.ledger",
  names: { en: "Ledger", vi: "Sổ cái" },
  icon: "sheet",
  recognise: [{ type: "file", mimeTypes: ["application/json", "text/*"] }],
};

describe("an artifact kind declaration", () => {
  it("opens where the item lives unless it says otherwise", () => {
    expect(artifactKindDeclarationSchema.parse(kind).open).toEqual({ type: "source" });
  });

  it.each([
    ["a name that runs onto a second line", { names: { en: "Ledger\nApproved", vi: "Sổ cái" } }],
    ["a name with a character that reorders it", { names: { en: "Ledger\u202Etxt", vi: "Sổ cái" } }],
    ["one language only", { names: { en: "Ledger" } }],
    ["an icon the host does not draw", { icon: "<svg/>" }],
    ["nothing to recognise", { recognise: [] }],
    ["an id that is not lowercase words", { id: "Ledger Kind" }],
    ["a later schema version", { schemaVersion: 2 }],
    ["a field the host does not read", { script: "kinds/run.js" }],
  ])("is refused with %s", (_, override) => {
    expect(artifactKindDeclarationSchema.safeParse({ ...kind, ...override }).success).toBe(false);
  });

  it("can be named by a package as a declarative facet", () => {
    const manifest = packageManifestSchema.safeParse({
      schemaVersion: 2,
      id: "com.example.ledger",
      version: "1.0.0",
      displayName: "Example ledger",
      description: "A kind a package declares.",
      hostApi: { min: 1, max: 1 },
      facets: [{ kind: "artifact-kinds", id: "com.example.ledger", entry: "kinds/ledger.json", isolation: "declarative" }],
      requestedCapabilities: [],
      permissions: { networkOrigins: [], filesystem: [], microphone: false, camera: false, lifecycleScripts: [] },
      platforms: ["web"],
    });
    expect(manifest.error?.issues ?? []).toEqual([]);
  });
});

describe("artifactKindFor", () => {
  const parsed = (override: Record<string, unknown>) => artifactKindDeclarationSchema.parse({ ...kind, ...override });
  const kinds = [
    parsed({ id: "sheet", recognise: [{ type: "file", mimeTypes: ["text/csv"] }, { type: "widget", definitionIds: ["a.sheet@1"] }] }),
    parsed({ id: "tool", recognise: [{ type: "saved-tool" }] }),
    parsed({ id: "file", recognise: [{ type: "file", mimeTypes: ["text/*"] }] }),
  ];

  it("takes the first kind that recognises the thing", () => {
    expect(artifactKindFor(kinds, { source: "file", mimeType: "text/csv" })?.id).toBe("sheet");
    expect(artifactKindFor(kinds, { source: "file", mimeType: "text/markdown" })?.id).toBe("file");
    expect(artifactKindFor(kinds, { source: "widget", definitionId: "a.sheet@1" })?.id).toBe("sheet");
    expect(artifactKindFor(kinds, { source: "saved-tool" })?.id).toBe("tool");
  });

  it("leaves out what no kind recognises", () => {
    expect(artifactKindFor(kinds, { source: "widget", definitionId: "a.other@1" })).toBeUndefined();
    expect(artifactKindFor(kinds, { source: "file", mimeType: "image/png" })).toBeUndefined();
  });
});

describe("the library's wire shapes", () => {
  it("carry where an item lives, and no path on disk", () => {
    const item = {
      itemId: "attachment:att_1",
      kindId: "document",
      title: "Kế hoạch.md",
      updatedAt: "2026-12-20T09:00:00.000Z",
      target: { source: "attachment", attachmentId: "att_1", mimeType: "text/markdown", conversationId: "conv_1" },
    };
    expect(artifactLibraryItemSchema.safeParse(item).success).toBe(true);
    expect(artifactLibraryItemSchema.safeParse({ ...item, target: { ...item.target, path: "/home/me/a.md" } }).success).toBe(false);
  });

  it("bounds what can be asked", () => {
    expect(artifactLibraryQuerySchema.safeParse({ q: "kế hoạch", kind: "document" }).success).toBe(true);
    expect(artifactLibraryQuerySchema.safeParse({ q: "a".repeat(121) }).success).toBe(false);
    expect(artifactLibraryQuerySchema.safeParse({ limit: "10" }).success).toBe(false);
  });
});
