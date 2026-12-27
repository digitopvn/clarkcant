import { createHash } from "node:crypto";

import {
  type AppIntentLocale,
  type CompositionDocument,
  type CompositionPeriod,
  type CompiledSection,
  type CompositionSection,
  type Instant,
  type PeriodRange,
  type SurfaceCompositionSpec,
  type Principal,
  bucketKeyOf,
  countsByBucket,
  currentPart,
  addDaysIso,
  donutSlices,
  isIsoDate,
  localTimeToUtc,
  periodRange,
  summariseSeries,
} from "@clarkcant/contracts";
import {
  type CalendarEventRecord,
  type Database,
  type LocalImageRecord,
  allRows,
  deleteCalendarEvent,
  deleteLocalImage,
  getCalendarEvent,
  getLocalImage,
  insertCalendarEvent,
  insertLocalImage,
  listLocalImages,
  listCalendarEvents,
  updateCalendarEvent,
  upsertDataset,
} from "@clarkcant/storage";

import { ALLOWED_IMAGE_TYPES, detectImageFormat, writeBlob } from "./blobs.ts";
import { hostText } from "./host-text.ts";
import { statedLayoutRows } from "./stated-data.ts";

/**
 * Local data for composed surfaces.
 *
 * Everything here is derived from this node's own records: tasks and runs in SQLite, calendar
 * events the user typed, images the user imported. There is no sample data, no plausible default,
 * and no placeholder row — when the store is empty the surface shows an empty state with an
 * affordance to create something, because an overview that fills itself in with invented numbers
 * is worse than one that says it has nothing to show.
 *
 * Two definitions are load-bearing and are stated once, here:
 *
 * - **completed** means `state = 'succeeded'`, and its timestamp is `updated_at`. There is no
 *   `completed_at` column, and inventing one from `created_at` would report work as finished when
 *   it was started.
 * - **pending** means any non-terminal state. Failed and cancelled tasks are counted separately
 *   and are never folded into either figure.
 */

export const TERMINAL_TASK_STATES = ["succeeded", "failed", "cancelled"] as const;

/** Every payload a composed surface can reference, by kind. */
export type MiniAppDataRef = string;

export interface MiniAppDataDeps {
  db: Database;
  nodeId: string;
  /** Where imported image bytes live. Under the node's own data directory. */
  dataDir: string;
  now: () => Instant;
  newId: (prefix: string) => string;
}

/* ------------------------------------------------------------------ *
 * Task metrics
 * ------------------------------------------------------------------ */

export interface TaskMetric {
  id: "completed" | "pending" | "failed" | "created";
  label: string;
  value: number;
  unit: string;
  hint: string;
}

export interface TaskMetricsResult {
  range: PeriodRange;
  metrics: TaskMetric[];
  /** Rows for the metrics renderer: one per tile. */
  rows: Record<string, unknown>[];
  /** Rows for a donut over task outcomes, with the zero-total case already decided. */
  outcomeRows: Record<string, unknown>[];
  trendRows: Record<string, unknown>[];
  provenance: {
    nodeId: string;
    timezone: string;
    period: CompositionPeriod;
    from: string;
    to: string;
    /** Digest of the rows the figures were computed from, so a number can be traced to a read. */
    queryRevision: string;
    definitions: { completedAt: string; pending: string };
  };
}

interface TaskRow {
  state: string;
  created_at: string;
  updated_at: string;
  conversation_id: string;
}

/**
 * Compute the figures a period covers.
 *
 * The rows are read once and bucketed in memory. A local node's task table is small, and doing the
 * bucketing in SQL would mean writing the timezone arithmetic a second time in a place that cannot
 * be unit tested without a database.
 */
export function taskMetricsForRange(
  deps: Pick<MiniAppDataDeps, "db" | "nodeId" | "now">,
  /** `locale` is the language the tiles' labels and hints are written in; Vietnamese when absent. */
  input: { period: CompositionPeriod; timezone: string; reference?: Date; locale?: AppIntentLocale },
): TaskMetricsResult {
  const say = hostText(input.locale).miniApp;
  const range = periodRange(input.period, input.reference ?? new Date(deps.now()), input.timezone);
  const rows = allRows<TaskRow>(
    deps.db,
    "SELECT state, created_at, updated_at, conversation_id FROM tasks WHERE home_node_id = ?",
    deps.nodeId,
  );

  const inRange = (instant: string): boolean => {
    const at = new Date(instant).getTime();
    return Number.isFinite(at) && at >= new Date(range.from).getTime() && at < new Date(range.to).getTime();
  };

  let completed = 0;
  let failed = 0;
  let created = 0;
  const createdInstants: string[] = [];
  const completedInstants: string[] = [];

  for (const row of rows) {
    if (inRange(row.created_at)) {
      created += 1;
      createdInstants.push(row.created_at);
    }
    if (row.state === "succeeded" && inRange(row.updated_at)) {
      completed += 1;
      completedInstants.push(row.updated_at);
    }
    if (!TERMINAL_TASK_STATES.includes(row.state as (typeof TERMINAL_TASK_STATES)[number])) {
      // Pending is a current-state count, not a per-period one: work that is still open is open
      // regardless of when it started.
    }
    if (row.state === "failed" && inRange(row.updated_at)) failed += 1;
  }

  const pending = rows.filter(
    (row) => !TERMINAL_TASK_STATES.includes(row.state as (typeof TERMINAL_TASK_STATES)[number]),
  ).length;
  const cancelled = rows.filter((row) => row.state === "cancelled" && inRange(row.updated_at)).length;

  const metrics: TaskMetric[] = [
    { id: "completed", ...say.metrics.completed, value: completed, unit: "task" },
    { id: "pending", ...say.metrics.pending, value: pending, unit: "task" },
    { id: "failed", ...say.metrics.failed, value: failed, unit: "task" },
    { id: "created", ...say.metrics.created, value: created, unit: "task" },
  ];

  const trendCounts = {
    created: countsByBucket(range, createdInstants),
    completed: countsByBucket(range, completedInstants),
  };

  const trendRows = range.buckets.map((bucket, index) => ({
    bucket: bucket.key,
    label: bucket.label,
    created: trendCounts.created[index]?.value ?? 0,
    completed: trendCounts.completed[index]?.value ?? 0,
  }));

  const outcomeEntries = [
    { label: say.outcomes.completed, value: completed },
    { label: say.outcomes.failed, value: failed },
    { label: say.outcomes.cancelled, value: cancelled },
  ];
  const slices = donutSlices(outcomeEntries);
  const outcomeRows = slices.ok
    ? slices.slices.map((slice) => ({ label: slice.label, value: slice.value, share: slice.share }))
    : [];

  return {
    range,
    metrics,
    rows: metrics.map((metric) => ({
      id: metric.id,
      label: metric.label,
      value: metric.value,
      unit: metric.unit,
      hint: metric.hint,
    })),
    outcomeRows,
    trendRows,
    provenance: {
      nodeId: deps.nodeId,
      timezone: input.timezone,
      period: input.period,
      from: range.from,
      to: range.to,
      queryRevision: digestOf(rows),
      definitions: say.definitions,
    },
  };
}

function digestOf(rows: readonly TaskRow[]): string {
  const canonical = rows
    .map((row) => `${row.state}|${row.created_at}|${row.updated_at}|${row.conversation_id}`)
    .sort()
    .join("\n");
  return `sha256:${createHash("sha256").update(canonical).digest("hex").slice(0, 32)}`;
}

/** Trend summary, so a renderer can decide its own empty/stale wording from one place. */
export function trendSummary(result: TaskMetricsResult): ReturnType<typeof summariseSeries> {
  return summariseSeries(result.trendRows.map((row) => Number(row.completed ?? 0)));
}

/* ------------------------------------------------------------------ *
 * Local calendar
 * ------------------------------------------------------------------ */

export const MAX_EVENT_TITLE = 200;

export type CalendarValidation =
  | {
      ok: true;
      title: string;
      startsAt: string;
      endsAt: string;
      timezone: string;
      /** Present on an all-day event: its first date and the day after its last. */
      allDay?: { startDate: string; endDate: string };
    }
  | { ok: false; code: "INVALID_TITLE" | "INVALID_RANGE" | "INVALID_TIMEZONE" | "INVALID_INSTANT" | "INVALID_DATE"; message: string };

/**
 * Validate a local event.
 *
 * An end before the start is refused rather than swapped: the two timestamps came from somewhere,
 * and silently reordering them hides the bug that produced them. An unknown timezone is refused
 * too, because `Intl` falling back to UTC would move every event in the month view.
 *
 * An all-day event (`allDay: true`) is given as dates, `startDate` and optionally `endDate`, the day after its last day
 * as iCalendar writes it; one day when it is left out. Its instants are midnight in its timezone, so a range query
 * finds it, but what it is on is the dates, which do not move with the timezone it is looked at in.
 */
export function validateLocalEvent(input: {
  title: unknown;
  startsAt: unknown;
  endsAt: unknown;
  timezone: unknown;
  allDay?: unknown;
  startDate?: unknown;
  endDate?: unknown;
}): CalendarValidation {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (title.length === 0 || title.length > MAX_EVENT_TITLE) {
    return {
      ok: false,
      code: "INVALID_TITLE",
      message: `an event title must be 1–${MAX_EVENT_TITLE} characters`,
    };
  }
  const timezone = typeof input.timezone === "string" ? input.timezone : "";
  if (!isKnownTimezone(timezone)) {
    return { ok: false, code: "INVALID_TIMEZONE", message: `"${timezone}" is not a timezone this node knows` };
  }
  if (input.allDay !== undefined && typeof input.allDay !== "boolean") {
    return { ok: false, code: "INVALID_DATE", message: "allDay is true or false" };
  }
  if (input.allDay === true) {
    if (!isIsoDate(input.startDate)) {
      return { ok: false, code: "INVALID_DATE", message: "an all-day event needs startDate, a date in YYYY-MM-DD form" };
    }
    const startDate = input.startDate;
    if (input.endDate !== undefined && !isIsoDate(input.endDate)) {
      return { ok: false, code: "INVALID_DATE", message: "endDate is a date in YYYY-MM-DD form, the day after the last day" };
    }
    const endDate = input.endDate ?? addDaysIso(startDate, 1);
    if (endDate <= startDate) {
      return { ok: false, code: "INVALID_RANGE", message: "an all-day event's endDate is the day after its last day, so it is after startDate" };
    }
    const midnight = (date: string): string => {
      const [year, month, day] = date.split("-").map((part) => Number.parseInt(part, 10));
      return localTimeToUtc(year ?? 1970, month ?? 1, day ?? 1, timezone).toISOString();
    };
    return { ok: true, title, startsAt: midnight(startDate), endsAt: midnight(endDate), timezone, allDay: { startDate, endDate } };
  }
  const startsAt = typeof input.startsAt === "string" ? input.startsAt : "";
  const endsAt = typeof input.endsAt === "string" ? input.endsAt : "";
  const startMs = Date.parse(startsAt);
  const endMs = Date.parse(endsAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return { ok: false, code: "INVALID_INSTANT", message: "start and end must be ISO instants" };
  }
  if (endMs <= startMs) {
    return { ok: false, code: "INVALID_RANGE", message: "an event must end after it starts" };
  }
  return { ok: true, title, startsAt: new Date(startMs).toISOString(), endsAt: new Date(endMs).toISOString(), timezone };
}

const timezoneCache = new Map<string, boolean>();

export function isKnownTimezone(timezone: string): boolean {
  if (timezone.length === 0 || timezone.length > 60) return false;
  const cached = timezoneCache.get(timezone);
  if (cached !== undefined) return cached;
  let known: boolean;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    known = true;
  } catch {
    known = false;
  }
  timezoneCache.set(timezone, known);
  return known;
}

/** The local calendar day an instant falls on, in the event's own timezone. */
export function localDateOf(instant: string, timezone: string): string {
  const at = new Date(instant);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
  return parts;
}

export function createLocalEvent(
  deps: MiniAppDataDeps,
  input: {
    principalId: Principal["principalId"];
    title: unknown;
    startsAt: unknown;
    endsAt: unknown;
    timezone: unknown;
    allDay?: unknown;
    startDate?: unknown;
    endDate?: unknown;
  },
): { ok: true; event: CalendarEventRecord } | { ok: false; code: string; message: string } {
  const validated = validateLocalEvent(input);
  if (!validated.ok) return validated;

  const at = deps.now();
  const event: CalendarEventRecord = {
    eventId: deps.newId("cevt"),
    ownerPrincipalId: input.principalId,
    nodeId: deps.nodeId,
    ...eventTiming(validated),
    createdAt: at,
    updatedAt: at,
  };
  insertCalendarEvent(deps.db, event);
  return { ok: true, event };
}

export function updateLocalEvent(
  deps: MiniAppDataDeps,
  input: {
    principalId: Principal["principalId"];
    eventId: string;
    title: unknown;
    startsAt: unknown;
    endsAt: unknown;
    timezone: unknown;
    allDay?: unknown;
    startDate?: unknown;
    endDate?: unknown;
  },
): { ok: true; event: CalendarEventRecord } | { ok: false; code: string; message: string } {
  const existing = getCalendarEvent(deps.db, input.eventId, input.principalId);
  if (existing === undefined) {
    // Reported as absent rather than forbidden: telling one principal that another principal's
    // event exists is itself a disclosure.
    return { ok: false, code: "EVENT_NOT_FOUND", message: "that event is not on this principal's calendar" };
  }
  const validated = validateLocalEvent(input);
  if (!validated.ok) return validated;

  // The timing is replaced whole, so an event that stops being all-day loses its dates rather than keeping stale ones.
  const { allDay: _allDay, startDate: _startDate, endDate: _endDate, ...rest } = existing;
  const event: CalendarEventRecord = {
    ...rest,
    ...eventTiming(validated),
    updatedAt: deps.now(),
  };
  const changed = updateCalendarEvent(deps.db, event);
  if (!changed) {
    return { ok: false, code: "EVENT_NOT_FOUND", message: "that event is no longer on this principal's calendar" };
  }
  return { ok: true, event };
}

/** The fields a validated event sets on its record: title, instants, timezone, the day it starts, and its dates if all-day. */
function eventTiming(
  validated: Extract<CalendarValidation, { ok: true }>,
): Pick<CalendarEventRecord, "title" | "startsAt" | "endsAt" | "timezone" | "localDate" | "allDay" | "startDate" | "endDate"> {
  return {
    title: validated.title,
    startsAt: validated.startsAt,
    endsAt: validated.endsAt,
    timezone: validated.timezone,
    localDate: validated.allDay?.startDate ?? localDateOf(validated.startsAt, validated.timezone),
    ...(validated.allDay === undefined
      ? {}
      : { allDay: true as const, startDate: validated.allDay.startDate, endDate: validated.allDay.endDate }),
  };
}

export function removeLocalEvent(
  deps: MiniAppDataDeps,
  input: { principalId: Principal["principalId"]; eventId: string },
): { ok: true } | { ok: false; code: "EVENT_NOT_FOUND"; message: string } {
  const removed = deleteCalendarEvent(deps.db, input.eventId, input.principalId, deps.now());
  return removed
    ? { ok: true }
    : { ok: false, code: "EVENT_NOT_FOUND", message: "that event is not on this principal's calendar" };
}

/** The widest gap between two timezones' clocks, UTC-12 to UTC+14, so a query this much wider misses no all-day event. */
const ZONE_SPREAD_MS = 26 * 3_600_000;

/**
 * Calendar rows for the range, in the shape the calendar renderer draws.
 *
 * An all-day event is stored with its instants at midnight in the timezone it was written in, but it is on its dates
 * wherever it is looked at. Its instants can therefore sit up to a day either side of the range's own midnights, so the
 * query is widened by the spread of timezones, and what it returns is then kept by dates for an all-day event and by
 * instants for a timed one, exactly as the range says.
 */
export function calendarRowsForRange(
  deps: MiniAppDataDeps,
  input: { principalId: Principal["principalId"]; range: PeriodRange },
): Record<string, unknown>[] {
  const { range } = input;
  const events = listCalendarEvents(deps.db, {
    principalId: input.principalId,
    from: new Date(Date.parse(range.from) - ZONE_SPREAD_MS).toISOString(),
    to: new Date(Date.parse(range.to) + ZONE_SPREAD_MS).toISOString(),
    limit: 500,
  }).filter((event) =>
    event.allDay === true && event.startDate !== undefined && event.endDate !== undefined
      ? // The end date is the day after the last one.
        event.startDate <= range.endDate && event.endDate > range.startDate
      : event.startsAt <= range.to && event.endsAt >= range.from,
  );
  return events.map((event) => ({
    eventId: event.eventId,
    date: event.localDate,
    title: event.title,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    timezone: event.timezone,
    // An all-day event is drawn from its dates, which do not move with the timezone it is looked at in.
    ...(event.allDay === true ? { allDay: true, startDate: event.startDate, endDate: event.endDate } : {}),
    /** Labelled so the UI can say plainly that this is a local record. */
    source: "local" as const,
  }));
}

/* ------------------------------------------------------------------ *
 * Imported images
 * ------------------------------------------------------------------ */

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_DIMENSION = 8192;
/**
 * Raster only. An SVG or an HTML file served as an image is a script, not a picture.
 *
 * Owned by `blobs.ts`, which is where the bytes are read: the importer and the attachment path must
 * not disagree about which formats exist.
 */
export { ALLOWED_IMAGE_TYPES };

export type ImageSniff =
  | { ok: true; mimeType: (typeof ALLOWED_IMAGE_TYPES)[number]; width: number | undefined; height: number | undefined }
  | { ok: false; code: "IMAGE_TOO_LARGE" | "IMAGE_TYPE_NOT_ALLOWED" | "IMAGE_TYPE_MISMATCH" | "IMAGE_UNREADABLE"; message: string };

/**
 * Identify an image from its own bytes.
 *
 * The declared MIME type is not trusted and the extension is not consulted, because both are
 * chosen by whoever supplied the file. The magic bytes decide, and the declared type has to agree
 * with them afterwards: a PNG declared as `text/html` is refused rather than served with a
 * content type that would let a browser interpret it as a document.
 */
export function sniffImage(bytes: Uint8Array, declaredType: string): ImageSniff {
  if (bytes.byteLength === 0) {
    return { ok: false, code: "IMAGE_UNREADABLE", message: "the file is empty" };
  }
  if (bytes.byteLength > MAX_IMAGE_BYTES) {
    return {
      ok: false,
      code: "IMAGE_TOO_LARGE",
      message: `the file is ${bytes.byteLength} bytes, over the ${MAX_IMAGE_BYTES}-byte image ceiling`,
    };
  }

  const detected = detectImageFormat(bytes);
  if (detected === undefined) {
    return {
      ok: false,
      code: "IMAGE_TYPE_NOT_ALLOWED",
      message: "the file is not a PNG, JPEG, WebP or GIF image",
    };
  }
  if (declaredType !== "" && declaredType !== detected.mimeType) {
    return {
      ok: false,
      code: "IMAGE_TYPE_MISMATCH",
      message: `the file is a ${detected.mimeType} but was declared as ${declaredType}`,
    };
  }
  if (
    detected.width !== undefined &&
    detected.height !== undefined &&
    (detected.width > MAX_IMAGE_DIMENSION || detected.height > MAX_IMAGE_DIMENSION)
  ) {
    return {
      ok: false,
      code: "IMAGE_UNREADABLE",
      message: `the image is ${detected.width}×${detected.height}, over the ${MAX_IMAGE_DIMENSION}-pixel ceiling`,
    };
  }
  return { ok: true, mimeType: detected.mimeType, width: detected.width, height: detected.height };
}


export interface ImportImageInput {
  principalId: Principal["principalId"];
  bytes: Uint8Array;
  declaredMimeType: string;
  altText: unknown;
  /** Original file name, stored nowhere: it is only used to reject obvious mismatches in a message. */
  filename?: string;
}

export type ImageRejectionCode =
  | "IMAGE_TOO_LARGE"
  | "IMAGE_TYPE_NOT_ALLOWED"
  | "IMAGE_TYPE_MISMATCH"
  | "IMAGE_UNREADABLE"
  | "IMAGE_ALT_REQUIRED";

export type ImportImageResult =
  | { ok: true; image: LocalImageRecord }
  | { ok: false; code: ImageRejectionCode; message: string };

/**
 * Import an image into the node's approved store.
 *
 * Alt text is mandatory. An image without a description is unreadable to a screen reader and to
 * anyone using the text alternative of a snapshot, and making it optional would mean the
 * accessibility path silently degrades exactly when the image matters most.
 */
export function importLocalImage(deps: MiniAppDataDeps, input: ImportImageInput): ImportImageResult {
  const altText = typeof input.altText === "string" ? input.altText.trim() : "";
  if (altText.length === 0 || altText.length > 300) {
    return { ok: false, code: "IMAGE_ALT_REQUIRED", message: "an imported image needs alt text of 1–300 characters" };
  }

  const sniffed = sniffImage(input.bytes, input.declaredMimeType);
  if (!sniffed.ok) return sniffed;

  // One writer for every blob this node keeps: content-addressed name, `mode: 0o600`, under the
  // node's blob directory. The extension comes from the sniffed type, never from the file name.
  const written = writeBlob({
    dataDir: deps.dataDir,
    bytes: input.bytes,
    extension: sniffed.mimeType === "image/jpeg" ? "jpg" : sniffed.mimeType.split("/")[1] ?? "bin",
  });

  const image: LocalImageRecord = {
    imageId: deps.newId("img"),
    ownerPrincipalId: input.principalId,
    nodeId: deps.nodeId,
    artifactId: deps.newId("art"),
    mimeType: sniffed.mimeType,
    byteSize: input.bytes.byteLength,
    width: sniffed.width,
    height: sniffed.height,
    digest: written.digest,
    altText,
    blobPath: written.blobPath,
    createdAt: deps.now(),
  };
  insertLocalImage(deps.db, image);
  return { ok: true, image };
}

export function readLocalImage(
  deps: MiniAppDataDeps,
  input: { principalId: Principal["principalId"]; imageId: string },
): LocalImageRecord | undefined {
  return getLocalImage(deps.db, input.imageId, input.principalId);
}

export function removeLocalImage(
  deps: MiniAppDataDeps,
  input: { principalId: Principal["principalId"]; imageId: string },
): boolean {
  return deleteLocalImage(deps.db, input.imageId, input.principalId, deps.now());
}

/* ------------------------------------------------------------------ *
 * Dataset publication
 * ------------------------------------------------------------------ */

/**
 * Dataset ids are per principal.
 *
 * A derived dataset is addressed by an opaque reference, and two people on one node would
 * otherwise generate the same id for the same week and overwrite each other's ownership.
 */
export function derivedDatasetId(principalId: string, kind: string, range: PeriodRange): string {
  const owner = createHash("sha256").update(principalId).digest("hex").slice(0, 8);
  return `ds_${kind}_${owner}_${range.period}_${range.startDate}`;
}

export interface PublishedMiniAppData {
  range: PeriodRange;
  metricsRef: string;
  trendRef: string;
  outcomeRef: string;
  calendarRef: string;
  metrics: TaskMetricsResult;
  calendarRows: Record<string, unknown>[];
  imageRefs: { imageId: string; altText: string }[];
  /**
   * The pictures a gallery or carousel in a composed surface shows: this person's imported images, newest first, as many
   * as the largest set the catalog draws. The same references `/images` serves, read rather than invented.
   */
  pictureRefs: { imageId: string; altText: string }[];
}

/** The most pictures a composed gallery holds; a carousel takes the newest of them up to its own limit. */
export const MAX_COMPOSED_PICTURES = 48;

/**
 * Publish the datasets a composed surface references, and return their references.
 *
 * The rows are written into the `datasets` table so a live render resolves them the same way every
 * other widget does, and they are also returned so the snapshot bundle can materialise exactly
 * what was published. Reusing one read for both is what keeps the snapshot and the live view from
 * disagreeing at capture time.
 */
export function publishMiniAppData(
  deps: MiniAppDataDeps,
  input: {
    principalId: Principal["principalId"];
    period: CompositionPeriod;
    timezone: string;
    reference?: Date;
    /** The language the published labels are written in, the reader's; Vietnamese when absent. */
    locale?: AppIntentLocale;
  },
): PublishedMiniAppData {
  const metrics = taskMetricsForRange(deps, {
    period: input.period,
    timezone: input.timezone,
    ...(input.reference === undefined ? {} : { reference: input.reference }),
    ...(input.locale === undefined ? {} : { locale: input.locale }),
  });
  const calendarRows = calendarRowsForRange(deps, { principalId: input.principalId, range: metrics.range });

  const metricsRef = derivedDatasetId(input.principalId, "metrics", metrics.range);
  const trendRef = derivedDatasetId(input.principalId, "trend", metrics.range);
  const outcomeRef = derivedDatasetId(input.principalId, "outcome", metrics.range);
  const calendarRef = derivedDatasetId(input.principalId, "calendar", metrics.range);

  const publishedAt = deps.now();
  const publish = (datasetId: string, rows: Record<string, unknown>[]): void => {
    upsertDataset(deps.db, {
      datasetId,
      originNodeId: deps.nodeId,
      rowCount: rows.length,
      freshness: "live",
      updatedAt: publishedAt,
      document: { rows },
      ownerPrincipalId: input.principalId,
    });
  };

  publish(metricsRef, metrics.rows);
  publish(trendRef, metrics.trendRows);
  publish(outcomeRef, metrics.outcomeRows);
  publish(calendarRef, calendarRows);

  // The newest imported image, because "the picture in this overview" means the one the user just
  // brought in. Read rather than uploaded: a composed surface never invents an image, and an empty
  // list is what makes the region optional-by-data instead of a placeholder box.
  const pictureRefs = listLocalImages(deps.db, input.principalId, MAX_COMPOSED_PICTURES).map((image) => ({
    imageId: image.imageId,
    altText: image.altText,
  }));
  const imageRefs = pictureRefs.slice(0, 1);

  return {
    range: metrics.range,
    metricsRef,
    trendRef,
    outcomeRef,
    calendarRef,
    metrics,
    calendarRows,
    imageRefs,
    pictureRefs,
  };
}

export interface LiveSectionResolution {
  sections: CompiledSection[];
  availability: Record<string, RegionAvailabilityKind>;
  /** Published once, on the first request for the node's task or calendar data. */
  published: PublishedMiniAppData;
  period: CompositionPeriod;
  timezone: string;
  /** Whether any part reads records that change by themselves, so reading the view again can show something else. */
  followsRecords: boolean;
}

/**
 * Whether a part is drawn from the node's task and calendar records as they are when it is read. Everything else is what
 * the view was composed with, or changes only when somebody changes it.
 */
function readsCurrentRecords(part: CompositionSection): boolean {
  if (part.rowsFrom !== undefined) return false;
  if (part.slot === "metrics" || part.slot === "calendar") return true;
  if (part.slot !== "trend" && part.slot !== "table" && part.slot !== "area" && part.slot !== "scatter") return false;
  return part.props.datasetRef === `inline:${part.slot}:week` || part.props.datasetRef === `inline:${part.slot}:month`;
}

/** How a region resolved for a live read. Mirrors what the client draws. */
export type RegionAvailabilityKind = "live" | "cached" | "missing" | "denied";

/** The live view and the model's description must read the same days after a filter change. */
export function livePeriodOf(initial: SurfaceCompositionSpec["initialState"], state: Record<string, unknown>): { period: CompositionPeriod; timezone: string } {
  const period = state.period === "week" || state.period === "month" ? state.period : initial.period;
  const timezone = typeof state.timezone === "string" && state.timezone !== "" ? state.timezone : initial.timezone;
  return { period, timezone };
}

/**
 * Resolve the rows a live composed surface shows right now.
 *
 * One read path for both the live surface and the snapshot: the live read fills `rows` from current
 * records, and the snapshot bundle carries the rows that were filled when it was captured. The
 * client draws the same shape either way, which is what keeps a snapshot render from needing a
 * second code path that can drift.
 */
export function resolveLiveSections(
  deps: MiniAppDataDeps,
  input: {
    principalId: Principal["principalId"];
    composition: SurfaceCompositionSpec;
    state: Record<string, unknown>;
    /** The surface's own rows as they are now, when it has tables and they could be read. */
    data?: CompositionDocument;
    /** The reader's interface language, for the labels the fresh rows carry. */
    locale?: AppIntentLocale;
  },
): LiveSectionResolution {
  const { period, timezone } = livePeriodOf(input.composition.initialState, input.state);

  // A surface backed by its own document needs neither the original datasets nor fresh task and
  // calendar rows. Share each read across the parts that actually use it, only for this response.
  const { principalId, locale } = input;
  let published: PublishedMiniAppData | undefined;
  const readPublished = () => (published ??= publishMiniAppData(deps, {
    principalId,
    period,
    timezone,
    ...(locale === undefined ? {} : { locale }),
  }));
  let saved: ReturnType<typeof statedLayoutRows> | undefined;
  const readSaved = () => (saved ??= statedLayoutRows(deps.db, principalId, input.composition));
  const availability: Record<string, RegionAvailabilityKind> = {};
  const sections: CompiledSection[] = input.composition.sections.map((section) => {
    // The part as it is drawn now decides what it is given; the section itself stays as it was composed, so a client
    // that takes a change back has the part it goes back to.
    const part = currentPart(section, input.data);
    if (part.rowsFrom !== undefined) {
      availability[section.sectionId] = input.data === undefined ? "missing" : "cached";
      return section;
    }
    const { rows, state: availabilityState } = rowsForSlot(part, readPublished, deps, principalId, readSaved);
    availability[section.sectionId] = availabilityState;
    return {
      ...section,
      ...(rows === undefined ? {} : { rows }),
    };
  });

  const followsRecords = input.composition.sections.some((section) => readsCurrentRecords(currentPart(section, input.data)));
  return {
    sections, availability, period, timezone, followsRecords,
    get published() { return readPublished(); },
  };
}

function rowsForSlot(
  section: CompositionSection,
  readPublished: () => PublishedMiniAppData,
  deps: MiniAppDataDeps,
  principalId: Principal["principalId"],
  readSaved: () => ReadonlyMap<string, Record<string, unknown>[] | undefined>,
): { rows: Record<string, unknown>[] | undefined; state: RegionAvailabilityKind } {
  switch (section.slot) {
    case "metrics": {
      const rows = readPublished().metrics.rows;
      return { rows, state: rows.length === 0 ? "missing" : "live" };
    }
    case "trend":
    case "table":
    case "area":
    case "scatter": {
      const ref = section.props.datasetRef;
      if (typeof ref !== "string" || section.dataRefs.length !== 1 || section.dataRefs[0] !== ref) {
        return { rows: undefined, state: "missing" };
      }
      if (ref !== `inline:${section.slot}:week` && ref !== `inline:${section.slot}:month`) {
        const rows = readSaved().get(ref);
        return { rows, state: rows === undefined ? "missing" : "cached" };
      }
      const rows = readPublished().metrics.trendRows;
      return {
        rows,
        state: rows.every((row) => Number(row.completed ?? 0) + Number(row.created ?? 0) === 0)
          ? "missing"
          : "live",
      };
    }
    case "calendar": {
      const rows = readPublished().calendarRows;
      return { rows, state: rows.length === 0 ? "missing" : "live" };
    }
    case "image": {
      // An image reference that no longer resolves is reported as missing rather than drawn as a
      // broken picture, and the alt text stays part of the section so it can still be read.
      const imageRef = section.props.imageRef;
      if (typeof imageRef !== "string" || imageRef === "") return { rows: undefined, state: "missing" };
      const image = getLocalImage(deps.db, imageRef, principalId);
      return { rows: undefined, state: image === undefined ? "missing" : "live" };
    }
    case "pictures": {
      // Keep the original graph indices and descriptions in props. Only the materialised rows reflect removal.
      // A saved picture can be much older than the newest imports offered when composing a new layout.
      const refs = Array.isArray(section.props.imageRefs) ? section.props.imageRefs : [];
      const rows = refs.flatMap((ref: unknown) => {
        if (typeof ref !== "string" || ref === "") return [];
        const image = getLocalImage(deps.db, ref, principalId);
        return image === undefined ? [] : [{ imageId: image.imageId, altText: image.altText }];
      });
      return { rows, state: rows.length ? "live" : "missing" };
    }
    default:
      return { rows: undefined, state: "live" };
  }
}

/** Where a local day starts, exposed so a caller can build a range without duplicating the math. */
export function dayStartUtc(date: { year: number; month: number; day: number }, timezone: string): string {
  return localTimeToUtc(date.year, date.month, date.day, timezone).toISOString();
}

/** Which bucket an instant belongs to, for callers that already hold a range. */
export { bucketKeyOf };
