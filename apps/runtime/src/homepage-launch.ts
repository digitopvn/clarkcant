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

export interface HomepageLaunch {
  target: string;
  command: string;
  issued: boolean;
}

/** A corrected voice turn can replace the original destination, never supply a command. */
export function homepageLaunch(
  accepted: string | undefined,
  revision?: ReturnType<NonNullable<ModelTurnInput["voiceRevision"]>>,
  platform: NodeJS.Platform = process.platform,
): HomepageLaunch | undefined {
  if (!accepted) return;
  const target = revision ? revision.websiteTarget : accepted;
  if (!target) return;
  const url = knownHomepage(target);
  if (!url) return;
  const launch = platform === "win32" ? 'start ""' : platform === "darwin" ? "open" : platform === "linux" ? "xdg-open" : undefined;
  if (!launch) return;
  return { target, command: launch + ' "' + url + '"', issued: false };
}

export function homepageProposal(launch: HomepageLaunch, name: string, params: Record<string, unknown>): boolean {
  return !launch.issued && name === "run_command" && Object.keys(params).length === 1 &&
    Object.hasOwn(params, "command") && matchesDestination(launch.target, name, params);
}

export function homepageNote(launch: HomepageLaunch): string {
  return "The person asked for a visible tab in their default browser. Call run_command once with exactly " +
    JSON.stringify({ command: launch.command }) + ". No other arguments or tools. Respect approval and refusal. " +
    "Only report what its receipt confirms. A successful launch requests a browser handoff. Never claim that the page loaded.";
}
