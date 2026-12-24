/**
 * A stand-in for `agy acp`, with the requests and updates release 1.6.4 was seen to send. Never a model, never a network.
 * It keeps its notes where `agy` keeps what it writes for itself, under `~/.gemini/antigravity-cli`.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { endLeft, follow, lines, note, state, writer } from "./script.mjs";

const home = join(process.env.HOME, ".gemini", "antigravity-cli");
if (process.argv[2] === "--version") {
  process.stdout.write(`${existsSync(state(home, "version")) ? readFileSync(state(home, "version"), "utf8") : "1.6.4"}\n`);
  process.exit(0);
}
if (process.argv[2] !== "acp") process.exit(2);

const free = process.argv.includes("--dangerously-skip-permissions");
const send = writer();
const sessions = join(home, "conversations");
mkdirSync(sessions, { recursive: true });
const waiting = new Map();
let sessionId;
/** The prompt request that stands for the turn now running. A later prompt takes the turn over. */
let prompt;
let asked;
let cancelled = false;
let calls = 0;
let steps = 0;

const answer = (id, result) => send({ jsonrpc: "2.0", id, result });
const refuse = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });
const update = (fields) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: fields } });
const call = (fields, phase = "tool_call") => update({ sessionUpdate: phase, ...fields });
const tool = (id, name, kind, status, input, more = {}) =>
  ({ toolCallId: id, name, kind, status, title: name, args: input, rawInput: input, ...more });
const next = () => `call-${String((calls += 1))}`;
const usage = { inputTokens: 100, outputTokens: 10, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 110 };

/** A message arrives in pieces, under one id. */
async function say(text) {
  const messageId = `step-${String((steps += 1))}`;
  const cut = Math.ceil(text.length / 2);
  for (const part of [text.slice(0, cut), text.slice(cut)]) {
    await update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: part }, messageId });
  }
}

/** As the default mode does: the call waits, the client is asked, and it runs only on a yes. */
async function ask(command) {
  const id = next();
  const input = { CommandLine: command, toolSummary: "Ask first", WaitMsBeforeAsync: 5000 };
  const fields = tool(id, "run_command", "execute", "pending", input);
  await call(fields);
  let outcome = { outcome: "selected", optionId: "allow" };
  if (!free) {
    outcome = await new Promise((resolve) => {
      const request = String(waiting.size + 1);
      waiting.set(request, resolve);
      void send({ jsonrpc: "2.0", id: request, method: "session/request_permission", params: {
        sessionId, toolCall: { sessionUpdate: "tool_call", ...fields },
        options: [
          { optionId: "always", name: "Always", kind: "allow_always" },
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      } });
    });
  }
  const yes = outcome.optionId === "allow" || outcome.optionId === "always";
  await call(tool(id, "run_command", "execute", yes ? "completed" : "failed", input, {
    rawOutput: yes ? { output: "ran\r\n", exit_code: 0 } : "permission denied",
  }), "tool_call_update");
  return outcome;
}

/** What the script does, as the updates report it. */
async function act(event) {
  if (event.kind === "say") await say(event.text);
  if (event.kind === "write") {
    const name = event.added ? "write_file" : "edit_file";
    const fields = (status) => tool(id, name, "edit", status, { Path: event.path }, { locations: [{ path: event.path }] });
    const id = next();
    await call(fields("in_progress"));
    await call(fields("completed"), "tool_call_update");
  }
  if (event.kind === "command-start") {
    const id = next();
    const input = { CommandLine: event.command, toolSummary: "Run what was asked", WaitMsBeforeAsync: 5000 };
    await call(tool(id, "run_command", "execute", "in_progress", input));
    return { id, input };
  }
  if (event.kind === "command-end") {
    const output = event.status === 0 ? event.output : `Command exited with code ${String(event.status)}.\n\nCommand output:\n${event.output}`;
    // A command that ran and failed is completed all the same.
    await call(tool(event.id.id, "run_command", "execute", "completed", event.id.input, {
      rawOutput: { output: output.replaceAll("\n", "\r\n"), exit_code: event.status },
    }), "tool_call_update");
  }
  if (event.kind === "plan") {
    const forms = { pending: "pending", "in-progress": "in_progress", completed: "done" };
    const input = { steps: event.steps.map(({ text, status }) => ({ title: text, status: forms[status] })) };
    await call(tool(next(), "update_steps", "other", "completed", input));
  }
  return undefined;
}

async function end(words) {
  const said = /BEGIN (\S+)/u.test(words) ? "account.ts:1 returns a constant, so every caller gets the same id." : "Đã xong phần được giao.";
  await say(said);
  await finish();
}

async function finish() {
  const id = prompt;
  prompt = undefined;
  await update({ sessionUpdate: "usage_update", used: 110, size: 1048576 });
  await answer(id, { stopReason: "end_turn", usage });
}

async function run(words) {
  const question = /\[\[question ([^\]]*)\]\]/u.exec(words)?.[1];
  if (question !== undefined) {
    const id = next();
    const input = { questions: [{ question, options: ["red", "blue"] }] };
    asked = { id, input };
    await call(tool(id, "ask_question", "other", "in_progress", input));
    await call(tool(id, "ask_question", "other", "pending", input), "tool_call_update");
    await update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `\n${question}\n- [1] red\n- [2] blue\n` } });
    await finish();
    return;
  }
  await update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } });
  // Only a reviewer is given marked changes to read, and it may write nothing.
  const { error } = await follow(words, home, { ask, act, readOnly: /BEGIN (\S+)/u.test(words) });
  if (cancelled) return;
  if (error !== undefined) {
    // How a failed request to its model is reported: as a message, and the turn ends as if nothing happened.
    await say(`\n⚠ agent executor error: generating and executing: Error 500, Message: ${error}, Status: INTERNAL, Details: []\n`);
    await finish();
    return;
  }
  await end(words);
}

for await (const message of lines()) {
  const { id, method, params = {} } = message;
  if (method === undefined) {
    waiting.get(id)?.(message.result?.outcome ?? message.error);
    waiting.delete(id);
    continue;
  }
  const signedOut = existsSync(state(home, "signed-out"));
  switch (method) {
    case "initialize":
      await answer(id, { protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.6.4" }, agentCapabilities: {}, authMethods: [] });
      break;
    case "session/list":
      await (signedOut ? refuse(id, -32000, "Authentication required") : answer(id, { sessions: [] }));
      break;
    case "session/new":
    case "session/resume": {
      if (signedOut) {
        await refuse(id, -32000, "Authentication required");
        break;
      }
      if (method === "session/resume" && !existsSync(join(sessions, params.sessionId))) {
        await refuse(id, -32603, `Failed to read session ${params.sessionId}`);
        break;
      }
      sessionId = params.sessionId ?? randomUUID();
      writeFileSync(join(sessions, sessionId), "");
      note(home, "launches", { method, params, argv: process.argv.slice(2), temp: process.env.TMPDIR, bus: process.env.DBUS_SESSION_BUS_ADDRESS });
      await answer(id, { sessionId, modes: { currentModeId: "default" } });
      await update({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "plan" }] });
      break;
    }
    case "session/set_mode":
      note(home, "modes", { modeId: params.modeId });
      await answer(id, {});
      break;
    case "session/prompt": {
      const words = params.prompt.map(({ text }) => text).join("\n");
      if (prompt !== undefined) {
        // Guidance: the earlier request is answered at once, and the turn goes on under the later one.
        const earlier = prompt;
        prompt = id;
        note(home, "heard", { sessionId: params.sessionId, words });
        await answer(earlier, { stopReason: "end_turn" });
        break;
      }
      prompt = id;
      note(home, "turns", { words });
      if (asked !== undefined) {
        const { id: question, input } = asked;
        asked = undefined;
        await call(tool(question, "ask_question", "other", "in_progress", input), "tool_call_update");
        await call(tool(question, "ask_question", "other", "completed", input), "tool_call_update");
        void end(words);
        break;
      }
      void run(words);
      break;
    }
    case "session/cancel": {
      note(home, "interrupts", { params });
      if (existsSync(state(home, "deaf"))) break;
      cancelled = true;
      endLeft();
      const running = prompt;
      prompt = undefined;
      if (running !== undefined) await answer(running, { stopReason: "cancelled" });
      break;
    }
    default:
      if (id !== undefined) await refuse(id, -32601, "unknown method");
  }
}
process.exit(0);
