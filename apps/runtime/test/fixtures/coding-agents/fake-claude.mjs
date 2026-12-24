/**
 * A stand-in for `claude` in print mode, with the messages its documentation describes. Never a model, never a network.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { follow, lines, note, state, writer } from "./script.mjs";

const { CLAUDE_CONFIG_DIR: home, ...rest } = process.env;
const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

const version = existsSync(state(home, "version")) ? readFileSync(state(home, "version"), "utf8") : "2.1.357";
if (args[0] === "--version") {
  process.stdout.write(`${version} (Claude Code)\n`);
  process.exit(0);
}
if (args[0] === "auth") {
  const signedIn = !existsSync(state(home, "signed-out"));
  process.stdout.write(JSON.stringify({ loggedIn: signedIn }));
  process.exit(signedIn ? 0 : 1);
}

note(home, "launches", { args, cwd: process.cwd(), names: Object.keys(rest).sort() });
if (existsSync(state(home, "refuses-to-start"))) {
  process.stderr.write("Error: the proxy address is not valid\n");
  process.exit(1);
}
const send = writer();
const resume = option("--resume");
const sessionId = resume ?? option("--session-id");
const sessions = join(home, "sessions");
mkdirSync(sessions, { recursive: true });
const result = (fields) => send({
  type: "result", subtype: "success", is_error: false, session_id: sessionId, uuid: randomUUID(), num_turns: 1, result: "", queued_turn_count: 0,
  total_cost_usd: 0.0123, modelUsage: { "model-a": { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 30, cacheCreationInputTokens: 0 } },
  ...fields,
});

if (resume !== undefined && !existsSync(join(sessions, resume))) {
  await result({ subtype: "error_during_execution", is_error: true, errors: ["No conversation found with that session ID"] });
  process.exit(1);
}
writeFileSync(join(sessions, sessionId), "");

const assistant = (content) => send({ type: "assistant", session_id: sessionId, parent_tool_use_id: null, message: { role: "assistant", content } });
const said = (text) => assistant([{ type: "text", text }]);
let calls = 0;
const use = async (name, input) => {
  const id = `toolu_${String((calls += 1))}`;
  await assistant([{ type: "tool_use", id, name, input }]);
  return id;
};
const answered = (id, content, extra = {}) => send({
  type: "user", session_id: sessionId, parent_tool_use_id: null,
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error: false, ...extra }] },
});
const forms = { pending: "pending", "in-progress": "in_progress", completed: "completed" };
/** What the script does, as Claude Code's stream reports it. A command's output comes only with its result. */
async function act(event) {
  if (event.kind === "say") await said(event.text);
  if (event.kind === "write") await answered(await use("Write", { file_path: event.path, content: event.content }), "File written.");
  if (event.kind === "command-start") return use("Bash", { command: event.command, description: "Run what was asked" });
  if (event.kind === "command-end") await answered(event.id, [{ type: "text", text: event.output }], { is_error: event.status !== 0 });
  if (event.kind === "plan") {
    const todos = event.steps.map(({ text, status }) => ({ content: text, status: forms[status], activeForm: text }));
    await answered(await use("TodoWrite", { todos }), "Todos updated.");
  }
  return undefined;
}

let turn;
const heard = [];
for await (const message of lines()) {
  if (message.type !== "user") continue;
  const words = message.message.content.map(({ text }) => text).join("\n");
  note(home, "heard", { sessionId, words });
  heard.push(message.uuid);
  if (turn === undefined) {
    await send({ type: "system", subtype: "init", session_id: sessionId, claude_code_version: version, cwd: process.cwd(), tools: ["Read", "Edit"] });
  }
  await send({ ...message, session_id: sessionId, isReplay: true });
  if (turn !== undefined) continue;
  turn = (async () => {
    await send({ type: "a_kind_of_event_from_a_later_version", detail: { nested: [1, 2, 3] } });
    await said("Đang làm…");
    const { error } = await follow(words, home, { readOnly: option("--tools") === "Read", act });
    if (words.includes("[[denied]]")) await send({ type: "system", subtype: "permission_denied", session_id: sessionId, tool_name: "Bash" });
    const answer = /BEGIN (\S+)/u.test(words) ? "account.ts:1 returns a constant, so every caller gets the same id." : "Xong: đã sửa các tệp được yêu cầu.";
    // The last words come as a message, and again as the result of the turn.
    if (error === undefined) await said(answer);
    await result({ user_message_uuids: heard, ...(error === undefined ? { result: answer } : { subtype: "error_during_execution", is_error: true, errors: [error] }) });
  })();
}
await turn;
