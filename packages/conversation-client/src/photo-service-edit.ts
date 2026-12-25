import { randomUuid, IMAGE_EDIT_INSTRUCTION_MAX, IMAGE_EDIT_VERSION, type ImageEditRequest, type ImageEditStep, type ImageEditView } from "@clarkcant/contracts";

import { toBase64 } from "./attachments.ts";
import { decodePhotoPng, type Pixels } from "./local-photo-png.ts";
import {
  digestPixels, fillMarkedArea, fillRevision, validRemoval, type PhotoFill, type PhotoRevision, type RemovalInput,
} from "./local-photo-removal.ts";
import { cropPixels, photoPixels, sameArea, type LocalPhoto, type PhotoRegion } from "./local-photo.ts";
import { preparePhotoCopy, wholeOf, type PhotoCopy } from "./photo-service-copy.ts";

/**
 * Between the photo editor's versions and an image service's requests.
 *
 * Pure of any network: this turns a version into the exact request about it, a service's picture into a version of its
 * own, and a request the node kept back into the versions it was made from. Every version made again is checked against
 * the pixel digests recorded when it was first made, so a history that cannot be reproduced is refused, never guessed.
 */

export type ServiceRevision = PhotoRevision & { fill: PhotoFill & { requestId: string } };

/** The layers of a version, the first applied first. Each layer's fill was made from the layer before it. */
function layersOf(edit: PhotoRevision): PhotoRevision[] {
  const layers = [edit];
  for (let fill = edit.fill; fill; fill = fill.edit.fill) layers.unshift(fill.edit);
  return layers;
}

/** The service requests a version is made of, the first applied first. */
export function serviceRequestsIn(edit: PhotoRevision): string[] {
  return layersOf(edit).flatMap(({ fill }) => fill?.requestId ?? []);
}

/** How a version came to be, in order, so it can be made again from the original. */
export function transformationsOf(edit: PhotoRevision): ImageEditStep[] {
  return layersOf(edit).flatMap(({ id, brightness, contrast, saturation, region, crop, fill }): ImageEditStep[] => {
    const adjust: ImageEditStep = {
      kind: "adjust", revisionId: id, brightness, contrast, ...(saturation && { saturation }), ...(region && { region }), ...(crop && { crop }),
    };
    if (!fill) return [adjust];
    const { inputSha256, outputSha256, requestId, part } = fill;
    const made = { region: fill.region, inputSha256, outputSha256 };
    return [
      requestId === undefined ? { kind: "local-fill", method: "local-edge-fill@1", ...made } : { kind: "provider-edit", requestId, ...(part && { part }), ...made },
      adjust,
    ];
  });
}

const hex = (bytes: ArrayBuffer): string => Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");

export interface ServiceRequestContext {
  photo: LocalPhoto;
  attachmentId: string;
  conversationId: string;
  /** The service the person allowed. A node that offers another one by the time this arrives refuses it. */
  provider: string;
  /** The person's own words, when they typed the command. */
  text?: string | undefined;
  retryOf?: string | undefined;
  /** The copy the person was shown the size of, which is then the one that is sent. */
  copy?: PhotoCopy | undefined;
  /** Without a copy, the part an earlier request sent of this same version. */
  part?: PhotoRegion | undefined;
}

/** What is sent when it is not all of the picture. */
const onlyPart = (photo: LocalPhoto, part: PhotoRegion): PhotoRegion | undefined => sameArea(part, wholeOf(photo.source)) ? undefined : part;

/** The one request about this version and this area. Everything it names is read here, before anything is sent. */
export async function serviceRequest(requestId: string, input: RemovalInput, context: ServiceRequestContext): Promise<ImageEditRequest> {
  const { photo, provider, retryOf, copy = await preparePhotoCopy(photo, input.edit, context.part ?? wholeOf(photo.source)) } = context;
  if (copy.edit !== input.edit) throw new Error("This copy is of another version");
  const { png } = copy;
  const { width, height } = copy.part;
  const part = onlyPart(photo, copy.part);
  const text = context.text?.trim().slice(0, IMAGE_EDIT_INSTRUCTION_MAX).trim();
  return {
    version: IMAGE_EDIT_VERSION,
    requestId,
    conversationId: context.conversationId as ImageEditRequest["conversationId"],
    provider,
    source: {
      attachmentId: context.attachmentId as ImageEditRequest["source"]["attachmentId"],
      digest: `sha256:${photo.sha256}` as ImageEditRequest["source"]["digest"],
      revisionId: input.edit.id,
      pixelSha256: await digestPixels(photoPixels(photo.source, input.edit)),
      ...(photo.converted && { copy: { from: photo.converted } }),
    },
    input: {
      mimeType: "image/png",
      digest: `sha256:${hex(await crypto.subtle.digest("SHA-256", png))}` as ImageEditRequest["input"]["digest"],
      contentBase64: toBase64(png),
    },
    region: input.region,
    ...(part && { part }),
    instruction: { action: "remove-object", ...(text ? { text } : {}) },
    transformations: transformationsOf(input.edit),
    output: { width, height, mimeType: "image/png" },
    ...(retryOf === undefined ? {} : { retryOf }),
  };
}

/** A service's PNG as pixels. One with an embedded colour profile or 16-bit samples is converted by the browser. */
async function resultPixels(png: Blob, signal: AbortSignal): Promise<Pixels> {
  try {
    return await decodePhotoPng(await png.arrayBuffer(), signal);
  } catch (cause) {
    signal.throwIfAborted();
    if (typeof createImageBitmap !== "function") throw cause;
    const frame = await createImageBitmap(png, { premultiplyAlpha: "none" });
    try {
      const context = new OffscreenCanvas(frame.width, frame.height).getContext("2d");
      if (!context) throw cause;
      context.drawImage(frame, 0, 0);
      return context.getImageData(0, 0, frame.width, frame.height);
    } finally {
      frame.close();
    }
  }
}

/**
 * The version a service's picture makes: its pixels inside the marked area, and the input's own everywhere else.
 *
 * A service draws the whole picture again, so what lies outside the mark can come back slightly different. The person
 * marked one area; nothing beyond it is taken. `part` is what it was sent, when that was not the whole picture.
 */
export async function serviceRevision(
  photo: LocalPhoto, input: RemovalInput, requestId: string, png: Blob, signal: AbortSignal, part?: PhotoRegion,
): Promise<ServiceRevision> {
  const { source } = photo;
  if (!validRemoval(source, input.region)) throw new RangeError("Invalid removal area");
  const image = await resultPixels(png, signal);
  const { x, y, width, height } = part ?? wholeOf(source);
  if (image.width !== width || image.height !== height) throw new Error("The result is not the size of what was sent");
  const patch = cropPixels(image, { ...input.region, x: input.region.x - x, y: input.region.y - y });
  const revision = await fillRevision(source, requestId, input, { provider: "image-service", requestId, patch, ...(part && { part }) });
  return revision as ServiceRevision;
}

/**
 * The versions a kept request was made from, the original first and the one that was sent last.
 *
 * `resultOf` reads an earlier service result this version was built on; the node keeps it under its request id.
 */
export async function rebuildVersions(
  photo: LocalPhoto, view: ImageEditView, resultOf: (requestId: string) => Promise<Blob>, signal: AbortSignal,
): Promise<PhotoRevision[]> {
  if (view.source.digest !== `sha256:${photo.sha256}`) throw new Error("This request is about another picture");
  const versions: PhotoRevision[] = [{ id: photo.sha256, brightness: 0, contrast: 0 }];
  let fill: PhotoFill | undefined;
  for (const step of view.transformations) {
    signal.throwIfAborted();
    const edit = versions.at(-1)!;
    if (step.kind === "adjust") {
      const { revisionId: id, brightness, contrast, saturation, region, crop } = step;
      const next: PhotoRevision = {
        id, brightness, contrast, ...(saturation && { saturation }), ...(region && { region }), ...(crop && { crop }), ...(fill && { fill }),
      };
      // The original stands first by its own digest, and a step about it describes that same version.
      if (id !== edit.id) versions.push(next);
      fill = undefined;
      continue;
    }
    const input: RemovalInput = { originalSha256: photo.sha256, revision: versions.length - 1, edit, region: step.region };
    if (!validRemoval(photo.source, step.region)) throw new RangeError("Invalid removal area");
    const made = step.kind === "provider-edit"
      ? await serviceRevision(photo, input, step.requestId, await resultOf(step.requestId), signal, step.part)
      : await fillRevision(photo.source, randomUuid(), input, {
          provider: step.method, patch: fillMarkedArea(photoPixels(photo.source, edit), step.region),
        });
    fill = made.fill;
    if (fill.inputSha256 !== step.inputSha256 || fill.outputSha256 !== step.outputSha256) throw new Error("A version could not be made again");
  }
  const last = versions.at(-1)!;
  if (last.id !== view.source.revisionId || (await digestPixels(photoPixels(photo.source, last))) !== view.source.pixelSha256) {
    throw new Error("The version that was sent could not be made again");
  }
  return versions;
}
