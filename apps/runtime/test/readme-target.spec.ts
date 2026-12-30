import { nowInstant } from "@clarkcant/contracts";
import { closeDatabase, migrate, openDatabase, upsertProject, type Database } from "@clarkcant/storage";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readmePlacement } from "../src/readme-images-tool.ts";
import { readmeAnswerOf } from "../src/readme-question.ts";
import { readmeTarget, readmeTexts } from "../src/readme-target.ts";

let db: Database;
beforeAll(() => {
  db = openDatabase({ path: ":memory:" });
  migrate(db);
  const at = nowInstant();
  for (const [name, ...aliases] of [["Atlas"], ["Tiếng Việt"], ["Web in Harbor"], ["Harbor"], ["Bản đồ", "ban do"], ["next-web"]]) {
    upsertProject(db, { projectId: `project_${name}`, nodeId: "node_1", path: `/projects/${name}`, name, aliases, markers: [], kind: "git", mtime: 0, indexedAt: at } as never);
  }
});
afterAll(() => closeDatabase(db));

const read = (text: string, count = 2) => {
  const target = readmeTarget({ db, nodeId: "node_1" }, readmePlacement(text, count));
  return target && { project: target.projectId.replace("project_", ""), ...target.wish };
};

describe("which README a request names", () => {
  it.each([
    ["Thêm mấy ảnh này vào README của Atlas.", { project: "Atlas" }],
    ["Add these images to the Atlas README", { project: "Atlas" }],
    ["Thêm hai ảnh này vào README tiếng Việt của Atlas", { project: "Atlas", language: "vi" }],
    ["Them hai anh nay vao README tieng Viet cua Atlas", { project: "Atlas", language: "vi" }],
    ["Thêm mấy ảnh này vào README.vi.md của Atlas nhé", { project: "Atlas", language: "vi" }],
    ["Add these images to README.vi.md of Atlas", { project: "Atlas", language: "vi" }],
    ["Add these images to the Vietnamese README of Atlas", { project: "Atlas", language: "vi" }],
    ["Add these images to the Atlas README in Vietnamese", { project: "Atlas", language: "vi" }],
    ["Thêm mấy ảnh này vào README tiếng Anh của Atlas", { project: "Atlas", language: "en" }],
    ["Thêm mấy ảnh này vào cả hai README của Atlas", { project: "Atlas", language: "both" }],
    ["Thêm mấy ảnh này vào README của Atlas cả hai bản", { project: "Atlas", language: "both" }],
    ["Thêm mấy ảnh này vào README tiếng Việt và tiếng Anh của Atlas", { project: "Atlas", language: "both" }],
    ["Thêm mấy ảnh này vào README và README.vi.md của Atlas", { project: "Atlas", language: "both" }],
    ["Add these images to both READMEs of Atlas", { project: "Atlas", language: "both" }],
    ["Add these images to both Atlas READMEs", { project: "Atlas", language: "both" }],
    ["Add these images to the English and Vietnamese READMEs of Atlas", { project: "Atlas", language: "both" }],
  ])("%s", (text, expected) => {
    expect(read(text)).toEqual(expected);
  });

  it.each([
    ["Thêm mấy ảnh này vào README của gói web trong Atlas", "Atlas", "web"],
    ["Them may anh nay vao README cua goi web trong Atlas", "Atlas", "web"],
    ["Thêm mấy ảnh này vào README của packages/web trong Atlas", "Atlas", "packages/web"],
    ["Thêm mấy ảnh này vào README của thư mục apps/admin của dự án Atlas nhé", "Atlas", "apps/admin"],
    ["Add these images to the README of the web package in Atlas", "Atlas", "web"],
    ["Add these images to the README for packages/web in Atlas please", "Atlas", "packages/web"],
    ["Add these images to the Atlas web package README", "Atlas", "web"],
    ["Add these images to Atlas's web package README", "Atlas", "web"],
    ["Add these images to the README of web in the next-web project", "next-web", "web"],
  ])("%s", (text, project, part) => {
    expect(read(text)).toMatchObject({ project, parts: expect.arrayContaining([part]) });
  });

  it.each(["mình", "tôi", "tui", "minh", "toi"])("takes “giúp %s” as said kindly, not as part of the name", (word) => {
    expect(read(`thêm mấy ảnh này vào README của atlas giúp ${word}`)).toEqual({ project: "Atlas" });
    expect(read(`thêm mấy ảnh này vào atlas README giúp ${word}`)).toEqual({ project: "Atlas" });
  });

  it("reads a package and a language together", () => {
    expect(read("Thêm mấy ảnh này vào README tiếng Việt của gói web trong Atlas")).toMatchObject({ project: "Atlas", language: "vi", parts: expect.arrayContaining(["web"]) });
  });

  it("takes the whole words as a project's name before it looks for a language or a part in them", () => {
    expect(read("Thêm mấy ảnh này vào README của Tiếng Việt")).toEqual({ project: "Tiếng Việt" });
    expect(read("Add these images to the README of Web in Harbor")).toEqual({ project: "Web in Harbor" });
    expect(read("Thêm mấy ảnh này vào README của Bản đồ")).toEqual({ project: "Bản đồ" });
  });

  it.each([
    "Add these images to the README of Atlas or Harbor",
    "Add these images to the README of Atlas only if I agree",
    "Add these images to the README of Missing",
    "Add these images to the README",
    "Add these images to the README.ja.md of Atlas",
    "Thêm mấy ảnh này vào README tiếng Anh",
  ])("starts nothing for what it cannot read whole: %s", (text) => {
    expect(read(text)).toBeUndefined();
  });
});

describe("an answer to which README", () => {
  const options = ["apps/web", "packages/web", "packages/web-admin/README.vi.md"].map((label, index) => ({ id: `readme-${String(index + 1)}`, label }));
  it.each([
    ["apps/web", 1], ["Packages/web.", 2], ["apps", 1], ["cái trong apps", 1], ["the one in apps", 1], ["số 2", 2], ["cái thứ hai", 2], ["the first one", 1],
    ["packages web", 2], ["admin", 3],
  ])("takes “%s”", (text, place) => {
    expect(readmeAnswerOf(options, text)).toEqual({ optionIds: [`readme-${String(place)}`] });
  });
  it.each(["web", "packages", "README", "mở settings", "apps/web và packages/web", "không phải apps/web", ""])("does not take “%s”", (text) => {
    expect(readmeAnswerOf(options, text)).toBeUndefined();
  });
});

it("says the same things in both languages, in everyday words", () => {
  for (const language of ["vi", "en"] as const) {
    const texts = readmeTexts(language, ["README.md", "README.vi.md"]);
    const said = [
      texts.ask(["apps/web", "packages/web"]), texts.tooMany("Atlas"), texts.other("README.vi.md"), texts.alone("README.md"), texts.ignored("Atlas"),
      texts.layout("README.md", 12), texts.layout("README.md", undefined), texts.invalid, texts.closed, texts.title, texts.undone,
      texts.undoGoal("Atlas", 1), texts.undoGoal("Atlas", 2), texts.notMade("X.", "Y."),
      texts.none("Atlas", { kind: "none", what: "part", have: ["apps/web"] }, { parts: ["gói mobile", "mobile"] }),
      texts.none("Atlas", { kind: "none", what: "language", have: ["README.md"] }, { language: "vi" }),
      texts.none("Atlas", { kind: "none", what: "readme", have: [] }, {}),
    ];
    for (const text of said) {
      expect(text).not.toMatch(/undefined|\bnode\b|capability|session|worktree/iu);
      expect(/[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/u.test(text)).toBe(language === "vi");
    }
  }
});
