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

const MAX_EDGE = 8192;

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
    region: imageRegionSchema.optional(),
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
  /** That version's pixels. */
  pixelSha256: pixelDigestSchema,
});
export type ImageEditSource = z.infer<typeof imageEditSourceSchema>;

function insideOutput(region: ImageRegion, output: ImageEditOutput): boolean {
  return region.x + region.width <= output.width && region.y + region.height <= output.height;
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
  instruction: imageEditInstructionSchema,
  transformations: z.array(imageEditStepSchema).min(1).max(IMAGE_EDIT_MAX_STEPS),
  output: imageEditOutputSchema,
  /** The earlier request this one deliberately repeats, after it failed or its outcome was never learned. */
  retryOf: z.uuid().optional(),
}).superRefine((request, context) => {
  if (!insideOutput(request.region, request.output)) {
    context.addIssue({ code: "custom", path: ["region"], message: "the marked area must lie inside the picture" });
  } else if (request.region.width === request.output.width && request.region.height === request.output.height) {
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
});
export type ImageEditSetup = z.infer<typeof imageEditSetupSchema>;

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
