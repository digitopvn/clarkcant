/**
 * Whose authority a turn an external channel started acts with.
 *
 * A channel admits people who are not the owner of this node — a group chat, a friend in a direct chat. What they ask
 * Clark is answered, and the answer goes back to them; what they ask Clark to *do* is not theirs to decide. So a
 * channel turn carries the sender's standing, decided by the host from who the message maps to (never from a display
 * name or anything the message says):
 *
 * - `owner`: the sender is the owner, or an external account linked to the owner's principal. The turn is the owner's
 *   own, decided by the one execution policy like any other turn.
 * - `participant`: anyone else. The turn is given none of the owner's memory, instructions or private context, the
 *   model is told by the host that the sender is not the owner, and a tool call beyond the conversation itself runs
 *   only when a standing grant on the binding covers it (`ChannelGrantRef`) or the owner approved that exact call.
 *   Anything else is held and escalated to the owner — never run on the sender's word, and never refused outright.
 *
 * Conversation itself — talking, and the reply that goes back to the same thread — stays autonomous for both.
 */

export type ChannelStanding = "owner" | "participant";

export interface ChannelTurnAuthority {
  standing: ChannelStanding;
  /** The binding the message came in on, so an escalation names where it was asked. */
  bindingId: string;
  /** The binding's standing grants, read when the turn starts. Meaningful only for a participant. */
  grants: readonly string[];
  /**
   * One call the owner approved for a participant, let through once when the call's digest matches the approved one.
   * Set only by the host, on the turn that carries on after the approval.
   */
  approvedCall?: { approvalId: string; operationDigest: string };
}

/** The sender's standing: the owner's principal (directly, or through a linked account) is the owner; nobody else is. */
export function channelStanding(authorPrincipalId: string | undefined, ownerPrincipalId: string): ChannelStanding {
  return authorPrincipalId !== undefined && authorPrincipalId === ownerPrincipalId ? "owner" : "participant";
}

/**
 * Host tools that act only on the conversation itself — the reply, a view drawn into it, a question put in it, stopping
 * it — and so read or change nothing of the owner's. A participant's turn may call these without a grant: holding a
 * question behind an approval card would only put a second card in front of the same question.
 */
export const CHANNEL_CONVERSATION_TOOLS: readonly string[] = [
  "show_view",
  "stop_reply",
  "show_changelog",
  "ask_user",
  "ask_user_question",
];

/**
 * The tools a standing grant may name. A grant covers a tool and not its arguments, so only a tool whose reach is the
 * same whatever it is called with can be granted: these read one fixed listing each. A tool that takes a command, a
 * path, a target, an instruction or a switch that changes something would hand every participant the owner's authority
 * over whatever the arguments reach, so it is not here, and a new tool is not until someone adds it.
 */
export const CHANNEL_GRANTABLE_TOOLS: readonly string[] = [
  "list_automations",
  "list_peers",
  "list_work",
  "search_directory",
];

/** Whether the binding's standing grants cover one tool. A grant on a tool that cannot be granted covers nothing. */
export function channelGrantCoversTool(grants: readonly string[], tool: string): boolean {
  return CHANNEL_GRANTABLE_TOOLS.includes(tool) && grants.includes(`tool:${tool}`);
}

/**
 * What a participant's tool call may do before anything else is checked: run, or be held for the owner. An owner's turn
 * always runs, under the tool's own policy.
 *
 * Deciding an approval is not among the calls: no model tool can decide one, whoever the sender is. Only the approval
 * route does, and it acts for the owner's principal.
 */
export function channelToolStanding(
  authority: ChannelTurnAuthority | undefined,
  tool: string,
): "run" | "needs-owner" {
  if (authority === undefined || authority.standing === "owner") return "run";
  if (CHANNEL_CONVERSATION_TOOLS.includes(tool)) return "run";
  if (channelGrantCoversTool(authority.grants, tool)) return "run";
  return "needs-owner";
}
