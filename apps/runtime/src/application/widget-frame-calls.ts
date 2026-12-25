import type { ApprovalRecord } from "@clarkcant/core";
import { getInstance } from "@clarkcant/core";
import type { Instant, MessageBlock } from "@clarkcant/contracts";
import { type Database, getMcpAppView } from "@clarkcant/storage";

import { blocksOfConversation, locateInstanceFrame } from "../routes/conversations.ts";
import type { NodeServices } from "../services.ts";
import { MCP_APP_DEFINITION_ID } from "./mcp-app.ts";
import { hostProvides } from "./package-widget-ids.ts";

/**
 * What a widget's own frame asks for.
 *
 * A frame runs a package's script, or a tool's app, which can call whenever it likes. So a press of one of its bindings
 * is not by itself the person's instruction: the node's page says whether it saw a fresh press inside that frame, the
 * policy decides with that (`ExecutionIntent` kind `frame`), and what one view can put in front of the person is bounded
 * here.
 */

/** How many of one view's questions may wait on the person at once. */
export const FRAME_CARDS_WAITING_MAX = 3;
/** How many calls one view may make in a minute, across all its bindings. */
export const FRAME_VIEW_CALLS_PER_MINUTE = 60;

type ApprovalCard = Extract<MessageBlock, { type: "approval-card" }>;

/** A question put to the person: the approval and the card that carries it. */
export interface ApprovalAsked {
  approval: Pick<ApprovalRecord, "approvalId">;
  card: ApprovalCard;
}

/** Who a frame's call came from, as the card names it. */
export interface FrameWidgetName {
  name: string;
  packageId?: string;
}

export interface FrameCall {
  /** Whether the node's own page saw a fresh press inside this frame. Nothing a frame sends can say so. */
  pressed: boolean;
  instanceId: string;
  widget: FrameWidgetName;
  /**
   * Ask the person about this operation: the view's card already waiting on it, else a new one from `mint`, or
   * undefined when the view has as many questions waiting as it may.
   */
  ask(operationDigest: string, mint: () => ApprovalAsked): (ApprovalAsked & { alreadyWaiting?: true }) | undefined;
}

type FrameServices = Pick<NodeServices, "runtime" | "conductor" | "search">;

/**
 * The frame that draws this instance, or undefined when the host draws it.
 *
 * An MCP app view, a package's widget, and a widget whose package is gone are frames; a widget the host provides is one
 * only when a package draws this instance in its own frame instead.
 */
export function widgetFrameOf(services: FrameServices, instanceId: string): FrameWidgetName | undefined {
  const instance = getInstance(services.conductor, instanceId);
  if (instance === undefined) return undefined;
  const { id } = instance.definitionRef;
  if (id === MCP_APP_DEFINITION_ID) {
    const view = getMcpAppView(services.runtime.db, instanceId);
    const title = typeof instance.props.title === "string" ? instance.props.title : id;
    return { name: title, ...(view === undefined ? {} : { packageId: view.packageId }) };
  }
  const located = locateInstanceFrame(services.runtime, instance);
  if (located.ok) return { name: id, packageId: located.packageId };
  return hostProvides(id) ? undefined : { name: id };
}

/** Cards this process put up, so two calls in flight count each other before either card is written. */
const asked = new WeakMap<Database, Map<string, ApprovalAsked & { instanceId: string }>>();

/** The instance a card's payload says it was asked for, when it names one. */
function askedFor(payload: string): string | undefined {
  try {
    const parsed = JSON.parse(payload) as { widgetInstanceId?: unknown };
    return typeof parsed.widgetInstanceId === "string" ? parsed.widgetInstanceId : undefined;
  } catch {
    return undefined;
  }
}

/**
 * This view's cards that still wait on the person: those this process made and those already in the conversation (made
 * before a restart), while their approval is pending and unexpired.
 */
function waitingCards(services: FrameServices, conversationId: string, instanceId: string, at: Instant): ApprovalAsked[] {
  const minted = asked.get(services.runtime.db) ?? new Map<string, ApprovalAsked & { instanceId: string }>();
  asked.set(services.runtime.db, minted);
  const cards = new Map<string, ApprovalAsked>();
  for (const [approvalId, entry] of minted) if (entry.instanceId === instanceId) cards.set(approvalId, entry);
  for (const block of blocksOfConversation(services, conversationId)) {
    if (block.type !== "approval-card") continue;
    const card = block as ApprovalCard;
    if (card.payload !== undefined && askedFor(card.payload) === instanceId) cards.set(card.approvalId, { approval: { approvalId: card.approvalId as ApprovalRecord["approvalId"] }, card });
  }
  const read = services.runtime.db.prepare("SELECT decision, expires_at FROM approvals WHERE approval_id = ?");
  const waiting: ApprovalAsked[] = [];
  for (const [approvalId, entry] of cards) {
    const row = read.get(approvalId) as { decision: string; expires_at: string } | undefined;
    if (row !== undefined && row.decision === "pending" && row.expires_at > at) waiting.push(entry);
    else minted.delete(approvalId);
  }
  return waiting;
}

export function frameCall(
  services: FrameServices,
  input: { conversationId: string; instanceId: string; widget: FrameWidgetName; pressed: boolean },
): FrameCall {
  return {
    pressed: input.pressed,
    instanceId: input.instanceId,
    widget: input.widget,
    ask: (operationDigest, mint) => {
      const at = new Date().toISOString() as Instant;
      const waiting = waitingCards(services, input.conversationId, input.instanceId, at);
      const same = waiting.find((entry) => entry.card.operationDigest === operationDigest);
      if (same !== undefined) return { approval: same.approval, card: same.card, alreadyWaiting: true };
      if (waiting.length >= FRAME_CARDS_WAITING_MAX) return undefined;
      const made = mint();
      asked.get(services.runtime.db)?.set(made.approval.approvalId, { ...made, instanceId: input.instanceId });
      return made;
    },
  };
}
