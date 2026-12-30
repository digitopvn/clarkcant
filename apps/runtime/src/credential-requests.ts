import { type Instant, type MessageBlock, type MessageRecord, type TurnOrigin } from "@clarkcant/contracts";
import { allRows, appendMessage, getSecretMetadata, nextMessageSequence, parseJson } from "@clarkcant/storage";

import { continueConversationAfterInteraction, raisedByModelTurn, type ContinuationServices } from "./continue-after-interaction.ts";
import { ownerHostText } from "./host-text.ts";
import { ownerLocale } from "./host-text.ts";
import { noticeText } from "./notice-text.ts";
import { tryRecordNodeNotice } from "./notices.ts";
import { indexMessages } from "./session-search.ts";
import { SECRET_REQUEST_TTL_MS } from "./request-secret.ts";
import type { NodeServices } from "./services.ts";

/**
 * A credential card as something the node waits for.
 *
 * Its state is the transcript, like a question's: the card is open until a `credential_request` record for its request
 * id follows it — `saved` once the person submitted it, `expired` once its time ran out. No record ever holds a value,
 * only the names the card asked for.
 */

export const CREDENTIAL_RECORD = "credential_request";

type CredentialCard = Extract<MessageBlock, { type: "credential-card" }>;

interface FoundRequest {
  conversationId: string;
  card: CredentialCard;
  createdAt: Instant;
}

/** The newest messages a node-wide scan reads, the same bound the inbox's other scans use. */
const RECENT_MESSAGES = 2000;
/** How far back an expired card is still reported: a day of the node being off, plus the card's own lifetime. */
const EXPIRY_SCAN_WINDOW_MS = 24 * 60 * 60_000 + SECRET_REQUEST_TTL_MS;

/** Every credential card in messages written since `since`, with the ids that already have a record. */
function requestsSince(
  services: Pick<NodeServices, "runtime">,
  since: string,
): { requests: FoundRequest[]; closed: Set<string> } {
  const messages = allRows<{ conversation_id: string; created_at: string; document: string }>(
    services.runtime.db,
    `SELECT conversation_id, created_at, document FROM
      (SELECT rowid, conversation_id, created_at, document FROM messages ORDER BY rowid DESC LIMIT ?)
      WHERE created_at >= ? AND (document LIKE '%"credential-card"%' OR document LIKE '%"${CREDENTIAL_RECORD}"%')`,
    RECENT_MESSAGES,
    since,
  );
  const requests: FoundRequest[] = [];
  const closed = new Set<string>();
  for (const message of messages) {
    for (const block of parseJson<MessageRecord>(message.document, "messages.document").blocks) {
      if (block.type === "credential-card") {
        requests.push({ conversationId: message.conversation_id, card: block, createdAt: message.created_at as Instant });
      } else if (block.type === "tool-activity" && block.name === CREDENTIAL_RECORD && typeof block.args.requestId === "string") {
        closed.add(block.args.requestId);
      }
    }
  }
  return { requests, closed };
}

const expiresAt = (request: FoundRequest): Instant =>
  request.card.expiresAt ?? (new Date(Date.parse(request.createdAt) + SECRET_REQUEST_TTL_MS).toISOString() as Instant);

/** Whether every secret the card asks for was stored after the card appeared, from Settings or another surface. */
function storedSince(services: Pick<NodeServices, "runtime">, request: FoundRequest): boolean {
  return request.card.fields.every((field) => {
    const metadata = getSecretMetadata(services.runtime.db, services.runtime.identity.ownerPrincipalId, field.name);
    return metadata !== undefined && metadata.updatedAt > request.createdAt;
  });
}

export interface PendingCredentialRequest {
  requestId: string;
  conversationId: string;
  prompt: string;
  requestedAt: Instant;
  expiresAt: Instant;
}

/** Credential cards still waiting for the person. */
export function pendingCredentialRequests(services: Pick<NodeServices, "runtime">, now: Instant): PendingCredentialRequest[] {
  const { requests, closed } = requestsSince(services, new Date(Date.parse(now) - EXPIRY_SCAN_WINDOW_MS).toISOString());
  return requests
    .filter((request) => !closed.has(request.card.requestId) && expiresAt(request) > now && !storedSince(services, request))
    .map((request) => ({
      requestId: request.card.requestId,
      conversationId: request.conversationId,
      prompt: request.card.purpose,
      requestedAt: request.createdAt,
      expiresAt: expiresAt(request),
    }));
}

/** Write what became of a card. Synchronous, so two submissions cannot both find it open. */
function recordRequest(
  services: ContinuationServices,
  request: FoundRequest,
  decision: "saved" | "expired",
  at: Instant,
): void {
  const words = ownerHostText(services.runtime).approvals.credential;
  const names = request.card.fields.map((field) => field.name);
  const message: MessageRecord = {
    messageId: services.conductor.newId("msg") as MessageRecord["messageId"],
    conversationId: request.conversationId as MessageRecord["conversationId"],
    role: "assistant",
    authorNodeId: services.runtime.identity.nodeId as MessageRecord["authorNodeId"],
    createdAt: at,
    delivery: "accepted",
    blocks: [{
      type: "tool-activity",
      toolCallId: `credential-${request.card.requestId}`,
      name: CREDENTIAL_RECORD,
      label: decision === "saved" ? words.saved(names.join(", ")) : words.expired(names.join(", ")),
      status: decision === "saved" ? "done" : "failed",
      args: { requestId: request.card.requestId, decision },
      startedAt: at,
      endedAt: at,
    }],
  };
  appendMessage(services.runtime.db, message, nextMessageSequence(services.runtime.db, request.conversationId));
  indexMessages(services.search, { conversationId: request.conversationId, messages: [message], at });
}

/** Who asked for the turn that raised this card: the origin of the message it answered. */
function originOfRequest(services: Pick<NodeServices, "runtime">, request: FoundRequest): TurnOrigin | undefined {
  const rows = allRows<{ document: string }>(
    services.runtime.db,
    "SELECT document FROM messages WHERE conversation_id = ? ORDER BY sequence DESC LIMIT ?",
    request.conversationId,
    RECENT_MESSAGES,
  );
  let past = false;
  for (const row of rows) {
    const message = parseJson<MessageRecord>(row.document, "messages.document");
    if (past && message.role === "user") return message.origin;
    past ||= message.blocks.some((block) => block.type === "credential-card" && block.requestId === request.card.requestId);
  }
  return undefined;
}

export interface SecretSaved {
  /** Whether a turn was started to carry on. */
  resumed: boolean;
  /** Settles when that turn has. */
  turn?: Promise<unknown>;
}

/**
 * The person submitted a credential card and the values are stored. Records it and, when a model's turn asked and the
 * card had not run out, starts the turn that carries on. Only the card's own names are said; no value is read here.
 */
export function resumeAfterSecretSaved(
  services: ContinuationServices,
  input: { requestId: string; names: readonly string[]; at: Instant },
): SecretSaved {
  const { requests, closed } = requestsSince(services, new Date(Date.parse(input.at) - EXPIRY_SCAN_WINDOW_MS).toISOString());
  const request = requests.find((entry) => entry.card.requestId === input.requestId);
  if (request === undefined || closed.has(input.requestId)) return { resumed: false };
  // A submission that did not carry what the card asked for answers nothing.
  if (!request.card.fields.every((field) => input.names.includes(field.name))) return { resumed: false };
  if (expiresAt(request) <= input.at) {
    recordRequest(services, request, "expired", input.at);
    return { resumed: false };
  }
  recordRequest(services, request, "saved", input.at);
  const raised = raisedByModelTurn(services, request.conversationId, (block) =>
    block.type === "credential-card" && block.requestId === input.requestId);
  if (!raised) return { resumed: false };
  const { identity } = services.runtime;
  const origin = originOfRequest(services, request);
  const refs = request.card.fields.map((field) => `secretRef "${field.name}"`).join(", ");
  const turn = continueConversationAfterInteraction(services, {
    conversationId: request.conversationId,
    principal: { principalId: identity.ownerPrincipalId, kind: "user", nodeId: identity.nodeId },
    at: input.at,
    offer: { requestId: input.requestId },
    ...(origin === undefined ? {} : { origin }),
    cause: "secret-saved",
    text: "Người dùng đã lưu khoá được yêu cầu.",
    note:
      `Khoá bạn xin đã được lưu trong kho của máy này: ${refs} giờ dùng được. Bạn không thấy và không cần giá trị: ` +
      "truyền tên đó cho tool hoặc lệnh cần nó (gọi lại request_secret nếu cần kiểm tra ai được dùng). Hãy tiếp tục công việc đang làm dở.",
  });
  return { resumed: true, turn };
}

/** Cards nobody answered in time: each reported once in the inbox and closed in its conversation. */
export function sweepExpiredCredentialRequests(services: ContinuationServices, now: Instant): void {
  const { requests, closed } = requestsSince(services, new Date(Date.parse(now) - EXPIRY_SCAN_WINDOW_MS).toISOString());
  for (const request of requests) {
    if (closed.has(request.card.requestId) || expiresAt(request) > now || storedSince(services, request)) continue;
    tryRecordNodeNotice(services, {
      sourceKind: "system",
      category: "alert",
      severity: "warning",
      title: noticeText(ownerLocale(services.runtime)).expired.credential,
      body: request.card.purpose,
      conversationId: request.conversationId,
      dedupKey: `expired:${request.card.requestId}`,
      at: now,
    });
    recordRequest(services, request, "expired", now);
    closed.add(request.card.requestId);
  }
}
