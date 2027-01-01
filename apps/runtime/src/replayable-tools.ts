/**
 * Which tool calls another model may safely make again.
 *
 * A provider that refuses part-way through a turn is answered on a fallback model by running the message from the start,
 * so every call of the first attempt may be made a second time. Only a call that changes nothing outside the discarded
 * attempt allows that. An unclassified tool counts as one that does.
 */
const REPLAYABLE = new Set([
  "search_history", "read_attachment", "inspect_ui", "show_changelog", "show_view", "read_inbox", "read_context",
  "find_project", "find_runtime", "search_files", "search_directory", "terminal_read", "list_work", "where_is_work",
  "list_automations", "list_peers", "list_conversations", "read_conversation", "node_status", "find_capabilities", "read_agent_runs",
]);

/** Tools whose `action: "list"` only reads. */
const LISTING = new Set(["invoke_capability", "manage_package", "place_widget", "perform_widget_action", "use_coding_agent"]);

export function replayable(tool: string, params: Record<string, unknown>): boolean {
  return REPLAYABLE.has(tool) || (LISTING.has(tool) && params.action === "list");
}
