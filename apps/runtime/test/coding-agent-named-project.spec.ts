import type { ProjectRecord } from "@clarkcant/storage";
import { describe, expect, it } from "vitest";

import { projectReader } from "../src/coding-agents/named-project.ts";

const project = (name: string, ...aliases: string[]) => ({ projectId: `project_${name}`, name, aliases }) as unknown as ProjectRecord;
const EVERY = [
  project("Atlas", "Nimbus"), project("Borealis"), project("Atlas Web"), project("Không Gian"), project("I Mean It"), project("app"),
  project("Không Phải Lỗi"),
];
const AGENTS = new Set(["claude", "claude code", "codex"]);
const named = (said: string): string[] => {
  const read = projectReader(said, EVERY, AGENTS);
  return EVERY.filter((one) => read(one) === "named").map(({ name }) => name).sort();
};

describe("the project a person's words name", () => {
  it.each([
    ["Nhờ Claude sửa ở Atlas, à không, Borealis", ["Borealis"]],
    ["nhờ claude sửa ở atlas à không borealis", ["Borealis"]],
    ["Nhờ Claude sửa ở Atlas giúp mình. À nhầm, ở Borealis", ["Borealis"]],
    ["Nhờ Claude sửa login ở Atlas, à không, sửa login ở Borealis", ["Borealis"]],
    ["Nhờ Claude sửa Atlas, ý tôi là Borealis", ["Borealis"]],
    ["Have Claude fix it in Atlas, no wait, Borealis", ["Borealis"]],
    ["Have Claude fix it in Atlas, I mean in Borealis", ["Borealis"]],
    ["Have Claude fix Atlas — sorry, Borealis", ["Borealis"]],
    ["Have Claude fix the Atlas app, no wait, Borealis", ["Borealis"]],
    ["Nhờ Claude sửa ở Atlas, à không, Borealis, à không, Atlas", ["Atlas"]],
    ["Nhờ Claude sửa Atlas và Borealis, à không, Không Gian", ["Atlas", "Không Gian"]],
  ])("leaves out the one they took back: %s", (said, meant) => {
    expect(named(said)).toEqual(meant);
  });

  it.each([
    ["Không phải Atlas mà là Borealis", ["Borealis"]],
    ["Borealis chứ không phải Atlas", ["Borealis"]],
    ["Fix Borealis, not Atlas", ["Borealis"]],
    ["Use Borealis instead of Atlas", ["Borealis"]],
    ["Đừng đụng vào Atlas, sửa Borealis", ["Borealis"]],
    ["Don't touch Atlas, fix Borealis", ["Borealis"]],
  ])("leaves out the one they ruled out: %s", (said, meant) => {
    expect(named(said)).toEqual(meant);
  });

  it.each([
    "Atlas và Borealis", "sửa Atlas rồi sang Borealis", "fix Atlas and Borealis", "Atlas, à không, cả Borealis nữa", "Atlas, no wait, Borealis too",
    "xem Atlas có lỗi không, Borealis có lỗi không", "sửa login ở Atlas trước, Borealis sau",
  ])("keeps both when both are meant: %s", (said) => {
    expect(named(said)).toEqual(["Atlas", "Borealis"]);
  });

  it.each([
    "Have Claude fix login in Atlas, don't touch Atlas's tests", "Nhờ Claude sửa login ở Atlas, đừng làm hỏng Atlas", "The buttons don't work in Atlas, have Claude fix them",
    "Nhờ Claude sửa Atlas, đừng đụng Atlas Web", "Nhờ Claude sửa Atlas, à không, Codex", "Nhờ Claude sửa Atlas trên main, à không, nhánh dev",
    "Nhờ Claude sửa Atlas, à không, trên main", "Nhờ Claude sửa nút Save ở Atlas, à không, sửa nút Cancel trước", "Have Claude fix login in Atlas\nNo, thanks",
    "Nhờ Claude sửa Atlas\nKhông, Borealis để sau",
  ])("does not read a correction of something else as one of the project: %s", (said) => {
    expect(named(said)).toContain("Atlas");
  });

  it.each([
    ["sửa ở Không Gian", ["Không Gian"]], ["sửa Atlas, Không Gian", ["Atlas", "Không Gian"]], ["sửa Atlas, à không, Không Gian", ["Không Gian"]],
    ["fix I Mean It and Atlas", ["Atlas", "I Mean It"]], ["sửa ở Atlas rồi qua Không Phải Lỗi", ["Atlas", "Không Phải Lỗi"]],
  ])("never reads a project's own name as a correction: %s", (said, meant) => {
    expect(named(said)).toEqual(meant);
  });

  it("goes by the last word on it over several messages", () => {
    expect(named("Nhờ Claude sửa ở Atlas\nÀ không, Borealis nhé")).toEqual(["Borealis"]);
    expect(named("Nhờ Claude sửa ở Atlas\nKhông, Borealis")).toEqual(["Borealis"]);
    expect(named("Sửa Atlas\nĐừng đụng Atlas nữa")).toEqual([]);
    expect(named("Sửa ở Atlas, à không, Borealis\nThôi cứ sửa Atlas đi")).toEqual(["Atlas", "Borealis"]);
  });

  it("does not need to know the project named in its place", () => {
    for (const said of ["Nhờ Claude sửa ở Atlas, à không, Cygnus", "Have Claude fix Atlas, no wait, in Cygnus please.", "sửa Atlas, à không, dự án Cygnus Hai nhé"]) {
      expect(named(said)).toEqual([]);
    }
  });

  it("knows a project by any of its names, and says when nobody can tell which was meant", () => {
    expect(named("sửa Atlas, ý tôi là Nimbus")).toEqual(["Atlas"]);
    expect(named("sửa Atlas à không phải Borealis")).toEqual([]);
    const read = projectReader("Fix Borealis, not Atlas", EVERY, AGENTS);
    expect(EVERY.map(read).slice(0, 4)).toEqual(["not-that-one", "named", "not-said", "not-said"]);
  });
});
