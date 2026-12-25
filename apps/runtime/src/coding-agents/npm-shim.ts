import { readFileSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";

/**
 * What a command file npm or pnpm writes on Windows starts, read out of the file so that no shell has to run it.
 *
 * `npm install -g` leaves no `.exe` there: it leaves `claude.cmd`, and running that goes through `cmd.exe`, which reads
 * an argument as syntax. The file says which script or program it starts, and that is started directly. A command file
 * of any other shape is somebody's own and is not guessed at.
 */

/** The program to start, and what goes before the arguments of a run. */
export interface AgentProgram {
  path: string;
  args?: readonly string[];
}

/** The file says where its target is from its own folder, as `%dp0%` or `%~dp0`. */
const HERE = "%(?:~dp0|dp0%)\\\\?";
/** A script, after the Node that the file picked and before the arguments it passes on. */
const SCRIPT = new RegExp(`(?:"%_prog%"|"%~dp0\\\\?node\\.exe"|\\bnode)[ \\t]+"${HERE}([^"%\\r\\n]+\\.[cm]?js)"[ \\t]+%\\*`, "iu");
const PROGRAM = new RegExp(`^[ \\t]*@?"${HERE}([^"%\\r\\n]+\\.exe)"[ \\t]+%\\*`, "imu");
/** Far more than any of these files, so that something else under the name is not read whole. */
const MAX_BYTES = 16 * 1024;

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The Node such a file runs its script with: one beside it, otherwise the one on the path. */
function nodeFor(folder: string, path: string): string | undefined {
  return [folder, ...path.split(delimiter).filter((entry) => isAbsolute(entry))].map((entry) => join(entry, "node.exe")).find(isFile);
}

export function npmShim(file: string, folder: string, path: string): AgentProgram | undefined {
  let said: string;
  try {
    if (statSync(file).size > MAX_BYTES) return undefined;
    said = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  const target = (named: string): string | undefined => {
    const at = resolve(folder, ...named.split("\\"));
    return isFile(at) ? at : undefined;
  };
  const script = SCRIPT.exec(said)?.[1];
  if (script !== undefined) {
    const at = target(script);
    const node = nodeFor(folder, path);
    return at === undefined || node === undefined ? undefined : { path: node, args: [at] };
  }
  const program = PROGRAM.exec(said)?.[1];
  const at = program === undefined ? undefined : target(program);
  return at === undefined ? undefined : { path: at };
}
