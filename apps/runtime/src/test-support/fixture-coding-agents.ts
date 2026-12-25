import { type MessageBlock, type TurnOrigin } from "@clarkcant/contracts";

import { type CodingAgentToolDeps, createCodingAgentTool } from "../coding-agents/tool.ts";
import { cancellableWork, stopSubject, workStopTarget } from "../work-stop-target.ts";
import { createWorkTools } from "../work-tools.ts";

/**
 * The `use_coding_agent` call a scripted sentence stands for, made through the real tool.
 *
 * A fixture node has no model to choose the call. Everything after the choice is the product's: whose words they are,
 * which agent and project they name, the copy it works in, the run, and what a review is bound to. So a journey can
 * have work handed over by voice or typed, and what it reads afterwards is what the node really did.
 */
const AGENT = "(claude code|claude|codex|antigravity|agy)";
const REVIEW = new RegExp(`^(?:nhờ|để|have|ask) ${AGENT} (?:to )?(?:xem lại|review)(?!\\p{L})`, "iu");
const START = new RegExp(`^(?:giao|nhờ|have|ask) ${AGENT} (.+) (?:trong|in) ([\\w-]+)[.!]?$`, "iu");
const NAMED = new RegExp(`^${AGENT}$`, "iu");
/** “Khi Claude xong thì …”: which work it waits for is left for the node to read out of the same words. */
const LATER = new RegExp(`^(?:khi|once) ${AGENT} (?:xong thì|is done,) `, "iu");
const START_LATER = new RegExp(`^(?:nhờ|have) ${AGENT} (.+?)[.!]?$`, "iu");
const ANYWAY = new RegExp(`^(?:cứ|vẫn) cho ${AGENT} bắt đầu`, "iu");
const STEER = new RegExp(`^(?:nhắc|bảo|tell) ${AGENT}[:,]? (.+)$`, "iu");

export function codingAgentFixtureCall(sentence: string): Record<string, unknown> | undefined {
  const whole = sentence.normalize("NFC").trim();
  const said = whole.replace(LATER, "");
  const anyway = ANYWAY.exec(said);
  if (anyway !== null) return { action: "start_anyway", agent: anyway[1] };
  const review = REVIEW.exec(said);
  if (review !== null) return { action: "review", agent: review[1] };
  const start = START.exec(said);
  if (start !== null) return { action: "start", agent: start[1], instructions: start[2], project: start[3] };
  const later = said === whole ? null : START_LATER.exec(said);
  if (later !== null) return { action: "start", agent: later[1], instructions: later[2] };
  const steer = STEER.exec(said);
  return steer === null ? undefined : { action: "steer", agent: steer[1], instructions: steer[2] };
}

type FixtureTurn = { conversationId: string; principalId: string; text: string; userMessageId: string; origin: TurnOrigin | undefined } & Pick<CodingAgentToolDeps, "pointedAt">;
type ToolReply = Awaited<ReturnType<ReturnType<typeof createCodingAgentTool>["execute"]>>;

/**
 * The `stop_work` calls for “dừng Codex”. A model sees every job in the list and proposes one; here each is proposed in
 * turn, so it is the node's own reading of the person's words that lets one of them through.
 */
async function stopNamedAgent(turn: FixtureTurn): Promise<ToolReply | undefined> {
  if (!NAMED.test(stopSubject(turn.text) ?? "")) return undefined;
  const { conversationId, text, origin } = turn;
  const target = workStopTarget({ conversationId, text, ...(origin && { origin }) });
  const stop = createWorkTools({ conversationId }).find(({ name }) => name === "stop_work");
  const meant = cancellableWork(conversationId).filter(({ workId }) => target?.take(workId));
  return stop?.execute(meant[0] === undefined ? {} : { workId: meant[0].workId }, {} as never);
}

function handOver(services: CodingAgentToolDeps["services"], turn: FixtureTurn, call: Record<string, unknown>): Promise<ToolReply> {
  const tool = createCodingAgentTool({
    services, conversationId: turn.conversationId, principalId: turn.principalId,
    origin: () => turn.origin, userMessageId: () => turn.userMessageId, signal: () => new AbortController().signal,
    ...(turn.pointedAt && { pointedAt: turn.pointedAt }),
  });
  return tool.execute(call, {} as never);
}

export async function codingAgentFixtureReply(services: CodingAgentToolDeps["services"], turn: FixtureTurn): Promise<{ text: string; block: MessageBlock } | undefined> {
  const call = codingAgentFixtureCall(turn.text);
  const answer = await (call === undefined ? stopNamedAgent(turn) : handOver(services, turn, call));
  if (answer === undefined) return undefined;
  const card = answer.hostBlocks?.[0];
  // SAFETY: a card the host built from the message-block union; the node validates blocks before it stores them.
  return { text: answer.text, block: card === undefined ? { type: "text", format: "plain", content: answer.text, streaming: false } : (card as unknown as MessageBlock) };
}
