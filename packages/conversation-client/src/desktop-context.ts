/**
 * The client's half of what can be brought in from the rest of the desktop.
 *
 * The main process does the collecting, holds the grants and asks the person in dialogs of its own; this only asks, and
 * reads each answer with the contract's schemas. An answer that does not parse is `NO_ANSWER`, never a guess: a shell
 * from another version must not be able to show a grant as off that is on.
 *
 * A browser has no bridge, and neither does an older shell. Both get the same five capability reports, all of them
 * unsupported, each with the reason that is true there.
 */

import {
  type DesktopCapabilityReport,
  type DesktopCollection,
  type DesktopContextStatus,
  type DesktopDisplay,
  type DesktopGrant,
  type DesktopRefusalCode,
  type DesktopWindow,
  type RegionCaptureRequest,
  desktopCollectionSchema,
  desktopContextStatusSchema,
  desktopDisplaySchema,
  desktopRefusalAnswerSchema,
  desktopWindowSchema,
  withoutDesktopContext,
} from "@clarkcant/contracts";

import { desktopBridge, hasDesktopChrome } from "./desktop-compact.ts";

/** Every method is optional and every answer unknown: what is behind this may be older or newer than the client. */
interface DesktopContextBridge {
  status?: (input: { locale: string }) => Promise<unknown>;
  setGrant?: (grant: DesktopGrant, on: boolean) => Promise<unknown>;
  setShortcut?: (on: boolean) => Promise<unknown>;
  setExcludedApps?: (names: readonly string[]) => Promise<unknown>;
  chooseScreenshotFolder?: () => Promise<unknown>;
  forgetScreenshotFolder?: () => Promise<unknown>;
  items?: () => Promise<unknown>;
  collectSelection?: () => Promise<unknown>;
  pickFiles?: () => Promise<unknown>;
  /** A count, or a count and an age. A shell from before the age was understood refuses the second, as it should. */
  recentScreenshots?: (asked: number | { count: number; withinMs: number }) => Promise<unknown>;
  adoptFiles?: (files: readonly File[]) => Promise<unknown>;
  preview?: (handle: string) => Promise<unknown>;
  attach?: (handle: string) => Promise<unknown>;
  save?: (handle: string) => Promise<unknown>;
  release?: (handle: string) => Promise<unknown>;
  targets?: () => Promise<unknown>;
  captureRegion?: (request: RegionCaptureRequest) => Promise<unknown>;
  pickRegion?: (shotId?: string) => Promise<unknown>;
  stop?: () => Promise<unknown>;
  onCollected?: (callback: (payload: unknown) => void) => unknown;
  onChanged?: (callback: (payload: unknown) => void) => unknown;
}

/** Why something was not done. `NO_ANSWER` is this side's own word for an answer it could not read. */
export interface ContextRefusal {
  ok: false;
  refused: DesktopRefusalCode | "NO_ANSWER";
  /** The grant that is off, for `GRANT_MISSING`. */
  grant?: DesktopGrant | undefined;
}
export type ContextAnswer<T> = (T & { ok: true }) | ContextRefusal;

export type ContextPreview = { kind: "text"; text: string } | { kind: "image"; url: string };

function contextBridge(scope: unknown): DesktopContextBridge | undefined {
  const candidate = (desktopBridge(scope) as { desktopContext?: unknown } | undefined)?.desktopContext;
  return typeof candidate === "object" && candidate !== null ? candidate : undefined;
}

/** The five reports for a window with no bridge: a page in a browser, or a shell from before this existed. */
export function capabilitiesWithoutBridge(scope: unknown = globalThis): DesktopCapabilityReport[] {
  return withoutDesktopContext(hasDesktopChrome(scope) ? "older-shell" : "browser-page");
}

/** Read one answer: what the reader makes of a yes, the shell's own refusal, or `NO_ANSWER`. */
export function readContextAnswer<T extends object>(
  answer: unknown,
  read: (answer: Record<string, unknown>) => T | undefined,
): ContextAnswer<T> {
  if (typeof answer === "object" && answer !== null && "ok" in answer) {
    if (answer.ok === true) {
      const value = read(answer as Record<string, unknown>);
      if (value !== undefined) return { ok: true, ...value };
    }
    const refusal = desktopRefusalAnswerSchema.safeParse(answer);
    if (refusal.success) return refusal.data;
  }
  return { ok: false, refused: "NO_ANSWER" };
}

async function ask<T extends object>(
  call: () => Promise<unknown> | undefined,
  read: (answer: Record<string, unknown>) => T | undefined,
): Promise<ContextAnswer<T>> {
  try {
    return readContextAnswer(await call(), read);
  } catch {
    return { ok: false, refused: "NO_ANSWER" };
  }
}

const readStatus = (answer: Record<string, unknown>): { status: DesktopContextStatus } | undefined => {
  const parsed = desktopContextStatusSchema.safeParse(answer.status);
  return parsed.success ? { status: parsed.data } : undefined;
};

export const readCollection = (answer: Record<string, unknown>): { collection: DesktopCollection } | undefined => {
  const parsed = desktopCollectionSchema.safeParse(answer.collection);
  return parsed.success ? { collection: parsed.data } : undefined;
};

function readTargets(answer: Record<string, unknown>): { displays: DesktopDisplay[]; windows: DesktopWindow[] } | undefined {
  const displays = desktopDisplaySchema.array().max(64).safeParse(answer.displays);
  const windows = desktopWindowSchema.array().max(1_000).safeParse(answer.windows);
  return displays.success && windows.success ? { displays: displays.data, windows: windows.data } : undefined;
}

function readPreview({ preview }: Record<string, unknown>): { preview: ContextPreview } | undefined {
  if (typeof preview !== "object" || preview === null || !("kind" in preview)) return undefined;
  if (preview.kind === "text" && "text" in preview && typeof preview.text === "string") {
    return { preview: { kind: "text", text: preview.text } };
  }
  if (preview.kind !== "image" || !("mimeType" in preview) || !("contentBase64" in preview)) return undefined;
  const { mimeType, contentBase64 } = preview;
  if (typeof mimeType !== "string" || !/^image\/[a-z0-9.+-]+$/.test(mimeType)) return undefined;
  if (typeof contentBase64 !== "string" || !/^[A-Za-z0-9+/]+=*$/.test(contentBase64)) return undefined;
  return { preview: { kind: "image", url: `data:${mimeType};base64,${contentBase64}` } };
}

function readFile({ file }: Record<string, unknown>): { file: File } | undefined {
  if (typeof file !== "object" || file === null) return undefined;
  const { name, mimeType, contentBase64 } = file as Record<string, unknown>;
  if (typeof name !== "string" || typeof mimeType !== "string" || typeof contentBase64 !== "string") return undefined;
  try {
    const bytes = Uint8Array.from(atob(contentBase64), (character) => character.charCodeAt(0));
    return { file: new File([bytes], name, { type: mimeType }) };
  } catch {
    return undefined;
  }
}

const readName = ({ name }: Record<string, unknown>) => (typeof name === "string" ? { name } : undefined);
const readNothing = () => ({});

/** All of a window, measured in the window and planned against where it is now. */
export function wholeWindow(window: DesktopWindow): RegionCaptureRequest {
  return {
    space: { kind: "window", windowId: window.windowId },
    unit: "dip",
    origin: "top-left",
    scale: window.scaleFactor,
    rect: { x: 0, y: 0, ...window.size },
    geometryRevision: window.geometryRevision,
  };
}

/** All of a display. Measured from that display's own corner, so a monitor left of the first one starts at zero too. */
export function wholeDisplay(display: DesktopDisplay): RegionCaptureRequest {
  return {
    space: { kind: "display", displayId: display.displayId },
    unit: "dip",
    origin: "top-left",
    scale: display.scaleFactor,
    rect: { x: 0, y: 0, width: display.bounds.width, height: display.bounds.height },
    geometryRevision: display.geometryRevision,
  };
}

export type DesktopContextClient = NonNullable<ReturnType<typeof desktopContextClient>>;

/** What this window can ask of the desktop, or nothing where there is no desktop shell that can answer. */
export function desktopContextClient(scope: unknown = globalThis) {
  const bridge = contextBridge(scope);
  if (bridge === undefined) return undefined;
  const listen = (subscribe: ((callback: (payload: unknown) => void) => unknown) | undefined, heard: (payload: unknown) => void) => {
    const stop = subscribe?.(heard);
    return () => {
      if (typeof stop === "function") stop();
    };
  };
  return {
    status: (locale: string) => ask(() => bridge.status?.({ locale }), readStatus),
    setGrant: (grant: DesktopGrant, on: boolean) => ask(() => bridge.setGrant?.(grant, on), readStatus),
    setShortcut: (on: boolean) => ask(() => bridge.setShortcut?.(on), readStatus),
    setExcludedApps: (names: readonly string[]) => ask(() => bridge.setExcludedApps?.(names), readStatus),
    chooseScreenshotFolder: () => ask(() => bridge.chooseScreenshotFolder?.(), readStatus),
    forgetScreenshotFolder: () => ask(() => bridge.forgetScreenshotFolder?.(), readStatus),
    items: () => ask(() => bridge.items?.(), readCollection),
    collectSelection: () => ask(() => bridge.collectSelection?.(), readCollection),
    pickFiles: () => ask(() => bridge.pickFiles?.(), readCollection),
    recentScreenshots: (count: number, withinMs?: number) => ask(() => bridge.recentScreenshots?.(withinMs === undefined ? count : { count, withinMs }), readCollection),
    adoptFiles: (files: readonly File[]) => ask(() => bridge.adoptFiles?.(files), readCollection),
    preview: (handle: string) => ask(() => bridge.preview?.(handle), readPreview),
    attach: (handle: string) => ask(() => bridge.attach?.(handle), readFile),
    save: (handle: string) => ask(() => bridge.save?.(handle), readName),
    release: (handle: string) => ask(() => bridge.release?.(handle), readNothing),
    targets: () => ask(() => bridge.targets?.(), readTargets),
    captureRegion: (request: RegionCaptureRequest) => ask(() => bridge.captureRegion?.(request), readCollection),
    pickRegion: (shotId?: string) => ask(() => bridge.pickRegion?.(shotId), readCollection),
    stop: () => ask(() => bridge.stop?.(), readNothing),
    /** What the summon key brought in, or why nothing came. */
    onCollected: (heard: (answer: ContextAnswer<{ collection: DesktopCollection }>) => void) =>
      listen(bridge.onCollected, (payload) => heard(readContextAnswer(payload, readCollection))),
    /** The status, whenever something about it changed. A payload that does not parse is dropped, not guessed at. */
    onChanged: (heard: (status: DesktopContextStatus) => void) =>
      listen(bridge.onChanged, (payload) => {
        const status = readStatus({ status: payload });
        if (status !== undefined) heard(status.status);
      }),
  };
}
