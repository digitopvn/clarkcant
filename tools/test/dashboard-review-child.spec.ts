import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { expect, it } from "vitest";

import { dashboardDestination } from "../dashboard-review-child.mjs";

const start = {
  type: "start", session: randomUUID(), language: "en", projectName: "Sổ tay",
  nodeId: "node_local", taskId: "task_24", conversationId: "conv_42",
  signInUrl: "http://127.0.0.1:18700/login", documentUrl: "http://127.0.0.1:18700/read",
  accountSelector: "#account", signedOutSelector: "#signed-out",
};

it("shows only the project and exact destination in the owner's language", () => {
  expect(dashboardDestination(start)).toBe("Project Sổ tay\nConversation conv_42 · Task task_24 · Node node_local");
  expect(dashboardDestination({ ...start, preferWithoutSidebar: true })).toBe(dashboardDestination(start));
  expect(dashboardDestination({ ...start, language: "vi" }))
    .toBe("Dự án Sổ tay\nCuộc trò chuyện conv_42 · Tác vụ task_24 · Máy node_local");
  for (const invalid of [
    { projectName: "Sổ tay\nCAPTURE" }, { projectName: "Sổ\u001b[2J" }, { projectName: "Sổ\u202etay" },
    { conversationId: "conv_x\ntask_24" }, { nodeId: "node_" }, { taskId: "conv_42" }, { session: "session" },
    { language: "other" }, { type: "allow" }, { expectedAccount: "someone" }, { output: "file" },
    { captureAllowed: true }, { accountSelector: "" }, { documentUrl: "https://example.org/read" },
    { preferWithoutSidebar: false }, { preferWithoutSidebar: "true" }, { preferWithoutSidebar: { x: 20, y: 20 } },
    { preferWithoutSidebar: true, crop: { x: 20, y: 20 } }, { preferWithoutSidebar: true, share: true },
  ]) expect(dashboardDestination({ ...start, ...invalid })).toBeUndefined();
});

it("refuses a real fork with piped terminal input without echoing a prompt, URL or label", async () => {
  const child = fork(new URL("../dashboard-review-child.mjs", import.meta.url), [], {
    execArgv: [], stdio: ["pipe", "pipe", "pipe", "ipc"], serialization: "json",
    env: { SystemRoot: process.env.SystemRoot, NODE_V8_COVERAGE: "" },
  });
  const closed = once(child, "close");
  const messages: unknown[] = [];
  let output = "";
  child.on("message", (message) => messages.push(message));
  child.stdout!.on("data", (data) => { output += data; });
  child.stderr!.on("data", (data) => { output += data; });
  try {
    child.stdin!.end("CAPTURE\nlocal label\nREADY\n");
    child.send(start);
    expect((await closed)[0]).toBe(0);
    expect(messages).toEqual([{ type: "refused", session: start.session }]);
    expect(output).toBe("");
  } finally {
    if (child.connected) child.disconnect();
    await closed;
  }
});
