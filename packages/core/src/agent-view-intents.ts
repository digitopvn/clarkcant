/**
 * The sentences that open the view of the coding agents' work.
 *
 * As with the library, only a whole sentence counts, so "show my agents" is the app's and "show the agents folder" or
 * "ask the agents to stop" stays a request for work or a stop.
 */
import { bareSentence } from "./artifact-intents.ts";

/** Bare spellings: lower case, without tone marks, as `normaliseIntentText` writes them. */
const AGENT_SENTENCES: ReadonlySet<string> = new Set([
  "show agents",
  "show the agents",
  "show my agents",
  "open agents",
  "open the agents",
  "show coding agents",
  "open coding agents",
  "show the coding agents",
  "what are the agents doing",
  "what are my agents doing",
  "show what the agents are doing",
  "show me what the agents are doing",
  "xem agent",
  "mo agent",
  "xem cac agent",
  "mo cac agent",
  "xem agent lap trinh",
  "mo agent lap trinh",
  "agent dang lam gi",
  "cac agent dang lam gi",
  "xem agent dang lam gi",
  "xem cac agent dang lam gi",
]);

/** Whether a normalised sentence asks, as a whole, to see the agents. */
export function asksForAgents(normalised: string): boolean {
  return AGENT_SENTENCES.has(bareSentence(normalised));
}
