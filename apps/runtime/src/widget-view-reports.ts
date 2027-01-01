import { nowInstant, tableViewReportSchema, type TableViewReport } from "@clarkcant/contracts";
import { getInstance } from "@clarkcant/core";
import { TABLE } from "@clarkcant/data-canvas";
import { type Database, findCompositionByInstance, touchWidgetSemantic } from "@clarkcant/storage";

import { type GatewayResponse, fail, json } from "./routes/http.ts";
import { type NodeServices } from "./services.ts";

/**
 * How a person last looked at each table, as their page reported it.
 *
 * The view itself lives in the page for as long as the page does. This is the node's copy of it, so that Clark answers
 * about the rows in the order and narrowing the person sees them: held in memory while the node runs, never written to
 * disk, since a search box can hold anything a person types.
 */
const held = new WeakMap<Database, Map<string, TableViewReport>>();
const MAX_HELD = 200;

const keyOf = (instanceId: string, sectionId: string): string => `${instanceId}\n${sectionId}`;

/** The view last reported for a table, or for one part of a composed surface. */
export function keptTableView(db: Database, instanceId: string, sectionId = ""): TableViewReport | undefined {
  return held.get(db)?.get(keyOf(instanceId, sectionId));
}

function keep(db: Database, instanceId: string, report: TableViewReport): void {
  const views = held.get(db) ?? new Map<string, TableViewReport>();
  held.set(db, views);
  const key = keyOf(instanceId, report.sectionId ?? "");
  views.delete(key);
  views.set(key, report);
  if (views.size > MAX_HELD) views.delete(views.keys().next().value ?? "");
}

/** Take a page's report of a table's view. A person's own change also counts as a touch, so the next turn hears of it. */
export function recordTableView(
  services: Pick<NodeServices, "runtime" | "conductor">,
  input: { conversationId: string; instanceId: string; report: unknown },
): GatewayResponse {
  const report = tableViewReportSchema.safeParse(input.report);
  if (!report.success) return fail(400, "INVALID_SCHEMA", "a table view carries sort, query, filters, page and selected row ids only");

  const { db, identity } = services.runtime;
  const instance = getInstance(services.conductor, input.instanceId);
  if (instance === undefined) return fail(404, "RESOURCE_NOT_FOUND", "that instance is not on this node");
  if (instance.ownerPrincipalId !== identity.ownerPrincipalId) {
    return fail(403, "NOT_AUTHORIZED", "that instance belongs to another principal");
  }
  const { sectionId } = report.data;
  const definitionId = sectionId === undefined
    ? instance.definitionRef.id
    : findCompositionByInstance(db, input.instanceId, identity.ownerPrincipalId)?.sections.find((section) => section.sectionId === sectionId)?.definitionRef.id;
  if (definitionId !== TABLE.id) return fail(409, "NOT_A_TABLE", "only a table has a view to report");

  keep(db, input.instanceId, report.data);
  if (report.data.changed) touchWidgetSemantic(db, { instanceId: input.instanceId, conversationId: input.conversationId, at: nowInstant() });
  return json(200, { accepted: true });
}
