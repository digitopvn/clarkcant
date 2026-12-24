import { execFileSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { projectOwnerAnswer, projectOwnerText } from "../src/project-owner-text.ts";

const foreign = { path: "/projects/atlas", owner: 1000, user: 1001 };

describe("a project that belongs to another user", () => {
  it("is said in Vietnamese and in English, with the cause and the one command that puts it right", () => {
    const vi = projectOwnerText(foreign, "vi", true);
    expect(vi).toContain("thư mục này thuộc về người dùng số 1000, còn Clark chạy bằng người dùng số 1001");
    expect(vi).toContain("\n\ndocker compose exec -u root clarkcant chown -R 1001 '/projects/atlas'\n\n");
    expect(vi).toContain("Clark không tự đổi chủ sở hữu của tệp, cũng không đổi thiết lập an toàn của Git.");
    const en = projectOwnerText(foreign, "en", true);
    expect(en).toContain("the folder belongs to user number 1000, and Clark runs as user number 1001");
    expect(en).toContain("\n\ndocker compose exec -u root clarkcant chown -R 1001 '/projects/atlas'\n\n");
    expect(en).toContain("Clark has not changed who owns them, or Git's own safety setting.");
  });

  it("is put right on the computer itself when Clark does not run in Docker", () => {
    for (const locale of ["en", "vi"] as const) {
      const text = projectOwnerText(foreign, locale, false);
      expect(text).toContain("\n\nsudo chown -R 1001 '/projects/atlas'\n\n");
      expect(text).not.toMatch(/docker/iu);
    }
  });

  it.skipIf(process.platform === "win32")("is named to a shell as one folder, whatever it is called", () => {
    const path = "/projects/it's $(id) \"here\"";
    const command = projectOwnerText({ ...foreign, path }, "en", false).split("\n\n").find((part) => part.startsWith("sudo ")) ?? "";
    expect(execFileSync("sh", ["-c", command.replace(/^sudo chown -R 1001 /u, "printf %s ")], { encoding: "utf8" })).toBe(path);
  });

  it("leaves the command to the person: the model is told not to run it and not to change Git's safety setting", () => {
    const { text, hostBlocks } = projectOwnerAnswer(foreign, "vi");
    expect(text).toContain("Do not run it for them, and do not change Git's safe.directory setting.");
    expect(hostBlocks).toEqual([{ type: "text", format: "plain", streaming: false, content: projectOwnerText(foreign, "vi") }]);
  });
});
