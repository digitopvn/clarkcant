/**
 * MCP Apps (specification 2026-01-26): the wire values the node, the sandbox document and the client share.
 */

export const MCP_APP_PROTOCOL_VERSION = "2026-01-26";
/** The largest message an app may send the host, in characters of JSON. */
export const MCP_APP_MESSAGE_MAX_CHARS = 256 * 1024;
/** A notification the sandbox document sends about the app; `ui/notifications/sandbox-*` is reserved for hosts. */
export const MCP_APP_LEFT_METHOD = "ui/notifications/sandbox-app-left";
