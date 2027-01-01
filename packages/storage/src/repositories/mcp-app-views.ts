import { type Database, oneRow } from "../db.ts";

/**
 * MCP Apps views: which widget instances are a tool result drawn by the UI its MCP server names, and what each one
 * shows.
 *
 * Only the node writes these rows, when a tool call with an app finishes. A widget instance is an app view because it
 * has a row here, never because of what a package or a model put in the instance.
 */
export interface McpAppViewRow {
  instanceId: string;
  packageId: string;
  /** The package generation that served the call. A view is drawn only while that generation is the active one. */
  generationId: string;
  capabilityRef: string;
  /** The view's data as the node bounded it; the runtime owns its shape. */
  document: string;
}

export function insertMcpAppView(db: Database, row: McpAppViewRow): void {
  db.prepare(
    "INSERT INTO mcp_app_views (instance_id, package_id, generation_id, capability_ref, document) VALUES (?, ?, ?, ?, ?)",
  ).run(row.instanceId, row.packageId, row.generationId, row.capabilityRef, row.document);
}

export function getMcpAppView(db: Database, instanceId: string): McpAppViewRow | undefined {
  const row = oneRow<{ instance_id: string; package_id: string; generation_id: string; capability_ref: string; document: string }>(
    db,
    "SELECT instance_id, package_id, generation_id, capability_ref, document FROM mcp_app_views WHERE instance_id = ?",
    instanceId,
  );
  return row === undefined
    ? undefined
    : {
        instanceId: row.instance_id,
        packageId: row.package_id,
        generationId: row.generation_id,
        capabilityRef: row.capability_ref,
        document: row.document,
      };
}
