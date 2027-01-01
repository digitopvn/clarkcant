import { z } from "zod";

import { openMiniAppSchema } from "../app-intents.ts";
import { approvalStandingSchema } from "../approval-standing.ts";
import { ATTACHMENT_LIMITS } from "../attachments.ts";
import { composerReferencesSchema } from "../composer-references.ts";
import { trayItemsSchema } from "../context-tray.ts";
import { tableViewReportSchema } from "../data-semantic.ts";
import { decisionProviderIdSchema } from "../decision-provider.ts";
import { grantScopeSchema } from "../permission-grants.ts";
import { userModelProfileSchema } from "../models.ts";
import { providerSignInMethodSchema } from "../slash-commands.ts";
import { turnSceneSentSchema } from "../turn-snapshot.ts";
import { websiteReviewSchema } from "../website-review.ts";
import { semanticProposalSchema } from "../widget-semantic.ts";
import { anyJson, base64Bytes, jsonObject } from "../any-json.ts";

/**
 * The bodies the routes read field by field, written down as schemas for `/openapi.json`.
 *
 * A route that parses its body with a contract schema uses that schema in `operations.ts` instead. These are for the
 * handlers that check fields by hand: loose where the handler ignores what it does not read, and requiring only what
 * it refuses a request without.
 */

export const createConversationBody = z.looseObject({ title: z.string().max(200).optional() });

export const messageBody = z.looseObject({
  text: z.string().max(20_000).describe("May be empty only when attachmentIds names a file: the files are then the message."),
  attachmentIds: z.array(z.string()).max(ATTACHMENT_LIMITS.maxPerMessage).optional(),
  references: composerReferencesSchema
    .optional()
    .describe(
      "What the person picked after / or @ in the composer. Checked again when the message is sent; one that no longer " +
        "holds refuses the message with 400 REFERENCE_NOT_AVAILABLE naming it. A reference is a pointer, not a permission.",
    ),
  websiteReview: websiteReviewSchema
    .optional()
    .describe(
      "The website pictures open in the composer, in the order shown, for a numbered retake. A dashboard the person " +
        "took only holds its place. This conveys no permission.",
    ),
  turnScene: turnSceneSentSchema.optional(),
  openMiniApp: openMiniAppSchema.optional(),
  trayItems: trayItemsSchema.optional(),
});

export const stopTurnBody = z.looseObject({ source: z.enum(["chat", "voice"]).optional() });

const decision = z.enum(["granted", "denied"]);
export const taskApprovalBody = z.looseObject({
  decision,
  digest: z.string().min(1),
  standing: approvalStandingSchema.optional(),
});
export const approvalBody = taskApprovalBody.extend({
  note: z.string().max(500).optional(),
  remember: grantScopeSchema.optional(),
});

export const answerQuestionBody = z.looseObject({
  text: z.string().optional(),
  optionIds: z.array(z.string()).optional(),
  confirmed: z.boolean().optional(),
  viaVoice: z.boolean().optional(),
});

export const retryWithModelBody = z.looseObject({ provider: z.string().min(1), id: z.string().min(1) });
export const startSessionBody = z.looseObject({ text: z.string().min(1) });
export const widgetStateBody = z.looseObject({ expectedRevision: z.int().min(0), patch: jsonObject });
export const widgetSemanticBody = z.union([
  z.looseObject({ tableView: tableViewReportSchema }),
  z.looseObject({ proposal: semanticProposalSchema }),
]);
export const tableExportBody = z.looseObject({
  sort: jsonObject.nullable().optional(),
  query: z.string().optional(),
  filters: jsonObject.optional(),
  columns: z.array(z.string()).optional(),
});
export const liveOwnerClaimBody = z.looseObject({
  ownerToken: z.string().min(1),
  surface: z.enum(["inline", "pin", "detached"]).optional(),
  leaseMs: z.number().positive().optional(),
});
export const liveOwnerReleaseBody = z.looseObject({ ownerToken: z.string().min(1) });
export const pinBody = z.looseObject({ instanceId: z.string(), displayMode: z.enum(["compact", "expanded"]).optional() });

export const signedWebhookBody = z.looseObject({
  id: z.string().min(1).max(200),
  topic: z.string().describe("Dotted lower-case words, such as build.failed"),
  payload: jsonObject.optional(),
  subject: anyJson.optional(),
  occurredAt: z.string().optional(),
});

export const artifactExportBody = z.looseObject({ suggestedName: z.string().max(200).optional() });
export const artifactCreateBody = z.looseObject({ mimeType: z.string().min(1), name: z.string().optional() });
export const artifactPickBody = z.looseObject({
  contentBase64: base64Bytes,
  name: z.string(),
  mimeType: z.string().optional(),
  accept: z.array(z.string()).optional(),
});
export const artifactChunkBody = z.looseObject({ offset: z.int().min(0), contentBase64: base64Bytes });
export const artifactAttachBody = z.looseObject({ name: z.string().optional() });

export const attachmentUploadBody = z.looseObject({
  conversationId: z.string().min(1),
  filename: z.string().min(1),
  contentBase64: base64Bytes,
  mime: z.string().optional(),
  uploadId: z.string().regex(/^[A-Za-z0-9._-]{8,80}$/u).optional(),
});

export const imageImportBody = z.looseObject({
  dataBase64: base64Bytes,
  mimeType: z.string().optional(),
  altText: z.string().optional(),
  filename: z.string().optional(),
});

export const mapTileKeyBody = z.looseObject({ origin: z.string(), value: z.string() });
export const modelChoiceBody = z.looseObject({ provider: z.string().min(1), id: z.string().min(1) });

const autonomyFields = z.looseObject({
  executionPolicy: z.enum(["auto", "guarded", "confirm", "deny"]).optional(),
  jevGuardrails: z.boolean().optional(),
  instructions: z.string().optional(),
  guardedClasses: z.array(z.string()).optional(),
  whenJevUnavailable: z.string().optional(),
  /** Says the person means to turn "Deny everything" off; without it a stored refusal is kept. */
  liftProhibition: z.boolean().optional(),
});
export const autonomyBody = autonomyFields.extend({ settings: autonomyFields.optional() });

const profiles = z.array(userModelProfileSchema);
export const modelPoolBody = z.union([
  z.looseObject({ pool: z.looseObject({ profiles }) }),
  z.looseObject({ profiles }),
]);
export const modelSelectBody = z.looseObject({ alias: z.string().min(1) });

export const wordsBody = z.looseObject({ words: z.string().min(1) });

export const signInAnswerBody = z.looseObject({ value: z.string().max(10_000) });
export const signInBody = z.looseObject({ method: providerSignInMethodSchema });

export const credentialsBody = z.looseObject({
  requestId: z.string().optional(),
  fields: z
    .array(
      z.looseObject({
        name: z.string().min(1),
        value: z.string().min(1),
        consumer: z.union([z.string(), z.array(z.string())]).optional(),
        description: z.string().optional(),
        kind: z.string().optional(),
      }),
    )
    .min(1),
});

export const decisionProviderBody = z.looseObject({
  selection: jsonObject.nullable().describe("The provider to use, or null to follow the environment"),
});
export const decisionCredentialBody = z.looseObject({ provider: decisionProviderIdSchema, value: z.string() });

export const openTerminalBody = z.looseObject({
  cwd: z.string().optional(),
  title: z.string().optional(),
  conversationId: z.string().optional(),
  cols: z.number().optional(),
  rows: z.number().optional(),
});

export const preferenceBody = z.looseObject({ value: anyJson.nonoptional() });

const eventFields = {
  title: z.string(),
  startsAt: z.string(),
  endsAt: z.string(),
  timezone: z.string(),
  allDay: z.boolean(),
  startDate: z.string(),
  endDate: z.string(),
};
export const calendarEventBody = z.looseObject({
  title: eventFields.title,
  timezone: eventFields.timezone,
  startsAt: eventFields.startsAt.optional(),
  endsAt: eventFields.endsAt.optional(),
  allDay: eventFields.allDay.optional(),
  startDate: eventFields.startDate.optional(),
  endDate: eventFields.endDate.optional(),
});
export const calendarEventChangeBody = z.looseObject(eventFields).partial();

export const sessionSearchBody = z.looseObject({
  query: z.string().min(1),
  limit: z.number().optional(),
  conversationId: z.string().optional(),
  taskId: z.string().optional(),
  source: z.enum(["message", "session_entry"]).optional(),
});

export const placeWidgetBody = z.looseObject({
  conversationId: z.string().min(1).max(128),
  widgetId: z.string().min(1).max(200),
  packageId: z.string().min(1).max(1024),
  requestId: z.string().min(1).max(128),
});
export const installPackageBody = z.looseObject({
  packageId: z.string().min(1),
  version: z.string().min(1),
  localDigest: z.string().optional(),
  contentDigest: z.string().optional(),
  sourceId: z.string().max(120).optional(),
  requestedCapabilityRefs: z.array(z.string()).optional(),
});
export const installDecisionBody = z.looseObject({ decision, digest: z.string().min(1), candidateId: z.string().min(1).optional(), scope: z.enum(["once", "task", "standing"]).optional() });
export const turnOffInstructionsBody = z.looseObject({ packageId: z.string().min(1), project: z.string().min(1) });
export const widgetDevPlaceBody = z.strictObject({
  conversationId: z.string().min(1).max(200),
  widgetId: z.string().min(1).max(160).optional(),
});
export const backgroundWorkBody = z.looseObject({ text: z.string().min(1), conversationId: z.string().min(1) });

export const pairingJoinBody = z.looseObject({ code: z.string(), endpoint: z.string().optional() });
export const pairingInviteBody = z.looseObject({ endpoint: z.string().optional() });

const peerIdentity = z.looseObject({
  nodeId: z.string().min(1),
  label: z.string().min(1),
  endpoint: z.string().min(1),
  publicKey: z.string().min(1),
  fingerprint: z.string().min(1),
  tokenHash: z.string().min(1),
  features: z.array(z.string()).optional(),
});
export const peerRecordBody = z.looseObject({ node: peerIdentity });
export const peerClaimBody = z.looseObject({ inviteId: z.string().min(1), node: peerIdentity, compares: z.boolean().optional(), signature: z.string().optional() });
export const peerWithdrawnBody = z.looseObject({ nodeId: z.string().min(1), inviteId: z.string().min(1), signature: z.string().min(1) });
export const peerSignalBody = z.looseObject({
  id: z.string().min(1),
  topic: z.string().min(1),
  payload: jsonObject.optional(),
  subject: anyJson.optional(),
  occurredAt: z.string().optional(),
});
export const peerNoticeBody = z.looseObject({
  id: z.string().min(1),
  title: z.string().min(1),
  body: z.string().optional(),
  category: z.string().optional(),
  severity: z.string().optional(),
});
export const peerConfirmBody = z.looseObject({
  fingerprint: z.string().optional(),
  comparison: z.string().nullable().optional(),
});

const rpcMessage = z.looseObject({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().optional(),
  params: jsonObject.optional(),
  result: anyJson.optional(),
  error: anyJson.optional(),
});
export const mcpBody = z.union([rpcMessage, z.array(rpcMessage).min(1).max(32)]);
