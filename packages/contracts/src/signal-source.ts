import { z } from "zod";

/**
 * What a package's `signal-source` facet declares about the deliveries it can read (#525).
 *
 * Data only. The package says which header carries the signature and which fields of the body name the event; the host
 * verifies, reads and records. No package code runs, the shared secret is set by the person and never handed to the
 * package, and the only thing that can come out is a Signal for the one durable intake.
 */

export const SIGNAL_SOURCE_SCHEMA_VERSION = 1;
export const SIGNAL_SOURCE_DOCUMENT_MAX_BYTES = 16 * 1024;
/** The longest string one field of a delivery contributes to a signal. */
export const SIGNAL_SOURCE_VALUE_MAX = 4000;

/** A facet id of a signal source, and an event name: one segment of a topic. */
export const SIGNAL_SOURCE_SEGMENT = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const segmentSchema = z.string().regex(SIGNAL_SOURCE_SEGMENT, "one lower-case word of letters, digits, - and _");

/** A field of the delivery's JSON body: names joined by dots, a number for an array position. */
const fieldPathSchema = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+){0,7}$/, "field names joined by dots, such as item.id");

const fieldMapSchema = (max: number) =>
  z
    .record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/), fieldPathSchema)
    .refine((fields) => Object.keys(fields).length <= max, { message: `at most ${String(max)} fields` });

/** How far the sender's clock and this node's may differ for a delivery that signs its time. */
export const SIGNAL_SOURCE_TIMESTAMP_TOLERANCE_SECONDS = 300;

const headerNameSchema = z.string().regex(/^[A-Za-z0-9-]{1,64}$/);

/** How often a polled source is asked, when it does not say. */
export const SIGNAL_SOURCE_POLL_SECONDS = 300;

/**
 * A source the node asks rather than one that delivers to it: a URL answering JSON, and where its list of events is.
 * The URL's origin has to be one the facet declares, so what the package reaches is shown before it is installed.
 */
const pollSchema = z.strictObject({
  url: z.string().max(2000).refine((value) => {
    try {
      const url = new URL(value);
      return url.username === "" && url.password === "" && url.hash === "";
    } catch {
      return false;
    }
  }, "a URL without credentials or a fragment"),
  /** The field holding the list of events; absent when the answer is the list. */
  items: fieldPathSchema.optional(),
  intervalSeconds: z.number().int().min(60).max(86_400).default(SIGNAL_SOURCE_POLL_SECONDS),
  /** The header the person's key is sent in, when the source needs one. */
  auth: z.strictObject({ header: headerNameSchema, prefix: z.string().max(16).default("Bearer ") }).optional(),
});

export const signalSourceDocumentSchema = z.strictObject({
  schemaVersion: z.literal(SIGNAL_SOURCE_SCHEMA_VERSION),
  /** How a delivery proves it came from whoever holds the shared secret: HMAC over the exact bytes of the body. */
  verify: z.strictObject({
    scheme: z.literal("hmac-sha256"),
    header: headerNameSchema,
    /** What stands before the hex digest in the header, such as `sha256=`. */
    prefix: z.string().max(16).default("sha256="),
    /**
     * For a sender that signs when it sent: the header carrying the Unix time in seconds, and what is signed around it,
     * `<signedPrefix><time><separator><body>`. A delivery whose time is more than
     * `SIGNAL_SOURCE_TIMESTAMP_TOLERANCE_SECONDS` from the node's clock is refused, so a captured one cannot be replayed
     * later. Without it the signature is over the body alone.
     */
    timestamp: z
      .strictObject({
        header: headerNameSchema,
        separator: z.string().min(1).max(4).default("."),
        signedPrefix: z.string().max(16).default(""),
      })
      .optional(),
  }).optional(),
  poll: pollSchema.optional(),
  event: z.strictObject({
    /** The sender's own id for the event. Read from the signed body, so a resend is recorded once. */
    id: fieldPathSchema,
    /** Which field says what happened. */
    name: fieldPathSchema,
    /** The events this source yields. Any other is answered and not recorded. */
    events: z.array(segmentSchema).min(1).max(32),
    occurredAt: fieldPathSchema.optional(),
    subject: z
      .strictObject({
        type: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/).optional(),
        id: fieldPathSchema.optional(),
        refs: fieldMapSchema(8).optional(),
      })
      .optional(),
    /** The only parts of the body a signal carries. */
    payload: fieldMapSchema(32),
    /** A field whose value marks an event Clark's own work caused, which standing requests then ignore. */
    selfGenerated: z.strictObject({ path: fieldPathSchema, equals: z.array(z.string().max(200)).min(1).max(16) }).optional(),
  }),
}).refine((document) => (document.verify === undefined) !== (document.poll === undefined), {
  message: "a source says how a delivery is verified (verify) or where it is polled (poll), one of the two",
  path: ["verify"],
});
export type SignalSourceDocument = z.infer<typeof signalSourceDocumentSchema>;
