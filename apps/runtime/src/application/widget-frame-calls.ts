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
 * is not by itself the person's instruction: the node's page says whether it saw a fresh press inside that frame, one
 * press lets one call that changes something run without asking, the policy decides with that (`ExecutionIntent` kind
 * `frame`), and what one view can put in front of the person is bounded here.
 */

/** How many of one view's questions may wait on the person at once. */
export const FRAME_CARDS_WAITING_MAX = 3;
/** How many calls one view may make in a minute, across all its bindings. */
export const FRAME_VIEW_CALLS_PER_MINUTE = 60;
/** How long after the person refuses a view's question the same call from that view is refused without asking again. */
export const FRAME_REFUSAL_HOLD_MS = 5 * 60_000;
/**
 * After this many refusals in that time, a view's calls with no press behind them are not asked at all: a script that
 * changes what it asks for each time would otherwise put the same question up for as long as it likes.
 */
export const FRAME_REFUSALS_BEFORE_HOLD = 3;
/** Presses remembered as used. A press is good for a few seconds, so this is far more than can still be live. */
const SPENT_PRESSES_KEPT = 512;

/** What stands behind a frame's call: a press nothing else has run on, one another call ran on, or none. */
export type FramePress = "fresh" | "used" | "none";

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
  /** What the node's own page saw, read at the decision. Nothing a frame sends can say a press happened. */
  press(): FramePress;
  /** This call runs on its press, so no other call does. Does nothing when there is no unused press. */
  spendPress(): void;
  instanceId: string;
  widget: FrameWidgetName;
  /**
   * Whether the person refused this same call from this view within `FRAME_REFUSAL_HOLD_MS`. A call that would ask them
   * is also refused when they refused this view `FRAME_REFUSALS_BEFORE_HOLD` times in it and no press stands behind it.
   */
  refusedRecently(operationDigest: string, wouldAsk: boolean): boolean;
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
/** The call each press was used by, so the same call keeps counting it and no other does. */
const spentPresses = new WeakMap<Database, Map<string, FrameCall>>();

/** The instance a card's payload says it was asked for, when it names one. */
function askedFor(payload: string): string | undefined {
  try {
    const parsed = JSON.parse(payload) as { widgetInstanceId?: unknown };
    return typeof parsed.widgetInstanceId === "string" ? parsed.widgetInstanceId : undefined;
  } catch {
    return undefined;
  }
}

/** This view's cards: those this process made and those already in the conversation (made before a restart). */
function viewCards(services: FrameServices, conversationId: string, instanceId: string): Map<string, ApprovalAsked> {
  const minted = asked.get(services.runtime.db) ?? new Map<string, ApprovalAsked & { instanceId: string }>();
  asked.set(services.runtime.db, minted);
  const cards = new Map<string, ApprovalAsked>();
  for (const [approvalId, entry] of minted) if (entry.instanceId === instanceId) cards.set(approvalId, entry);
  for (const block of blocksOfConversation(services, conversationId)) {
    if (block.type !== "approval-card") continue;
    const card = block as ApprovalCard;
    if (card.payload !== undefined && askedFor(card.payload) === instanceId) cards.set(card.approvalId, { approval: { approvalId: card.approvalId as ApprovalRecord["approvalId"] }, card });
  }
  return cards;
}

/** This view's cards that still wait on the person, while their approval is pending and unexpired. */
function waitingCards(services: FrameServices, conversationId: string, instanceId: string, at: Instant): ApprovalAsked[] {
  const read = services.runtime.db.prepare("SELECT decision, expires_at FROM approvals WHERE approval_id = ?");
  const waiting: ApprovalAsked[] = [];
  for (const [approvalId, entry] of viewCards(services, conversationId, instanceId)) {
    const row = read.get(approvalId) as { decision: string; expires_at: string } | undefined;
    if (row !== undefined && row.decision === "pending" && row.expires_at > at) waiting.push(entry);
    else asked.get(services.runtime.db)?.delete(approvalId);
  }
  return waiting;
}

function refused(services: FrameServices, conversationId: string, instanceId: string, operationDigest: string, unprompted: boolean): boolean {
  const since = new Date(Date.now() - FRAME_REFUSAL_HOLD_MS).toISOString();
  const denied = services.runtime.db
    .prepare("SELECT approval_id, operation_digest FROM approvals WHERE decision = 'denied' AND decided_at > ?")
    .all(since) as { approval_id: string; operation_digest: string }[];
  if (denied.length === 0) return false;
  const cards = viewCards(services, conversationId, instanceId);
  const here = denied.filter((row) => cards.has(row.approval_id));
  if (here.some((row) => row.operation_digest === operationDigest)) return true;
  return unprompted && here.length >= FRAME_REFUSALS_BEFORE_HOLD;
}

export function frameCall(
  services: FrameServices,
  input: { conversationId: string; instanceId: string; widget: FrameWidgetName; pressId?: string },
): FrameCall {
  const spent = spentPresses.get(services.runtime.db) ?? new Map<string, FrameCall>();
  spentPresses.set(services.runtime.db, spent);
  const { pressId } = input;
  const call: FrameCall = {
    press: () => {
      if (pressId === undefined) return "none";
      const by = spent.get(pressId);
      return by === undefined || by === call ? "fresh" : "used";
    },
    spendPress: () => {
      if (pressId === undefined || spent.has(pressId)) return;
      spent.set(pressId, call);
      const oldest = spent.keys().next().value;
      if (spent.size > SPENT_PRESSES_KEPT && oldest !== undefined) spent.delete(oldest);
    },
    instanceId: input.instanceId,
    widget: input.widget,
    refusedRecently: (operationDigest, wouldAsk) =>
      refused(services, input.conversationId, input.instanceId, operationDigest, wouldAsk && call.press() !== "fresh"),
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
  return call;
}
