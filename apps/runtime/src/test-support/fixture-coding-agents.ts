import { type TurnOrigin } from "@clarkcant/contracts";

import { type CodingAgentToolDeps, createCodingAgentTool } from "../coding-agents/tool.ts";

/**
 * The `use_coding_agent` call a scripted sentence stands for, made through the real tool.
 *
 * A fixture node has no model to choose the call. Everything after the choice is the product's: whose words they are,
 * which agent and project they name, the copy it works in, the run, and what a review is bound to. So a journey can
 * have work handed over by voice or typed, and what it reads afterwards is what the node really did.
 */
const AGENT = "(claude code|claude|codex)";
const REVIEW = new RegExp(`^(?:nhờ|để|have|ask) ${AGENT} (?:to )?(?:xem lại|review)(?!\\p{L})`, "iu");
const START = new RegExp(`^(?:giao|nhờ|have|ask) ${AGENT} (.+) (?:trong|in) ([\\w-]+)[.!]?$`, "iu");
const STEER = new RegExp(`^(?:nhắc|bảo|tell) ${AGENT}[:,]? (.+)$`, "iu");

export function codingAgentFixtureCall(sentence: string): Record<string, unknown> | undefined {
  const said = sentence.normalize("NFC").trim();
  const review = REVIEW.exec(said);
  if (review !== null) return { action: "review", agent: review[1] };
  const start = START.exec(said);
  if (start !== null) return { action: "start", agent: start[1], instructions: start[2], project: start[3] };
  const steer = STEER.exec(said);
  return steer === null ? undefined : { action: "steer", agent: steer[1], instructions: steer[2] };
}

export async function codingAgentFixtureReply(
  services: CodingAgentToolDeps["services"],
  turn: { conversationId: string; principalId: string; text: string; userMessageId: string; origin: TurnOrigin | undefined } & Pick<CodingAgentToolDeps, "pointedAt">,
): Promise<string | undefined> {
  const call = codingAgentFixtureCall(turn.text);
  if (call === undefined) return undefined;
  const tool = createCodingAgentTool({
    services, conversationId: turn.conversationId, principalId: turn.principalId,
    origin: () => turn.origin, userMessageId: () => turn.userMessageId, signal: () => new AbortController().signal,
    ...(turn.pointedAt && { pointedAt: turn.pointedAt }),
  });
  return (await tool.execute(call, {} as never)).text;
}
