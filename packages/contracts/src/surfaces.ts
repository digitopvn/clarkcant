import { grantOfferSchema } from "./permission-grants.ts";
import { z } from "zod";
import { jsonObject } from "./any-json.ts";

import { attachmentRefSchema } from "./attachments.ts";
import { referenceBlockSchema, referenceToken } from "./composer-references.ts";
import { protectedShotIdSchema } from "./desktop-context.ts";
import { changelogCardSchema } from "./release-notes.ts";
import { commandCardSchema } from "./slash-commands.ts";
import { feedbackCardSchema } from "./feedback.ts";
import { declaredReachSchema } from "./declared-reach.ts";
import {
  DIRECTORY_VERSION_MAX,
  directorySourceStateSchema,
  packageSourceSchema,
  riskLaneSchema,
  unreadListingFieldsSchema,
  widgetAppearanceClaimsSchema,
} from "./directory.ts";
import { directorySourceKindSchema, facetKindSchema } from "./install.ts";
import { attachmentIdSchema, conversationIdSchema, digestSchema, instantSchema, platformSchema, taskIdSchema } from "./primitives.ts";
import { turnOriginSchema } from "./turn-origin.ts";
import { MAX_WEBSITE_SHOTS } from "./website-review.ts";
import { widgetSnapshotSchema } from "./widgets.ts";

/**
 * Conversation surfaces.
 *
 * The timeline is a list of message blocks. Rich responses are a block type, not
 * a separate screen, which is what lets one conversation hold text, a pinned
 * widget, an install card and an approval card without a navigation model.
 *
 * Two categories are kept apart on purpose:
 *
 * - Ordinary blocks come from a widget or a pack and are rendered inside the
 *   conversation.
 * - Host-owned cards (`system-card`, `approval-card`, `credential-card`,
 *   `connection-card`) carry trust state. A third-party widget may draw
 *   something that looks like an approval, but it cannot mint one, because these
 *   block types are constructed by the host with host chrome.
 */

export const messageRoleSchema = z.enum(["user", "assistant", "system", "tool"]);
export type MessageRole = z.infer<typeof messageRoleSchema>;

/** The person's own surfaces a user message can come in on (`MessageRecord.surface`). */
export const messageSurfaceSchema = z.enum(["composer", "voice"]);
export type MessageSurface = z.infer<typeof messageSurfaceSchema>;
/**
 * The request header the page's composer sends with a message it posts. Relays (the WebSocket `request` frame, MCP)
 * build their own headers and never forward a client's, and `clarkcant` sends none, so a message posted through any of
 * them is stored without a surface.
 */
export const COMPOSER_SURFACE_HEADER = "x-clarkcant-surface";

export const textBlockSchema = z.strictObject({
  type: z.literal("text"),
  format: z.enum(["plain", "markdown"]),
  content: z.string().max(200_000),
  /** Streaming keeps a stable block identity so the UI never remounts mid-stream. */
  streaming: z.boolean(),
});

/**
 * A tool call, as the transcript recorded it.
 *
 * Built by the node, because the node is what ran the tool: the model asks and this is the record of
 * what happened, carrying the arguments and the result so the widget can show them again after the
 * fact. It is deliberately not a host-owned card — it makes no claim about the node's state, and the
 * host-owned list is the set of things a widget must not be able to mint.
 */
export const toolActivityBlockSchema = z.strictObject({
  type: z.literal("tool-activity"),
  /** The provider's identifier for this call, so a start and an end can be the same widget. */
  toolCallId: z.string().min(1).max(128),
  /** The tool's own name, e.g. `show_view` or `search_files`. */
  name: z.string().min(1).max(120),
  /** One line for a reader: what this call was for. */
  label: z.string().min(1).max(300),
  status: z.enum(["running", "done", "failed"]),
  /** The arguments the model passed, as data rather than as a string to be parsed again. */
  args: jsonObject,
  /** What the tool returned, once it has. */
  result: z.string().max(20_000).optional(),
  /** A language hint for the arguments and the result, so the widget can colour them. */
  language: z.string().max(40).optional(),
  /** The path the call touched, when it touched one. */
  path: z.string().max(1000).optional(),
  startedAt: instantSchema,
  endedAt: instantSchema.optional(),
});

/**
 * The model's own reasoning, when the provider exposes it.
 *
 * Separate from a `text` block because it is not the reply: it is what the model said to itself on the
 * way there, and an interface that mixes the two shows the user something the model did not address to
 * them. Collapsed by default for the same reason.
 */
export const reasoningBlockSchema = z.strictObject({
  type: z.literal("reasoning"),
  content: z.string().max(100_000),
  startedAt: instantSchema,
  endedAt: instantSchema.optional(),
});

export const surfaceBlockSchema = z.strictObject({
  type: z.literal("surface"),
  /** Which widget definition rendered this, for history fidelity. */
  definitionRef: z
    .strictObject({ id: z.string().min(1).max(160), version: z.string().min(1).max(80) })
    .optional(),
  snapshot: widgetSnapshotSchema,
});

export const widgetRefBlockSchema = z.strictObject({
  type: z.literal("widget-ref"),
  instanceId: z.string().min(1).max(128),
  displayMode: z.enum(["inline", "compact"]),
  /**
   * When the instance cannot be mounted, this is what the user sees instead. A
   * missing renderer must never make a message disappear.
   */
  textAlternative: z.string().min(1).max(4000),
});

/**
 * A browser session the node is driving, and who has the wheel.
 *
 * This card exists because the one capability that runs unsupervised is also the one where "the agent is still
 * driving" has to be something the host can change rather than something the user waits out. The card states who
 * is driving and offers the two verbs that change it; it never claims a session stopped because a button was
 * pressed.
 *
 * `leaseEpoch` is carried so a card can be reasoned about next to the action it describes: an action planned
 * under an older epoch than the card shows was planned before the last change of hands.
 */
/**
 * A captured frame of the screen a session is driving, as a reference to bytes this node holds.
 *
 * Named `previewFrame` and not `preview` on purpose: `preview` on a session card is already the **state** the node
 * reports (whether it can observe the surface at all), and the client reads it that way. One field with two
 * meanings is how a card comes to say "available" while showing nothing, or to look observable while the bytes
 * underneath it are a stale frame.
 *
 * A reference and not the bytes, for the reason the driver's own observation comment gives: raw frames never enter
 * the event log. `capturedAt` travels with it because a preview without the moment it was taken cannot be shown
 * honestly — a card must be able to say "this is what it looked like then", never "this is what it looks like".
 * `viewport` is the size it was captured at, so the frame is laid out as it was rather than stretched to fit.
 */
export const browserPreviewFrameSchema = z.strictObject({
  /*
   * The digest the node serves the bytes under, and the only reference needed: the blob store is content-addressed,
   * so the digest already resolves to the file. The route that reads it re-checks that the frame belongs to the
   * principal on every read, so a reference here is never a capability that outlives the conversation.
   */
  digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  viewport: z.strictObject({ width: z.int().positive(), height: z.int().positive() }),
  capturedAt: instantSchema,
});
export type BrowserPreviewFrame = z.infer<typeof browserPreviewFrameSchema>;

export const browserSessionCardSchema = z.strictObject({
  type: z.literal("browser-session-card"),
  owner: z.literal("host"),
  cardId: z.string().min(1).max(128),
  sessionId: z.string().min(1).max(128),
  label: z.string().min(1).max(300),
  driver: z.enum(["agent", "user"]),
  status: z.enum(["running", "stopped"]),
  leaseEpoch: z.int().nonnegative(),
  updatedAt: instantSchema,
  /*
   * Whether the node can observe the surface, and why not when it cannot. Declared here because the client reads
   * them and a card that omitted them would leave the interface guessing at the one thing it must not guess about.
   */
  preview: z.enum(["available", "needs-permission", "unavailable"]).optional(),
  previewReason: z.string().min(1).max(300).optional(),
  /*
   * Optional, and its absence is meaningful: a card with no frame is one where nobody captured the screen, or
   * where the capture failed. That is a different statement from a card whose frame is stale, and the interface
   * has to be able to tell them apart rather than showing an empty box as if it were the screen.
   */
  previewFrame: browserPreviewFrameSchema.optional(),
});
export type BrowserSessionCard = z.infer<typeof browserSessionCardSchema>;

/**
 * A desktop session the node is driving.
 *
 * The same lease model as a browser session, and the same two verbs, because the question "who may act on this"
 * does not change with the surface. What differs is observation: on a desktop the operating system owns the
 * permission to see the screen, so `preview` is a first-class state rather than an error, and a card that showed a
 * blank or stale view as if it were live would be claiming a view of somebody's screen that nobody has.
 */
export const computerSessionCardSchema = z.strictObject({
  type: z.literal("computer-session-card"),
  owner: z.literal("host"),
  cardId: z.string().min(1).max(128),
  sessionId: z.string().min(1).max(128),
  label: z.string().min(1).max(300),
  driver: z.enum(["agent", "user"]),
  status: z.enum(["running", "stopped"]),
  leaseEpoch: z.int().nonnegative(),
  preview: z.enum(["available", "needs-permission", "unavailable"]),
  /** Why the screen cannot be observed. Shown, because the fix is something the user has to do. */
  previewReason: z.string().min(1).max(500).optional(),
  updatedAt: instantSchema,
});
export type ComputerSessionCard = z.infer<typeof computerSessionCardSchema>;

/**
 * A terminal the node opened: a real shell in a pseudo-terminal, on this node, with the person's own permissions.
 *
 * Host-owned for the reason a browser session is: the thing behind it acts on the machine, so neither a pack nor a
 * model may mint the card that connects to it. The card is a **reference**, not a recording — the live screen comes
 * from the node over its own channel, and a card whose terminal no longer exists says so instead of replaying
 * anything as if it were live.
 *
 * `prefill` and `ran` are separate facts. A command typed into the prompt and waiting for Enter is the way a person
 * confirms it, and a card that could not tell "waiting for you" from "already ran" would be claiming an effect
 * nobody performed.
 */
export const terminalSessionCardSchema = z.strictObject({
  type: z.literal("terminal-session-card"),
  owner: z.literal("host"),
  cardId: z.string().min(1).max(128),
  terminalId: z.string().min(1).max(128),
  title: z.string().min(1).max(300),
  /** The directory the shell started in. Shown, because it is the one fact that says what a command will touch. */
  cwd: z.string().min(1).max(1000),
  /** A command left at the prompt, not run. */
  prefill: z.string().min(1).max(2000).optional(),
  /** A command the node ran when it opened the terminal, after policy allowed it. */
  ran: z.string().min(1).max(2000).optional(),
  createdAt: instantSchema,
});
export type TerminalSessionCard = z.infer<typeof terminalSessionCardSchema>;

/**
 * One directory listing.
 *
 * A search result is a **claim by a directory**, not a fact about the local machine, and it carries exactly the
 * fields that let a person judge it: where it comes from, which version, the digest the install path will check, and
 * the risk lane the isolation implies. `digest` is not optional: an artifact nobody can verify is not a result, and
 * listing one would offer an install that fails later.
 */
export const marketplaceResultSchema = z.strictObject({
  packageId: z.string().min(1).max(200),
  /** The listing's own bound (`directoryVersionSchema`), so a listed version always fits the card that shows it. */
  version: z.string().min(1).max(DIRECTORY_VERSION_MAX),
  displayName: z.string().min(1).max(200),
  description: z.string().max(1000),
  source: packageSourceSchema,
  digest: z.string().min(1).max(200),
  /**
   * For a listing by a path on this machine: the content digest of its files (`digestOfDirectory`) the node computed
   * when it listed them. The Install button sends it back, and the node refuses the install (`409 DIGEST_MISMATCH`) when
   * the files changed since this list was made. The check is at install time: a local package stays linked to its path
   * rather than copied, so later edits to its files are not re-checked. Absent for a git or npm listing, whose fetch
   * checks `digest`, and for a path whose files could not be digested when they were listed (unreadable, linked, or too
   * large to verify).
   */
  contentDigest: z.string().min(1).max(200).optional(),
  riskTier: riskLaneSchema,
  /**
   * The listing's widget appearance claims (`widgetAppearanceClaimsSchema`), so a row can say a widget keeps a fixed
   * look before it is installed. A claim, never authority: the installed widget definition decides.
   */
  widgetAppearance: widgetAppearanceClaimsSchema.optional(),
  /**
   * What installing lets the package reach (`declaredReachSchema`): origins, secrets by name, browser-token providers
   * and accounts, each with its purpose, shown before the Install press. Absent means it reaches none. Binding, unlike
   * the claims: the install refuses an artifact whose manifest declares a different reach.
   */
  declaredReach: declaredReachSchema.optional(),
  /**
   * Fields the listing carries that this node does not read (`readDirectoryEntry`): how many and the first few names,
   * never their values. Present only when there were some, so the row says it shows less than the listing does; a newer
   * Clark reads them.
   */
  unreadFields: unreadListingFieldsSchema.optional(),
  facets: z.array(facetKindSchema).max(facetKindSchema.options.length),
  platforms: z.array(platformSchema).max(10),
  /**
   * Which configured directory source listed this row: the person's index file, a marketplace they added, or the
   * official Marketplace. Said on the row because results from several sources share one card; a listing whose origin
   * is invisible would present a third party's claim as something this machine knows.
   */
  origin: z.strictObject({ kind: directorySourceKindSchema, label: z.string().min(1).max(300) }).optional(),
  /**
   * The id of the source that listed this row (`local`, `official`, `custom-<hash>`), sent back by the Install button.
   * Pressing Install on a row is choosing that source: the node installs only a listing that same source still owns, and
   * it is what lets a person install from a later source while an earlier one cannot be read, or switch the source an
   * installed package comes from. Absent on a card made before sources were named.
   */
  sourceId: z.string().min(1).max(120).optional(),
});
export type MarketplaceResult = z.infer<typeof marketplaceResultSchema>;

/**
 * One directory source that did not fully answer a search, as the card says it: stale (listed from an earlier copy),
 * not fetched, unreachable, unsupported or unreadable, with the reason. A `ready` source is not listed.
 */
export const marketplaceSourceNoteSchema = z.strictObject({
  kind: directorySourceKindSchema,
  label: z.string().min(1).max(300),
  state: directorySourceStateSchema.exclude(["ready"]),
  /** When the listed copy of a stale source was fetched. */
  fetchedAt: z.string().min(1).max(40).optional(),
  reason: z.string().min(1).max(500).optional(),
});
export type MarketplaceSourceNote = z.infer<typeof marketplaceSourceNoteSchema>;

/**
 * The results of a marketplace search, as the conversation shows them.
 *
 * Host-owned, because a result asserts a digest and a risk lane. A pack or a model that could mint this block could
 * draw a listing that looks verified while pointing at bytes nobody has hashed.
 *
 * `directory` is required and named. A listing whose origin is invisible would present what some index says as
 * something this machine knows, which is the same mistake as showing cached data as live.
 *
 * An empty `results` and an `unavailableReason` are different truths — "the directory has nothing" and "the
 * directory could not be consulted" — so the reason is a separate field rather than an empty list.
 */
export const marketplaceResultsBlockSchema = z.strictObject({
  type: z.literal("marketplace-results"),
  owner: z.literal("host"),
  cardId: z.string().min(1).max(128),
  query: z.string().max(200),
  directory: z.string().min(1).max(300),
  results: z.array(marketplaceResultSchema).max(50),
  unavailableReason: z.string().min(1).max(500).optional(),
  /** The sources that did not fully answer, so a partial answer is not read as the whole directory. */
  sources: z.array(marketplaceSourceNoteSchema).max(16).optional(),
});
export type MarketplaceResultsBlock = z.infer<typeof marketplaceResultsBlockSchema>;

export const artifactBlockSchema = z.strictObject({
  type: z.literal("artifact"),
  artifactId: z.string().min(1).max(128),
  mimeType: z.string().min(1).max(200),
  sizeBytes: z.int().nonnegative(),
  digest: z.string().min(1).max(120),
  label: z.string().min(1).max(300),
  /** Set when the artifact came from another node, so provenance stays visible. */
  originNodeId: z.string().min(1).max(128).optional(),
});

export const evidenceBlockSchema = z.strictObject({
  type: z.literal("evidence"),
  kind: z.enum([
    "exit-status",
    "file-diff",
    "file-version",
    "api-receipt",
    "read-after-write",
    "browser-observation",
    "test-output",
    "screenshot",
    "log-excerpt",
    "absent",
  ]),
  summary: z.string().min(1).max(4000),
  verdict: z.enum(["verified", "not-verified", "contradicted"]),
  ref: z.string().min(1).max(300).optional(),
});

/**
 * What the model note says, as data: how long the turn took, and the model the person chose when another one answered.
 *
 * Versioned: a note written now says `version: 1`. A reader that meets a note without it — one written before it
 * existed — or with a version it does not know, reads the same facts from the note's rows as before.
 */
export const MODEL_NOTE_VERSION = 1;
export const modelNoteSchema = z.strictObject({
  version: z.literal(MODEL_NOTE_VERSION),
  /** How long the model took to answer, in milliseconds: the figure the note's time row shows. */
  elapsedMs: z.number().int().nonnegative(),
  /** Set when a fallback answered instead of the chosen model; `from` is the chosen one, `provider/model`. */
  fallback: z.strictObject({ from: z.string().min(1).max(1000) }).optional(),
});
export type ModelNote = z.infer<typeof modelNoteSchema>;

/**
 * Host-owned trust card.
 *
 * `owner` is always the host, and the renderer uses it to apply host chrome and to place the card
 * outside any widget iframe. That placement is real; the field is not a proof of origin. A schema
 * literal only says what value the field must hold, and a forger that holds the right value passes
 * it — so this type is kept out of third-party reach by construction instead: the node builds these
 * cards itself and never accepts one from model, widget or pack output, and `prepareBlocksForRender`
 * rejects any that arrive from a non-host origin (acceptance test T41).
 */
export const systemCardBlockSchema = z.strictObject({
  type: z.literal("system-card"),
  owner: z.literal("host"),
  cardId: z.string().min(1).max(128),
  subject: z.enum([
    "task",
    "install",
    "capability",
    "connection",
    "peer",
    "budget",
    "voice",
    "automation",
    "onboarding",
  ]),
  title: z.string().min(1).max(300),
  /** One live card per subject; updates replace in place instead of appending. */
  status: z.enum([
    "needs-decision",
    "downloading",
    "verifying",
    "needs-sign-in",
    "ready",
    "blocked",
    "working",
    "done",
    "failed",
  ]),
  detail: z.string().min(1).max(4000),
  /** Target node, always shown when an action will run somewhere specific. */
  targetNode: z
    .strictObject({ nodeId: z.string().min(1).max(128), label: z.string().min(1).max(200) })
    .optional(),
  /** Real underlying state, kept as typed fields rather than prose only. */
  fields: z.array(
    z.strictObject({
      label: z.string().min(1).max(200),
      value: z.string().min(1).max(1000),
      /** Set when a value is a guess or a cached read, so it can be styled as such. */
      freshness: z.enum(["live", "cached", "sample", "unknown"]).optional(),
    }),
  ).max(64),
  /**
   * What the host offers after a message was not sent for its data class: send that message again on a model of the
   * person's pool that may receive it (when one exists), or open AI & Routing. The node accepts only what it wrote here.
   */
  recovery: z
    .strictObject({
      kind: z.literal("data-class"),
      messageId: z.string().min(1).max(128),
      dataClass: z.string().min(1).max(40),
      /** `provider/id` of the model that refused, so a retry looks the offer up the way it was made. */
      blocked: z.string().max(330).optional(),
      model: z.strictObject({ provider: z.string().min(1).max(128), id: z.string().min(1).max(200) }).optional(),
    })
    .optional(),
  /**
   * The same numbers as `fields`, typed, for interfaces that draw a statusline of their own.
   *
   * The card shows them as rows for a reader; the composer shows a subset of them on one line. Reading the
   * rows back would mean parsing prose written for a person, so the numbers travel as numbers.
   */
  metrics: z
    .strictObject({
      thinkingLevel: z.string().max(40).optional(),
      inputTokens: z.number().int().nonnegative().optional(),
      outputTokens: z.number().int().nonnegative().optional(),
      cacheReadTokens: z.number().int().nonnegative().optional(),
      cacheWriteTokens: z.number().int().nonnegative().optional(),
      costUsd: z.number().nonnegative().optional(),
      contextTokens: z.number().int().nonnegative().optional(),
      contextWindow: z.number().int().positive().optional(),
      tokensPerSecond: z.number().nonnegative().optional(),
      cwd: z.string().max(500).optional(),
    })
    .optional(),
  /**
   * The facts of the note that records which model answered a turn (`subject: "connection"`), typed, so an interface
   * reads them without parsing the rows, which are written in the person's language. See `modelNoteSchema`.
   */
  modelNote: modelNoteSchema.optional(),
  /** Whether the user can back out, and what that does. */
  cancellable: z.boolean(),
  updatedAt: instantSchema,
});

export const approvalCardBlockSchema = z.strictObject({
  type: z.literal("approval-card"),
  owner: z.literal("host"),
  approvalId: z.string().min(1).max(128),
  /** The operation in the user's words, not the model's. */
  operationDescription: z.string().min(1).max(2000),
  /**
   * Digest of exactly what will run. Shown so that an approved plan cannot be
   * swapped for a different one between display and execution.
   */
  operationDigest: z.string().min(1).max(120),
  /**
   * The exact operation, as JSON, so that approving it runs what was displayed.
   *
   * The digest proves the payload is the one that was shown; this field is what actually runs. Keeping
   * it in the message rather than in a table means the approved operation and its receipt travel
   * together, and there is no second copy to drift.
   */
  payload: z.string().min(1).max(4000).optional(),
  /**
   * What the node offers to remember with a yes. Written by the host; the node holds its own copy and acts only on that
   * one, so this is what the card shows and not what is granted.
   */
  remember: grantOfferSchema.optional(),
  effectCategory: z.enum([
    "read",
    "local-write",
    "external-write",
    "destructive",
    "financial",
    "communication",
    "media-capture",
  ]),
  /** Bound target so approval is never abstract. */
  targetNode: z
    .strictObject({ nodeId: z.string().min(1).max(128), label: z.string().min(1).max(200) })
    .optional(),
  account: z.string().min(1).max(300).optional(),
  expiresAt: instantSchema,
  /** The model cannot approve; this records who is allowed to. */
  decider: z.literal("user"),
  decision: z.enum(["pending", "granted", "denied", "expired"]),
  decidedAt: instantSchema.optional(),
  /**
   * Who asked for the turn that wants this, as the node recorded it when it accepted the message. The card names it
   * when it is not the person, so an approval asked for by an AI client over MCP says so. Absent on cards made before
   * it was recorded and on cards no turn asked for.
   */
  origin: turnOriginSchema.optional(),
});

export const credentialCardBlockSchema = z.strictObject({
  type: z.literal("credential-card"),
  owner: z.literal("host"),
  requestId: z.string().min(1).max(128),
  /**
   * Who asked for the turn that raised it, written by the host when the card is made. The turn that carries on after the
   * value is saved keeps it; a card without one starts no turn.
   */
  origin: turnOriginSchema.optional(),
  /** What the credential is for, in plain language. */
  purpose: z.string().min(1).max(1000),
  /**
   * The longer explanation, when the purpose line is not enough.
   *
   * Shown under the field rather than instead of it: a person deciding whether to paste a key into a form deserves
   * to know which node will use it and for what, and `purpose` is one line by design.
   */
  description: z.string().max(1000).optional(),
  /**
   * Who will use it, in the vocabulary the node enforces, e.g. `command:git` or `capability:github`.
   *
   * On the card because it is the honest answer to "what will this be used for": the consumer list is what the
   * secret broker checks before handing a value to anything, so showing it here is showing the actual rule.
   */
  consumer: z.string().max(200).optional(),
  /** Where the secret lives and which account it belongs to, e.g. `node:macbook`. */
  scope: z.string().max(200).optional(),
  /**
   * What kind of secret this is, so the node records what the requester said it was.
   *
   * Carried on the card rather than guessed from the name on submit: the requester knows whether this is a token or
   * a password, and a name is not a reliable way to tell.
   */
  secretKind: z.enum(["api-key", "token", "password", "webhook-secret", "other"]).optional(),
  /** Where the input goes. Never the transcript, never the model. */
  destination: z.enum(["vault-node", "system-browser", "provider-page"]),
  fields: z.array(
    z.strictObject({
      name: z.string().min(1).max(120),
      label: z.string().min(1).max(200),
      /** Masked entry; the value never enters history. */
      masked: z.boolean(),
      /** Host-only fields are rendered by the host, not by any widget. */
      hostOwned: z.literal(true),
    }),
  ).max(16),
  expiresAt: instantSchema,
});

export const connectionCardBlockSchema = z.strictObject({
  type: z.literal("connection-card"),
  owner: z.literal("host"),
  connectionRef: z.string().min(1).max(160),
  provider: z.string().min(1).max(200),
  /** Actual account, once verified. Absent while unverified. */
  account: z.string().min(1).max(300).optional(),
  status: z.enum([
    "unconfigured",
    "proposal",
    "awaiting_user_consent",
    "authorizing",
    "verifying_account_and_scopes",
    "probing_capability",
    "connected",
    "needs_reauth",
    "degraded",
    "revoked",
    "denied",
    "partial",
    "expired",
    "failed",
  ]),
  grantedScopes: z.array(z.string().min(1).max(300)).max(64),
  /** Scopes the user did not grant, so "partial" is visible rather than implied. */
  missingScopes: z.array(z.string().min(1).max(300)).max(64),
  /** Which node holds the credential. Connections do not silently migrate. */
  credentialNodeId: z.string().min(1).max(128),
  lastProbeAt: instantSchema.optional(),
  lastProbeResult: z.enum(["pass", "fail", "not-run"]).optional(),
});

/**
 * A task that is still running.
 *
 * Steps are the unit here rather than a percentage. A progress card showing only "60%" invites
 * the question "doing what", and a card listing steps the host has not actually reached is worse
 * than no card at all — so a step is only present once there is something true to say about it.
 */
export const taskProgressCardSchema = z.strictObject({
  type: z.literal("task-progress-card"),
  owner: z.literal("host"),
  cardId: z.string().min(1).max(128),
  taskId: z.string().min(1).max(128),
  goal: z.string().min(1).max(2000),
  status: z.enum(["queued", "working", "blocked", "needs-decision"]),
  steps: z
    .array(
      z.strictObject({
        label: z.string().min(1).max(300),
        status: z.enum(["pending", "active", "done", "failed", "skipped"]),
        detail: z.string().max(1000).optional(),
      }),
    )
    .max(64),
  /** Where the work runs, so a task on another node is never shown as if it were local. */
  targetNode: z
    .strictObject({ nodeId: z.string().min(1).max(128), label: z.string().min(1).max(200) })
    .optional(),
  startedAt: instantSchema,
  updatedAt: instantSchema,
  cancellable: z.boolean(),
});

/** A pointer to one observed draft. It carries neither a checkout path nor any right to write. */
export const readmeReviewBindingSchema = z.strictObject({
  version: z.literal(1),
  conversationId: conversationIdSchema,
  runId: z.string().min(1).max(128),
  taskRevision: z.int().nonnegative(),
  digest: digestSchema,
});
export type ReadmeReviewBinding = z.infer<typeof readmeReviewBindingSchema>;

const gitObjectIdSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);

/** Recorded Git state for one managed repository. No checkout path or permission to act. */
export const gitObservationBindingSchema = readmeReviewBindingSchema.extend({
  repositoryId: z.string().regex(/^[a-f0-9]{64}$/),
  baseSha: gitObjectIdSchema,
  headSha: gitObjectIdSchema,
  observedAt: instantSchema,
});
export type GitObservationBinding = z.infer<typeof gitObservationBindingSchema>;

export const gitObservationResponseSchema = z.union([
  /** `repository`: another Git repository has appeared inside the copy, so its changes cannot be told apart. */
  z.strictObject({ status: z.literal("unavailable"), why: z.literal("repository").optional() }),
  z.strictObject({
    status: z.enum(["current", "stale"]), headSha: gitObjectIdSchema,
    digest: digestSchema, observedAt: instantSchema,
    /** Opt-in hint only. Opening the observed patch checks access and both Git identifiers again. */
    canPreviewPatch: z.literal(true).optional(),
    /** Opt-in hint only: these are a coding agent's changes, which the person can put into the project folder. */
    canBringIn: z.literal(true).optional(),
  }),
]);
export type GitObservationResponse = z.infer<typeof gitObservationResponseSchema>;

export const selectedPatchRequestSchema = z.strictObject({
  version: z.literal(1),
  binding: gitObservationBindingSchema,
  headSha: gitObjectIdSchema,
  digest: digestSchema,
});
export type SelectedPatchRequest = z.infer<typeof selectedPatchRequestSchema>;

const selectedPatchText = z.string().min(1).max(32 * 1024).refine((text) => new TextEncoder().encode(text).length <= 32 * 1024);
const reviewedRevision = z.strictObject({
  workId: z.string().min(1).max(128), headSha: gitObjectIdSchema, digest: digestSchema,
});

/** The inner identifiers describe the review. The outer preview identifies the current revision. */
const availableChanges = reviewedRevision.extend({ status: z.literal("available"), patch: selectedPatchText });
export const changesSinceReviewSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("unavailable") }),
  reviewedRevision.extend({ status: z.literal("same") }),
  availableChanges,
]);
export type ChangesSinceReview = z.infer<typeof changesSinceReviewSchema>;

/** Why a patch cannot be opened, or changes cannot be read, when that can be said. */
const unreadableDiffSchema = z.enum(["repository", "staged", "too-large", "not-text"]);

export const selectedPatchResponseSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("restored"), headSha: gitObjectIdSchema, digest: digestSchema, observedAt: instantSchema,
    sinceReview: availableChanges,
  }),
  z.strictObject({ status: z.literal("unavailable"), why: unreadableDiffSchema.optional() }),
  z.strictObject({ status: z.literal("changed") }),
  z.strictObject({
    status: z.literal("available"), headSha: gitObjectIdSchema, digest: digestSchema, observedAt: instantSchema,
    patch: selectedPatchText,
    sinceReview: changesSinceReviewSchema.optional(),
    canReview: z.literal(true).optional(),
  }),
]);
export type SelectedPatchResponse = z.infer<typeof selectedPatchResponseSchema>;

export const selectedPatchReviewResponseSchema = z.union([
  z.strictObject({ status: z.enum(["changed", "unavailable", "busy"]) }),
  z.strictObject({ status: z.enum(["queued", "running"]), workId: z.string().min(1).max(128) }),
]);
export type SelectedPatchReviewResponse = z.infer<typeof selectedPatchReviewResponseSchema>;

/** Findings describe one read. They are untrusted text and never authorize an action. */
export const selectedPatchReviewSchema = z.strictObject({
  version: z.literal(1),
  workId: z.string().min(1).max(128),
  headSha: gitObjectIdSchema,
  digest: digestSchema,
  observedAt: instantSchema,
  model: z.string().min(1).max(256),
  findings: z.string().trim().min(1).max(8000),
  /** Absent when whoever reviewed it reported no usage. A count is never estimated in its place. */
  tokens: z.int().positive().optional(),
  estimatedCostUsd: z.number().positive().optional(),
});
export type SelectedPatchReview = z.infer<typeof selectedPatchReviewSchema>;

/** A host-only pointer. The local preview expires and no pixels are stored in the message. */
export const websitePreviewBinding = z.strictObject({
  version: z.literal(1),
  conversationId: conversationIdSchema,
  digest: digestSchema,
  width: z.int().positive().max(16384),
  height: z.int().positive().max(16384),
  expiresAt: instantSchema,
});

const overviewShot = z.strictObject({ slot: z.literal("overview"), preview: websitePreviewBinding });
const sectionShot = z.strictObject({ slot: z.literal("section"), preview: websitePreviewBinding });

/**
 * A page the public capture may not open, because it needs the person's own sign-in. The shot waits; nothing here asks
 * for a password, and nothing captures a screen until the person does it themselves. `ways` lists what can go on now.
 */
const protectedShotSchema = z.strictObject({
  shotId: protectedShotIdSchema,
  conversationId: conversationIdSchema,
  target: z.literal("dashboard"),
  reason: z.literal("own-sign-in"),
  /** Whether the node that asked has a screen of its own. */
  headless: z.boolean(),
  ways: z.array(z.enum(["desktop-capture", "operator-handback"])).min(1).max(2),
  expiresAt: instantSchema,
  /** Where the picture belongs among the others, counted from 0, as the person named them. */
  position: z.int().min(0).max(MAX_WEBSITE_SHOTS - 1).optional(),
});
export type ProtectedShot = z.infer<typeof protectedShotSchema>;

/**
 * A task that has finished.
 *
 * `outcome` and `evidence` are separate fields on purpose. A task that ran to completion without
 * producing evidence did not succeed, and a single field would force the card to choose between
 * reporting that the run ended and reporting whether it achieved anything.
 */
export const taskSummaryCardSchema = z.strictObject({
  type: z.literal("task-summary-card"),
  readmeReview: readmeReviewBindingSchema.optional(),
  gitObservations: z.array(gitObservationBindingSchema).min(1).max(8).optional(),
  patchReview: selectedPatchReviewSchema.optional(),
  websitePreview: websitePreviewBinding.optional(),
  /** The pictures in the order they were asked for. The homepage alone is `websitePreview`. */
  websiteShots: z.union([z.tuple([overviewShot, sectionShot]), z.tuple([sectionShot, overviewShot]), z.tuple([sectionShot])]).optional(),
  protectedShot: protectedShotSchema.optional(),
  /** The task these pictures were first taken in, for a card that holds a retake. The dashboard picture stays with that task. */
  selectionOf: taskIdSchema.optional(),
  /** The project whose README the person asked these pictures for. The preview offers that step; nothing is placed by itself. */
  readmeProject: z.string().min(1).max(100).optional(),
  /** What the second page is, when it is not a guide. */
  sectionPage: z.literal("pricing").optional(),
  owner: z.literal("host"),
  cardId: z.string().min(1).max(128),
  taskId: z.string().min(1).max(128),
  goal: z.string().min(1).max(2000),
  outcome: z.enum(["succeeded", "failed", "cancelled", "not-verified"]),
  evidence: z.enum(["verified", "not-verified", "contradicted"]),
  durationMs: z.number().int().nonnegative(),
  /** What the task touched, so "done" is not taken on trust. */
  changes: z
    .array(
      z.strictObject({
        target: z.string().min(1).max(1000),
        kind: z.enum(["created", "modified", "deleted", "read"]),
      }),
    )
    .max(200),
  summary: z.string().min(1).max(4000),
  updatedAt: instantSchema,
});

/**
 * Every task in a conversation, in one place.
 *
 * A conversation accumulates tasks, and without a single view of them the only way to find out
 * whether something is still running is to scroll until you recognise it.
 */
export const taskOverviewCardSchema = z.strictObject({
  type: z.literal("task-overview-card"),
  owner: z.literal("host"),
  cardId: z.string().min(1).max(128),
  conversationId: z.string().min(1).max(128),
  tasks: z
    .array(
      z.strictObject({
        taskId: z.string().min(1).max(128),
        goal: z.string().min(1).max(2000),
        status: z.enum([
          "queued",
          "working",
          "blocked",
          "needs-decision",
          "done",
          "failed",
          "cancelled",
        ]),
        updatedAt: instantSchema,
      }),
    )
    .max(200),
  updatedAt: instantSchema,
});

/**
 * A diff the host is proposing or has applied.
 *
 * The hunks are carried as structured lines rather than one pre-coloured string, because the
 * client has to be able to render them at its own theme and size. `truncated` is explicit: a diff
 * that was cut for size and not marked as cut reads as the whole change.
 */
export const codeDiffCardSchema = z.strictObject({
  type: z.literal("code-diff-card"),
  owner: z.literal("host"),
  cardId: z.string().min(1).max(128),
  summary: z.string().min(1).max(2000),
  files: z
    .array(
      z.strictObject({
        path: z.string().min(1).max(1000),
        additions: z.number().int().nonnegative(),
        deletions: z.number().int().nonnegative(),
        hunks: z
          .array(
            z.strictObject({
              header: z.string().max(300),
              lines: z
                .array(
                  z.strictObject({
                    kind: z.enum(["add", "remove", "context"]),
                    text: z.string().max(4000),
                  }),
                )
                .max(2000),
            }),
          )
          .max(200),
      }),
    )
    .max(200),
  /** True when hunks were omitted for size, so the card can say the view is partial. */
  truncated: z.boolean(),
  updatedAt: instantSchema,
});

const readmeEndStates = [
  z.strictObject({ status: z.literal("undoing"), digest: digestSchema }),
  z.strictObject({ status: z.literal("undone"), digest: digestSchema }),
  z.strictObject({ status: z.literal("unavailable") }),
] as const;
const staleDraft = z.strictObject({ status: z.literal("stale"), digest: digestSchema });

export const readmeUndoResponseSchema = z.discriminatedUnion("status", [...readmeEndStates, staleDraft]);
export type ReadmeUndoResponse = z.infer<typeof readmeUndoResponseSchema>;

export const readmeReviewResponseSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("current"), digest: digestSchema, baseSha: gitObjectIdSchema,
    card: codeDiffCardSchema,
    undoAvailable: z.boolean().optional(),
  }),
  ...readmeEndStates,
  staleDraft.extend({ gitObservation: gitObservationBindingSchema.optional() }),
]);
export type ReadmeReviewResponse = z.infer<typeof readmeReviewResponseSchema>;

// This is a fresh response to the owner's review binding. Paths and alt text are display data.
// Only the authenticated attachment reader may turn one of these references into pixels.
const readmeGalleryImages = z.array(z.strictObject({
  path: z.string().max(220).regex(/^(?:\.github\/)?(?:@?[\w-][\w.-]*\/)*[\w-][\w.-]*\.png$/),
  alt: z.string().min(1).max(512).regex(/^[\p{L}\p{M}\p{N} ]+$/u),
  attachmentId: attachmentIdSchema,
  sha256: digestSchema,
  sizeBytes: z.int().min(45).max(8 * 1024 * 1024),
})).min(1).max(8).refine((images) =>
  images.reduce((sum, image) => sum + image.sizeBytes, 0) <= 8 * 1024 * 1024 &&
  new Set(images.map((image) => image.path.toLowerCase())).size === images.length &&
  new Set(images.map((image) => image.attachmentId)).size === images.length &&
  new Set(images.map((image) => image.sha256)).size === images.length,
);

export const readmeGalleryResponseSchema = z.discriminatedUnion("status", [
  z.strictObject({ version: z.literal(1), status: z.literal("current"), digest: digestSchema, images: readmeGalleryImages }),
  z.strictObject({ version: z.literal(1), status: z.literal("unavailable") }),
]);
export type ReadmeGalleryResponse = z.infer<typeof readmeGalleryResponseSchema>;

/**
 * Choosing which project a task may touch.
 *
 * The roots are the ones the node has already approved. A picker that accepted an arbitrary path
 * would be a way to widen the workspace without an approval, so entry of a new root is a separate
 * affordance the host has to offer explicitly — `allowManualEntry` says whether it does here.
 */
export const projectPickerCardSchema = z.strictObject({
  type: z.literal("project-picker-card"),
  owner: z.literal("host"),
  cardId: z.string().min(1).max(128),
  prompt: z.string().min(1).max(2000),
  roots: z
    .array(
      z.strictObject({
        rootId: z.string().min(1).max(128),
        label: z.string().min(1).max(300),
        path: z.string().min(1).max(1000),
        readOnly: z.boolean(),
      }),
    )
    .max(100),
  allowManualEntry: z.boolean(),
  updatedAt: instantSchema,
});

/**
 * A lost connection to a node the conversation depends on.
 *
 * `lastSeenAt` and `attempt` are required rather than optional because the two questions a user
 * has when something stops working are "since when" and "is it still trying", and a card that
 * cannot answer either is only a decoration.
 */
export const reconnectCardSchema = z.strictObject({
  type: z.literal("reconnect-card"),
  owner: z.literal("host"),
  cardId: z.string().min(1).max(128),
  nodeId: z.string().min(1).max(128),
  nodeLabel: z.string().min(1).max(300),
  status: z.enum(["disconnected", "reconnecting", "failed"]),
  attempt: z.number().int().nonnegative(),
  lastSeenAt: instantSchema,
  reason: z.string().min(1).max(2000).optional(),
});


/**
 * A form the agent is asking the user to fill in.
 *
 * The second half of the same primitive: a question offers named answers, and a form asks for values the agent
 * cannot enumerate. Both exist for one reason — an agent that needs several facts otherwise writes them as prose,
 * gets a paragraph back, and has to guess which sentence answered which request.
 *
 * Host-owned, and submitted as the user's own next message rather than through a route of its own, for the same
 * reason the question card is: the transcript stays a conversation, and there is one way into the agent.
 *
 * `kind` is a closed set of three rather than free-form field definitions, so the renderer cannot be talked into
 * drawing a control it does not have a safe implementation for.
 */
export const formCardSchema = z.strictObject({
  type: z.literal("form-card"),
  owner: z.literal("host"),
  formId: z.string().min(1).max(128),
  title: z.string().min(1).max(300),
  fields: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(64),
        label: z.string().min(1).max(200),
        kind: z.enum(["text", "textarea", "select"]),
        /** Required for `select`; ignored otherwise. */
        options: z.array(z.string().min(1).max(200)).min(1).max(20).optional(),
        required: z.boolean().optional(),
        placeholder: z.string().min(1).max(200).optional(),
      }),
    )
    .min(1)
    .max(12),
  submitLabel: z.string().min(1).max(60).optional(),
});
export type FormCard = z.infer<typeof formCardSchema>;

/**
 * A file a person attached, as it appears in the timeline.
 *
 * The block carries the whole ref rather than an id, so a reloaded conversation draws the attachment
 * from the stored message alone — there is no second lookup that can fail and leave a gap in the
 * timeline, and no state that exists only in the tab that sent it.
 *
 * Deliberately **not** host-owned: host-owned blocks are the ones a model may not mint, and an
 * attachment is something a person put there, so the model has no way to produce one either — it
 * reaches this block type only by way of a stored user message.
 */
export const attachmentBlockSchema = z.strictObject({
  type: z.literal("attachment"),
  attachment: attachmentRefSchema,
});

/**
 * A question the host is waiting to have answered.
 *
 * A host-owned card for the same reason an approval card is: it is a boundary between the model and the
 * person, so neither the model nor a pack draws it. What it is *not* is a permission dialog — the agent
 * asks because the work is under-specified (“which project?”), and a `clarify` from the guardrail arrives
 * through the same card as a widget action asking which account to use.
 *
 * `voicePrompt` is carried on the block rather than generated at render time, because the spoken form has
 * to match the options that were actually offered: a surface that re-derived it could read out a stale
 * wording after an option changed.
 */
export const questionCardBlockSchema = z.strictObject({
  type: z.literal("question-card"),
  owner: z.literal("host"),
  questionId: z.string().min(1).max(128),
  /** What is shown on screen, written by the agent and bounded by the tool schema. */
  prompt: z.string().min(1).max(500),
  questionType: z.enum(["text", "single-choice", "multi-choice", "confirm"]),
  options: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(64),
        label: z.string().min(1).max(200),
        description: z.string().max(500).optional(),
      }),
    )
    .max(8),
  /** Whether an answer outside `options` is accepted. Only meaningful for the choice kinds. */
  allowOther: z.boolean(),
  /** What the host says out loud, derived from the structure above. */
  voicePrompt: z.string().min(1).max(500),
  /**
   * The state at the moment the card was written.
   *
   * Messages are immutable, so this is never edited: a surface shows “answered” from the answer message
   * that follows, exactly as an approval card reads its decision from the receipt.
   */
  status: z.enum(["waiting", "answered", "cancelled", "expired"]),
  createdAt: instantSchema,
  expiresAt: instantSchema.optional(),
});

export const messageBlockSchema = z.discriminatedUnion("type", [
  textBlockSchema,
  attachmentBlockSchema,
  referenceBlockSchema,
  toolActivityBlockSchema,
  reasoningBlockSchema,
  surfaceBlockSchema,
  widgetRefBlockSchema,
  artifactBlockSchema,
  browserSessionCardSchema,
  computerSessionCardSchema,
  terminalSessionCardSchema,
  marketplaceResultsBlockSchema,
  evidenceBlockSchema,
  systemCardBlockSchema,
  approvalCardBlockSchema,
  credentialCardBlockSchema,
  questionCardBlockSchema,
  connectionCardBlockSchema,
  taskProgressCardSchema,
  taskSummaryCardSchema,
  taskOverviewCardSchema,
  codeDiffCardSchema,
  projectPickerCardSchema,
  reconnectCardSchema,
  formCardSchema,
  commandCardSchema,
  changelogCardSchema,
  feedbackCardSchema,
]);
export type MessageBlock = z.infer<typeof messageBlockSchema>;

/**
 * Blocks whose trust state is owned by the host, never by a pack or a model.
 *
 * The single list. A second copy of it lived in the renderer and had already drifted: it knew about two card types
 * this one did not, and neither knew about the session cards. Since this list is what refuses a host-owned block
 * that arrived from somewhere other than the host, a type missing from it is a card a pack or a model could mint.
 *
 * Every card whose schema says `owner: z.literal("host")` belongs here, and the test beside it walks the list so a
 * new one cannot be added in one place and forgotten in the other.
 */
export const HOST_OWNED_BLOCK_TYPES = [
  "system-card",
  "approval-card",
  "question-card",
  "credential-card",
  "connection-card",
  "task-progress-card",
  "task-summary-card",
  "task-overview-card",
  "code-diff-card",
  "project-picker-card",
  "reconnect-card",
  "form-card",
  "command-card",
  "changelog-card",
  "feedback-card",
  "browser-session-card",
  "computer-session-card",
  "terminal-session-card",
  "marketplace-results",
] as const satisfies readonly MessageBlock["type"][];

export function isHostOwnedBlock(block: MessageBlock): boolean {
  return (HOST_OWNED_BLOCK_TYPES as readonly string[]).includes(block.type);
}

/**
 * Reject a block that claims host ownership without actually being host-built.
 *
 * The renderer calls this before trusting any card. A widget that fabricates a
 * grant-shaped payload fails here rather than drawing a convincing approval
 * (acceptance test T41).
 */
export function assertBlockProvenance(
  block: MessageBlock,
  provenance: { builtByHost: boolean },
): { ok: true } | { ok: false; message: string } {
  if (isHostOwnedBlock(block) && !provenance.builtByHost) {
    return {
      ok: false,
      message: `${block.type} blocks may only be created by the host, not by a pack, widget, or model output`,
    };
  }
  return { ok: true };
}

/**
 * What kind of user-role message the host wrote itself, rather than the person (`MessageRecord.hostWritten`).
 *
 * - `host-continuation`: after a person answers a host card (approve, deny, or save a secret), the node opens a new
 *   turn so the model reads what happened and carries on. That turn needs a user message to exist, but nobody typed it,
 *   so a client draws it as a quiet line from the host — in its own words and language — and never as the person's
 *   bubble. `cause` picks that line when it was not an approval: `denied` or `secret-saved`.
 *
 * Versioned: a record written now says `version: 1`. A reader that meets a version or kind it does not know still
 * treats the message as host-written, so a newer node's marker never turns back into words put in the person's mouth.
 */
export const HOST_WRITTEN_MESSAGE_VERSION = 1;
export const HOST_WRITTEN_MESSAGE_KINDS = ["host-continuation"] as const;
export const hostWrittenMessageSchema = z.strictObject({
  kind: z.enum(HOST_WRITTEN_MESSAGE_KINDS),
  version: z.literal(HOST_WRITTEN_MESSAGE_VERSION),
  cause: z.enum(["denied", "secret-saved"]).optional(),
});
export type HostWrittenMessage = z.infer<typeof hostWrittenMessageSchema>;

/** Whether a stored message was written by the host rather than said by anyone in the conversation. */
export function isHostWrittenMessage(message: { hostWritten?: unknown }): boolean {
  return message.hostWritten !== undefined && message.hostWritten !== null;
}

export const messageRecordSchema = z.strictObject({
  messageId: z.string().min(1).max(128),
  conversationId: z.string().min(1).max(128),
  role: messageRoleSchema,
  blocks: z.array(messageBlockSchema).max(64),
  /** Node that authored the message, for provenance display. */
  authorNodeId: z.string().min(1).max(128),
  /** Task this message reports on, when it is a progress or result message. */
  taskId: z.string().min(1).max(128).optional(),
  createdAt: instantSchema,
  /** Delivery state, so "sent" is never shown before the node accepted it. */
  delivery: z.enum(["draft", "sending", "accepted", "failed"]),
  /**
   * The person's own surface a user message came in on: this node's page composer, or voice. Set by the node that
   * stored it, never taken from what a client claims in a body; absent on every message a machine surface (MCP, the
   * WebSocket relay, `clarkcant api`), a widget, the host itself or a peer put into the conversation, and on messages
   * stored before it was recorded. What only the person may decide from their words — which sites a browser task may
   * act on — reads only messages that carry it.
   */
  surface: messageSurfaceSchema.optional(),
  /**
   * Who asked, on a user message: the person, an AI client over MCP, a program on the relay or the HTTP API, an
   * automation, or a paired peer (`TurnOrigin`). Set by the node that accepted it, from the surface mark its own
   * relays set and the code path that took the message — never from a body. Absent on messages stored before it was
   * recorded.
   */
  origin: turnOriginSchema.optional(),
  /**
   * Set when the host wrote this user message itself so a turn could run, and absent on everything a person, a
   * program, a peer or an automation said. The text stays what the model reads; a client renders the marker instead
   * (`HostWrittenMessage`). Set only by the node's own code path, never from a body.
   */
  hostWritten: hostWrittenMessageSchema.optional(),
  /**
   * Who wrote a user message, when it was not the conversation's owner on this node: the principal an external
   * channel's sender maps to, so several people in one group are told apart. Set only by the host's channel intake,
   * never from a body. Provider ids never appear here; they live in the channel's message links.
   */
  authorPrincipalId: z.string().min(1).max(128).optional(),
  /** The message in this conversation this one answers, when its channel said so. Set only by the host. */
  inReplyToMessageId: z.string().min(1).max(128).optional(),
  /**
   * Set by the host on a reply written in a turn whose sender was not the owner: the channel binding it was asked on.
   * Whatever the reply offers — a question, an approval card, a button — carries on with that sender's standing, not
   * the standing of whoever answers or presses it. Never from a body or a model.
   */
  participantBindingId: z.string().min(1).max(128).optional(),
});
export type MessageRecord = z.infer<typeof messageRecordSchema>;

/**
 * Whether a block list is displayable when some widgets fail to mount.
 *
 * The rule the blueprint states as "chat remains usable": unknown definitions,
 * invalid props and oversized specs must degrade to their text alternative
 * rather than break the timeline (acceptance test T44).
 */
export function degradeUnrenderableBlocks(
  blocks: readonly MessageBlock[],
  available: { definitionIds: ReadonlySet<string>; maxSurfaceBytes: number },
): MessageBlock[] {
  return blocks.map((block) => {
    if (block.type === "surface") {
      const definitionId = block.definitionRef?.id;
      const tooLarge = new TextEncoder().encode(JSON.stringify(block.snapshot)).length > available.maxSurfaceBytes;
      if (tooLarge || (definitionId !== undefined && !available.definitionIds.has(definitionId))) {
        return {
          type: "text",
          format: "plain",
          content: block.snapshot.textAlternative,
          streaming: false,
        } satisfies MessageBlock;
      }
    }
    if (block.type === "widget-ref" && !available.definitionIds.has(`instance:${block.instanceId}`)) {
      return {
        type: "text",
        format: "plain",
        content: block.textAlternative,
        streaming: false,
      } satisfies MessageBlock;
    }
    return block;
  });
}

/**
 * A message as plain text, for a client that cannot render widgets: an MCP tool result, a terminal, a screen reader.
 *
 * Every rich block already carries the words a reader needs — a text alternative, a label, a prompt — so this picks
 * those rather than inventing a summary. Reasoning is left out for the reason it is collapsed in the UI: it is not
 * what the agent said. A question keeps its id and option ids, because a caller that cannot click has to name them
 * to answer it. A block kind this function does not know by name still shows its type and whichever of its
 * readable fields it has, so a new kind degrades to something honest rather than disappearing.
 */
export function messageBlocksAsText(blocks: readonly MessageBlock[]): string {
  const lines: string[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "text":
        lines.push(block.content);
        break;
      case "reasoning":
        break;
      case "tool-activity":
        lines.push(`[tool ${block.name}: ${block.label} — ${block.status}]`);
        break;
      case "surface":
        lines.push(block.snapshot.textAlternative);
        break;
      case "widget-ref":
        lines.push(block.textAlternative);
        break;
      case "attachment":
        lines.push(`[attachment ${block.attachment.filename}]`);
        break;
      case "reference":
        lines.push(`[reference ${referenceToken(block.reference)}]`);
        break;
      case "approval-card":
        lines.push(`[approval ${block.approvalId}] ${block.operationDescription}`);
        break;
      case "question-card": {
        lines.push(`[question ${block.questionId} — ${block.status}] ${block.prompt}`);
        for (const option of block.options) lines.push(`  - ${option.id}: ${option.label}`);
        break;
      }
      default: {
        const readable = block as unknown as Record<string, unknown>;
        const words = ["title", "summary", "label", "message", "textAlternative", "description"]
          .map((key) => readable[key])
          .find((value): value is string => typeof value === "string" && value.trim() !== "");
        lines.push(words === undefined ? `[${block.type}]` : `[${block.type}] ${words}`);
      }
    }
  }
  return lines.join("\n").trim();
}
