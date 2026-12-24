import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ToolActivityBlock } from "../src/blocks.tsx";

/** What a step shows when opened, and what it keeps under technical details. */
const shown = (block: Record<string, unknown>): { direct: string; details: string } => {
  const markup = renderToStaticMarkup(createElement(ToolActivityBlock, { block }));
  const at = markup.indexOf('class="cc-tool-why"');
  // Highlighting splits a command into spans, so the words are compared, not the markup.
  const words = (html: string): string => html.replace(/<[^>]*>/gu, "");
  return { direct: words(markup.slice(markup.indexOf("</summary>"), at)), details: words(markup.slice(markup.indexOf(">", at) + 1)) };
};

describe("a step of Clark's work, opened", () => {
  it("keeps what was written for the model under technical details, a failed one too", () => {
    const { direct, details } = shown({ name: "invoke_capability", label: "Gọi dịch vụ", status: "failed", args: { capabilityRef: "a.b@1" }, result: "Not started: ask the person" });
    expect(direct).toContain("Bước này không làm được");
    expect(direct).not.toMatch(/capabilityRef|Not started|invoke_capability/);
    expect(details).toMatch(/invoke_capability[\s\S]*capabilityRef[\s\S]*Not started/);
  });

  it("shows a command's line and output, and a receipt of something the person approved", () => {
    const command = shown({ name: "run_command", label: "Xem thư mục", status: "done", args: { command: "ls -a", cwd: "/p", decision: "guarded" }, result: "README.md" });
    expect(command.direct).toContain("ls -a");
    expect(command.direct).toContain("README.md");
    expect(command.direct).not.toContain("guarded");
    const receipt = shown({ name: "widget_artifact_write", label: "Đã ghi", status: "done", args: { approvalId: "apr_1" }, result: "bang-gia.csv" });
    expect(receipt.direct).toContain("bang-gia.csv");
    expect(receipt.direct).not.toContain("apr_1");
  });
});
