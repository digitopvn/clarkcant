import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import {
  DESKTOP_SHOT_MAX_BYTES, desktopShotRequestSchema, taskSummaryCardSchema,
} from "@clarkcant/contracts";

import { markShotDelivered, shotDeliveredBy } from "./capture-sources.ts";
import { ownerLocale } from "./host-text.ts";
import { appendHostReply } from "./routes/conversations.ts";
import type { NodeServices } from "./services.ts";
import { recordShotTaken } from "./shot-measurements.ts";
import { dashboardSource } from "./website-capture-task.ts";

type TaskSummaryCard = ReturnType<typeof taskSummaryCardSchema.parse>;
type Source = NonNullable<ReturnType<typeof dashboardSource>>;
type Services = Pick<NodeServices, "runtime" | "conductor" | "projects" | "search">;
export type DesktopShotAnswer =
  | { ok: true; card: TaskSummaryCard }
  | { ok: false; status: 400 | 403 | 409 | 410 | 422; code: string; message: string };

/** One picture for each waiting shot. It goes when the public pictures it belongs to go, and is never written down. */
const taken = new WeakMap<Source, { card: TaskSummaryCard; bytes: Uint8Array }>();
/** When each capture sent for a shot stops being good, by its handle. Counted from when it first came: sending it again adds nothing. */
const goodUntil = new WeakMap<Source, Map<string, number>>();
/** A picture being looked at. A second one for the same shot waits its turn by being refused. */
const checking = new WeakSet<Source>();

const refuse = (status: 400 | 403 | 409 | 410 | 422, code: string, message: string): DesktopShotAnswer => ({ ok: false, status, code, message });

/**
 * Take a rectangle of the person's own screen as the one shot it was captured for.
 *
 * The desktop's main process asked for the permission, drew the frame and refused a window that moved; a handle that has
 * expired there never gives up its bytes. Here the picture has to be the one that reference describes, still in time,
 * still allowed out by the person, and captured for this very shot. The two may be different computers, so the desktop
 * says how much of its time is left and this node counts that down; the desktop's own time of day is never compared. The person sees it before anything can use it.
 */
export async function acceptDesktopShot(
  services: Services, taskId: string, body: unknown, signal: AbortSignal = AbortSignal.timeout(20_000),
): Promise<DesktopShotAnswer> {
  const parsed = desktopShotRequestSchema.safeParse(body);
  if (!parsed.success) return refuse(400, "INVALID_SCHEMA", "Use the picture reference the desktop app gave for this shot.");
  const { conversationId, shotId, ref, remainingMs, contentBase64 } = parsed.data;
  const { conductor, projects, runtime } = services;
  const waiting = () => {
    const source = dashboardSource(conductor, projects, runtime.identity.ownerPrincipalId, taskId, conversationId);
    return source?.card.protectedShot?.shotId === shotId ? source : undefined;
  };
  const source = waiting();
  if (!source) return refuse(410, "SHOT_NOT_WAITING", "This shot is no longer waiting. Ask for the screenshots again.");
  if (ref.kind !== "region" || !ref.region) return refuse(400, "INVALID_SCHEMA", "Only a captured part of the screen can be this shot.");
  if (ref.shotId !== shotId) return refuse(409, "SHOT_MISMATCH", "This picture was not taken for this shot. Take it again from the shot itself.");
  if (!ref.allowedOperations.includes("attach")) return refuse(403, "CAPTURE_NOT_ALLOWED", "The desktop app does not allow this picture to leave it.");
  const arrivedAt = Date.parse(conductor.now());
  const left = Math.min(remainingMs, ref.ttlMs);
  const deadlines = goodUntil.get(source) ?? new Map<string, number>();
  goodUntil.set(source, deadlines);
  const deadline = Math.min(deadlines.get(ref.handle) ?? Infinity, arrivedAt + left);
  deadlines.set(ref.handle, deadline);
  const inTime = () => Date.parse(conductor.now()) < deadline;
  if (!inTime()) return refuse(410, "CAPTURE_EXPIRED", "This picture has expired. Take it again.");

  const bytes = Buffer.from(contentBase64, "base64");
  const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}` as const;
  const { width, height } = ref.region;
  const claimed = ref.region.digest;
  if (bytes.length > DESKTOP_SHOT_MAX_BYTES || bytes.length !== ref.sizeBytes || digest !== claimed || ref.revision !== "region:" + digest) {
    return refuse(409, "CAPTURE_CHANGED", "This is not the picture the desktop app described. Take it again.");
  }
  const earlier = taken.get(source);
  // The same picture sent twice is one lost answer. Another picture never replaces one the person has seen, here or at the terminal.
  const hasOne = () => refuse(409, "SHOT_TAKEN", "This shot already has a picture. Ask for new screenshots to take it again.");
  if (earlier?.card.websitePreview?.digest === digest) return { ok: true, card: earlier.card };
  if (shotDeliveredBy(source)) return hasOne();
  if (checking.has(source)) return refuse(409, "SHOT_BUSY", "Another picture for this shot is being checked.");
  checking.add(source);
  // What this node did, which is to check it. How long the person took to capture it is not known here.
  const began = performance.now();
  try {
    // Looked at beside the public pictures, so the homepage again, or an empty screen, is not a dashboard.
    const { inspectCaptures } = await import("@clarkcant/browser-playwright");
    const looks = await inspectCaptures([...source.frames.map(({ artifact }) => artifact), { bytes, width, height, digest: claimed, contentType: "image/png" }], signal);
    const look = looks.at(-1);
    if (!look?.ok || look.sourceDigest !== digest) {
      return refuse(422, "CAPTURE_REFUSED", "This picture is blank, repeats another one or cannot be read. Take it again.");
    }
    if (waiting() !== source) return refuse(410, "SHOT_NOT_WAITING", "This shot is no longer waiting. Ask for the screenshots again.");
    if (!inTime()) return refuse(410, "CAPTURE_EXPIRED", "This picture has expired. Take it again.");
    if (shotDeliveredBy(source)) return hasOne();
    const vi = ownerLocale(runtime) === "vi";
    const at = conductor.now();
    const card = taskSummaryCardSchema.parse({
      type: "task-summary-card", owner: "host", taskId, cardId: conductor.newId("card"),
      outcome: "succeeded", evidence: "verified", goal: "Dashboard · " + source.request.name,
      changes: [{ target: "dashboard", kind: "read" }], updatedAt: at,
      durationMs: Math.round(performance.now() - began),
      summary: vi ? "Bạn đã chụp ảnh này từ màn hình của mình. Ảnh đã vào bộ ảnh ở trên, chỉ ở bộ nhớ tạm và chưa được che gì. Hãy kiểm tra thông tin riêng tư trước khi đính kèm."
        : "You captured this from your own screen. It has joined the pictures above, is only in memory and nothing in it is masked. Check it for private details before attaching.",
      websitePreview: { version: 1, conversationId, width, height, digest, expiresAt: source.frames[0]!.pointer.expiresAt },
    });
    markShotDelivered(source, "desktop-capture");
    taken.set(source, { card, bytes });
    recordShotTaken(conductor, { conversationId, taskId }, { digest });
    appendHostReply(services, { conversationId, at, blocks: [card] });
    return { ok: true, card };
  } finally {
    checking.delete(source);
  }
}

/** The accepted picture, for as long as the public pictures it belongs to can still be read. */
export function desktopShotBytes(services: Services, taskId: string, binding: unknown): Uint8Array | undefined {
  try {
    if (!binding || typeof binding !== "object" || !("conversationId" in binding) || typeof binding.conversationId !== "string") return;
    const { conductor, projects, runtime } = services;
    const source = dashboardSource(conductor, projects, runtime.identity.ownerPrincipalId, taskId, binding.conversationId);
    const shot = source && taken.get(source);
    return shot && isDeepStrictEqual(shot.card.websitePreview, binding) ? shot.bytes : undefined;
  } catch {
    return;
  }
}
