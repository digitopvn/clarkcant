import type { ModelTurnInput } from "@clarkcant/core";
import { messageById } from "@clarkcant/storage";

import { personTextOf } from "./browser-task-tool.ts";
import type { Runtime } from "./node.ts";
import { knownHomepage, matchesDestination, websiteDestination } from "./voice-website-request.ts";

/** Only the exact accepted local request can bind a new window. Recaps and assistant suggestions cannot. */
export function acceptedHomepageTarget(runtime: Pick<Runtime, "db" | "identity">, input: ModelTurnInput): string | undefined {
  const { principal, conversationId, userMessageId, channel, text } = input;
  const { ownerPrincipalId, nodeId } = runtime.identity;
  if (!userMessageId || input.origin !== "person" || principal.kind !== "user" || principal.principalId !== ownerPrincipalId ||
      principal.nodeId !== nodeId || input.attached || input.channelAuthority || input.projectLookupOnly || input.projectTimer ||
      input.widgetTarget || input.data !== undefined || input.dataAtStart || input.commandLimit?.forbidden ||
      (channel === "voice" ? !input.voiceRevision : input.note || input.voiceRevision)) return;
  const destination = websiteDestination(text);
  if (!destination) return;
  const record = messageById(runtime.db, conversationId, userMessageId);
  if (!record || record.delivery !== "accepted" || record.origin !== "person" || record.hostWritten ||
      record.surface !== (channel === "voice" ? "voice" : "composer") ||
      (record.authorPrincipalId !== undefined && record.authorPrincipalId !== ownerPrincipalId) ||
      record.blocks.length !== 1 || record.blocks[0]?.type !== "text" || record.blocks[0].streaming ||
      personTextOf([record], nodeId) !== text) return;
  return destination;
}

/** The one tool that opens an address in the person's own browser. Offered only while the host holds a launch for it. */
export const OPEN_HOMEPAGE = "open_homepage";

export interface HomepageLaunch {
  target: string;
  /** The host's own address for the target. Never one a model wrote. */
  address: string;
  /** The person is at a browser on another machine, so nothing opened here would reach them. */
  elsewhere: boolean;
  issued: boolean;
}

/** A corrected voice turn can replace the original destination, never supply an address. */
export function homepageLaunch(
  accepted: string | undefined,
  revision?: ReturnType<NonNullable<ModelTurnInput["voiceRevision"]>>,
  elsewhere = false,
): HomepageLaunch | undefined {
  if (!accepted) return;
  const target = revision ? revision.websiteTarget : accepted;
  if (!target) return;
  const address = knownHomepage(target);
  if (!address) return;
  return { target, address, elsewhere, issued: false };
}

export function homepageProposal(launch: HomepageLaunch, name: string, params: Record<string, unknown>): boolean {
  return !launch.issued && name === OPEN_HOMEPAGE && Object.keys(params).length === 1 &&
    params.address === launch.address && matchesDestination(launch.target, name, params);
}

export function homepageNote(launch: HomepageLaunch): string {
  return "The person asked for this site in their own browser. Call " + OPEN_HOMEPAGE + " once with exactly " +
    JSON.stringify({ address: launch.address }) + ". No other arguments or tools. Respect approval and refusal. " +
    "Only report what its receipt confirms: the address was handed to a browser, never that the page loaded. " +
    "If it says there is no browser here, tell the person so and give them the link.";
}
