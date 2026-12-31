import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";

import type { AppIntentLocale, EffectCategory, ExecutionPolicyConfig, Instant, MessageBlock } from "@clarkcant/contracts";
import { decideExecution, requestApproval } from "@clarkcant/core";
import { isInside, realPath } from "@clarkcant/execution-supervisor";
import type { ToolDefinition } from "@clarkcant/pi-adapter";

import { fitHead } from "./card-text.ts";
import type { SearchPlaces } from "./execution-scope.ts";
import { describeSearch, type FileSearchOutcome, isSkippedFolder, searchFileSystem } from "./fs-search.ts";
import { hostText } from "./host-text.ts";
import type { CommandToolDeps } from "./node-tools.ts";
import { refused, toolFailure } from "./tool-outcome.ts";

/**
 * Looking for a file, as the model may ask for it.
 *
 * An ordinary search stays in the folders the person authorised and the projects this node knows, like a command stays
 * in its project. Searching the whole computer is another operation: it reads names and lines from everywhere and sends
 * them to the model's provider, so the person is asked for that one search, with exactly the text it looks for, in every
 * mode. Nothing the model writes, a retry or a later message widens an ordinary search.
 */

export interface SearchFilesToolDeps {
  /** Where an ordinary search looks, read at the call. */
  places: () => SearchPlaces;
  /** What deciding and asking need. Absent on a node that runs nothing for the model, which cannot widen a search. */
  command?: Pick<CommandToolDeps, "approvals" | "autonomy" | "language" | "origin">;
}

const TOOL = "search_files";
const PAYLOAD_KIND = "search-machine";
const CATEGORY: EffectCategory = "read";
const APPROVAL_TTL_MS = 15 * 60_000;
/** The text is shown whole on the card, so it has to be one a person can read there. */
const MACHINE_QUERY_MAX = 300;
/** What a tool record holds. */
const RESULT_MAX = 20_000;
const LABEL_MAX = 300;

interface MachineSearch {
  query: string;
  namesOnly: boolean;
}

export function machineSearchDigest(search: MachineSearch): string {
  const canonical = JSON.stringify({ kind: PAYLOAD_KIND, query: search.query, namesOnly: search.namesOnly });
  return `sha256:${createHash("sha256").update(canonical).digest("hex").slice(0, 40)}`;
}

export function createSearchFilesTool(input: SearchFilesToolDeps): ToolDefinition {
  return {
    name: "search_files",
    label: "Tìm tệp",
    description:
      "Search for a file name or a phrase in the folders the user authorised and the projects this node knows, " +
      "read-only. Use it for questions about files on this computer, which the history search cannot answer. It walks " +
      "those folders when it is called and keeps no index, so it is bounded: it reports how much it looked at and why " +
      "it stopped. The matching paths and lines are returned to you as this tool's result, which means they are sent " +
      "to the model provider. Files that hold keys or passwords are found by name only. Set `wholeMachine` only when " +
      "the user asked to search the whole computer: they decide on a card, for that one search.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: {
        query: {
          type: "string",
          description: "Text to look for, matched without regard to case, in file names and contents.",
        },
        namesOnly: {
          type: "boolean",
          description: "Only match file names. Faster, and enough when the name is what is known.",
        },
        path: {
          type: "string",
          description:
            "Search only this folder, inside the authorised folders or known projects. Absolute, or ~/ as find_project " +
            "shows it. Not with wholeMachine.",
        },
        wholeMachine: {
          type: "boolean",
          description: "Search the whole computer instead. Only when the user asked for that. Always asks the user first.",
        },
      },
    },
    promptSnippet: "search_files — find a file or a phrase in the user's authorised folders and known projects (read-only)",
    execute: async (params) => {
      const language = input.command?.language?.();
      const say = hostText(language).fileSearch;
      const query = typeof params["query"] === "string" ? params["query"].trim() : "";
      if (query === "") {
        return toolFailure({ code: "QUERY_REQUIRED", message: hostText("en").fileSearch.needsQuery, retryable: false, nextAction: "Call again with a query." });
      }
      const search: MachineSearch = { query, namesOnly: params["namesOnly"] === true };
      const path = typeof params["path"] === "string" ? params["path"].trim() : "";
      if (params["wholeMachine"] === true) {
        if (path !== "") {
          return toolFailure({
            code: "PATH_WITH_WHOLE_MACHINE",
            message: "A search of the whole computer takes no path. Nothing was searched.",
            retryable: false,
            nextAction: "Leave out path, or leave out wholeMachine and search that folder.",
          });
        }
        return askForMachineSearch(input, search);
      }

      const places = input.places();
      if (places.folders.length === 0) {
        return toolFailure({ code: "NO_SEARCH_FOLDERS", message: hostText("en").fileSearch.noFolders, retryable: false, nextAction: "Ask the user to add a folder." });
      }
      const roots = path === "" ? places.folders : scopedRoot(places, path);
      if (roots === undefined) {
        return toolFailure({
          code: "PATH_OUTSIDE_SEARCH",
          message: `${path} is not a folder a search of the authorised folders and known projects enters, so nothing was searched.`,
          retryable: false,
          nextAction: "Use find_project to locate the folder, or leave out path to search them all.",
        });
      }
      const outcome = await searchFileSystem(search, { roots, hidden: places.hidden });
      const text = describeSearch(outcome, query, language);
      return { text: outcome.hits.length === 0 ? `${text} ${say.stayedInside}` : text };
    },
  };
}

/**
 * The one folder a narrowed search starts in: a real directory inside the places an ordinary search already looks, and
 * outside the ones kept out of it. A path can only narrow the search, never widen it.
 */
function scopedRoot(places: SearchPlaces, path: string): readonly string[] | undefined {
  const named = path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path;
  if (!isAbsolute(named)) return undefined;
  const real = realPath(named);
  if (real === undefined || !statSync(real, { throwIfNoEntry: false })?.isDirectory()) return undefined;
  const holds = (folder: string): boolean => isInside(realPath(folder) ?? folder, real);
  // Reached the way an ordinary search walks: from a searched folder, through none it would not enter.
  const reached = places.folders.some(
    (folder) => holds(folder) && !relative(realPath(folder) ?? folder, real).split(sep).filter(Boolean).some(isSkippedFolder),
  );
  if (!reached) return undefined;
  // A folder kept out stays out, unless one of the searched folders was placed inside it on purpose.
  const keptOut = places.hidden.some((hidden) => holds(hidden) && !places.folders.some((folder) => isInside(hidden, folder) && holds(folder)));
  return keptOut ? undefined : [real];
}

function askForMachineSearch(input: SearchFilesToolDeps, search: MachineSearch): { text: string; isError?: true; hostCard?: Record<string, unknown> } {
  const command = input.command;
  const say = hostText(command?.language?.()).fileSearch;
  // The card is the person's to read in their language; a refusal is the model's, in one.
  const english = hostText("en").fileSearch;
  const byPolicy = () =>
    refused("SEARCH_REFUSED_BY_POLICY", english.machineRefusedByPolicy, "Do not send it again; search the authorised folders, or tell the user.");
  if (command?.approvals === undefined) return byPolicy();
  if (search.query.length > MACHINE_QUERY_MAX) return refused("QUERY_TOO_LONG", english.queryTooLong(MACHINE_QUERY_MAX), "Shorten the text and call again.");
  const operationDigest = machineSearchDigest(search);
  const origin = command.origin?.();
  const decision = decideExecution({
    policy: command.autonomy(),
    action: { kind: "effect", category: CATEGORY, operationDigest },
    intent: origin === undefined ? { kind: "interactive" } : { kind: "interactive", origin },
    reach: "wider",
  });
  // Going past the person's folders is always a question or a refusal, so there is no third answer that searches here.
  if (decision.kind !== "ask") return byPolicy();
  const approval = requestApproval(command.approvals(), {
    operationDigest,
    operationDescription: say.machineCard(search.query, search.namesOnly),
    effectCategory: CATEGORY,
    ttlMs: APPROVAL_TTL_MS,
  });
  return {
    text: "The user was asked on a card to allow this one search of the whole computer. Nothing outside their folders was searched, and only they can approve it.",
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
      payload: JSON.stringify({ kind: PAYLOAD_KIND, query: search.query, namesOnly: search.namesOnly }),
    },
  };
}

function readPayload(payload: string): MachineSearch | undefined {
  try {
    const { kind, query, namesOnly, ...rest } = JSON.parse(payload) as Record<string, unknown>;
    if (kind !== PAYLOAD_KIND || typeof query !== "string" || query === "" || typeof namesOnly !== "boolean" || Object.keys(rest).length > 0) return undefined;
    return { query, namesOnly };
  } catch {
    return undefined;
  }
}

export function isMachineSearchPayload(payload: string): boolean {
  try {
    return (JSON.parse(payload) as { kind?: unknown }).kind === PAYLOAD_KIND;
  } catch {
    return false;
  }
}

/** The answer in what a tool record holds. Results are left out whole, and the answer says there are more. */
function boundedAnswer(outcome: FileSearchOutcome, query: string, language: AppIntentLocale): string {
  let shown = outcome;
  let text = describeSearch(shown, query, language);
  while (text.length > RESULT_MAX) {
    shown = { ...shown, hits: shown.hits.slice(0, Math.floor(shown.hits.length * 0.8)), truncated: true, stoppedBecause: "results" };
    text = describeSearch(shown, query, language);
  }
  return text;
}

/**
 * The one search the person approved: the payload is hashed again against the digest the decision covered, and the
 * policy read again, so a refusal they wrote after the card was drawn still stands. `answer` is absent when it did.
 */
export async function runApprovedMachineSearch(input: {
  payload: string;
  expectedDigest: string;
  approvalId: string;
  policy: ExecutionPolicyConfig;
  /** Where the whole computer starts, asked only once the search may run. */
  roots: () => readonly string[];
  /** The node's own data, which holds conversations and is nobody's file to find. */
  hidden: readonly string[];
  language: AppIntentLocale;
  now: () => Instant;
}): Promise<{ ok: true; description: string; answer?: string; blocks: MessageBlock[] } | { ok: false; code: string; message: string }> {
  const search = readPayload(input.payload);
  if (search === undefined) return { ok: false, code: "APPROVAL_PAYLOAD_UNREADABLE", message: "the approved payload carries no search this node knows" };
  if (machineSearchDigest(search) !== input.expectedDigest) {
    return { ok: false, code: "APPROVAL_FORGED", message: "the operation changed after it was displayed; the decision does not cover what would run" };
  }
  const say = hostText(input.language).fileSearch;
  const decision = decideExecution({
    policy: input.policy,
    action: { kind: "effect", category: CATEGORY, operationDigest: input.expectedDigest },
    intent: { kind: "interactive" },
    reach: "wider",
  });
  const startedAt = input.now();
  const outcome = decision.kind === "deny" ? undefined : await searchFileSystem(search, { roots: input.roots(), hidden: input.hidden });
  const answer = outcome === undefined ? undefined : boundedAnswer(outcome, search.query, input.language);
  const description = outcome === undefined ? say.machineRefusedByPolicy : say.machineRan(outcome.hits.length, search.query);
  return {
    ok: true,
    description,
    ...(answer === undefined ? {} : { answer }),
    blocks: [{
      type: "tool-activity",
      toolCallId: `search-${input.approvalId}`,
      name: TOOL,
      label: fitHead(description, LABEL_MAX),
      status: answer === undefined ? "failed" : "done",
      // The approval id travels with the receipt so the card it answered reads as decided, including after a reload.
      args: { query: search.query, namesOnly: search.namesOnly, reach: "machine", approvalId: input.approvalId, decision: "granted" },
      ...(answer === undefined ? {} : { result: answer }),
      startedAt,
      endedAt: input.now(),
    }],
  };
}
