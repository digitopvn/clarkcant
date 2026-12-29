/**
 * A saved tool as a package: what `clark widget init --from-tool` writes, and what the suite checks before it is packed.
 *
 * The package carries the file a node wrote when the person exported the tool, byte for byte, so it holds nothing that
 * file does not: the layout and typed inputs, never the data. Everything in it becomes public once published, which is
 * why `init` prints its words for the author to read.
 */
import { readFileSync, statSync } from "node:fs";

import { MAX_SAVED_TOOL_FILE_BYTES, packageManifestSchemaVersionFor, type PackageManifest, type SavedToolRecipe } from "@clarkcant/contracts";
import { installedSavedTools, readSavedToolText, savedToolFileProblem } from "@clarkcant/core";

import type { ConformanceCheck } from "./conformance.ts";
import { scaffoldPackageJson } from "./npm-package.ts";
import { packageSlug, writeNewPackage } from "./scaffold.ts";

const TOOL_PATH = "tools/tool.clark-tool.json";

/** Values the format fixes, which are not words anyone wrote. */
const FIXED_KEYS = new Set(["schemaVersion", "digest", "catalogDigest", "createdAt", "definitionRef", "components"]);

/** Maps whose keys a person or their data chose, not the format: a value map's entries and a graph's state names. */
const AUTHOR_KEYED = new Set(["map", "state"]);

/** Every distinct text and number in the tool, in the order they are written, then parts that are not the built-in ones. */
export function publicWords(recipe: SavedToolRecipe): string[] {
  const words = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      if (value.trim() !== "") words.add(value);
    } else if (typeof value === "number") words.add(String(value));
    else if (Array.isArray(value)) value.forEach(visit);
    else if (typeof value === "object" && value !== null) {
      for (const [key, item] of Object.entries(value)) {
        if (FIXED_KEYS.has(key)) continue;
        if (AUTHOR_KEYED.has(key) && typeof item === "object" && item !== null && !Array.isArray(item)) {
          for (const name of Object.keys(item)) words.add(name);
        }
        visit(item);
      }
    }
  };
  visit(recipe);
  // A part from a package is named by that package's id, which may be one the author has not published.
  for (const { id } of recipe.components) if (!id.startsWith("canvas.")) words.add(id);
  return [...words];
}

export function initFromTool(root: string, file: string, npmName: (id: string) => string): { words: string[]; path: string } {
  // Sized before it is read: a file too large to be a tool is not worth holding.
  if (statSync(file).size > MAX_SAVED_TOOL_FILE_BYTES) throw new Error(`${file} is too large to be a saved tool; nothing was written`);
  const bytes = readFileSync(file);
  const read = readSavedToolText(bytes.toString("utf8"));
  if (!read.ok) throw new Error(`${file} cannot be published: ${savedToolFileProblem(read.answer)}. Nothing was written.`);
  const { recipe } = read;

  const id = `com.example.${packageSlug(root, "tool")}`;
  const description = recipe.description === undefined || recipe.description === "" ? `A saved tool: ${recipe.name}.` : recipe.description;
  const facet = { kind: "saved-tools" as const, id: `${id}.tool`, entry: TOOL_PATH, isolation: "declarative" as const };
  const manifest = {
    schemaVersion: packageManifestSchemaVersionFor([facet]),
    id,
    version: "0.1.0",
    displayName: recipe.name,
    description,
    hostApi: { min: 1, max: 1 },
    facets: [facet],
    requestedCapabilities: [],
    permissions: { networkOrigins: [], filesystem: [], microphone: false, camera: false, lifecycleScripts: [] },
    platforms: ["darwin-arm64", "linux-x64", "win32-x64"],
    publisher: { id: "example", sourceUrl: "https://github.com/example/my-tool", license: "MIT" },
    dependencies: [],
  };
  const asJson = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
  writeNewPackage(root, [
    { path: "clarkcant.json", contents: asJson(manifest) },
    { path: TOOL_PATH, contents: bytes },
    {
      path: "README.md",
      contents:
        `# ${recipe.name}\n\n${description}\n\nAfter installing this package, open **Saved tools** in ClarkCant and press **Add**\n` +
        "under *From your packages*. The tool arrives without data: you choose what it opens on.\n\n" +
        `Sau khi cài gói, mở **Công cụ đã lưu** trong ClarkCant rồi bấm **Thêm** ở mục *Từ gói đã cài*. Tool không mang theo\n` +
        "dữ liệu: bạn chọn dữ liệu để mở.\n",
    },
    { path: "LICENSE", contents: "MIT\n" },
    {
      path: "package.json",
      contents: asJson(scaffoldPackageJson({ name: npmName(id), manifest: manifest as unknown as PackageManifest, files: ["clarkcant.json", "tools/", "README.md"] })),
    },
  ]);
  return { words: publicWords(recipe), path: TOOL_PATH };
}

/** One check per tool the manifest declares, read the way a node reads it after an install. */
export function savedToolChecks(root: string, manifest: PackageManifest): ConformanceCheck[] {
  if (!manifest.facets.some((facet) => facet.kind === "saved-tools")) return [];
  const read = installedSavedTools({ source: { kind: "local", path: root } });
  const check = (facetId: string, status: ConformanceCheck["status"], detail: string): ConformanceCheck => ({
    id: `schema.savedTool:${facetId}`, group: "schema", name: `the saved tool ${facetId} can be offered`, status, detail,
  });
  if (!read.ok) return [check(manifest.id, "fail", read.message)];
  return [
    ...read.tools.map((tool) => check(tool.facetId, "pass", `${tool.entry} holds "${tool.recipe.name}" and no data`)),
    ...read.problems.map((problem) => check(problem.facetId, "fail", `${problem.entry}: ${problem.message}`)),
  ];
}
