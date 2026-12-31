import { createHash } from "node:crypto";

import type { AppIntentLocale, EffectCategory, ExecutionPolicyConfig, Instant, MessageBlock } from "@clarkcant/contracts";
import { decideExecution, recordEffectExecution, requestApproval } from "@clarkcant/core";
import type { ToolDefinition } from "@clarkcant/pi-adapter";

import type { BrowserHandoff, HandoffOutcome } from "./browser-handoff.ts";
import { hostText } from "./host-text.ts";
import { OPEN_HOMEPAGE, type HomepageLaunch } from "./homepage-launch.ts";
import type { CommandToolDeps } from "./node-tools.ts";
import { isKnownHomepageAddress } from "./voice-website-request.ts";
import { refused } from "./tool-outcome.ts";

/**
 * Opening a site the person named, in their own browser.
 *
 * The person's accepted message is what asks for it and the host's catalogue is what says which address that is. The
 * model only chooses the moment: with no launch held for the running turn, or with any other address, nothing opens.
 */

export interface OpenHomepageToolDeps {
  /** The launch the host holds for the turn that is running, read at call time. */
  launch: () => HomepageLaunch | undefined;
  browser: BrowserHandoff;
  /** This computer's name, so the person can tell which screen the page went to. */
  nodeLabel: string;
}

/** What it always was as a command: something that happens on this machine and leaves nothing outside it changed. */
const CATEGORY: EffectCategory = "local-write";
const APPROVAL_TTL_MS = 15 * 60_000;
const PAYLOAD_KIND = "open-homepage";

export function homepageDigest(address: string): string {
  return `sha256:${createHash("sha256").update(JSON.stringify({ kind: PAYLOAD_KIND, address })).digest("hex").slice(0, 40)}`;
}

/** What happened, in the person's words. Only the hand-off is claimed. */
function handoffWords(outcome: HandoffOutcome, address: string, nodeLabel: string, language: AppIntentLocale | undefined): string {
  const say = hostText(language).approvals.homepage;
  if (outcome.handed) return say.handed(address, nodeLabel);
  return outcome.why === "no-browser" ? say.noBrowser(address, nodeLabel) : say.failed(address, nodeLabel);
}

export function createOpenHomepageTool(
  input: OpenHomepageToolDeps &
    Pick<CommandToolDeps, "approvals" | "autonomy" | "audit" | "effectAudit" | "language" | "newId" | "origin">,
): ToolDefinition {
  return {
    name: OPEN_HOMEPAGE,
    label: "Mở trang web trong trình duyệt",
    description:
      "Hand the site the person asked for to the browser on this computer. Available only while the host holds that " +
      "request, and only with the address the host gave. The result says whether it was handed over; nobody here can see the page.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["address"],
      properties: { address: { type: "string", description: "Exactly the address the host gave for this request." } },
    },
    execute: async (params) => {
      const launch = input.launch();
      if (launch === undefined || params["address"] !== launch.address || !isKnownHomepageAddress(launch.address)) {
        return refused("NOT_REQUESTED", "Nothing was opened: this message holds no request for that address. Give the person the link instead.", "Give the person the link instead.");
      }
      const { address, elsewhere } = launch;
      const language = input.language?.();
      const say = hostText(language).approvals.homepage;
      const relay = (words: string): { text: string } => ({
        text: `${words}\n\nTell the person this in one sentence, with the link. Do not open it any other way.`,
      });
      if (elsewhere) return relay(say.elsewhere(address, input.nodeLabel));
      if (!input.browser.available()) return relay(say.noBrowser(address, input.nodeLabel));

      const policy = input.autonomy();
      const operationDigest = homepageDigest(address);
      const origin = input.origin?.();
      const decision = decideExecution({
        policy,
        action: { kind: "effect", category: CATEGORY, operationDigest },
        intent: origin === undefined ? { kind: "interactive" } : { kind: "interactive", origin },
      });
      if (decision.kind === "deny") return relay(say.refusedByPolicy(address));
      const description = say.card(address, input.nodeLabel);
      if (decision.kind === "ask") {
        if (input.approvals === undefined) return relay(say.failed(address, input.nodeLabel));
        const approval = requestApproval(input.approvals(), {
          operationDigest,
          operationDescription: description,
          effectCategory: CATEGORY,
          ttlMs: APPROVAL_TTL_MS,
        });
        return {
          text: "The person was asked to approve this on a card. Nothing has been opened, and only they can approve it.",
          hostCard: {
            type: "approval-card",
            owner: "host",
            approvalId: approval.approvalId,
            operationDescription: approval.operationDescription,
            operationDigest: approval.operationDigest,
            effectCategory: approval.effectCategory,
            expiresAt: approval.expiresAt,
            decider: approval.decider,
            decision: approval.decision,
            ...(origin === undefined ? {} : { origin }),
            payload: JSON.stringify({ kind: PAYLOAD_KIND, address }),
          },
        };
      }

      const effect = input.effectAudit?.();
      if (effect !== undefined) {
        recordEffectExecution(effect.deps, {
          principalId: effect.principalId,
          mode: policy.mode,
          decision,
          category: CATEGORY,
          operationDigest,
          ...(effect.conversationId === undefined ? {} : { conversationId: effect.conversationId }),
          description,
          ...(origin === undefined ? {} : { origin }),
        });
      }
      const outcome = await input.browser.open(address);
      const words = handoffWords(outcome, address, input.nodeLabel, language);
      input.audit?.({
        summary: words,
        outcome: outcome.handed ? "done" : "failed",
        ref: input.newId(),
        ...(origin === undefined ? {} : { origin }),
      });
      return outcome.handed ? { text: words } : relay(words);
    },
  };
}

export function isOpenHomepagePayload(payload: string): boolean {
  try {
    return (JSON.parse(payload) as { kind?: unknown }).kind === PAYLOAD_KIND;
  } catch {
    return false;
  }
}

/** The policy as it is when the person answers, so a refusal they wrote after the card was drawn still stands. */
export async function runApprovedHomepage(input: {
  payload: string;
  expectedDigest: string;
  approvalId: string;
  policy: ExecutionPolicyConfig;
  browser: BrowserHandoff;
  nodeLabel: string;
  language: AppIntentLocale;
  now: () => Instant;
}): Promise<{ ok: true; handed: boolean; description: string; blocks: MessageBlock[] } | { ok: false; code: string; message: string }> {
  let address: unknown;
  try {
    ({ address } = JSON.parse(input.payload) as { address?: unknown });
  } catch {
    return { ok: false, code: "APPROVAL_PAYLOAD_UNREADABLE", message: "the approved payload is not readable" };
  }
  if (typeof address !== "string" || !isKnownHomepageAddress(address)) {
    return { ok: false, code: "APPROVAL_PAYLOAD_UNREADABLE", message: "the approved payload names no site this node knows" };
  }
  if (homepageDigest(address) !== input.expectedDigest) {
    return { ok: false, code: "APPROVAL_FORGED", message: "the operation changed after it was displayed; the decision does not cover what would run" };
  }
  const decision = decideExecution({
    policy: input.policy,
    action: { kind: "effect", category: CATEGORY, operationDigest: input.expectedDigest },
    intent: { kind: "interactive" },
  });
  const startedAt = input.now();
  const outcome: HandoffOutcome | undefined = decision.kind === "deny" ? undefined : await input.browser.open(address);
  const description = outcome === undefined
    ? hostText(input.language).approvals.homepage.refusedByPolicy(address)
    : handoffWords(outcome, address, input.nodeLabel, input.language);
  const handed = outcome?.handed === true;
  return {
    ok: true,
    handed,
    description,
    blocks: [{
      type: "tool-activity",
      toolCallId: `homepage-${input.approvalId}`,
      name: OPEN_HOMEPAGE,
      label: description,
      status: handed ? "done" : "failed",
      // The approval id travels with the receipt so the card it answered reads as decided, including after a reload.
      args: { address, approvalId: input.approvalId, decision: "granted" },
      startedAt,
      endedAt: input.now(),
    }],
  };
}
