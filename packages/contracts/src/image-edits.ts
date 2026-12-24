import { z } from "zod";

import { attachmentIdSchema, conversationIdSchema, digestSchema, instantSchema } from "./primitives.ts";

/**
 * Editing a photo through an image service.
 *
 * One typed request, whoever asked for it: a button, a typed sentence and a spoken one all end in the same
 * `ImageEditRequest`. It names the exact picture it was made from — the attached original by digest, the edited version
 * by revision id and digest — so nothing that happens afterwards (a finished task, a new message, another edit) can point
 * it at a different one. The service sits behind an adapter; nothing here is specific to one.
 */
export const IMAGE_EDIT_VERSION = 1;

/**
 * The registered preference that says which image service this node may send photos to, and the disclosure the person
 * read when they allowed it. Person-only to write: see `isPersonOnlyRoute`.
 */
export const IMAGE_EDIT_ALLOWANCE_PREFERENCE = "images.editProvider";

/** Every image service key lives under this prefix, as a secret and as the one consumer allowed to use it. */
export const IMAGE_EDIT_SECRET_PREFIX = "images:edit";

/** The longest instruction kept beside a request, in characters. */
export const IMAGE_EDIT_INSTRUCTION_MAX = 500;

/** How many steps an edited version may be made of. Eight fills, each with adjustments before and after, fit. */
export const IMAGE_EDIT_MAX_STEPS = 32;

/** What a photo editor holds at once. A larger picture is made smaller first, to exactly `fitPhoto`. */
export const MAX_PHOTO_EDGE = 8192;
export const MAX_PHOTO_PIXELS = 16 * 1024 * 1024;
const MAX_EDGE = MAX_PHOTO_EDGE;

/**
 * The size a picture is edited at: its own, or the largest that keeps its shape and fits.
 *
 * The editor draws to it and the node checks a copy against it, so both do the same arithmetic on the same two numbers.
 */
export function fitPhoto(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, MAX_PHOTO_EDGE / Math.max(width, height), Math.sqrt(MAX_PHOTO_PIXELS / (width * height)));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

export const imageEditProviderIdSchema = z.string().regex(/^[a-z][a-z0-9-]{1,39}$/u, { error: "must be a short lowercase id" });
export type ImageEditProviderId = z.infer<typeof imageEditProviderIdSchema>;

/** The secret a provider's key is stored under. */
export function imageEditSecretName(provider: ImageEditProviderId): string {
  return `${IMAGE_EDIT_SECRET_PREFIX}:${provider}`;
}

/** The one consumer that key is bound to: this provider's own adapter, and nothing else on the node. */
export function imageEditKeyConsumer(provider: ImageEditProviderId): string {
  return `${IMAGE_EDIT_SECRET_PREFIX}@${provider}`;
}

/** Whether a secret name or a consumer belongs to an image service, so a generic credential form cannot store one. */
export function isImageEditSecret(name: string): boolean {
  return name === IMAGE_EDIT_SECRET_PREFIX || name.startsWith(`${IMAGE_EDIT_SECRET_PREFIX}:`) || name.startsWith(`${IMAGE_EDIT_SECRET_PREFIX}@`);
}

/**
 * What the owner allowed: this provider, for photos they send from the photo editor on this node, on the terms of one
 * disclosure. A provider that starts sending something else publishes a new `boundary`, and the old allowance no longer
 * covers it.
 */
export const imageEditAllowanceSchema = z.strictObject({
  provider: imageEditProviderIdSchema,
  boundary: z.string().min(1).max(80),
}).nullable();
export type ImageEditAllowance = z.infer<typeof imageEditAllowanceSchema>;

/** Integer pixels in the original image, measured from its top left. */
export const imageRegionSchema = z.strictObject({
  x: z.int().min(0).max(MAX_EDGE - 1),
  y: z.int().min(0).max(MAX_EDGE - 1),
  width: z.int().min(1).max(MAX_EDGE),
  height: z.int().min(1).max(MAX_EDGE),
});
export type ImageRegion = z.infer<typeof imageRegionSchema>;

const pixelDigestSchema = z.string().regex(/^[0-9a-f]{64}$/u, { error: "must be 64 lowercase hex characters" });
const levelSchema = z.int().min(-100).max(100);

/**
 * One step that turned the original into the version that was sent, in the order it was applied. The steps are enough to
 * make that version again from the original: a local fill always fills the same way, and a service's result is kept by
 * the node under its own request id. The digests are over the pixels, so a version made again can be checked.
 */
export const imageEditStepSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("adjust"),
    revisionId: z.string().min(1).max(80),
    brightness: levelSchema,
    contrast: levelSchema,
    /** Absent when the colors were left as they are. */
    saturation: levelSchema.refine((value) => value !== 0).optional(),
    region: imageRegionSchema.optional(),
    /** The part of the picture this version shows. The pixels outside it were kept, and are not sent. */
    crop: imageRegionSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("local-fill"),
    method: z.literal("local-edge-fill@1"),
    region: imageRegionSchema,
    inputSha256: pixelDigestSchema,
    outputSha256: pixelDigestSchema,
  }),
  z.strictObject({
    kind: z.literal("provider-edit"),
    requestId: z.uuid(),
    region: imageRegionSchema,
    /** The part that request sent, when it was not the whole picture. Its result is that size. */
    part: imageRegionSchema.optional(),
    inputSha256: pixelDigestSchema,
    outputSha256: pixelDigestSchema,
  }),
]);
export type ImageEditStep = z.infer<typeof imageEditStepSchema>;

/** What the person asked for. `text` is their own words when they typed them; a provider that takes no text gets none. */
export const imageEditInstructionSchema = z.strictObject({
  action: z.literal("remove-object"),
  text: z.string().trim().min(1).max(IMAGE_EDIT_INSTRUCTION_MAX).optional(),
});
export type ImageEditInstruction = z.infer<typeof imageEditInstructionSchema>;

/** What the result must be to count as one. A result of another size or type is refused, never stretched to fit. */
export const imageEditOutputSchema = z.strictObject({
  width: z.int().min(1).max(MAX_EDGE),
  height: z.int().min(1).max(MAX_EDGE),
  mimeType: z.literal("image/png"),
});
export type ImageEditOutput = z.infer<typeof imageEditOutputSchema>;

const imageEditSourceSchema = z.strictObject({
  attachmentId: attachmentIdSchema,
  /** The attached original's own bytes, which no edit changes. */
  digest: digestSchema,
  /** The version that was on screen when the command was given. */
  revisionId: z.string().min(1).max(80),
  /** That version's pixels, all of them, also when only a part was sent. */
  pixelSha256: pixelDigestSchema,
  /**
   * Present when the service got a PNG copy the asking device made of the picture as it shows it, because the attached
   * original is another kind of file, or a PNG only a browser can read. `from` is the original's own kind.
   */
  copy: z.strictObject({ from: z.enum(["image/png", "image/jpeg", "image/webp"]) }).optional(),
});
export type ImageEditSource = z.infer<typeof imageEditSourceSchema>;

/** Whether one area lies within another, both in the original's pixels. */
export function insideRegion(area: ImageRegion, whole: ImageRegion): boolean {
  return area.x >= whole.x && area.y >= whole.y && area.x + area.width <= whole.x + whole.width && area.y + area.height <= whole.y + whole.height;
}

/**
 * `POST /image-edits`. `requestId` is made once by the surface that asks and names this one submission for good: sending
 * the same request again answers with what already became of it and never submits a second time.
 */
export const imageEditRequestSchema = z.strictObject({
  version: z.literal(IMAGE_EDIT_VERSION),
  requestId: z.uuid(),
  conversationId: conversationIdSchema,
  provider: imageEditProviderIdSchema,
  source: imageEditSourceSchema,
  /** The edited version itself, as a PNG without metadata, and the digest of exactly those bytes. */
  input: z.strictObject({ mimeType: z.literal("image/png"), digest: digestSchema, contentBase64: z.string().min(1) }),
  region: imageRegionSchema,
  /**
   * The part of the version that is sent, in the original's pixels, when it is not all of it: the version was cut, or the
   * whole is more than the service takes. `input` is that part, `output` its size, and the marked area lies within it.
   */
  part: imageRegionSchema.optional(),
  instruction: imageEditInstructionSchema,
  transformations: z.array(imageEditStepSchema).min(1).max(IMAGE_EDIT_MAX_STEPS),
  output: imageEditOutputSchema,
  /** The earlier request this one deliberately repeats, after it failed or its outcome was never learned. */
  retryOf: z.uuid().optional(),
}).superRefine((request, context) => {
  const { part = { x: 0, y: 0, width: request.output.width, height: request.output.height } } = request;
  if (part.width !== request.output.width || part.height !== request.output.height) {
    context.addIssue({ code: "custom", path: ["output"], message: "the result is the size of the part that is sent" });
  } else if (!insideRegion(request.region, part)) {
    context.addIssue({ code: "custom", path: ["region"], message: "the marked area must lie inside the picture" });
  } else if (request.region.width === part.width && request.region.height === part.height) {
    context.addIssue({ code: "custom", path: ["region"], message: "mark part of the picture, so the rest can be kept" });
  }
  if (request.retryOf === request.requestId) {
    context.addIssue({ code: "custom", path: ["retryOf"], message: "a retry is a new request with an id of its own" });
  }
});
export type ImageEditRequest = z.infer<typeof imageEditRequestSchema>;

/**
 * Where a request stands. `unknown` means it was, or may have been, handed over and no trustworthy answer came back: it
 * is left only by asking the provider about the same request, never by sending it again.
 */
export const imageEditStateSchema = z.enum(["submitting", "running", "ready", "failed", "unknown"]);
export type ImageEditState = z.infer<typeof imageEditStateSchema>;

/** What the person did with the outcome. `open` still waits for them; `exported` left the node as a file of theirs. */
export const imageEditDecisionSchema = z.enum(["open", "adopted", "discarded", "exported"]);
export type ImageEditDecision = z.infer<typeof imageEditDecisionSchema>;
/** `open` takes an adoption back: the result waits again, so an undo survives a reload and a paid result is never lost to one. */
export const imageEditDecisionRequestSchema = z.strictObject({ decision: imageEditDecisionSchema });

/** Why a request failed or is unknown, as a code each surface words in the person's language. */
export const imageEditReasonSchema = z.enum([
  // Not accepted, so nothing was done and nothing is owed.
  "unreachable",
  "key-refused",
  "no-credit",
  "rejected",
  "rate-limited",
  "not-sent",
  // Accepted, and the provider or the result ended it. A charge is the provider's to decide.
  "moderated",
  "provider-error",
  "wrong-size",
  "unreadable-result",
  // Nobody knows yet.
  "no-answer",
  "interrupted",
  "still-running",
  "lost-contact",
  "not-found",
  "id-reused",
]);
export type ImageEditReason = z.infer<typeof imageEditReasonSchema>;

/** What the provider said it charged. In US dollars, because that is what its credits are priced in. */
const imageEditChargeSchema = z.strictObject({ credits: z.number().nonnegative(), usd: z.number().nonnegative() });
export type ImageEditCharge = z.infer<typeof imageEditChargeSchema>;

/** One request as a surface sees it: its whole lineage, and never a path, a key or the provider's own address. */
export const imageEditViewSchema = z.strictObject({
  requestId: z.uuid(),
  conversationId: conversationIdSchema,
  provider: z.strictObject({ id: imageEditProviderIdSchema, name: z.string().min(1).max(80) }),
  state: imageEditStateSchema,
  decision: imageEditDecisionSchema,
  source: imageEditSourceSchema.extend({ filename: z.string().min(1).max(255) }),
  /** The digest of the bytes that were sent. */
  inputDigest: digestSchema,
  region: imageRegionSchema,
  /** The part that was sent, when it was not the whole version. */
  part: imageRegionSchema.optional(),
  instruction: imageEditInstructionSchema,
  transformations: z.array(imageEditStepSchema).min(1).max(IMAGE_EDIT_MAX_STEPS),
  output: imageEditOutputSchema,
  /** The provider's own name for the request, once it answered with one. */
  providerRequestId: z.string().min(1).max(200).optional(),
  /** The result's bytes, once they are kept on this node. */
  result: z.strictObject({ digest: digestSchema, sizeBytes: z.int().positive() }).optional(),
  reason: imageEditReasonSchema.optional(),
  /**
   * `none`: it was not accepted, so nothing is owed. `possible`: it was, or may have been, accepted and no amount was
   * reported. `reported`: the provider said what it cost.
   */
  charge: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("none") }),
    z.strictObject({ kind: z.literal("possible") }),
    imageEditChargeSchema.extend({ kind: z.literal("reported") }),
  ]),
  /** Whether the provider can be asked what became of this same request. */
  canCheck: z.boolean(),
  retryOf: z.uuid().optional(),
  createdAt: instantSchema,
  updatedAt: instantSchema,
});
export type ImageEditView = z.infer<typeof imageEditViewSchema>;
export const imageEditResponseSchema = z.strictObject({ edit: imageEditViewSchema });
export const imageEditListSchema = z.strictObject({ edits: z.array(imageEditViewSchema) });

/** What a provider lists as its price, and when that was read. It is not a quote: the provider decides the charge. */
export const imageEditPriceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("unknown") }),
  z.strictObject({
    kind: z.literal("listed"),
    currency: z.literal("USD"),
    firstMegapixel: z.number().nonnegative(),
    nextMegapixel: z.number().nonnegative(),
    /** The day the provider's price page was read. */
    asOf: z.iso.date(),
  }),
]);
export type ImageEditPrice = z.infer<typeof imageEditPriceSchema>;

/** What leaves the machine, as codes each surface words. Only what a listed code names is ever sent. */
export const imageEditSentSchema = z.enum(["edited-image", "mask", "instruction"]);
export type ImageEditSent = z.infer<typeof imageEditSentSchema>;

/** The provider as the host describes it before anything is sent, and what stands between the person and a send. */
export const imageEditOfferSchema = z.strictObject({
  id: imageEditProviderIdSchema,
  name: z.string().min(1).max(80),
  /** The company that receives the picture. */
  company: z.string().min(1).max(80),
  /** The host the picture is sent to. */
  host: z.string().min(1).max(253),
  boundary: z.string().min(1).max(80),
  sends: z.array(imageEditSentSchema).min(1),
  price: imageEditPriceSchema,
  /** The largest picture the provider returns at its own size. */
  maxPixels: z.int().positive(),
});
export type ImageEditOffer = z.infer<typeof imageEditOfferSchema>;

/** `GET /image-edits/provider`: the offer, and whether a send would go through now. */
export const imageEditSetupSchema = z.strictObject({
  offer: imageEditOfferSchema,
  /** Whether a key for this provider is saved. Never its value, or anything about it. */
  keySaved: z.boolean(),
  /** Whether the owner's allowance covers this provider on this disclosure. */
  allowed: z.boolean(),
  /** Whether the execution policy refuses this kind of effect on this node. */
  refused: z.boolean(),
  /**
   * This node takes a PNG copy of a picture that is no plain PNG, and a part of a version. Said only to a page that asks
   * (`?copies=1`), because one from before reads this strictly; a node from before does not say it, and is not sent either.
   */
  copies: z.literal(true).optional(),
});
export type ImageEditSetup = z.infer<typeof imageEditSetupSchema>;

/** Whether a kept edit has something a page from before copies and parts cannot read. */
export function usesCopiesOrParts({ source, part, transformations }: Pick<ImageEditView, "part" | "transformations"> & {
  source: Pick<ImageEditSource, "copy">;
}): boolean {
  return source.copy !== undefined || part !== undefined || transformations.some((step) =>
    step.kind === "adjust" ? step.saturation !== undefined || step.crop !== undefined : step.kind === "provider-edit" && step.part !== undefined);
}

export const imageEditKeyRequestSchema = z.strictObject({
  provider: imageEditProviderIdSchema,
  value: z.string().min(1).max(4_096),
});

/** The provider's listed price for a picture of this size, in US dollars, or nothing when it lists none. */
export function listedImageEditPrice(price: ImageEditPrice, width: number, height: number): number | undefined {
  if (price.kind === "unknown") return undefined;
  const beyondFirst = Math.max(0, Math.ceil((width * height) / 1_000_000 - 1));
  return price.firstMegapixel + beyondFirst * price.nextMegapixel;
}
