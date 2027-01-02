import { findExecutable } from "./discovery.ts";

/**
 * Coding command-line tools Clark has no adapter for, by the command each installs. Names distinctive enough that a
 * program called that is very likely the tool; a short everyday word is left out rather than guessed at.
 */
export const LOCAL_CODING_CLIS: readonly { command: string; name: string }[] = [
  { command: "aider", name: "Aider" },
  { command: "cursor-agent", name: "Cursor CLI" },
  { command: "gemini", name: "Gemini CLI" },
  { command: "opencode", name: "OpenCode" },
  { command: "qwen", name: "Qwen Code" },
];

export interface LocalCli {
  command: string;
  name: string;
  /** False for a Windows command file whose program cannot be read, which Clark cannot start. */
  startable: boolean;
}

/**
 * Which of those are on this node's PATH. Only the absolute folders of PATH are looked in, as for an agent Clark runs,
 * and nothing is executed: no version and no sign-in is read.
 */
export function findLocalCodingClis(path: string | undefined, platform: NodeJS.Platform = process.platform): LocalCli[] {
  return LOCAL_CODING_CLIS.flatMap(({ command, name }) => {
    const found = findExecutable(command, path, platform);
    return found === undefined ? [] : [{ command, name, startable: found !== "shim" }];
  });
}
