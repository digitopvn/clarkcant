import { resolve } from "node:path";

import type { PiSkillLoad } from "./types.ts";

const SHELL_TOOLS = new Set(["bash", "run_command"]);
const SHELL_READERS = new Set(["cat", "head", "tail", "sed", "less", "more", "type", "get-content"]);

/**
 * The files a shell command only shows: the words of its first simple command when that is a program that prints a file.
 * A command that writes (a redirect, `sed -i`) is not a read, and anything cleverer than this is not counted.
 */
function shellReadPaths(command: string): string[] {
  const first = command.split(/[|;&\n]/u)[0] ?? "";
  const words = [...first.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/gu)].map((match) => match[1] ?? match[2] ?? match[3] ?? "");
  const [program, ...rest] = words;
  if (program === undefined || !SHELL_READERS.has(program.toLowerCase())) return [];
  if (first.includes(">") || (program === "sed" && rest.some((word) => word.startsWith("-i")))) return [];
  return rest.filter((word) => !word.startsWith("-"));
}

/**
 * Which tool events are the model loading a skill: a `read` of a listed skill's file that succeeded, or a shell command
 * that only prints it. A write or an edit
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
      const asked = (event.args ?? {}) as { path?: unknown; file_path?: unknown; command?: unknown };
      const path = typeof asked.path === "string" ? asked.path : asked.file_path;
      const paths = event.toolName === "read" && typeof path === "string"
        ? [path]
        : typeof event.toolName === "string" && SHELL_TOOLS.has(event.toolName) && typeof asked.command === "string"
          ? shellReadPaths(asked.command)
          : [];
      for (const named of paths) {
        const read = resolve(cwd, named);
        const skill = skills().find((candidate) => candidate.filePath === read);
        if (skill !== undefined) reading.set(event.toolCallId, { name: skill.name, path: read });
      }
      return undefined;
    }
    if (event.type !== "tool_execution_end") return undefined;
    const load = reading.get(event.toolCallId);
    reading.delete(event.toolCallId);
    return event.isError === true ? undefined : load;
  };
}
