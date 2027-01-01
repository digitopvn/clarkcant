import { z } from "zod";

import { declaredReachSchema } from "./declared-reach.ts";
import { reachChangeViewSchema } from "./reach-change.ts";
import { riskLaneSchema, unreadListingFieldsSchema } from "./directory.ts";
import { UNLOADED_FACET_KINDS, directorySourceRefSchema } from "./install.ts";
import { capabilityCandidateIdSchema, effectCategorySchema, instantSchema } from "./primitives.ts";
import { REACH_EXPANSION_ALTERNATIVES_MAX, acquisitionStepKindSchema, consentScopeSchema } from "./reach-expansion.ts";

/**
 * The inbox: what is waiting for the person, and what happened while they were somewhere else.
 *
 * Two different kinds of thing share one list, and the difference between them is the whole design:
 *
 *   - A **waiting item** is derived. An approval lives in the `approvals` table and on the card in its
 *     transcript; a question lives in its transcript. The inbox reads them back on every request and stores
 *     nothing of its own, so it cannot disagree with the conversation about whether something is still open.
 *     A waiting item cannot be dismissed — only answered, or left to expire — because hiding a question is
 *     not answering it.
 *   - A **notice** is a record. Work that finished in the background, and (later) an update that became
 *     available or a message another node sent, has no card anyone is looking at, so it is written down once,
 *     with a dedup key the producer chooses, and can be read and dismissed.
 *
 * Nothing here is a navigation concept. `conversationId` is a pointer to where the thing happened, so the
 * person can go and look; it is not a list of sessions to pick from.
 */

/** Who produced a notice. Every one of these is something the person can recognise without knowing the internals. */
export const noticeSourceKindSchema = z.enum([
  /** Work the person sent to the background from this conversation. */
  "background",
  /** A dispatched task a worker ran. */
  "worker",
  /** A package, extension or widget — install, update, removal. */
  "package",
  /** The Pi runtime itself. */
  "pi",
  /** Another ClarkCant node this one is paired with. */
  "peer",
  /** This node: storage, credentials, the runtime. */
  "system",
  /** Something the person set up earlier to happen on its own: "when X happens, do Y". */
  "automation",
]);
export type NoticeSourceKind = z.infer<typeof noticeSourceKindSchema>;

/** What a notice is about, which is what decides how it is worded and grouped, never how urgent it looks. */
export const noticeCategorySchema = z.enum(["result", "update", "message", "alert"]);
export type NoticeCategory = z.infer<typeof noticeCategorySchema>;

export const noticeSeveritySchema = z.enum(["info", "success", "warning", "error"]);
export type NoticeSeverity = z.infer<typeof noticeSeveritySchema>;

export const NOTICE_TITLE_MAX = 120;
export const NOTICE_BODY_MAX = 500;

const subjectIdSchema = z.string().min(1).max(200);

/**
 * What a notice is about, as a typed pointer to state the node already holds.
 *
 * A producer names the thing; it never names what can be done about it. What the inbox offers for a notice is worked
 * out by the host from this pointer and the thing's current state (`noticeActionsFor` in the runtime), so a producer —
 * a peer above all — cannot put a button in front of the person, and an action whose thing is gone is shown as
 * unavailable with the reason rather than as a button that fails.
 *
 * Optional: a notice written before subjects existed, or by a producer with nothing more specific than its
 * conversation, is read as being about that conversation.
 */
export const noticeSubjectSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("conversation"), conversationId: subjectIdSchema }),
  z.strictObject({ kind: z.literal("background-work"), workId: subjectIdSchema, conversationId: subjectIdSchema }),
  z.strictObject({ kind: z.literal("task"), taskId: subjectIdSchema, conversationId: subjectIdSchema.optional() }),
  /**
   * An installed package. An update notice names the version it offers and where that version comes from: a `local`
   * one has no published digest, so it cannot be installed by id and version alone and the inbox does not offer to.
   */
  z.strictObject({
    kind: z.literal("package"),
    packageId: subjectIdSchema,
    version: z.string().min(1).max(100).optional(),
    source: z.enum(["npm", "git", "local"]).optional(),
  }),
  /**
   * An installed package whose install left out parts this node did not understand then and does now
   * (`PackageGeneration.skippedFacets`). `version` is the installed one: nothing new is fetched, the same files are
   * installed again with the person's consent.
   */
  z.strictObject({ kind: z.literal("package-parts"), packageId: subjectIdSchema, version: z.string().min(1).max(100) }),
  z.strictObject({ kind: z.literal("pi-update"), packageName: subjectIdSchema, version: z.string().min(1).max(100) }),
  z.strictObject({ kind: z.literal("peer"), nodeId: subjectIdSchema }),
  /** A question the agent asked in a conversation, which nobody answered before it expired. */
  z.strictObject({ kind: z.literal("question"), questionId: subjectIdSchema, conversationId: subjectIdSchema }),
  /**
   * A standing request the person set up ("when X happens, do Y"), named by its intent id, with its summary in the
   * person's words as `label` so a list of quieted kinds can say which one it is. `taskId` is the task this run
   * started, when it started one: "Open" leads to wherever that task now belongs, as it would for a `task` subject.
   */
  z.strictObject({
    kind: z.literal("automation"),
    intentId: subjectIdSchema,
    label: z.string().min(1).max(NOTICE_TITLE_MAX),
    taskId: subjectIdSchema.optional(),
    conversationId: subjectIdSchema.optional(),
  }),
  /** One source of signals this node polls or listens to, such as one GitHub repository; `label` names it for a person. */
  z.strictObject({
    kind: z.literal("signal-source"),
    sourceKey: subjectIdSchema,
    label: z.string().min(1).max(NOTICE_TITLE_MAX),
    conversationId: subjectIdSchema.optional(),
  }),
]);
export type NoticeSubject = z.infer<typeof noticeSubjectSchema>;

/**
 * The things a person can do with a notice. A closed list the host implements: none of them is a callback, a URL or a
 * command a producer supplied.
 *
 *   - `open`: go to the conversation the notice points at.
 *   - `ask-clark`: send Clark a message carrying the notice as a typed reference, so the turn reads what the notice
 *     is about rather than a pasted copy of its text.
 *   - `add-to-context`: put the same reference in the composer without sending.
 *   - `copy-details`: put a plain-text summary of the notice on the clipboard, written by the screen from the notice's
 *     own fields (title, body, source and category, severity, time, and what it is about by kind and id), with every
 *     hidden or bidi character written as a visible marker. Nothing else: no token, no path the notice does not show.
 *   - `mark-read` / `mark-unread`: attention state only; neither hides the notice.
 *   - `dismiss`: take it out of the list, undoable for a short while.
 *   - `snooze` / `unsnooze`: take this one notice out of the list and the unread count until a chosen time, when it
 *     comes back unread; or bring a snoozed one back now.
 *   - `suppress` / `unsuppress`: stop notifying about notices of this kind (`noticeSuppressionKey`) from now on, or
 *     start again. Future matching notices are still listed, but arrive read, so they raise no count and no
 *     notification outside the app. Nothing already in the list changes.
 *   - `reconcile-confirmed` / `reconcile-failed`: record what the person saw on the other side of an effect whose
 *     outcome nobody observed — it took effect, or it did not (`POST /effects/:effectId/reconcile`). Offered only while
 *     that effect is still `unknown`, and each carries the `effectId` it answers for.
 *
 * And the ones that act on what the notice is about, each offered only while that thing is in a state where it means
 * something:
 *
 *   - `retry`: run a background request that failed, was stopped or was cut off again, as a new piece of work with the
 *     same words, in the same conversation. Once per run: a run that was already retried offers it no more.
 *   - `review-update`: go to the installed extensions in Settings, where the package the update is for can be looked at
 *     before anything changes.
 *   - `update`: install the version the update notice names, through the same install path as any other install, so
 *     its checks and any approval it needs are the same.
 *   - `skip-version`: stop being told about this version, and any older one, of this package or of the Pi SDK. A newer
 *     version is still reported.
 *   - `turn-on-parts`: install the installed version of a package again so the parts its install left out, which this
 *     node now understands, are turned on. The same install path as any other install, so the execution policy decides
 *     and any approval it needs is the same.
 *   - `ask-again`: put a question that expired unanswered back in its conversation as a new question, with the same
 *     words and choices, once.
 */
export const noticeActionIdSchema = z.enum([
  "open",
  "ask-clark",
  "add-to-context",
  "copy-details",
  "mark-read",
  "mark-unread",
  "dismiss",
  "snooze",
  "unsnooze",
  "suppress",
  "unsuppress",
  "reconcile-confirmed",
  "reconcile-failed",
  "retry",
  "review-update",
  "update",
  "skip-version",
  "ask-again",
  "turn-on-parts",
]);
export type NoticeActionId = z.infer<typeof noticeActionIdSchema>;

/**
 * One action, where it goes and whether it can be taken now.
 *
 * At most one `primary` and one `secondary` per notice, drawn as buttons; the rest go behind "More". An action that
 * cannot be taken is still listed, with why, because a control that silently disappears reads as a bug and one that
 * looks usable but fails is worse. `unavailable` is a code rather than a sentence so the surface words it in the
 * person's language; what only the surface knows (a reply being written, a draft that switching would drop) it adds
 * itself.
 *
 *   - `conversation-gone`: the conversation it points at was deleted.
 *   - `work-gone`: the record of the background work is no longer kept, so there is nothing to run again.
 *   - `package-gone`: the package the update is for is not installed any more.
 *   - `already-current`: the version the update names, or a newer one, is already installed.
 *   - `already-on`: the installed generation holds back none of the parts the notice was about.
 *   - `listing-changed`: the directory no longer lists exactly what is installed, so it cannot be installed again as it is.
 */
export const noticeActionUnavailableSchema = z.enum([
  "conversation-gone",
  "work-gone",
  "package-gone",
  "already-current",
  "already-on",
  "listing-changed",
]);
export type NoticeActionUnavailable = z.infer<typeof noticeActionUnavailableSchema>;

export const noticeActionSchema = z
  .strictObject({
    id: noticeActionIdSchema,
    placement: z.enum(["primary", "secondary", "menu"]),
    unavailable: noticeActionUnavailableSchema.optional(),
    /** The effect a `reconcile-*` action answers for; present on those two and on nothing else. */
    effectId: z.string().min(1).max(128).optional(),
  })
  .refine((action) => (action.effectId !== undefined) === isReconcileAction(action.id), {
    message: "effectId is carried by the reconcile actions, and only by them",
    path: ["effectId"],
  });
export type NoticeAction = z.infer<typeof noticeActionSchema>;

/** Whether an action records what the person saw of an effect whose outcome is unknown. */
export function isReconcileAction(id: NoticeActionId): id is "reconcile-confirmed" | "reconcile-failed" {
  return id === "reconcile-confirmed" || id === "reconcile-failed";
}

/**
 * What a person records about an effect whose outcome nobody observed (`POST /effects/:effectId/reconcile`).
 *
 * `outcome` is what they saw on the other side. `source` is a label the page supplies for where they said it (a press,
 * typed, spoken) and is stored as given: it is not provenance, and nothing may decide anything from it. What the record
 * can be trusted for is who and when: the principal is the authenticated caller, never something the body claims, and
 * the route is person-only, so no machine surface reaches it at all.
 */
export const effectReconcileRequestSchema = z.strictObject({
  outcome: z.enum(["confirmed", "failed"]),
  source: z.enum(["click", "chat", "voice"]).optional(),
});
export type EffectReconcileRequest = z.infer<typeof effectReconcileRequestSchema>;

/**
 * What recording it did: the effect's new state, the state its task is in now, how the task settled when this answer
 * was the last thing it was uncertain about, and how many of its effects are still unknown.
 */
export const effectReconcileResponseSchema = z.strictObject({
  effectId: z.string().min(1).max(128),
  taskId: z.string().min(1).max(128),
  outcome: z.enum(["confirmed", "failed"]),
  taskState: z.string().min(1).max(40),
  settled: z.enum(["succeeded", "failed", "cancelled"]).optional(),
  remainingUnknown: z.int().nonnegative(),
});
export type EffectReconcileResponse = z.infer<typeof effectReconcileResponseSchema>;

/**
 * The parts of an installed package that turning them on would add: the ones its install skipped that this node
 * understands now, read from the installed files. `reach` is what those parts alone declare; `lane` is their strongest.
 */
export const newPartsViewSchema = z.strictObject({
  parts: z
    .array(z.strictObject({ kind: z.string().min(1).max(64), id: z.string().min(1).max(200), lane: riskLaneSchema }))
    .min(1)
    .max(64),
  lane: riskLaneSchema,
  reach: declaredReachSchema.optional(),
});
export type NewPartsView = z.infer<typeof newPartsViewSchema>;

export const noticeSchema = z.strictObject({
  noticeId: z.string().min(1).max(128),
  sourceKind: noticeSourceKindSchema,
  category: noticeCategorySchema,
  severity: noticeSeveritySchema,
  title: z.string().min(1).max(NOTICE_TITLE_MAX),
  body: z.string().max(NOTICE_BODY_MAX).optional(),
  /** Where it happened, when it happened in a conversation. A pointer, not an invitation to browse. */
  conversationId: z.string().min(1).max(128).optional(),
  /** The node that sent it, when it was not this one. Absent means this node. */
  originNodeId: z.string().min(1).max(128).optional(),
  createdAt: instantSchema,
  readAt: instantSchema.optional(),
  /** What the notice is about, when its producer said. */
  subject: noticeSubjectSchema.optional(),
  /** When a snoozed notice comes back. Present only while that is still ahead, which is only in `snoozed`. */
  snoozedUntil: instantSchema.optional(),
  /** What can be done with it now, worked out by the node when it was read. Absent where nothing resolved them. */
  actions: z.array(noticeActionSchema).max(12).optional(),
  /**
   * On a package update notice, what the version it offers reaches against the installed one, worked out by the node
   * when it was read (`reach-change.ts`). `{ verdict: "unknown" }` when the package is installed at another version and
   * the two could not be compared; absent when the package is not installed or already runs that version.
   */
  reachChange: reachChangeViewSchema.optional(),
  /**
   * On a package update notice, the fields the listing of the version it offers carries that this node does not read
   * (`readDirectoryEntry`), worked out when it was read. Absent when there are none or the directory does not list it.
   */
  unreadFields: unreadListingFieldsSchema.optional(),
  /** On a notice about parts that can be turned on: what they are and reach, worked out when it was read. */
  newParts: newPartsViewSchema.optional(),
});
export type Notice = z.infer<typeof noticeSchema>;

/**
 * The longest a notice can be snoozed. A week covers "next week"; beyond a month a snooze is a dismissal that has not
 * admitted it yet, and the notice would outlive the work it points at.
 */
export const NOTICE_SNOOZE_MAX_MS = 30 * 24 * 60 * 60_000;

/**
 * What "notices of this kind" means for a suppression: the narrowest key the stored data supports.
 *
 *   - `sourceKind`, `category` and `severity` together, so quieting "background work finished" never quiets "background
 *     work failed": a failure is a different kind of notice, and the one a person would least want to lose by accident.
 *   - `scope`, only where the subject names something that keeps producing notices of its own: one standing request
 *     (`automation:<intentId>`), one signal source such as one GitHub repository (`source:<sourceKey>`), one package's
 *     updates (`package:<packageId>`, not the version, which changes with every update), the Pi SDK
 *     (`pi:<packageName>`), one paired node (`peer:<nodeId>`, from the subject, or the notice's origin unless it is an
 *     automation notice, which only its automation or source scopes). A task, a piece
 *     of background work or a conversation produces one notice and is done, so scoping to it would quiet nothing that
 *     could still come.
 *
 * Not every notice can be quieted (`noticeKindQuietable`). Without a scope, a key is only as narrow as its source, and
 * for most sources that is far too wide: every automation notice is `automation`, so quieting "an automation started"
 * with no scope would also quiet the reminders the person asked for and every other automation's warnings. Unscoped
 * keys are allowed only for `background` and `worker`, whose every notice is the person's own work reporting back, so
 * "stop telling me when my background work goes well" means exactly that. A reminder is never quietable: it has no
 * scope, and its source is `automation`.
 *
 * Not the dedup key: producers choose it for their own idempotency (`worker:<taskId>`, `automation:<runId>`), its shape is
 * not a contract, and a prefix of it would silently change meaning the day a producer renames it.
 */
export interface NoticeSuppressionKey {
  sourceKind: NoticeSourceKind;
  category: NoticeCategory;
  severity: NoticeSeverity;
  scope?: string;
}

type SuppressionInput = Pick<Notice, "sourceKind" | "category" | "severity" | "subject" | "originNodeId">;

export function noticeSuppressionKey(notice: SuppressionInput): NoticeSuppressionKey {
  const scope = suppressionScope(notice);
  return {
    sourceKind: notice.sourceKind,
    category: notice.category,
    severity: notice.severity,
    ...(scope === undefined ? {} : { scope: scope.scope }),
  };
}

/** Whether "stop notifying me about this kind" is narrow enough to offer for this notice. See `NoticeSuppressionKey`. */
export function noticeKindQuietable(notice: SuppressionInput): boolean {
  return suppressionScope(notice) !== undefined || notice.sourceKind === "background" || notice.sourceKind === "worker";
}

/** The words that name a notice's scope for a person — which automation, repository, package or node — if it has one. */
export function noticeSuppressionScopeLabel(notice: SuppressionInput): string | undefined {
  return suppressionScope(notice)?.label;
}

function suppressionScope(notice: Pick<Notice, "sourceKind" | "subject" | "originNodeId">): { scope: string; label: string } | undefined {
  const subject = notice.subject;
  // An automation notice from another node is scoped by its automation or source, never by the node alone: "this node's
  // automation messages" would take in the reminders set there along with everything else it runs.
  const originScope =
    notice.originNodeId === undefined || notice.sourceKind === "automation"
      ? undefined
      : { scope: `peer:${notice.originNodeId}`, label: notice.originNodeId };
  switch (subject?.kind) {
    case "automation":
      return { scope: `automation:${subject.intentId}`, label: subject.label };
    case "signal-source":
      return { scope: `source:${subject.sourceKey}`, label: subject.label };
    case "package":
    case "package-parts":
      return { scope: `package:${subject.packageId}`, label: subject.packageId };
    case "pi-update":
      return { scope: `pi:${subject.packageName}`, label: subject.packageName };
    case "peer":
      return { scope: `peer:${subject.nodeId}`, label: subject.nodeId };
    case "task":
    case "background-work":
    case "question":
    case "conversation":
    case undefined:
      return originScope;
  }
}

/**
 * One "stop notifying me about this kind", as the person set it. Belongs to one principal and is removed by deleting it;
 * nothing else expires it. The list says what it quiets in words, not as a key: `scopeLabel` names which automation,
 * repository, package or node it is limited to (absent when it covers a whole source), and `example` is the title of
 * the notice it was made from.
 */
export const noticeSuppressionSchema = z.strictObject({
  suppressionId: z.string().min(1).max(128),
  sourceKind: noticeSourceKindSchema,
  category: noticeCategorySchema,
  severity: noticeSeveritySchema,
  scope: z.string().min(1).max(260).optional(),
  scopeLabel: z.string().min(1).max(NOTICE_TITLE_MAX).optional(),
  example: z.string().min(1).max(NOTICE_TITLE_MAX),
  createdAt: instantSchema,
});
export type NoticeSuppression = z.infer<typeof noticeSuppressionSchema>;

/**
 * One "don't tell me about this version", from an update notice's "Skip this version": a package by its id, or the Pi
 * SDK by its npm name. Belongs to one principal and lasts until it is taken back; an update at or below it is not
 * reported, a newer one still is.
 */
export const skippedVersionSchema = z.strictObject({
  subjectKind: z.enum(["package", "pi"]),
  name: z.string().min(1).max(260),
  version: z.string().min(1).max(128),
  skippedAt: instantSchema,
});
export type SkippedVersion = z.infer<typeof skippedVersionSchema>;

/**
 * What a decision covers that its waiting item does not carry whole.
 *
 * - `command`: the command line is longer than the inbox keeps, or its card holds none this node can read.
 * - `description`: the sentence was cut where it was written down.
 * - `changes`: a coding agent asks to write files it names; what it would write in them is not in the question.
 *
 * A small screen shows the item and nothing beside it, so there it is a reason not to offer Approve.
 */
export const leftOutSchema = z.enum(["command", "description", "changes"]);
export type LeftOut = z.infer<typeof leftOutSchema>;

/**
 * Something that is waiting for the person to decide or answer.
 *
 * The approval members carry the digest because deciding needs it: the node compares it against the operation it
 * is about to run, so a decision is bound to exactly what was shown. The surface sends it back and never displays
 * it — a hash is not something a person can approve.
 */
export const waitingItemSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("command-approval"),
    approvalId: z.string().min(1),
    conversationId: z.string().min(1),
    description: z.string(),
    /** The command line the card will run, so the decision is made on the words and not on a summary. */
    command: z.string().optional(),
    /** Absent when everything the decision covers is in this item, and on a node from before it said so. */
    leftOut: leftOutSchema.optional(),
    operationDigest: z.string().min(1),
    requestedAt: instantSchema,
    expiresAt: instantSchema,
  }),
  z.strictObject({
    kind: z.literal("capability-approval"),
    approvalId: z.string().min(1),
    packageId: z.string().min(1),
    version: z.string().min(1),
    ref: z.string().min(1),
    description: z.string(),
    operationDigest: z.string().min(1),
    requestedAt: instantSchema,
    expiresAt: instantSchema,
  }),
  /**
   * Installing a package version that the person's execution policy asks about first.
   *
   * Its own kind rather than a `capability-approval` without a `ref`: a capability approval grants one capability to a
   * generation that is already installed, and deciding it installs nothing. This one installs a version, so it carries
   * what the person decides on (the package, the version, what the listing says it asks for and the lane it runs in)
   * and approving it runs the install. `operationDigest` is the directory entry's artifact digest: approving installs
   * that artifact and nothing else, so an entry that changed after the ask is refused rather than installed on the old
   * approval.
   */
  z.strictObject({
    kind: z.literal("install-approval"),
    approvalId: z.string().min(1),
    packageId: z.string().min(1),
    version: z.string().min(1),
    displayName: z.string().min(1),
    riskTier: riskLaneSchema,
    /**
     * The directory source that lists this artifact, which the question is bound to: approving records it, and the
     * package's updates come from it.
     */
    directorySource: directorySourceRefSchema.optional(),
    /** The listing's own summary of what the package asks for; the manifest inside the artifact is the authority. */
    permissions: z.array(z.string()),
    /**
     * The origins, secrets and browser-token providers the listing says it reaches. Absent when it reaches none. The
     * install refuses an artifact that declares anything else, so this is what approving agrees to.
     */
    reach: declaredReachSchema.optional(),
    /**
     * When the package is installed at another version, what this version reaches that the installed one does not, and
     * what it no longer reaches (`reach-change.ts`), or `{ verdict: "unknown" }` when the two could not be compared.
     * Absent for a first install. It decides nothing: the question is the one any install the policy asks about raises.
     */
    reachChange: reachChangeViewSchema.optional(),
    /**
     * Fields the listing carries that this node does not read (`readDirectoryEntry`), so the question says it may show
     * less than the listing does. Absent when this node read all of it.
     */
    unreadFields: unreadListingFieldsSchema.optional(),
    /** The parts the listing declares that installing will not load (`UNLOADED_FACET_KINDS`). Absent when none. */
    notLoaded: z.array(z.enum(UNLOADED_FACET_KINDS)).min(1).optional(),
    /**
     * The event sources the package declares, by name, read from its own files: what it can tell Clark about once the
     * person sets a source up. Absent when it declares none, or when this node has no bytes to read them from yet.
     */
    eventSources: z
      .array(z.strictObject({ name: z.string().min(1).max(80), events: z.array(z.string().min(1).max(40)).min(1).max(32) }))
      .min(1)
      .optional(),
    /** The listing declares event sources whose names could not be read before installing. */
    eventSourcesUnnamed: z.literal(true).optional(),
    /**
     * Set when the question is about turning on parts of the installed version that its install left out: what they are
     * and reach. `riskTier` then counts their lane too.
     */
    newParts: newPartsViewSchema.optional(),
    /**
     * Set when Clark asked for this install to close a capability gap. `goal` is the model's own sentence: a surface
     * shows it quoted and attributed to Clark, never as the node's words about the package.
     */
    gapRequest: z
      .strictObject({
        goal: z.string().min(1).max(300),
        /** The choices the question offers, the recommended one first. A choice whose listing changed is left out. */
        options: z
          .array(
            z.strictObject({
              candidateId: capabilityCandidateIdSchema,
              packageId: z.string().min(1),
              version: z.string().min(1),
              displayName: z.string().min(1),
              riskTier: riskLaneSchema,
              permissions: z.array(z.string()),
              reach: declaredReachSchema.optional(),
              /** How long a yes to this choice may last: only `once` for code that runs unconfined. */
              scopes: z.array(consentScopeSchema).min(1),
              /** The rest of what the question says about a listing, for this choice (as on the item itself). */
              directorySource: directorySourceRefSchema.optional(),
              reachChange: reachChangeViewSchema.optional(),
              unreadFields: unreadListingFieldsSchema.optional(),
              notLoaded: z.array(z.enum(UNLOADED_FACET_KINDS)).min(1).optional(),
              eventSources: z
                .array(z.strictObject({ name: z.string().min(1).max(80), events: z.array(z.string().min(1).max(40)).min(1).max(32) }))
                .min(1)
                .optional(),
              eventSourcesUnnamed: z.literal(true).optional(),
              /** What saying yes does, and what is left for the person: `connect` is their own sign-in afterwards. */
              steps: z.array(z.strictObject({ kind: acquisitionStepKindSchema, items: z.array(z.string()) })),
            }),
          )
          .max(REACH_EXPANSION_ALTERNATIVES_MAX + 1),
        /** The longest-lasting answers any choice offers; each choice says its own. */
        scopes: z.array(consentScopeSchema).min(1),
      })
      .optional(),
    description: z.string(),
    operationDigest: z.string().min(1),
    requestedAt: instantSchema,
    expiresAt: instantSchema,
  }),
  z.strictObject({
    kind: z.literal("question"),
    questionId: z.string().min(1),
    conversationId: z.string().min(1),
    prompt: z.string(),
    requestedAt: instantSchema,
    expiresAt: instantSchema.optional(),
  }),
  /** A secret asked for on a credential card. Answered only on that card: the inbox never takes a value. */
  z.strictObject({
    kind: z.literal("credential-request"),
    requestId: z.string().min(1),
    conversationId: z.string().min(1),
    prompt: z.string(),
    requestedAt: instantSchema,
    expiresAt: instantSchema,
  }),
  z.strictObject({
    kind: z.literal("task-approval"),
    approvalId: z.string().min(1),
    taskId: z.string().min(1),
    /** Absent when the task itself is gone by the time the inbox is read; the approval can still be decided. */
    conversationId: z.string().min(1).optional(),
    description: z.string(),
    /** As for a command approval. */
    leftOut: leftOutSchema.optional(),
    operationDigest: z.string().min(1),
    effectCategory: effectCategorySchema,
    requestedAt: instantSchema,
    expiresAt: instantSchema,
  }),
]);
export type WaitingItem = z.infer<typeof waitingItemSchema>;

/**
 * `GET /inbox`.
 *
 * `readAt` is when the node assembled this answer. The surface shows it, because this is a snapshot the person is
 * reading, and a list that looked live when it was five seconds old would be claiming more than it knows.
 */
export const inboxResponseSchema = z.strictObject({
  waiting: z.array(waitingItemSchema),
  notices: z.array(noticeSchema),
  unread: z.number().int().nonnegative(),
  /**
   * Notices snoozed until a time still ahead, soonest back first. Neither in `notices` nor in `unread`. Defaults to
   * empty, like `suppressions`, so a client reading a node from before snoozing still parses the rest of the inbox.
   */
  snoozed: z.array(noticeSchema).default([]),
  /** The kinds of notice this principal asked not to be notified about, newest first. */
  suppressions: z.array(noticeSuppressionSchema).default([]),
  /** The versions this principal skipped, newest first. Defaults to empty for a node from before skipping. */
  skippedVersions: z.array(skippedVersionSchema).default([]),
  readAt: instantSchema,
});
export type InboxResponse = z.infer<typeof inboxResponseSchema>;

/** `GET /inbox/summary`: the two numbers the header mark needs, and nothing it would have to throw away. */
export const inboxSummarySchema = z.strictObject({
  waiting: z.number().int().nonnegative(),
  unread: z.number().int().nonnegative(),
});
export type InboxSummary = z.infer<typeof inboxSummarySchema>;

/** `POST /inbox/read`. No ids means every notice; the surface sends the ids it actually showed. */
export const inboxReadRequestSchema = z.strictObject({
  noticeIds: z.array(z.string().min(1).max(128)).max(500).optional(),
});
export type InboxReadRequest = z.infer<typeof inboxReadRequestSchema>;

/** `POST /inbox/unread`. Always with ids: nobody means "mark everything I have read unread again". */
export const inboxUnreadRequestSchema = z.strictObject({
  noticeIds: z.array(z.string().min(1).max(128)).min(1).max(500),
});
export type InboxUnreadRequest = z.infer<typeof inboxUnreadRequestSchema>;

/** `POST /inbox/notices/:id/snooze`. The surface works out "this evening" in the person's own time zone; the node only
 * checks that the moment is ahead of it and within `NOTICE_SNOOZE_MAX_MS`. */
export const inboxSnoozeRequestSchema = z.strictObject({ until: instantSchema });
export type InboxSnoozeRequest = z.infer<typeof inboxSnoozeRequestSchema>;

/**
 * How long after a dismissal it can still be undone (`restore`).
 *
 * The node accepts an undo for this long, and every surface that says "you can undo this" says it for exactly this long:
 * the read-back of a typed or spoken dismissal, the agent's tool result, and the Undo the page keeps beside what it said.
 */
export const NOTICE_DISMISS_UNDO_WINDOW_MS = 5 * 60_000;

/**
 * The notice actions the node carries out itself, by name (`POST /inbox/notices/:id/actions/:action`): the inbox panel,
 * a typed or spoken command, the main and voice agent's `act_on_notice`, MCP and the CLI.
 *
 * The rest of `noticeActionIdSchema` is not here, for one of two reasons. `open`, `ask-clark`, `add-to-context`,
 * `review-update` and `copy-details` change what the person's own screen shows or holds, so only that screen can do them. `reconcile-confirmed` and
 * `reconcile-failed` are the person's answer about an effect, and have their own person-only route.
 *
 * `restore` is here without being a button on a notice: it is the Undo of `dismiss`, for a notice already out of the
 * list, accepted while `NOTICE_DISMISS_UNDO_WINDOW_MS` has not passed.
 */
export const NOTICE_OPERATION_IDS = [
  "mark-read",
  "mark-unread",
  "dismiss",
  "restore",
  "snooze",
  "unsnooze",
  "suppress",
  "unsuppress",
  "retry",
  "update",
  "skip-version",
  "ask-again",
  "turn-on-parts",
] as const satisfies readonly (NoticeActionId | "restore")[];
export const noticeOperationIdSchema = z.enum(NOTICE_OPERATION_IDS);
export type NoticeOperationId = z.infer<typeof noticeOperationIdSchema>;

export function isNoticeOperation(id: string): id is NoticeOperationId {
  return (NOTICE_OPERATION_IDS as readonly string[]).includes(id);
}

/**
 * The notice operations only the person carries out, on their own surface.
 *
 * `update` and `turn-on-parts` install code and grant it the capabilities its manifest asks for. That is the person's decision, like
 * approving a command: the route is person-only (`isPersonOnlyRoute`), so MCP, the WebSocket relay and `clarkcant api`
 * are refused, and the agents' `act_on_notice` is refused the same way. The person presses Update on the notice, or asks
 * for it in their own words and confirms.
 */
export const PERSON_ONLY_NOTICE_OPERATIONS = ["update", "turn-on-parts"] as const satisfies readonly NoticeOperationId[];

export function isPersonOnlyNoticeOperation(id: string): boolean {
  return (PERSON_ONLY_NOTICE_OPERATIONS as readonly string[]).includes(id);
}

/** The notice operations a machine surface or an agent may ask for: every one that is not the person's alone. */
export const MACHINE_NOTICE_OPERATION_IDS: readonly NoticeOperationId[] = NOTICE_OPERATION_IDS.filter(
  (id) => !isPersonOnlyNoticeOperation(id),
);

/**
 * What the person is told when an agent or a machine surface asks to install a notice's update. The same words
 * everywhere, so the model and an MCP client pass on the one thing the person can do.
 */
export const NOTICE_UPDATE_PERSON_ONLY_MESSAGE =
  "installing an update is the person's decision: they press Update on the notice in the inbox, or ask for it themselves and confirm";

/** The same for turning on the parts of an installed package that its install left out. */
export const NOTICE_PARTS_PERSON_ONLY_MESSAGE =
  "turning on a package's new parts is the person's decision: they press Turn on new parts on the notice in the inbox, or ask for it themselves and confirm";

export function personOnlyNoticeMessage(id: string): string {
  return id === "turn-on-parts" ? NOTICE_PARTS_PERSON_ONLY_MESSAGE : NOTICE_UPDATE_PERSON_ONLY_MESSAGE;
}

/**
 * Where on the person's own page a notice action was asked for, in the app-intent vocabulary: a press (a button in the
 * inbox, or the Undo beside what a command did), a typed command or a spoken one. A label the page supplies for the
 * audit and nothing more — nothing may be decided from it, because any caller can send it.
 */
export const noticeOperationSourceSchema = z.enum(["click", "chat", "voice"]);
export type NoticeOperationSource = z.infer<typeof noticeOperationSourceSchema>;

/**
 * `POST /inbox/notices/:id/actions/:action`. `until` is read by `snooze` and only by it, and `snooze` needs it. `source`
 * is the page's label for the audit (`noticeOperationSourceSchema`).
 */
export const noticeOperationRequestSchema = z.strictObject({
  until: instantSchema.optional(),
  source: noticeOperationSourceSchema.optional(),
});
export type NoticeOperationRequest = z.infer<typeof noticeOperationRequestSchema>;

/**
 * What a notice action did. `done` means the node carried it out; `approval-required` (only `update`) means the install
 * is waiting for a decision that is the person's, named by `approvalId`, and nothing is installed yet. The other fields
 * say what the action produced, where it produced something: the snooze's end, the retried work, the installed or
 * skipped version, the question asked again. After an update, `pendingCapabilities` counts the capabilities its manifest
 * asked for that wait for the person's approval, and `deniedCapabilities` the ones the policy refused; the package runs
 * without them until then.
 */
export const noticeOperationResponseSchema = z.strictObject({
  noticeId: z.string().min(1).max(128),
  action: noticeOperationIdSchema,
  outcome: z.enum(["done", "approval-required"]),
  snoozedUntil: instantSchema.optional(),
  workId: z.string().min(1).max(128).optional(),
  state: z.enum(["running", "queued"]).optional(),
  position: z.int().nonnegative().optional(),
  version: z.string().min(1).max(128).optional(),
  questionId: z.string().min(1).max(128).optional(),
  approvalId: z.string().min(1).max(128).optional(),
  pendingCapabilities: z.int().nonnegative().optional(),
  deniedCapabilities: z.int().nonnegative().optional(),
});
export type NoticeOperationResponse = z.infer<typeof noticeOperationResponseSchema>;

/**
 * Where an OS or web notification leads when it is clicked: one notice (`notice:<noticeId>`) or one waiting item, keyed
 * the way the inbox keys it (`question:<questionId>`, `command-approval:<approvalId>`, `capability-approval:<approvalId>`,
 * `install-approval:<approvalId>`, `task-approval:<approvalId>`).
 *
 * Only an id travels, never a title, a body or anything secret: the payload passes through the operating system, and
 * whatever the inbox shows for the target is read from the node when the inbox opens. A target that no longer resolves
 * is said so there, rather than silently landing on the top of the list.
 */
export const INBOX_TARGET_KINDS = [
  "notice",
  "question",
  "command-approval",
  "capability-approval",
  "install-approval",
  "task-approval",
] as const;
export const inboxTargetSchema = z
  .string()
  .max(200)
  .regex(/^(notice|question|command-approval|capability-approval|install-approval|task-approval):[A-Za-z0-9._:@/-]{1,160}$/, {
    error: "must name a notice or a waiting item",
  });
export type InboxTarget = z.infer<typeof inboxTargetSchema>;

/** The longest snooze a tool asks for in hours: the node's own limit. */
export const NOTICE_SNOOZE_MAX_HOURS = NOTICE_SNOOZE_MAX_MS / (60 * 60_000);
/** How long a tool snoozes a notice for when it is not told. */
export const NOTICE_SNOOZE_DEFAULT_HOURS = 1;

/**
 * When a tool's snooze ends. The agent tool `act_on_notice` and the MCP tool of the same name take the same two
 * parameters, so neither has a spelling the other refuses: `snoozeHours` from now, or `until` as a UTC instant. Not
 * both; neither is one hour.
 */
export function resolveSnoozeUntil(
  asked: { snoozeHours?: unknown; until?: unknown },
  nowMs: number,
): { ok: true; until: string } | { ok: false; message: string } {
  if (asked.until !== undefined && asked.snoozeHours !== undefined) {
    return { ok: false, message: "give snoozeHours or until, not both" };
  }
  if (asked.until !== undefined) {
    return typeof asked.until === "string"
      ? { ok: true, until: asked.until }
      : { ok: false, message: "until must be a UTC instant string" };
  }
  const hours = asked.snoozeHours === undefined ? NOTICE_SNOOZE_DEFAULT_HOURS : asked.snoozeHours;
  if (typeof hours !== "number" || !Number.isFinite(hours) || hours < 1 || hours > NOTICE_SNOOZE_MAX_HOURS) {
    return { ok: false, message: `snoozeHours must be a number from 1 to ${String(NOTICE_SNOOZE_MAX_HOURS)}` };
  }
  return { ok: true, until: new Date(nowMs + hours * 60 * 60_000).toISOString() };
}
