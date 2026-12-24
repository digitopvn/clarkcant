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
    await send({ type: "assistant", session_id: sessionId, parent_tool_use_id: null, message: { role: "assistant", content: [{ type: "text", text: "Đang làm…" }] } });
    const { error } = await follow(words, home, {
      readOnly: option("--tools") === "Read",
      say: (text) => send({ type: "assistant", session_id: sessionId, parent_tool_use_id: null, message: { role: "assistant", content: [{ type: "text", text }] } }),
    });
    if (words.includes("[[denied]]")) await send({ type: "system", subtype: "permission_denied", session_id: sessionId, tool_name: "Bash" });
    const answer = /BEGIN (\S+)/u.test(words) ? "account.ts:1 returns a constant, so every caller gets the same id." : "Xong: đã sửa các tệp được yêu cầu.";
    await result({ user_message_uuids: heard, ...(error === undefined ? { result: answer } : { subtype: "error_during_execution", is_error: true, errors: [error] }) });
  })();
}
await turn;
