import { z } from "zod";

import { absoluteHostPathProblem, hostPathSegments } from "./host-path.ts";
import { instantSchema } from "./primitives.ts";
import { SECRET_SHAPES } from "./redaction.ts";
import {
  MAX_SAVED_TOOL_FALLBACK,
  MAX_SAVED_TOOL_FILE_BYTES,
  MAX_SAVED_TOOL_FILE_DEPTH,
  MAX_SAVED_TOOL_NAME,
  SAVED_TOOL_FORMAT,
  SAVED_TOOL_SCHEMA_VERSION,
  savedToolProblems,
  savedToolRecipeSchema,
  savedToolRef,
  type SavedToolBlocker,
  type SavedToolImportAnswer,
  type SavedToolRecipe,
} from "./saved-tools.ts";
import { oneLineText } from "./text-rules.ts";

/**
 * One saved tool as one file a person can move to another device.
 *
 * Writing is refused rather than cleaned: a file with a path or a key quietly cut out of it may still say too much, and
 * the person should know what their tool was carrying. Reading trusts nothing: the size is checked before the text is
 * read, the nesting before it is parsed, and the content is held to the same rules as a file being written.
 *
 * The digest says the file is as it was written. It does not say who wrote it: anyone can write a file and a digest for
 * it, so a file that passes is still only data, and opening it grants nothing.
 */

export const savedToolFileSchema = z.strictObject({
  format: z.literal(SAVED_TOOL_FORMAT),
  schemaVersion: z.literal(SAVED_TOOL_SCHEMA_VERSION),
  exportedAt: instantSchema,
  // No `sample` and no `kept`: example rows and what a part showed are the person's own, and a file has no place for them.
  tool: savedToolRecipeSchema.omit({ sample: true, kept: true }),
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/u),
});
export type SavedToolFile = z.infer<typeof savedToolFileSchema>;

/* ------------------------------------------------------------------ *
 * What may not be in a file
 * ------------------------------------------------------------------ */

/** Values fixed by the format, which look like nothing a person wrote: digests, dates and the ids of catalog parts. */
const FIXED_KEYS = new Set(["digest", "catalogDigest", "createdAt", "definitionRef", "components"]);

/** A place whose name promises to run something or to hold markup. A declarative part has none. */
const CODE_KEY = /^(?:on[A-Z]\w*|onclick|onerror|onload|html|innerHTML|srcdoc|script|dangerouslySetInnerHTML|eval)$/u;
const CODE_VALUE: readonly RegExp[] = [
  /<\s*\/?\s*(?:script|iframe|object|embed|style|link|meta|svg|img|form|base|template)\b/iu,
  /\b(?:java|vb)script\s*:/iu,
  /\bdata\s*:\s*[a-z]+\/[a-z0-9.+-]+\s*[;,]/iu,
  /\bon(?:click|error|load|submit|change|input|focus|blur|toggle|mouse\w+|key\w+|pointer\w+|animation\w+)\s*=/iu,
  /(?:^|[^\p{L}\d_])(?:eval|require|import|Function)\s*\(/u,
  /(?:^|[^\p{L}\d_])function\s*\w*\s*\(/u,
  /\)\s*=>\s*[{(\w]/u,
  /[\w$]\s*=>\s*\{/u,
  /^\s*#!/u,
  /\$\{|\$\(\s*[a-z]{2,}/u,
];

const LINK = /(?:\b[a-z][a-z0-9+.-]{1,31}:\/\/|^\s*\/\/)[^\s]/iu;
/** Ids this node gives to its own records: a view, a dataset, a picture, a message, a person, a permission. */
const RECORD_ID =
  /\b(?:act|appr|art|att|bundle|comp|conn|conv|cred|dataset|evi|grt|img|job|mem|msg|node|pin|prin|prj|run|secret|stated|task|winst|wsnap)_(?=[a-z0-9]*\d)[a-z0-9]{6,}/iu;
const REFERENCE_KEY = /(?:Ref|Refs|refs)$/u;

/** An absolute path written on its own or inside a sentence, on any of the three systems, or a home shorthand. */
const PATH_IN_TEXT: readonly RegExp[] = [
  /(?:^|[\s"'“‘(=:,;])\/(?:Users|home|root|etc|var|opt|tmp|private|mnt|srv|media|Volumes|usr|workspace|data|Library|Applications)\/[^\s"'”’)]+/u,
  /(?:^|[^A-Za-z])[A-Za-z]:\\[^\s]/u,
  /\\\\[^\\\s]+\\[^\\\s]/u,
  /\bfile:\/{0,3}[^\s]/iu,
  /(?:^|[\s"'(=])~\/[^\s]/u,
];

function looksLikePath(value: string): boolean {
  if (absoluteHostPathProblem(value) === undefined && hostPathSegments(value).length > 2) return true;
  return PATH_IN_TEXT.some((pattern) => pattern.test(value));
}

const SHAPE_KIND: Readonly<Record<string, SavedToolBlocker["kind"]>> = {
  "home-path": "path",
  "windows-path": "path",
  email: "personal",
  phone: "personal",
};

/** Every reason one string may not travel. The value itself is never in the answer. */
function textBlockers(raw: string): SavedToolBlocker["kind"][] {
  // Compatibility forms of `<`, `:` and letters read the same to a page, so they are read the same here.
  const value = raw.normalize("NFKC");
  const kinds = new Set<SavedToolBlocker["kind"]>();
  if (looksLikePath(value)) kinds.add("path");
  for (const { label, pattern } of SECRET_SHAPES) {
    if (new RegExp(pattern.source, pattern.flags.replace("g", "")).test(value)) kinds.add(SHAPE_KIND[label] ?? "token");
  }
  if (CODE_VALUE.some((pattern) => pattern.test(value))) kinds.add("code");
  if (LINK.test(value) && !kinds.has("path")) kinds.add("link");
  if (RECORD_ID.test(value)) kinds.add("reference");
  return [...kinds];
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The words on a part, for saying where something is: its title or label, or its id when it has neither. */
export function savedToolPartName(section: { sectionId: string; props: Record<string, unknown> }): string {
  for (const key of ["title", "label"]) {
    const value = section.props[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim().slice(0, 120);
  }
  return section.sectionId;
}

/**
 * Everything that keeps a tool from being written to a file.
 *
 * Every string is read, wherever it is, so a part a later layout adds is held to the same rules without being named here.
 */
export function savedToolBlockers(recipe: SavedToolRecipe): SavedToolBlocker[] {
  const found = new Map<string, SavedToolBlocker>();
  const add = (kind: SavedToolBlocker["kind"], where: string): void => {
    found.set(`${kind} ${where}`, { kind, where });
  };
  if (recipe.sample !== undefined) add("sample", recipe.name);

  // A name that is itself the problem must not be repeated as the place of another one.
  const said = (name: string, fallback: string): string => (textBlockers(name).length === 0 ? name : fallback);
  const visit = (value: unknown, where: string, key: string): void => {
    if (typeof value === "string") {
      if (REFERENCE_KEY.test(key) && savedToolRef(value) === undefined) add("reference", where);
      else for (const kind of textBlockers(value)) add(kind, where);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, where, key);
      return;
    }
    if (!record(value)) return;
    for (const [name, item] of Object.entries(value)) {
      if (FIXED_KEYS.has(name)) continue;
      if (CODE_KEY.test(name)) add("code", `${where} › ${name}`);
      // A field name, a unit or a map's keys can carry what a value can.
      for (const kind of textBlockers(name)) add(kind, where);
      visit(item, `${where} › ${said(name, "…")}`, name);
    }
  };

  const { composition, inputs, sample: _sample, ...rest } = recipe;
  for (const [name, value] of Object.entries(rest)) visit(value, name, name);
  for (const input of inputs) visit(input, said(input.label, input.inputId), "input");
  const { sections, ...layout } = composition;
  for (const section of sections) {
    const { definitionRef: _definitionRef, ...content } = section;
    const name = said(savedToolPartName(section), section.sectionId);
    for (const [key, value] of Object.entries(content)) visit(value, name, key);
  }
  for (const [name, value] of Object.entries(layout)) visit(value, name, name);
  return [...found.values()].slice(0, 50);
}

/* ------------------------------------------------------------------ *
 * Reading a file nobody vouches for
 * ------------------------------------------------------------------ */

/** Whether the text nests deeper than a file may, counted without parsing it. */
export function nestsDeeperThan(text: string, limit: number): boolean {
  let depth = 0;
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (quoted) {
      if (unit === 0x5c) index += 1;
      else if (unit === 0x22) quoted = false;
    } else if (unit === 0x22) quoted = true;
    else if (unit === 0x7b || unit === 0x5b) {
      depth += 1;
      if (depth > limit) return true;
    } else if (unit === 0x7d || unit === 0x5d) depth -= 1;
  }
  return false;
}

export type SavedToolFileRead =
  /** `digest` is the file's own, checked against its text: the same for as long as the file is, whatever reads it. */
  | { ok: true; recipe: SavedToolRecipe; digest: string }
  | { ok: false; answer: Exclude<SavedToolImportAnswer, { status: "ok" }> };

const refused = (code: Extract<SavedToolImportAnswer, { status: "refused" }>["code"], fields?: string[]): SavedToolFileRead => ({
  ok: false,
  answer: { status: "refused", code, ...(fields === undefined || fields.length === 0 ? {} : { fields }) },
});

const plainName = oneLineText(MAX_SAVED_TOOL_NAME, true);

/**
 * What an unreadable version still says about itself: its name and its words, when they are plain text that would be
 * allowed in a file. Nothing else in it is read, so nothing in it is guessed at.
 */
export function readUnknownSavedTool(value: unknown): { name?: string; textFallback?: string } {
  if (!record(value)) return {};
  const name = plainName.safeParse(value.name);
  const words = typeof value.textFallback === "string" ? value.textFallback.slice(0, MAX_SAVED_TOOL_FALLBACK) : undefined;
  const lines = words?.split("\n").filter((line) => textBlockers(line).length === 0).join("\n").trim();
  return {
    ...(name.success && textBlockers(name.data).length === 0 ? { name: name.data } : {}),
    ...(lines === undefined || lines === "" ? {} : { textFallback: lines }),
  };
}

/**
 * A tool from a file's text, or why not. `digestOf` is the node's, because a page has no synchronous hash.
 *
 * The checks run from the cheapest to the most trusting, and each one is reached only by a file that passed the last:
 * size, nesting, JSON, format, version, shape, digest, names that lead somewhere, then the content itself.
 */
export function readSavedToolFile(text: string, digestOf: (tool: unknown) => string): SavedToolFileRead {
  if (new TextEncoder().encode(text).length > MAX_SAVED_TOOL_FILE_BYTES) return refused("too-large");
  if (nestsDeeperThan(text, MAX_SAVED_TOOL_FILE_DEPTH)) return refused("too-deep");
  let value: unknown;
  try {
    // An editor may put a byte order mark in front, which a page's decoder drops and `JSON.parse` refuses.
    value = JSON.parse(text.replace(/^\uFEFF/u, ""));
  } catch {
    return refused("not-json");
  }
  if (!record(value) || value.format !== SAVED_TOOL_FORMAT) return refused("not-a-tool");
  const version = value.schemaVersion;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) return refused("not-a-tool");
  if (version > SAVED_TOOL_SCHEMA_VERSION) {
    return { ok: false, answer: { status: "newer-version", schemaVersion: version, ...readUnknownSavedTool(value.tool) } };
  }
  const parsed = savedToolFileSchema.safeParse(value);
  if (!parsed.success) {
    const unknown = parsed.error.issues.flatMap((issue) =>
      issue.code === "unrecognized_keys" ? issue.keys.map((key) => [...issue.path, key].map(String).join(".").slice(0, 120)) : []);
    return unknown.length > 0 ? refused("unknown-fields", unknown.slice(0, 10)) : refused("invalid");
  }
  // Of the value as it came, not as the schema tidied it: a file whose text was changed is changed, however little.
  if (digestOf(value.tool) !== parsed.data.digest) return refused("changed");
  const blockers = savedToolBlockers(parsed.data.tool);
  if (blockers.length > 0) return { ok: false, answer: { status: "unsafe", blockers } };
  if (savedToolProblems(parsed.data.tool).length > 0) return refused("invalid");
  return { ok: true, recipe: parsed.data.tool, digest: parsed.data.digest };
}
