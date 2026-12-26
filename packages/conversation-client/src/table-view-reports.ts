import { type TableViewReport } from "@clarkcant/contracts";

import { type TableViewState } from "./table-model.ts";

/**
 * Tells the node how each table on screen is being looked at, so that Clark answers about the rows in the person's own
 * order and narrowing.
 *
 * A view travels once typing settles, and only when the node has not been told it already. A report that cannot be sent
 * is dropped and sent again with the next change: it is not something to put in front of the person.
 */

/**
 * Why a table says what it shows: it was just drawn, the person changed it, or it followed a change made elsewhere, by a
 * control on the same surface for instance.
 */
export type TableViewCause = "opened" | "changed" | "followed";

export interface TableViewTarget {
  conversationId: string;
  instanceId: string;
  /** The part of a composed surface; absent for a table that is a widget of its own. */
  sectionId?: string | undefined;
}

export type TableViewReporter = (target: TableViewTarget, view: TableViewState, cause: TableViewCause) => void;

export interface TableViewSender {
  reportTableView(conversationId: string, instanceId: string, report: TableViewReport): Promise<unknown>;
}

export function createTableViewReporter(sender: TableViewSender, delayMs = 300): TableViewReporter {
  const told = new Map<string, string>();
  const waiting = new Map<string, { timer: ReturnType<typeof setTimeout>; changed: boolean }>();

  return (target, view, cause) => {
    const { conversationId, instanceId, sectionId } = target;
    const key = `${conversationId}\n${instanceId}\n${sectionId ?? ""}`;
    // A table drawn again, in a second place or after scrolling back to it, does not undo what the node was told.
    if (cause === "opened" && (told.has(key) || waiting.has(key))) return;
    const pending = waiting.get(key);
    if (pending !== undefined) clearTimeout(pending.timer);
    const changed = cause === "changed" || pending?.changed === true;
    const timer = setTimeout(() => {
      waiting.delete(key);
      const written = JSON.stringify(view);
      if (told.get(key) === written) return;
      told.set(key, written);
      const report: TableViewReport = { ...(sectionId === undefined ? {} : { sectionId }), changed, ...view };
      sender.reportTableView(conversationId, instanceId, report).catch(() => told.delete(key));
    }, delayMs);
    waiting.set(key, { timer, changed });
  };
}

const reporters = new WeakMap<TableViewSender, TableViewReporter>();

/** One reporter for one node connection, so every place that draws a table shares what has been told. */
export function tableViewReporterFor(sender: TableViewSender): TableViewReporter {
  const existing = reporters.get(sender);
  if (existing !== undefined) return existing;
  const reporter = createTableViewReporter(sender);
  reporters.set(sender, reporter);
  return reporter;
}
