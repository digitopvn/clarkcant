/**
 * Only the request, accepted steers and later final speech in the same session can narrow this turn. Never scan the assembled
 * prompt (history, attachments, tool output and widget text are not instructions).
 * Keep this to explicit prohibitions, independent of which language the UI uses.
 */
export function forbidsCommands(text: string): boolean {
  const words = text.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").replace(/đ/gu, "d")
    // Ignore literal search targets, keeping quoted tool names in actual prohibitions.
    .replace(/\b(?:(?:grep|rg|git log)(?:[ \t]+--?[\w-]+)*(?:=|[ \t]+)|(?:search|look|find|tim|grep)(?: for| chuoi)?[ \t]+)(?:`[^`\n]+`|"[^"\n]+"|“[^”\n]+”|'[^'\n]+'|‘[^’\n]+’)/gu, " ")
    .replace(/\b(?:explain|translate) (?:the|this) (?:text|sentence|phrase): *[^,.!?;\n]+/gu, " ")
    .replace(/['’`]/gu, "").replace(/[-\s]+/gu, " ").trim();
  return VI_BAN.test(words) || EN_BAN.test(words) || NO_COMMANDS.test(words) || TERMINAL_INPUT_BAN.test(words);
}

const VI_BAN = new RegExp(
  "\\b(?:khong(?: duoc(?: phep)?| cho phep| can)?|dung(?: co)?|cam|tranh) (?:tu y )?" +
  "(?:chay|thuc thi|thuc hien|dung|su dung|go|nhap|mo|goi) (?:bat (?:ky|cu) |mot |cac |them |cong cu )?" +
  "(?:cau lenh|lenh|shell|terminal|command|run_command|terminal_run|terminal_open)\\b", "u",
);
const EN_BAN = new RegExp(
  "\\b(?:do not|dont|never|must not|mustnt|without|avoid|no) " +
  "(?:run(?:ning)?|execut(?:e|ing)|us(?:e|ing)|issu(?:e|ing)|call(?:ing)?|open(?:ing)?|typ(?:e|ing)) " +
  "(?:any |a |the |more |any more )?(?:system )?(?:commands?|scripts?|shell|terminal|bash|powershell|cli|run_command|terminal_run|terminal_open)\\b", "u",
);
const TERMINAL_INPUT_BAN = new RegExp(
  "\\b(?:(?:do not|dont|never|must not|mustnt) (?:type|send|enter|write)(?: any)?(?: input| anything| text)?" +
  " (?:in|into|to)(?: the)?|(?:dung|khong(?: duoc)?) (?:nhap|gui|go)(?: gi| du lieu)? vao) (?:terminal|shell)\\b", "u",
);
// Keep diagnostics such as "no command found" distinct from a standalone prohibition.
const NO_COMMANDS = new RegExp(
  "\\b(?:no|without(?: any)?|(?:run|execute|use) no) (?:shell |terminal |cli )?" +
  "(?:commands?|shell|terminal|scripts?|run_command)\\b(?! (?:(?:was|were|is|has|have) )?(?:found|failed|worked|ran|available)\\b)", "u",
);

const STANDALONE_LIMIT = new RegExp(
  "^(?:" + [VI_BAN, EN_BAN, NO_COMMANDS, TERMINAL_INPUT_BAN].map((pattern) => pattern.source).join("|") + ")$", "u",
);

/** Read an adjacent prohibition only when it is a whole clause. Never rewrite the actual turn. */
export function correctionBesideCommandLimit(text: string): string {
  const limit = (clause: string) => STANDALONE_LIMIT.test(clause.normalize("NFKD").toLowerCase()
    .replace(/\p{M}/gu, "").replace(/đ/gu, "d").replace(/['’]/gu, "").replace(/\s+/gu, " ").trim());
  const words = text.replace(/[.!?。]+$/u, "").trim();
  const prefix = /^([^.,;!?。\n]+)[.,;!?。\n]+\s+(.+)$/su.exec(words);
  if (prefix && limit(prefix[1]!)) return prefix[2]!;
  const suffix = /^(.+)[.,;!?。\n]+\s+([^.,;!?。\n]+)$/su.exec(words);
  return suffix && limit(suffix[2]!) ? suffix[1]! : text;
}

/**
 * Restrict disclosure and dispatch independently. An unclassified tool or a general
 * purpose worker could run a command on the model's behalf. Keep typed host actions
 * that do not accept arbitrary commands. File-only operations can use host-managed
 * Git, including the scoped timer path checked by create_automation.
 */
const WITHOUT_COMMANDS = new Set([
  "ask_user", "request_secret", "remember", "read_memory", "forget_memory", "read_job", "search_history", "read_attachment", "show_view", "edit_view",
  "control_app", "inspect_ui", "set_map_tiles", "show_changelog", "report_feedback", "read_inbox",
  "find_project", "find_runtime", "find_capabilities", "read_agent_runs", "search_files", "search_directory", "terminal_read", "list_work", "stop_work", "where_is_work",
  "draft_readme_images", "capture_project_homepage", "create_automation", "list_automations", "list_peers",
]);

/** With no arguments this decides disclosure. At dispatch also check the exact operation. */
export function allowedWithoutCommands(name: string, params?: Record<string, unknown>): boolean {
  switch (name) {
    case "update_automation":
      return !params || ((params.change === "pause" || params.change === "remove")
        && Object.keys(params).every((key) => key === "change" || key === "intentId"));
    case "allow_peer_tasks":
      return !params || params.stop === true;
    case "act_on_notice":
      return !params || params.action !== "retry";
    case "invoke_capability":
    case "manage_package":
    case "place_widget":
    case "perform_widget_action":
      return !params || params.action === "list";
    // An agent runs commands of its own, so nothing is started or told to go on while the person said none.
    case "use_coding_agent":
      return !params || params.action === "list";
    case "develop_widget":
      return !params || params.action === "status" || params.action === "stop";
    default:
      return WITHOUT_COMMANDS.has(name);
  }
}

export const COMMAND_LIMIT_REFUSAL =
  "This turn does not allow commands or terminal input. Do not retry or delegate the command.";

export function commandLimitNote(): string {
  const now = new Date();
  return `${COMMAND_LIMIT_REFUSAL} The node clock reads ${now.toISOString()} (UTC offset ${-now.getTimezoneOffset()} minutes). ` +
    "For a scheduled file edit, use find_project if needed and only a file-only automation.";
}
