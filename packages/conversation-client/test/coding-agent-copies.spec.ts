import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { codingAgentCopySchema, type CodingAgentCopy } from "@clarkcant/contracts";

import { GatewayClient } from "../src/api.ts";
import { LocaleProvider } from "../src/i18n/locale-context.tsx";
import { CATALOGS } from "../src/i18n/messages.ts";
import { CodingAgentCopiesView, type CodingAgentCopiesViewProps } from "../src/settings/CodingAgentCopies.tsx";

const copy = (more: Partial<CodingAgentCopy> = {}): CodingAgentCopy => codingAgentCopySchema.parse({
  copyId: "task_agent_one", project: "atlas", goal: "Add a search box", agent: "Agent One", path: "/data/worktrees/one/atlas-1a2b3c4d",
  branch: "clarkcant/task-one", inUse: false, bytes: 2_097_152, bytesExact: true, changedAt: "2026-01-05T09:00:00.000Z",
  onlyHere: { files: 0, commits: 0, ignored: false }, digest: "a".repeat(64), ...more,
});
const without = (key: keyof CodingAgentCopy, from = copy()): CodingAgentCopy => {
  const { [key]: _left, ...rest } = from;
  return rest as CodingAgentCopy;
};
const draw = (found: CodingAgentCopiesViewProps["found"], more: Partial<CodingAgentCopiesViewProps> = {}, locale: "en" | "vi" = "en") => {
  const nothing = () => undefined;
  return renderToStaticMarkup(createElement(LocaleProvider, {
    value: { locale, setLocale: nothing, t: (key) => CATALOGS[locale][key] },
    children: createElement(CodingAgentCopiesView, { found, onOpen: nothing, onRemove: nothing, onKeep: nothing, onDiscard: nothing, ...more }),
  }));
};
const listed = (...copies: CodingAgentCopy[]) => ({ copies, omitted: 0 });
const removeButton = (html: string) => /<button[^>]*aria-label="Remove the copy of atlas"[^>]*>/u.exec(html)?.[0];

describe("the copies agents worked in, in Settings", () => {
  it("says what each is of, was for, holds, weighs and when it last changed", () => {
    const html = draw(listed(copy({ onlyHere: { files: 3, commits: 1, ignored: true } })));
    for (const words of ["atlas · Agent One", "Add a search box", "3 changed files only here", "1 commit on no other branch", "also files Git ignores", "2 MB", "last changed Jan 5, 2026", "/data/worktrees/one/atlas-1a2b3c4d"]) expect(html).toContain(words);
    expect(html).toContain('data-agent-copy-holds="work"');
  });

  it("tells a copy with nothing of its own from one nobody could read", () => {
    expect(draw(listed(copy()))).toContain('data-agent-copy-holds="nothing"');
    const unread = draw(listed(without("onlyHere")));
    expect(unread).toContain('data-agent-copy-holds="unread"');
    expect(unread).toContain("couldn’t read what is in it");
  });

  it("still lists one whose conversation is gone, and one too large to count", () => {
    const html = draw(listed(without("goal", without("agent", copy({ bytesExact: false })))));
    expect(html).toContain("Its conversation was deleted.");
    expect(html).toContain("at least 2 MB");
  });

  it("says plainly that there are none, that it could not look, and that more are not shown", () => {
    expect(draw(listed())).toContain("There are no copies on this machine.");
    expect(draw("failed")).toContain("Couldn’t check for copies");
    expect(draw({ copies: [copy()], omitted: 1 })).toContain("There is 1 older copy.");
    expect(draw({ copies: [copy()], omitted: 12 })).toContain("There are 12 older copies.");
  });

  it("offers no removal while an agent works in it, and says why in words", () => {
    const html = draw(listed(copy({ inUse: true })));
    expect(removeButton(html)).toContain('aria-disabled="true"');
    expect(removeButton(html)).toContain('aria-describedby="cc-copy-in-use-task_agent_one"');
    expect(html).toContain("Work is going on in this copy");
    expect(removeButton(draw(listed(copy())))).toContain('aria-disabled="false"');
  });

  it("names everything that would be lost, and what stays, before a copy holding work is removed", () => {
    const held = copy({ onlyHere: { files: 1, commits: 2, ignored: true } });
    const html = draw(listed(held), { asking: held });
    for (const words of ["Remove this copy of atlas?", "1 changed file that is nowhere else will be lost.", "Files a tool makes again", "stays in the project, on the branch clarkcant/task-one", "can’t be undone", "Keep it", "Remove the copy"]) expect(html).toContain(words);
    // Its commits are kept on their branch, so they are not said to be lost.
    expect(html).not.toContain("commits that no branch has");
    expect(html.indexOf("Keep it")).toBeLessThan(html.indexOf(">Remove the copy<"));

    const offBranch = without("branch", held);
    expect(draw(listed(offBranch), { asking: offBranch })).toContain("2 commits that no branch has will be lost.");
    const unread = without("onlyHere");
    expect(draw(listed(unread), { asking: unread })).toContain("It may hold work that is nowhere else");
  });

  it("asks about a copy with nothing but files Git ignores, and names them", () => {
    const held = copy({ onlyHere: { files: 0, commits: 0, ignored: true, ignoredWork: { count: 7, names: ["settings.local.json", "notes/"] } } });
    const html = draw(listed(held), { asking: held });
    expect(html).toContain('data-agent-copy-holds="work"');
    expect(html).not.toContain("Nothing the project doesn’t have");
    expect(html).toContain("7 files or folders that Git ignores, so no commit has them, will be lost, among them: settings.local.json, notes/.");
    expect(html).toContain("Files a tool makes again, such as build output, go with it.");
    const one = copy({ onlyHere: { files: 0, commits: 0, ignored: false, ignoredWork: { count: 1, names: ["notes/"] } } });
    expect(draw(listed(one), { asking: one }, "vi")).toContain("1 tệp hoặc thư mục Git bỏ qua, nên không commit nào có, sẽ mất: notes/.");
  });

  it("drops the question once the copy is no longer the one it was asked about", () => {
    const held = copy({ onlyHere: { files: 1, commits: 0, ignored: false } });
    expect(draw(listed(copy({ onlyHere: { files: 2, commits: 0, ignored: false }, digest: "b".repeat(64) })), { asking: held })).not.toContain("data-agent-copy-asking");
  });

  it("says what a refusal means and never the program's name for it", () => {
    for (const kind of ["OPEN_UNAVAILABLE", "COPY_IN_USE", "COPY_CHANGED", "COPY_NOT_FOUND", "COPY_NOT_REMOVED", "failed"] as const) {
      const html = draw(listed(copy()), { outcome: { kind, project: "atlas" } });
      const said = /data-tone="error">([^<]*)</u.exec(html)?.[1];
      expect(said, kind).toMatch(/\w+ .*\./u);
      expect(said, kind).not.toContain("_");
    }
    expect(draw(listed(), { outcome: { kind: "removed", project: "atlas" } }, "vi")).toContain("Đã xoá bản sao của atlas.");
  });

  it("removes a copy by the reading it was shown with, and says whether losing its work was chosen", async () => {
    const sent: { call: string; body: string }[] = [];
    const client = new GatewayClient({
      baseUrl: "http://127.0.0.1:8765", token: "test",
      fetchImpl: async (input, init) => {
        const request = new Request(input, init);
        sent.push({ call: `${request.method} ${new URL(request.url).pathname}`, body: await request.text() });
        return Response.json({ copies: [], omitted: 0 });
      },
    });
    await expect(client.codingAgentCopies()).resolves.toEqual({ copies: [], omitted: 0 });
    await client.removeCodingAgentCopy(copy(), true);
    await client.openCodingAgentCopy("task_agent_one");
    expect(sent.map(({ call }) => call)).toEqual([
      "GET /coding-agents/copies", "POST /coding-agents/copies/task_agent_one/remove", "POST /coding-agents/copies/task_agent_one/open",
    ]);
    expect(JSON.parse(sent[1]?.body ?? "")).toEqual({ digest: "a".repeat(64), discard: true });
  });
});
