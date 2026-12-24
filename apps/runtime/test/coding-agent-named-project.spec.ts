import type { ProjectRecord } from "@clarkcant/storage";
import { describe, expect, it } from "vitest";

import { agentsNamedIn, CODING_AGENTS } from "../src/coding-agents/discovery.ts";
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
    ["sửa Atlas, khoan đã, làm ở Borealis", ["Borealis"]],
    ["sửa Atlas, thôi chuyển sang Borealis", ["Borealis"]],
    ["sửa atlas à thôi borealis", ["Borealis"]],
    ["sửa Atlas, xin lỗi, Borealis", ["Borealis"]],
    ["sửa Atlas, đổi lại Borealis", ["Borealis"]],
    ["sửa Atlas, ý chị là Borealis", ["Borealis"]],
    ["nho claude sua o atlas a khong borealis", ["Borealis"]],
    ["sua atlas, y minh la borealis", ["Borealis"]],
    ["Fix login in Atlas, or rather Borealis", ["Borealis"]],
    ["Fix login in Atlas, make it Borealis", ["Borealis"]],
    ["Fix login in Atlas, never mind, do Borealis", ["Borealis"]],
    ["Fix login in Atlas, hold on, Borealis", ["Borealis"]],
    ["Fix login in Atlas — oops, wrong one, Borealis", ["Borealis"]],
    ["sửa Atlas, à quên, Borealis", ["Borealis"]],
    ["sửa Atlas à quên mất, làm ở Borealis", ["Borealis"]],
    ["sua atlas, a quen, borealis", ["Borealis"]],
    ["sửa Atlas, chết, Borealis", ["Borealis"]],
    ["sửa Atlas... chết rồi, ở Borealis", ["Borealis"]],
    ["Sửa ở Atlas, à không, Borealis cũng xong", ["Borealis"]],
    ["Sửa ở Atlas, à nhầm, Borealis cũng ok", ["Borealis"]],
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
    ["dung sua atlas, sua borealis", ["Borealis"]],
    ["sua borealis khong phai atlas", ["Borealis"]],
    ["Bỏ Atlas đi, làm Borealis", ["Borealis"]],
    ["Khỏi sửa Atlas, làm Borealis thôi", ["Borealis"]],
    ["Leave Atlas alone, fix Borealis", ["Borealis"]],
    ["Skip Atlas, fix Borealis", ["Borealis"]],
    ["Fix everything except Atlas", []],
    ["Do not make changes in Atlas", []],
    ["Không làm gì ở Atlas, sửa Borealis", ["Borealis"]],
    ["Hôm nay không làm gì ở Atlas nhé", []],
    ["Trang login tạm thời không làm gì ở Atlas, sửa Borealis", ["Borealis"]],
    ["Trang này nhớ không làm gì ở Atlas, chỉ sửa Borealis", ["Borealis"]],
    ["Form này tuyệt đối không làm gì trong Atlas", []],
    ["Trang chủ mình không làm gì ở Atlas, sửa Borealis", ["Borealis"]],
    ["trang login tam thoi khong lam gi o atlas, sua borealis", ["Borealis"]],
    ["Trang login không làm gì ở Atlas nhé, sửa Borealis", ["Borealis"]],
    ["Sửa nút Save ở Borealis và không làm gì ở Atlas", ["Borealis"]],
    ["Sửa Borealis mà không đụng Atlas", ["Borealis"]],
  ])("leaves out the one they ruled out: %s", (said, meant) => {
    expect(named(said)).toEqual(meant);
  });

  it.each([
    "Atlas và Borealis", "sửa Atlas rồi sang Borealis", "fix Atlas and Borealis", "Atlas, à không, cả Borealis nữa", "Atlas, no wait, Borealis too",
    "xem Atlas có lỗi không, Borealis có lỗi không", "sửa login ở Atlas trước, Borealis sau",
    "Sửa Atlas thôi, Borealis để sau", "Fix Atlas, wait for the tests, then fix Borealis", "Chép login từ Atlas sang Borealis", "Atlas hiện nhầm Borealis, sửa đi",
    "atlas co loi khong, borealis thi sao", "sua atlas va borealis",
    "Sửa Atlas, đừng quên Borealis", "Sửa Atlas, à quên, cả Borealis nữa", "Sửa Atlas. À quên, Borealis cũng lỗi", "Sửa login ở Atlas, à quên, viết test ở Borealis", "Atlas chết rồi, Borealis cũng vậy", "Atlas bị chết, Borealis thì chạy",
  ])("keeps both when both are meant: %s", (said) => {
    expect(named(said)).toEqual(["Atlas", "Borealis"]);
  });

  it.each([
    "Have Claude fix login in Atlas, don't touch Atlas's tests", "Nhờ Claude sửa login ở Atlas, đừng làm hỏng Atlas", "The buttons don't work in Atlas, have Claude fix them",
    "Nhờ Claude sửa Atlas, đừng đụng Atlas Web", "Nhờ Claude sửa Atlas, à không, Codex", "Nhờ Claude sửa Atlas trên main, à không, nhánh dev",
    "Nhờ Claude sửa Atlas, à không, trên main", "Nhờ Claude sửa nút Save ở Atlas, à không, sửa nút Cancel trước", "Have Claude fix login in Atlas\nNo, thanks",
    "Nhờ Claude sửa Atlas\nKhông, Borealis để sau",
    "Đừng bỏ Atlas", "Don't forget Atlas", "Sửa Atlas, thôi nhé", "Fix Atlas, actually asap", "Bỏ nút Save ở Atlas", "Sửa Atlas, đổi lại màu cũ", "Fix Atlas, no need to touch the tests", "dung atlas de lam mau",
    "Nút Save của tôi không làm gì ở Atlas", "Nút ghi nhớ không làm gì ở Atlas",
    "Sao mà không sửa Atlas", "Nút này không làm gì ở Atlas", "nut nay khong lam gi o atlas", "Nhờ Claude xem giúp, nút Save không làm gì trong Atlas", "Bấm Save thì không làm gì ở Atlas, sửa đi", "Sửa Atlas, à quên, nhớ viết test",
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

  it("is read at once from a message with a long run of empty lines", () => {
    const from = performance.now();
    expect(named(`Sửa Atlas${"\n".repeat(50_000)}À không, Borealis`)).toEqual(["Borealis"]);
    expect(performance.now() - from).toBeLessThan(2_000);
  });

  it("is read at once from a message with a long run of dots or of the same word", () => {
    const from = performance.now();
    expect(named(`Sửa Atlas ${".".repeat(60_000)} Borealis`)).toEqual(["Atlas", "Borealis"]);
    expect(agentsNamedIn(CODING_AGENTS.map((adapter) => ({ adapter })), `Claude ${"without ".repeat(12_000)}Codex`)).toHaveLength(1);
    expect(performance.now() - from).toBeLessThan(1_000);
  });

  it("does not need to know the project named in its place", () => {
    for (const said of ["Nhờ Claude sửa ở Atlas, à không, Cygnus", "Have Claude fix Atlas, no wait, in Cygnus please.", "sửa Atlas, à không, dự án Cygnus Hai nhé", "Fix Atlas, or rather Cygnus"]) {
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
