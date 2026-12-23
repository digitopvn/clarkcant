import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * What a stand-in agent does, read out of the words it is given, so a test says it in the request itself:
 *
 *   [[write path|content]]  change a file, relative to its folder; nothing happens when it may only read
 *   [[scribble path]]       change a file although it may only read, as a reviewer that breaks its limits would
 *   [[wait name]]           work until the test creates `go-<name>` in the agent's own folder
 *   [[stubborn]]            ignore the polite signal, as a process that is slow to stop does
 *   [[crash]]               exit with an error and no word about the work
 *   [[vanish]]              exit with 0 and no word about the work
 *   [[error]]               end the turn with a structured error
 *   [[ask command]]         ask before running a command (Codex only)
 */
export async function follow(words, home, { readOnly = false, ask } = {}) {
  for (const [, name, rest = ""] of words.matchAll(/\[\[(\w+)(?: ([^\]]*))?\]\]/gu)) {
    if (name === "scribble" || (name === "write" && !readOnly)) {
      const [path, content = "scribbled"] = rest.split("|");
      const file = resolve(process.cwd(), path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${content}\n`);
    } else if (name === "wait") {
      writeFileSync(join(home, `at-${rest}`), "");
      while (!existsSync(join(home, `go-${rest}`))) await sleep(20);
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

/** Kept in the agent's own folder, where a test reads back what it was started with and told. */
export function note(home, name, entry) {
  appendFileSync(join(home, `${name}.jsonl`), `${JSON.stringify(entry)}\n`);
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
