import { spawn } from "node:child_process";

/** How long the system's own opener may take to say that it could not. One still running by then is showing the folder. */
const ANSWER_MS = 3_000;

/** What opens a folder in the file manager of each system. */
function opener(): string {
  return process.platform === "darwin" ? "/usr/bin/open" : process.platform === "win32" ? "explorer.exe" : "xdg-open";
}

/**
 * Show a folder in the file manager of the machine this node runs on, which may not be the one the person is looking at.
 * False when that machine has no way to: no screen, or nothing installed that opens folders.
 *
 * The path goes as one argument to a program, never through a shell.
 */
export function openFolder(path: string, program: string = opener()): Promise<boolean> {
  return new Promise((resolve) => {
    // Its own group, so the window outlives the node.
    const child = spawn(program, [path], { stdio: "ignore", detached: process.platform !== "win32" });
    const timer = setTimeout(() => { resolve(true); }, ANSWER_MS);
    timer.unref();
    const answer = (opened: boolean): void => {
      clearTimeout(timer);
      resolve(opened);
    };
    child.once("error", () => { answer(false); });
    // The Windows one ends with 1 even when it opened the folder.
    child.once("exit", (code) => { answer(process.platform === "win32" || code === 0); });
    child.unref();
  });
}
