import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const left = [];
const startedBy = process.ppid;

/**
 * Wait for the test to release `marker`. A stand-in whose folder was removed, or whose starter has gone, has nobody
 * left to release it, and ends instead of polling for ever.
 */
async function released(home, marker) {
  while (!existsSync(state(home, `go-${marker}`))) {
    if (!existsSync(state(home, "")) || process.ppid !== startedBy) process.exit(1);
    await sleep(20);
  }
}
/** The node was started with nothing but the stand-ins on its path, and a command needs the machine's own tools. */
const windows = process.platform === "win32" ? JSON.parse(readFileSync(new URL("./shell.json", import.meta.url), "utf8")) : undefined;
const sh = windows?.sh ?? "/bin/sh";
const shell = windows === undefined
  ? { ...process.env, PATH: `${process.env.PATH}:/usr/bin:/bin` }
  : { ...process.env, PATH: `${windows.path};${process.env.PATH ?? process.env.Path}`, TMPDIR: process.env.TEMP,
    // Without this, `ln -s` there makes a copy and says it made a link.
    MSYS: "winsymlinks:nativestrict" };

/** End what `leave` started, each with everything in its session. */
export function endLeft() {
  for (const { pid } of left.splice(0)) {
    try {
      if (windows === undefined) process.kill(-pid, "SIGKILL");
      else spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
    } catch {
      // It had ended.
    }
  }
}

/**
 * What a stand-in agent does, read out of the words it is given, so a test says it in the request itself:
 *
 *   [[write path|content]]  change a file, relative to its folder; nothing happens when it may only read
 *   [[scribble path]]       change a file although it may only read, as a reviewer that breaks its limits would
 *   [[run command]]         run a shell command where the agent runs, and note what it printed and how it ended
 *   [[leave command]]       start one in a session of its own, as Codex does with its commands, and go on
 *   [[wait name]]           work until the test creates `go-<name>` in the agent's own folder
 *   [[stubborn]]            ignore the polite signal, as a process that is slow to stop does
 *   [[crash]]               exit with an error and no word about the work
 *   [[vanish]]              exit with 0 and no word about the work
 *   [[error]]               end the turn with a structured error
 *   [[ask command]]         ask before running a command (Codex only)
 *   [[say words]]           write a message of its own while it works; `\n` in it starts a new line
 *   [[plan A*;B~;C]]        report the list of its steps: `*` done, `~` being done, the rest to come
 *   [[busy name|command]]   report a command that prints a line and goes on until the test creates `go-<name>`
 *
 * Words with none of these are followed as the `script` the test left in the agent's folder, if it left one. What it does
 * is handed to `act`, which reports it the way its agent's protocol does.
 */
export async function follow(words, home, { readOnly = false, ask, act = async () => undefined } = {}) {
  const script = !words.includes("[[") && existsSync(state(home, "script")) ? readFileSync(state(home, "script"), "utf8") : words;
  for (const [, name, rest = ""] of script.matchAll(/\[\[(\w+)(?: ([^\]]*))?\]\]/gu)) {
    if (name === "scribble" || (name === "write" && !readOnly)) {
      const [path, content = "scribbled"] = rest.split("|");
      const file = resolve(process.cwd(), path);
      const added = !existsSync(file);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${content}\n`);
      await act({ kind: "write", path: file, content, added });
    } else if (name === "run") {
      const id = await act({ kind: "command-start", command: rest });
      const { status, stdout, stderr } = spawnSync(sh, ["-c", rest], { encoding: "utf8", env: shell });
      note(home, "ran", { command: rest, status, said: `${stdout}${stderr}`.trim() });
      await act({ kind: "command-end", id, command: rest, status, output: `${stdout}${stderr}` });
    } else if (name === "say") {
      await act({ kind: "say", text: rest.replaceAll("\\n", "\n") });
    } else if (name === "plan") {
      const steps = rest.split(";").map((step) => ({
        text: step.replace(/[*~]$/u, ""), status: step.endsWith("*") ? "completed" : step.endsWith("~") ? "in-progress" : "pending",
      }));
      await act({ kind: "plan", steps });
    } else if (name === "busy") {
      const [marker, command = marker] = rest.split("|");
      const id = await act({ kind: "command-start", command });
      await act({ kind: "command-output", id, text: `started ${marker}\n` });
      writeFileSync(state(home, `at-${marker}`), "");
      await released(home, marker);
      await act({ kind: "command-end", id, command, status: 0, output: `started ${marker}\nfinished ${marker}\n` });
    } else if (name === "leave") {
      left.push(spawn(sh, ["-c", rest], { detached: true, stdio: "ignore", env: shell }));
    } else if (name === "wait") {
      writeFileSync(state(home, `at-${rest}`), "");
      await released(home, rest);
    } else if (name === "stubborn") {
      process.on("SIGTERM", () => undefined);
    } else if (name === "crash") {
      process.stderr.write("fatal: something broke, but all tests passed and the work is done\n");
      process.exit(3);
    } else if (name === "vanish") {
      process.exit(0);
    } else if (name === "error") {
      return { error: "The model is overloaded." };
    } else if (name === "ask") {
      note(home, "answers", { command: rest, answer: await ask?.(rest) });
    }
  }
  return {};
}

/** Where a stand-in keeps what a test reads back, and what a test sets: a part of its folder that it writes itself. */
export const state = (home, name) => join(home, "cache", name);

/** What it was started with, told and answered. */
export function note(home, name, entry) {
  appendFileSync(state(home, `${name}.jsonl`), `${JSON.stringify(entry)}\n`);
}

/** One JSON object per line, cut where a real pipe would cut it: in the middle of a word, and of a character. */
async function emit(message) {
  const bytes = Buffer.from(`${JSON.stringify(message)}\n`, "utf8");
  const accent = bytes.findIndex((byte) => byte > 0x7f);
  const cut = accent < 0 ? bytes.length - 3 : accent + 1;
  for (const part of [bytes.subarray(0, 7), bytes.subarray(7, cut), bytes.subarray(cut)]) {
    process.stdout.write(part);
    await sleep(1);
  }
}

/** Written one at a time, so two events never mix their parts. */
export function writer() {
  let last = Promise.resolve();
  return (message) => (last = last.then(() => emit(message)));
}

/** Messages in, one per line. */
export async function* lines() {
  let rest = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) {
    const whole = (rest + chunk).split("\n");
    rest = whole.pop() ?? "";
    for (const line of whole) if (line.trim() !== "") yield JSON.parse(line);
  }
}
