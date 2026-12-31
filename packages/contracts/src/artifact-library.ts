import { z } from "zod";

import { artifactAcceptMatches, artifactAcceptSchema, stripBidiControls } from "./artifacts.ts";
import { instantSchema } from "./primitives.ts";

/**
 * The library: what the person and Clark made, in one place, sorted into kinds.
 *
 * A kind is data, never code: its names, one of the host's icons, how an item is recognised as one of its own, how one
 * is opened and how one is made. The host registers the kinds for what it already keeps, and an installed package adds
 * more with a declarative `artifact-kinds` facet, so a new kind needs no change to the host.
 *
 * A declaration grants nothing. Opening and creating go through what the host already does: the item's own place, or a
 * sentence put in the composer for the person to send.
 */

export const ARTIFACT_KIND_SCHEMA_VERSION = 1;

/** The icons the host draws. A kind picks one; it never brings its own drawing. */
export const ARTIFACT_KIND_ICONS = ["document", "canvas", "sheet", "slides", "dashboard", "mini-app", "image", "file"] as const;
export const artifactKindIconSchema = z.enum(ARTIFACT_KIND_ICONS);
export type ArtifactKindIcon = z.infer<typeof artifactKindIconSchema>;

/** One line of a kind's own words, shown as text: no control characters and nothing that reorders how it reads. */
const oneLine = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => !/[\p{Cc}\u2028\u2029]/u.test(value) && stripBidiControls(value) === value, {
      error: "must be one line of plain text",
    });

const bilingual = (max: number) => z.strictObject({ en: oneLine(max), vi: oneLine(max) });
export type ArtifactKindText = z.infer<ReturnType<typeof bilingual>>;

export const artifactKindIdSchema = z
  .string()
  .max(80)
  .regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/, { error: "must be lowercase words joined by '.' or '-'" });

const definitionIdSchema = z.string().min(1).max(160);

/** The chart and figure parts that make a composed surface a dashboard. */
export const DASHBOARD_PART_IDS: readonly string[] = [
  "canvas.metrics@1",
  "canvas.bar@1",
  "canvas.line@1",
  "canvas.area@1",
  "canvas.scatter@1",
  "canvas.donut@1",
];

/**
 * How an item is recognised: a file by its content type, a placed widget by its definition, a saved tool, or a composed
 * surface by the parts it holds. `saved-tool` and `composed` name the host's own things, so only the host's kinds use them.
 */
export const artifactRecogniseRuleSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("file"), mimeTypes: z.array(artifactAcceptSchema).min(1).max(16) }),
  z.strictObject({ type: z.literal("widget"), definitionIds: z.array(definitionIdSchema).min(1).max(16) }),
  z.strictObject({ type: z.literal("saved-tool") }),
  z.strictObject({ type: z.literal("composed"), parts: z.array(definitionIdSchema).min(1).max(16) }),
]);
export type ArtifactRecogniseRule = z.infer<typeof artifactRecogniseRuleSchema>;

/**
 * How an item is opened. `source` opens it where it lives (the conversation holding a widget, the saved tool, the
 * file's preview). `prompt` puts the kind's sentence in the composer with `{title}` replaced, for the person to send.
 */
export const artifactKindOpenSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("source") }),
  z.strictObject({ type: z.literal("prompt"), prompt: bilingual(120) }),
]);
export type ArtifactKindOpen = z.infer<typeof artifactKindOpenSchema>;

/**
 * How one is made: a sentence put in the composer for the person to finish and send. When it names a widget, the tile
 * is offered only while that widget is installed and running here.
 */
export const artifactKindCreateSchema = z.strictObject({
  prompt: bilingual(120),
  widget: definitionIdSchema.optional(),
});
export type ArtifactKindCreate = z.infer<typeof artifactKindCreateSchema>;

export const artifactKindDeclarationSchema = z.strictObject({
  schemaVersion: z.literal(ARTIFACT_KIND_SCHEMA_VERSION),
  id: artifactKindIdSchema,
  names: bilingual(40),
  description: bilingual(80).optional(),
  icon: artifactKindIconSchema,
  recognise: z.array(artifactRecogniseRuleSchema).min(1).max(8),
  open: artifactKindOpenSchema.default({ type: "source" }),
  create: artifactKindCreateSchema.optional(),
});
export type ArtifactKindDeclaration = z.infer<typeof artifactKindDeclarationSchema>;

/** What the host knows about a thing it keeps, which is all a recognition rule may look at. */
export type ArtifactCandidate =
  | { source: "saved-tool" }
  | { source: "file"; mimeType: string }
  | { source: "widget"; definitionId: string }
  | { source: "composed"; parts: readonly string[] };

function ruleMatches(rule: ArtifactRecogniseRule, candidate: ArtifactCandidate): boolean {
  switch (rule.type) {
    case "saved-tool":
      return candidate.source === "saved-tool";
    case "widget":
      return candidate.source === "widget" && rule.definitionIds.includes(candidate.definitionId);
    case "composed":
      return candidate.source === "composed" && candidate.parts.some((part) => rule.parts.includes(part));
    case "file":
      return candidate.source === "file" && artifactAcceptMatches(rule.mimeTypes, candidate.mimeType);
  }
}

/** The kind an item belongs to: the first that recognises it, so the order of the list is the order of precedence. */
export function artifactKindFor(
  kinds: readonly ArtifactKindDeclaration[],
  candidate: ArtifactCandidate,
): ArtifactKindDeclaration | undefined {
  return kinds.find((kind) => kind.recognise.some((rule) => ruleMatches(rule, candidate)));
}

/* ------------------------------------------------------------------ *
 * The list
 * ------------------------------------------------------------------ */

export const ARTIFACT_LIBRARY_LIMITS = Object.freeze({
  /** The most things read from each place the host keeps them. */
  perSource: 500,
  /** The most read from each place when every one is looked at: a search, or ordering by name. */
  searchRows: 2_000,
  /** The most items one answer carries. */
  items: 200,
  queryMaxChars: 120,
  titleMaxChars: 200,
  /** The most bytes of one file a search looks through. */
  searchFileBytes: 256 * 1024,
  /** The most bytes of files one search looks through altogether. */
  searchTotalBytes: 8 * 1024 * 1024,
});

/** How the list is ordered: the most recently changed first, or by title. */
export const ARTIFACT_LIBRARY_SORTS = ["recent", "name"] as const;
export const artifactLibrarySortSchema = z.enum(ARTIFACT_LIBRARY_SORTS);
export type ArtifactLibrarySort = z.infer<typeof artifactLibrarySortSchema>;

const recordIdSchema = z.string().min(1).max(200);

/** Where an item lives, which is how it is opened. */
export const artifactTargetSchema = z.discriminatedUnion("source", [
  z.strictObject({ source: z.literal("saved-tool"), toolId: recordIdSchema }),
  z.strictObject({ source: z.literal("widget"), conversationId: recordIdSchema, instanceId: recordIdSchema }),
  z.strictObject({
    source: z.literal("artifact"),
    artifactId: recordIdSchema,
    mimeType: z.string().min(1).max(160),
    conversationId: recordIdSchema.optional(),
  }),
  z.strictObject({
    source: z.literal("attachment"),
    attachmentId: recordIdSchema,
    mimeType: z.string().min(1).max(160),
    conversationId: recordIdSchema,
  }),
]);
export type ArtifactTarget = z.infer<typeof artifactTargetSchema>;

export const artifactLibraryItemSchema = z.strictObject({
  itemId: z.string().min(1).max(260),
  kindId: artifactKindIdSchema,
  title: z.string().min(1).max(ARTIFACT_LIBRARY_LIMITS.titleMaxChars),
  updatedAt: instantSchema,
  sizeBytes: z.int().nonnegative().optional(),
  version: z.int().positive().optional(),
  target: artifactTargetSchema,
  /** Set on a search result whose title does not hold the words, only what is inside it. */
  matched: z.literal("content").optional(),
});
export type ArtifactLibraryItem = z.infer<typeof artifactLibraryItemSchema>;

/** A kind as the library shows it: how many items it has, and `create` only when one can be made here now. */
export const artifactLibraryKindSchema = z.strictObject({
  id: artifactKindIdSchema,
  names: bilingual(40),
  description: bilingual(80).optional(),
  icon: artifactKindIconSchema,
  open: artifactKindOpenSchema,
  create: z.strictObject({ prompt: bilingual(120) }).optional(),
  count: z.int().nonnegative(),
});
export type ArtifactLibraryKind = z.infer<typeof artifactLibraryKindSchema>;

/** Why a package's kind was left out, so an interface can say it in the person's language. */
export const ARTIFACT_KIND_PROBLEM_CODES = [
  "unreadable",
  "too-large",
  "not-json",
  "invalid",
  "id-mismatch",
  "saved-tool",
  "composed",
  "foreign-widget",
  "wildcard-type",
  "create-without-widget",
  "create-foreign-widget",
  "duplicate",
] as const;
export const artifactKindProblemCodeSchema = z.enum(ARTIFACT_KIND_PROBLEM_CODES);
export type ArtifactKindProblemCode = z.infer<typeof artifactKindProblemCodeSchema>;

export const artifactKindProblemSchema = z.strictObject({
  packageId: z.string(),
  code: artifactKindProblemCodeSchema,
  /** The kind's id as the package's manifest names it. */
  kindId: z.string(),
  /** The detail, for the person who builds the package. */
  message: z.string(),
});
export type ArtifactKindProblem = z.infer<typeof artifactKindProblemSchema>;

export const artifactLibraryResponseSchema = z.strictObject({
  kinds: z.array(artifactLibraryKindSchema),
  items: z.array(artifactLibraryItemSchema).max(ARTIFACT_LIBRARY_LIMITS.items),
  /** How many items match the search across every kind. */
  total: z.int().nonnegative(),
  /** Whether items were left out of this answer. */
  truncated: z.boolean(),
  /** Whether the search skipped some of what is inside a file because it is too large. */
  contentPartial: z.boolean(),
  /** Kinds a package declares that were left out, and why. */
  problems: z.array(artifactKindProblemSchema),
});
export type ArtifactLibraryResponse = z.infer<typeof artifactLibraryResponseSchema>;

export const artifactLibraryQuerySchema = z.strictObject({
  q: z.string().max(ARTIFACT_LIBRARY_LIMITS.queryMaxChars).optional(),
  kind: artifactKindIdSchema.optional(),
  sort: artifactLibrarySortSchema.optional(),
});
export type ArtifactLibraryQuery = z.infer<typeof artifactLibraryQuerySchema>;
