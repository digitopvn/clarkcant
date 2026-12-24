import { z } from "zod";

import { dataClassSchema } from "./data-class.ts";
import { digestSchema, instantSchema } from "./primitives.ts";

/**
 * What a desktop client can bring in from outside its own window: what the person has selected, and a picture of a
 * rectangle they chose.
 *
 * Three rules shape every type here.
 *
 * - **Five capabilities, never one.** Reading a selection, reading through accessibility, capturing a window, capturing
 *   a display and sending input are different powers. A host reports each on its own, as `supported`, `unsupported` or
 *   `unknown`, with a reason. A browser page and a server without a display report what they really have, which is none.
 * - **Five grants, never one.** `read`, `capture`, `input`, `storage` and `export` are separate, and none implies
 *   another. The desktop's main process holds them and asks the person in an operating system dialog, so neither a page
 *   script, a widget nor a model can turn one on.
 * - **Handles, never paths.** What comes back is a reference with a short life. The path, the text and the pixels stay in
 *   the process that collected them, and are checked again when the reference is used.
 *
 * The enforcing copy is the desktop main process (`apps/desktop/src/desktop-context.mjs`), which cannot load this
 * TypeScript package. Its tests parse everything it answers with these schemas, so the two cannot drift apart.
 */

export const DESKTOP_CONTEXT_VERSION = 1;

export const DESKTOP_CAPABILITIES = ["selection", "accessibility", "window-capture", "display-capture", "input"] as const;
export const desktopCapabilitySchema = z.enum(DESKTOP_CAPABILITIES);
export type DesktopCapability = z.infer<typeof desktopCapabilitySchema>;

/** `unknown` is an answer: the host has not tried yet, or the system only tells an app once it asks. */
export const desktopCapabilityStateSchema = z.enum(["supported", "unsupported", "unknown"]);
export type DesktopCapabilityState = z.infer<typeof desktopCapabilityStateSchema>;

/** Why a capability is in its state. A code, so each client words it in the person's language. */
export const DESKTOP_CAPABILITY_REASONS = [
  "ready",
  /** This client is a page in a browser. It sees what is dropped or pasted into it and nothing else. */
  "browser-page",
  /** The host has no display server. */
  "headless",
  /** The desktop shell is older than this feature. */
  "older-shell",
  /** It is known after the first use: the system answers only when asked. */
  "not-tried",
  /** macOS has not been asked for the permission, or has not granted it. */
  "os-permission",
  /** The system helper did not answer, or answered something this build cannot read. */
  "helper-failed",
  /** The compositor tells an app nothing about other windows or their selection. */
  "wayland",
  /** Only X11 apps are visible from XWayland, so a picture or a window list would be incomplete. */
  "xwayland",
  /** Selected text can be read, but no file manager here shares which files are selected. */
  "text-only",
  /** This build reads nothing through accessibility on this system. */
  "not-built",
  /** No input driver ships with the app. */
  "no-input-driver",
] as const;
export const desktopCapabilityReasonSchema = z.enum(DESKTOP_CAPABILITY_REASONS);
export type DesktopCapabilityReason = z.infer<typeof desktopCapabilityReasonSchema>;

export const desktopCapabilityReportSchema = z
  .strictObject({
    capability: desktopCapabilitySchema,
    state: desktopCapabilityStateSchema,
    reason: desktopCapabilityReasonSchema,
  })
  .refine((report) => report.state === "supported" || report.reason !== "ready", {
    error: "a capability that is not supported says why",
  });
export type DesktopCapabilityReport = z.infer<typeof desktopCapabilityReportSchema>;

/** One report per capability, each exactly once. */
export const desktopCapabilityReportsSchema = z
  .array(desktopCapabilityReportSchema)
  .length(DESKTOP_CAPABILITIES.length)
  .refine((reports) => new Set(reports.map((report) => report.capability)).size === DESKTOP_CAPABILITIES.length, {
    error: "each capability is reported exactly once",
  });

/** What a host with no desktop shell has: nothing, said once per capability with the reason. */
export function withoutDesktopContext(reason: "browser-page" | "headless" | "older-shell"): DesktopCapabilityReport[] {
  return DESKTOP_CAPABILITIES.map((capability) => ({ capability, state: "unsupported", reason }));
}

export const DESKTOP_GRANTS = ["read", "capture", "input", "storage", "export"] as const;
export const desktopGrantSchema = z.enum(DESKTOP_GRANTS);
export type DesktopGrant = z.infer<typeof desktopGrantSchema>;

export const desktopGrantsSchema = z.strictObject({
  /** Look at what is selected in another app, and at files the person points out. */
  read: z.boolean(),
  /** Take a picture of a rectangle. */
  capture: z.boolean(),
  /** Send pointer or keyboard input. No driver ships, so it cannot be turned on. */
  input: z.boolean(),
  /** Keep a copy: on this node as an attachment, or in a file. */
  storage: z.boolean(),
  /** Put it in a message, where a model may see it. */
  export: z.boolean(),
});
export type DesktopGrants = z.infer<typeof desktopGrantsSchema>;

/* ------------------------------------------------------------------ *
 * Coordinates
 * ------------------------------------------------------------------ */

export const desktopRectSchema = z.strictObject({
  x: z.number().min(-1_000_000).max(1_000_000),
  y: z.number().min(-1_000_000).max(1_000_000),
  width: z.number().positive().max(1_000_000),
  height: z.number().positive().max(1_000_000),
});
export type DesktopRect = z.infer<typeof desktopRectSchema>;

const surfaceIdSchema = z.string().min(1).max(64).regex(/^[A-Za-z0-9:_-]+$/);

/**
 * The space a rectangle is measured in. Always named, always from the top left of that surface: a bare
 * `x, y, width, height` means a different place on every monitor.
 */
export const captureSpaceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("display"), displayId: surfaceIdSchema }),
  z.strictObject({ kind: z.literal("window"), windowId: surfaceIdSchema }),
  z.strictObject({
    kind: z.literal("css"),
    windowId: surfaceIdSchema,
    /** Where the page's viewport sits inside the window, in display-independent pixels. */
    viewport: desktopRectSchema,
    /** The page's zoom: 1 is 100%. */
    zoom: z.number().min(0.1).max(10),
    /** Whether the rectangle is measured from the viewport or from the start of the document. */
    basis: z.enum(["viewport", "document"]),
    scroll: z.strictObject({ x: z.number().min(0).max(10_000_000), y: z.number().min(0).max(10_000_000) }),
  }),
]);
export type CaptureSpace = z.infer<typeof captureSpaceSchema>;

/** `dip` is a display-independent pixel, `px` a pixel of the screen, `css-px` a CSS pixel of the page. */
export const captureUnitSchema = z.enum(["dip", "px", "css-px"]);
export type CaptureUnit = z.infer<typeof captureUnitSchema>;

/**
 * The placement a rectangle was planned against. Opaque to the caller: it comes from the host's list of targets, and the
 * host refuses the capture when the display or window no longer matches it.
 */
export const geometryRevisionSchema = z.string().min(1).max(400);

export const regionCaptureRequestSchema = z
  .strictObject({
    space: captureSpaceSchema,
    unit: captureUnitSchema,
    origin: z.literal("top-left"),
    /** Screen pixels per unit the caller planned with. A display whose scale has changed since is refused. */
    scale: z.number().min(0.05).max(40),
    rect: desktopRectSchema,
    geometryRevision: geometryRevisionSchema,
  })
  .refine((request) => (request.space.kind === "css") === (request.unit === "css-px"), {
    error: "a rectangle on a page is in CSS pixels, and only there",
  });
export type RegionCaptureRequest = z.infer<typeof regionCaptureRequestSchema>;

export const desktopDisplaySchema = z.strictObject({
  displayId: surfaceIdSchema,
  bounds: desktopRectSchema,
  scaleFactor: z.number().min(0.1).max(16),
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  geometryRevision: geometryRevisionSchema,
});
export type DesktopDisplay = z.infer<typeof desktopDisplaySchema>;

export const desktopWindowSchema = z.strictObject({
  windowId: surfaceIdSchema,
  app: z.string().max(200),
  title: z.string().max(300),
  displayId: surfaceIdSchema,
  /** The window's size in display-independent pixels, for planning a rectangle inside it. */
  size: z.strictObject({ width: z.number().positive(), height: z.number().positive() }),
  scaleFactor: z.number().min(0.1).max(16),
  geometryRevision: geometryRevisionSchema,
});
export type DesktopWindow = z.infer<typeof desktopWindowSchema>;

/* ------------------------------------------------------------------ *
 * References
 * ------------------------------------------------------------------ */

export const desktopHandleSchema = z.string().regex(/^dc_[a-f0-9]{32}$/);

/** How a thing was pointed out. Every one of them is something the person did. */
export const desktopSourceSchema = z.strictObject({
  via: z.enum(["selection", "picker", "drop-or-paste", "screenshot-folder", "region-capture"]),
  app: z.string().max(200).optional(),
  windowId: surfaceIdSchema.optional(),
  windowTitle: z.string().max(300).optional(),
  displayId: surfaceIdSchema.optional(),
});
export type DesktopSource = z.infer<typeof desktopSourceSchema>;

export const desktopOperationSchema = z.enum(["preview", "attach", "save"]);
export type DesktopOperation = z.infer<typeof desktopOperationSchema>;

/** Where captured pixels came from, and how much the system handed over to make them. */
export const regionProvenanceSchema = z.strictObject({
  /** The rectangle in screen pixels, from the top left of the display's picture. */
  rect: desktopRectSchema,
  unit: z.literal("px"),
  origin: z.literal("top-left"),
  scale: z.number().positive(),
  width: z.int().positive(),
  height: z.int().positive(),
  digest: digestSchema,
  display: desktopDisplaySchema.omit({ geometryRevision: true }),
  /** The window it was measured in, when it was measured in one. */
  window: z.strictObject({ windowId: surfaceIdSchema, app: z.string().max(200), title: z.string().max(300) }).optional(),
  /** How many displays the system pictured to make this. Everything outside the rectangle was discarded in memory. */
  displaysRead: z.int().positive().max(64),
});
export type RegionProvenance = z.infer<typeof regionProvenanceSchema>;

/** One shot that waits for the person, named by the node that asked for it. Random, and good for that shot only. */
export const protectedShotIdSchema = z.string().regex(/^shot_[a-f0-9]{32}$/);

/** A reference to something on the desktop. The field names are the ones the shared resource reference uses, so the two join. */
export const desktopContextRefSchema = z
  .strictObject({
    version: z.literal(DESKTOP_CONTEXT_VERSION),
    clientId: z.string().min(1).max(128),
    nodeId: z.string().min(1).max(128).optional(),
    handle: desktopHandleSchema,
    kind: z.enum(["file", "text", "region"]),
    /** A bare name for a file, and a description rather than the content for text. Never a path. */
    label: z.string().min(1).max(300).refine((label) => !/[/\\]/.test(label), { error: "a label is a name, not a path" }),
    source: desktopSourceSchema,
    mimeType: z.string().max(120).optional(),
    sizeBytes: z.int().nonnegative(),
    /** Changes whenever the thing behind the handle does. */
    revision: z.string().min(1).max(200),
    observedAt: instantSchema,
    ttlMs: z.int().positive(),
    sensitivity: dataClassSchema,
    /** What the grants allow right now. Checked again on every use. */
    allowedOperations: z.array(desktopOperationSchema).max(3),
    region: regionProvenanceSchema.optional(),
    /** The waiting shot this rectangle was captured for. Set when it is captured and never afterwards. */
    shotId: protectedShotIdSchema.optional(),
  })
  .refine((ref) => (ref.kind === "region") === (ref.region !== undefined), {
    error: "a captured region, and only that, says where its pixels came from",
  })
  .refine((ref) => ref.shotId === undefined || ref.kind === "region", {
    error: "only a captured region is taken for a shot",
  });
export type DesktopContextRef = z.infer<typeof desktopContextRefSchema>;

/** The moment a reference stops working, on the clock of the desktop it is on and on no other. */
export function desktopRefExpiresAt(ref: { observedAt: string; ttlMs: number }): number {
  return Date.parse(ref.observedAt) + ref.ttlMs;
}

/** The largest picture a waiting shot accepts, as for every other capture. */
export const DESKTOP_SHOT_MAX_BYTES = 8 * 1024 * 1024;

/** `POST /tasks/:id/desktop-shot`: a rectangle of the person's own screen, for the one shot it was captured for. */
export const desktopShotRequestSchema = z.strictObject({
  version: z.literal(DESKTOP_CONTEXT_VERSION),
  conversationId: z.string().min(1).max(128),
  shotId: protectedShotIdSchema,
  ref: desktopContextRefSchema,
  /** How long the reference still had when this was sent. The desktop's clock counts it, so the node never reads that clock. */
  remainingMs: z.int().nonnegative(),
  contentBase64: z.string().min(1).max(Math.ceil((DESKTOP_SHOT_MAX_BYTES * 4) / 3) + 4),
});
export type DesktopShotRequest = z.infer<typeof desktopShotRequestSchema>;

/** Why something selected was left out. */
export const desktopSkipReasonSchema = z.enum(["folder", "not-a-file", "sensitive", "too-many", "too-large", "no-answer"]);
export type DesktopSkipReason = z.infer<typeof desktopSkipReasonSchema>;

export const desktopCollectionSchema = z.strictObject({
  items: z.array(desktopContextRefSchema).max(32),
  skipped: z.array(z.strictObject({ reason: desktopSkipReasonSchema, count: z.int().positive() })).max(8),
  /** True when a folder held more files than one bounded look covers, so "the latest" is not certain. */
  incomplete: z.boolean(),
});
export type DesktopCollection = z.infer<typeof desktopCollectionSchema>;

export const DESKTOP_REFUSALS = [
  "INVALID_REQUEST",
  "GRANT_MISSING",
  "UNSUPPORTED",
  "OS_PERMISSION",
  "HELPER_FAILED",
  "NOTHING_SELECTED",
  "SEVERAL_TABS",
  "NO_FOLDER",
  "HANDLE_UNKNOWN",
  "HANDLE_EXPIRED",
  "SOURCE_CHANGED",
  "SOURCE_SILENT",
  "NO_FILE_BEHIND",
  "TOO_LARGE",
  "READ_FAILED",
  "WRITE_FAILED",
  "NO_WINDOW",
  "BUSY",
  "DECLINED",
  "STOPPED",
  "TARGET_CLOSED",
  "GEOMETRY_CHANGED",
  "OUT_OF_BOUNDS",
  "SPANS_DISPLAYS",
  "OCCLUDED",
  "OWN_WINDOW",
  "SENSITIVE_SURFACE",
  "ISOLATION_UNCERTAIN",
  "OVERLAY_UNAVAILABLE",
  "CAPTURE_FAILED",
] as const;
export const desktopRefusalSchema = z.enum(DESKTOP_REFUSALS);
export type DesktopRefusalCode = z.infer<typeof desktopRefusalSchema>;

export const desktopRefusalAnswerSchema = z.strictObject({
  ok: z.literal(false),
  refused: desktopRefusalSchema,
  /** The grant that is off, for `GRANT_MISSING`. */
  grant: desktopGrantSchema.optional(),
});
export type DesktopRefusalAnswer = z.infer<typeof desktopRefusalAnswerSchema>;

export const desktopContextStatusSchema = z.strictObject({
  version: z.literal(DESKTOP_CONTEXT_VERSION),
  capabilities: desktopCapabilityReportsSchema,
  grants: desktopGrantsSchema,
  /** The key that summons Clark with the current selection. `registered` is what the system said, not what was asked. */
  shortcut: z.strictObject({ accelerator: z.string().max(60), enabled: z.boolean(), registered: z.boolean() }),
  /** The approved screenshot folder's bare name. */
  screenshotFolder: z.string().max(300).optional(),
  /** Apps whose windows are never read or captured, on top of the built-in list. */
  excludedApps: z.array(z.string().min(1).max(100)).max(64),
  /** A capture is waiting for the person or being made. */
  capturing: z.boolean(),
});
export type DesktopContextStatus = z.infer<typeof desktopContextStatusSchema>;

/** Pushed by the main process when the screen locks or the computer sleeps, and when that is over. */
export const desktopAwaySchema = z.strictObject({ version: z.literal(DESKTOP_CONTEXT_VERSION), away: z.boolean() });
export type DesktopAway = z.infer<typeof desktopAwaySchema>;
