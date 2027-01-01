import { resolve } from "node:path";

import type { PiSkillLoad } from "./types.ts";

/**
 * Which tool events are the model loading a skill: a `read` of a listed skill's file that succeeded. A write or an edit
 * of that file is not a load, and neither is a read that was refused or failed.
 */
export function skillReadTracker(
  cwd: string,
  skills: () => readonly { name: string; filePath: string }[],
): (event: unknown) => PiSkillLoad | undefined {
  const reading = new Map<string, PiSkillLoad>();
  return (raw) => {
    const event = raw as { type?: unknown; toolName?: unknown; toolCallId?: unknown; args?: unknown; isError?: unknown };
    if (typeof event.toolCallId !== "string") return undefined;
    if (event.type === "tool_execution_start") {
      if (event.toolName !== "read") return undefined;
      const asked = (event.args ?? {}) as { path?: unknown; file_path?: unknown };
      const path = typeof asked.path === "string" ? asked.path : asked.file_path;
      if (typeof path !== "string") return undefined;
      const read = resolve(cwd, path);
      const skill = skills().find((candidate) => candidate.filePath === read);
      if (skill !== undefined) reading.set(event.toolCallId, { name: skill.name, path: read });
      return undefined;
    }
    if (event.type !== "tool_execution_end") return undefined;
    const load = reading.get(event.toolCallId);
    reading.delete(event.toolCallId);
    return event.isError === true ? undefined : load;
  };
}
