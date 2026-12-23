import { type Database, getPeer, getTask, getTaskRoute } from "@clarkcant/storage";

import type { HostText } from "./host-text.ts";

/**
 * What a paired machine and the work on it are called when the person is told about them.
 *
 * A machine by the name it goes by, and one that never said a name by where it answers; work by its own words. The ids
 * of either are for the record and for Clark's tools: read out or shown, they tell a person nothing they could act on.
 */

const WORK_WORDS_MAX = 90;

/** Where a machine answers, as a person would recognise it: an address without its scheme or path. */
function hostOf(endpoint: string | undefined): string | undefined {
  try {
    return endpoint === undefined ? undefined : new URL(endpoint).host || undefined;
  } catch {
    return undefined;
  }
}

/** What a machine is known by: the name it goes by, or where it answers. Undefined when this node knows neither. */
export function knownMachineName(peer: { label?: string | null; endpoint?: string } | undefined): string | undefined {
  const label = peer?.label?.trim() ?? "";
  return label === "" ? hostOf(peer?.endpoint) : label;
}

/** The name a machine goes by, or where it answers when it never said one. */
export const machineName = (peer: { label?: string | null; endpoint?: string } | undefined, say: HostText): string =>
  knownMachineName(peer) ?? say.delegation.unnamedMachine;

/** Two machines that go by one name are told apart by where they answer. */
export function machineNameAt(peer: { label?: string | null; endpoint?: string }, say: HostText): string {
  const name = machineName(peer, say);
  const host = hostOf(peer.endpoint);
  return host === undefined || name.includes(host) ? name : `${name} (${host})`;
}

/** The name of the paired machine with this id. */
export function peerName(db: Database, nodeId: string, say: HostText): string {
  return machineName(getPeer(db, nodeId), say);
}

/** A piece of work by the first of its own words, quoted. */
export function quotedWork(goal: string): string {
  const [first = ""] = goal.trim().split(/\n\s*\n/u);
  const line = first.replace(/\p{Cc}+/gu, " ").replace(/\s+/gu, " ").replaceAll('"', "'").trim().replace(/[.,;:!?…\s]+$/u, "");
  const letters = [...line];
  return `"${letters.length <= WORK_WORDS_MAX ? line : `${letters.slice(0, WORK_WORDS_MAX - 1).join("").trimEnd()}…`}"`;
}

/** A task this node knows, by its own words. */
export function workOf(db: Database, taskId: string): string {
  return quotedWork(getTask(db, taskId)?.goal ?? taskId);
}

/** How a task is said where any task may be meant: by its words when another machine has a part in it. */
export function aboutTask(runtime: { db: Database; identity: { nodeId: string } }, taskId: string): string {
  const { db, identity } = runtime;
  const task = getTask(db, taskId);
  const shared =
    task !== undefined &&
    (task.origin?.kind === "delegated" || (task.executionNodeId !== undefined && task.executionNodeId !== identity.nodeId) || getTaskRoute(db, taskId) !== undefined);
  return shared ? workOf(db, taskId) : `task ${taskId}`;
}
