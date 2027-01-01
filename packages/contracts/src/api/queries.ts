import { z } from "zod";

import { artifactLibraryQuerySchema } from "../artifact-library.ts";
import { CAPABILITY_SOURCES } from "../capability-discovery.ts";
import { TIMELINE_PAGE_DEFAULT_LIMIT, TIMELINE_PAGE_MAX_LIMIT } from "../timeline-window.ts";

/**
 * The query parameters the routes read, one object per route. A query value is text on the wire; a number or a flag
 * here says what that text has to spell.
 */

const flag = z.enum(["1"]).optional();
const text = z.string().optional();
const wholeFrom = (min: number) => z.int().min(min).optional();

export const webSessionsEndQuery = z.object({ keep: z.enum(["current"]).optional() });
export const eventsQuery = z.object({
  after: z.string().max(100).optional().describe("The same cursor as Last-Event-ID, for a client that cannot set the header."),
});
export const capabilityGraphQuery = z.object({
  need: z.string().max(500).optional(),
  limit: z.int().min(1).max(100).optional(),
  furthest: z.enum(CAPABILITY_SOURCES).optional(),
});
export const changelogQuery = z.object({ since: z.string().max(40).optional() });
export const timelineQuery = z.object({
  after: wholeFrom(0),
  before: wholeFrom(1),
  window: z.enum(["latest"]).optional(),
  limit: z.int().min(1).max(TIMELINE_PAGE_MAX_LIMIT).default(TIMELINE_PAGE_DEFAULT_LIMIT).optional(),
  instances: z.string().optional().describe("Widget instance ids, separated by commas, to include whatever page they are on"),
});
export const composerQuery = z.object({
  trigger: z.enum(["/", "@"]),
  q: z.string().max(200).optional(),
  conversationId: text,
});
export const imageEditListQuery = z.object({
  conversation: text.describe("Name a conversation or an attachment"),
  attachment: text,
  copies: flag,
});
export const imageEditProviderQuery = z.object({ copies: flag });
export const artifactRangeQuery = z.object({ offset: wholeFrom(0), length: wholeFrom(1) });
export const libraryQuery = z.object(artifactLibraryQuerySchema.shape);
export const savedToolVersionQuery = z.object({ version: wholeFrom(1) });
export const savedToolExportQuery = z.object({ version: wholeFrom(1), withoutSample: flag });
export const savedToolDiffQuery = z.object({ from: z.int().min(1), to: z.int().min(1) });
export const codingRunsQuery = z.object({ conversationId: z.string().min(1).max(128).optional(), limit: wholeFrom(1) });
export const codingRunQuery = z.object({ after: wholeFrom(0), limit: wholeFrom(1) });
export const calendarQuery = z.object({ from: text, to: text });
export const sessionSearchQuery = z.object({ q: z.string() });
export const themeQuery = z.object({ themeRef: text });
export const suggestionsQuery = z.object({ language: z.enum(["en", "vi"]).optional() });
export const sceneChangesQuery = z.object({ after: z.int().min(0) });
export const meshTasksQuery = z.object({ conversationId: z.string() });
export const workQuery = z.object({
  conversationId: text,
  includeFinished: flag,
  finishedWorkId: text.describe("With includeFinished and conversationId, also answer this finished background run"),
});
export const diffStatusQuery = z.object({ includeSelectedPatch: flag, includeChanges: flag });
export const selectedPatchQuery = z.object({ includeReview: flag, sinceReview: z.string().min(1).max(128).optional() });
export const readmeReviewQuery = z.object({ includeGitObservation: flag });
export const connectionCallbackQuery = z.object({ code: text, state: text, error: text });
