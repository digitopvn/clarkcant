import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { skillReadTracker } from "../src/skill-reads.ts";

const FILE = resolve("/skills/review/SKILL.md");

function run(toolName: string, isError: boolean, path = FILE) {
  const track = skillReadTracker(resolve("/work"), () => [{ name: "review", filePath: FILE }]);
  expect(track({ type: "tool_execution_start", toolName, toolCallId: "call_1", args: { path } })).toBeUndefined();
  return track({ type: "tool_execution_end", toolName, toolCallId: "call_1", isError });
}

describe("the model loading a skill by its file", () => {
  it("counts a read that succeeded", () => {
    expect(run("read", false)).toEqual({ name: "review", path: FILE });
  });

  it("counts no failed read, no write or edit, and no other file", () => {
    expect(run("read", true)).toBeUndefined();
    expect(run("write", false)).toBeUndefined();
    expect(run("edit", false)).toBeUndefined();
    expect(run("read", false, resolve("/skills/review/notes.md"))).toBeUndefined();
  });

  it("counts a shell command that only prints the file, and none that writes it", () => {
    const shell = (command: string, toolName = "bash") => {
      const track = skillReadTracker(resolve("/work"), () => [{ name: "review", filePath: FILE }]);
      track({ type: "tool_execution_start", toolName, toolCallId: "call_1", args: { command } });
      return track({ type: "tool_execution_end", toolName, toolCallId: "call_1", isError: false });
    };
    expect(shell(`cat "${FILE}"`)).toEqual({ name: "review", path: FILE });
    expect(shell(`head -n 20 ${FILE} | grep x`, "run_command")).toEqual({ name: "review", path: FILE });
    expect(shell(`cat ${FILE} > /tmp/copy`)).toBeUndefined();
    expect(shell(`sed -i s/a/b/ ${FILE}`)).toBeUndefined();
    expect(shell(`rm ${FILE}`)).toBeUndefined();
    expect(shell(`echo ${FILE}`)).toBeUndefined();
  });
});
