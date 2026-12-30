/**
 * A stand-in for `codex app-server`, with the requests and notifications its documentation describes. Never a model,
 * never a network.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { endLeft, follow, lines, note, state, writer } from "./script.mjs";

const { CODEX_HOME: home } = process.env;
if (process.argv[2] === "--version") {
  process.stdout.write("codex-cli 0.150.0\n");
  process.exit(0);
}
if (process.argv[2] === "sandbox") {
  process.stdout.write(existsSync(state(home, "open-sandbox")) ? "open\n" : "held\n");
  process.exit(0);
}

const send = writer();
const threads = join(home, "sessions");
mkdirSync(threads, { recursive: true });
let turnId;
let interrupted = false;
const waiting = new Map();
let nextId = 900;

function ask(threadId) {
  return (command) => new Promise((resolve) => {
    const id = nextId++;
    waiting.set(id, resolve);
    void send({ method: "item/commandExecution/requestApproval", id, params: {
      threadId, turnId, itemId: "item_1", command, cwd: process.cwd(), reason: "it needs the network",
    } });
  });
}

let calls = 0;
const forms = { pending: "pending", "in-progress": "inProgress", completed: "completed" };
/** What the script does, as the app server's notifications report it. */
function reporter(threadId) {
  const item = (method, fields) => send({ method, params: { threadId, turnId, item: fields } });
  const next = () => `call_${String((calls += 1))}`;
  const command = (id, fields) => ({ id, type: "commandExecution", cwd: process.cwd(), commandActions: [], ...fields });
  return async (event) => {
    if (event.kind === "say") await item("item/completed", { id: next(), type: "agentMessage", text: event.text });
    if (event.kind === "write") {
      const id = next();
      const changes = [{ path: event.path, kind: event.added ? { type: "add" } : { type: "update", move_path: null }, diff: "" }];
      await item("item/started", { id, type: "fileChange", changes, status: "inProgress" });
      await item("item/completed", { id, type: "fileChange", changes, status: "completed" });
    }
    if (event.kind === "command-start") {
      const id = next();
      await item("item/started", command(id, { command: event.command, status: "inProgress" }));
      return id;
    }
    if (event.kind === "command-output") {
      await send({ method: "item/commandExecution/outputDelta", params: { threadId, turnId, itemId: event.id, delta: event.text } });
    }
    if (event.kind === "command-end") {
      await item("item/completed", command(event.id, {
        command: event.command, status: event.status === 0 ? "completed" : "failed", aggregatedOutput: event.output,
        exitCode: event.status, durationMs: 12,
      }));
    }
    if (event.kind === "plan") {
      const plan = event.steps.map(({ text, status }) => ({ step: text, status: forms[status] }));
      await send({ method: "turn/plan/updated", params: { threadId, turnId, plan } });
    }
    return undefined;
  };
}

async function run(threadId, words, readOnly) {
  await send({ method: "turn/started", params: { threadId, turn: { id: turnId, status: "inProgress" } } });
  await send({ method: "thread/something/new", params: { threadId, value: true } });
  // Another thread of the same server. Nothing it says is about this run.
  await send({ method: "turn/completed", params: { threadId: "thr_other", turn: { id: "turn_other", status: "completed" } } });
  const { error } = await follow(words, home, { readOnly, ask: ask(threadId), act: reporter(threadId) });
  if (interrupted) return;
  const said = /BEGIN (\S+)/u.test(words) ? "account.ts:1 returns a constant, so every caller gets the same id." : "Đã xong phần được giao.";
  await send({ method: "item/completed", params: { threadId, turnId, item: { id: "item_2", type: "agentMessage", text: said } } });
  await send({ method: "turn/completed", params: { threadId, turn: error === undefined
    ? { id: turnId, status: "completed" } : { id: turnId, status: "failed", error: { message: error } } } });
}

for await (const message of lines()) {
  const { id, method, params = {} } = message;
  if (method === undefined) {
    waiting.get(id)?.(message.result?.decision ?? message.error);
    waiting.delete(id);
    continue;
  }
  const answer = (result) => send({ id, result });
  switch (method) {
    case "initialize":
      // `mute`: too slow to answer while anybody waits. `old-protocol`: it cannot read this request.
      if (existsSync(state(home, "mute"))) break;
      if (existsSync(state(home, "old-protocol"))) {
        await send({ id, error: { code: -32601, message: "unknown method" } });
        break;
      }
      await answer({ userAgent: "fake" });
      break;
    case "account/read":
      await answer(existsSync(state(home, "signed-out"))
        ? { account: null, requiresOpenaiAuth: true } : { account: { type: "chatgpt" }, requiresOpenaiAuth: true });
      break;
    case "thread/start": {
      const threadId = `thr_${randomUUID()}`;
      writeFileSync(join(threads, threadId), "");
      note(home, "launches", { method, params, temp: process.env.TMPDIR ?? process.env.TEMP });
      await answer({ thread: { id: threadId } });
      break;
    }
    case "thread/resume":
      note(home, "launches", { method, params, temp: process.env.TMPDIR ?? process.env.TEMP });
      await (existsSync(join(threads, params.threadId))
        ? answer({ thread: { id: params.threadId } }) : send({ id, error: { code: -32600, message: "thread not found" } }));
      break;
    case "turn/start":
      turnId = `turn_${randomUUID()}`;
      note(home, "turns", { params });
      await answer({ turn: { id: turnId, status: "inProgress" } });
      void run(params.threadId, params.input.map(({ text }) => text).join("\n"), params.sandboxPolicy.type === "readOnly");
      break;
    case "turn/steer":
      if (params.expectedTurnId !== turnId) {
        await send({ id, error: { code: -32600, message: "no such active turn" } });
        break;
      }
      note(home, "heard", { threadId: params.threadId, words: params.input.map(({ text }) => text).join("\n") });
      await answer({ turnId });
      break;
    case "turn/interrupt":
      note(home, "interrupts", { params });
      if (existsSync(state(home, "deaf"))) break;
      interrupted = true;
      endLeft();
      await answer({});
      await send({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "interrupted" } } });
      break;
    default:
      if (id !== undefined) await send({ id, error: { code: -32601, message: "unknown method" } });
  }
}
process.exit(0);
