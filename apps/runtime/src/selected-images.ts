import { isDeepStrictEqual } from "node:util";

import { ATTACHMENT_LIMITS, looksLikePathOrUrl, messageRecordSchema, type AttachmentRef } from "@clarkcant/contracts";
import { messageById, type Database } from "@clarkcant/storage";

import { attachmentBytesMatch, readAttachmentBytes, resolveAttachmentRefs } from "./attachments.ts";
import { detectImageFormat } from "./blobs.ts";
import { personTextOf } from "./browser-task-tool.ts";

type Selection =
  | { ok: true; images: Array<{ ref: AttachmentRef; bytes: Uint8Array }>; text: string }
  | { ok: false; reason: string };

const unavailable = { ok: false, reason: "The selected files are unavailable or changed. Please attach them again." } as const;
const stopped = { ok: false, reason: "Image inspection was stopped." } as const;

/** Read only the host turn's own selection. The original bytes stay local and grant no permission to write. */
export async function readSelectedImages(input: {
  db: Database;
  dataDir: string;
  principalId: string;
  nodeId: string;
  conversationId: string;
  messageId: string;
  signal: AbortSignal;
}): Promise<Selection> {
  const { db, dataDir, principalId, nodeId, conversationId, messageId, signal } = input;
  if (signal.aborted) return stopped;
  try {
    const parsed = messageRecordSchema.safeParse(messageById(db, conversationId, messageId));
    if (!parsed.success) return unavailable;
    const message = parsed.data;
    const text = personTextOf([message], nodeId);
    if (
      message.messageId !== messageId || message.conversationId !== conversationId || message.delivery !== "accepted" ||
      !text.trim() || message.hostWritten || (message.origin !== undefined && message.origin !== "person") ||
      (message.authorPrincipalId !== undefined && message.authorPrincipalId !== principalId)
    ) return unavailable;

    const refs = message.blocks.flatMap((block) => block.type === "attachment" ? [block.attachment] : []);
    if (
      !refs.length || refs.length > ATTACHMENT_LIMITS.maxPerMessage ||
      refs.some((ref) => ref.kind !== "image" || ref.mime !== "image/png" || looksLikePathOrUrl(ref.filename)) ||
      refs.reduce((total, ref) => total + ref.sizeBytes, 0) > 8 * 1024 * 1024
    ) return { ok: false, reason: "Choose one to eight static PNG images totaling at most 8 MiB." };

    const ids = refs.map((ref) => ref.attachmentId);
    const current = () => {
      const live = resolveAttachmentRefs({ db, principalId, conversationId, ids });
      return live.ok && isDeepStrictEqual(live.refs, refs) && isDeepStrictEqual(messageById(db, conversationId, messageId), message);
    };
    if (!current()) return unavailable;

    const images = [];
    const frames = [];
    for (const ref of refs) {
      const blob = readAttachmentBytes(dataDir, ref);
      if (!blob.ok) return unavailable;
      const format = detectImageFormat(blob.bytes);
      if (format?.mimeType !== "image/png" || !format.width || !format.height) return unavailable;
      images.push({ ref, bytes: blob.bytes });
      frames.push({
        bytes: blob.bytes, digest: ref.sha256, contentType: format.mimeType, width: format.width, height: format.height,
      } as const);
    }

    // Inspect the ordered set together to detect identical pixels across encodings. Even when the
    // decoder produces a smaller WebP, keep the exact PNG the person selected.
    const { inspectCaptures } = await import("@clarkcant/browser-playwright");
    if (signal.aborted) return stopped;
    if (!current()) return unavailable;
    const checks = await inspectCaptures(frames);
    if (signal.aborted) return stopped;
    if (checks.some((check) => !check.ok && check.reason === "unavailable")) {
      return { ok: false, reason: "The local image decoder is unavailable. Check the Chromium installation." };
    }
    if (checks.length !== refs.length || checks.some((check, i) => !check.ok || check.sourceDigest !== refs[i]?.sha256)) {
      return { ok: false, reason: "Choose distinct, nonblank static PNG images that decode successfully." };
    }
    // A file or its owner can change while the decoder is running. Never return a partial selection.
    const unchanged = current() && await attachmentBytesMatch(dataDir, refs, signal);
    if (signal.aborted) return stopped;
    if (!unchanged || !current()) return unavailable;
    return { ok: true, images, text };
  } catch {
    // Database, filesystem and decoder diagnostics can include local paths or private input.
    return signal.aborted ? stopped : unavailable;
  }
}
