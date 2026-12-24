import { describe, expect, it } from "vitest";

import { chooseReadmes, type ReadmeWish } from "../src/readme-files.ts";

const english = async () => "en" as const;
const choose = async (files: string[], wish: ReadmeWish = {}, languageOf: Parameters<typeof chooseReadmes>[2] = english) => {
  const choice = await chooseReadmes(files, wish, languageOf);
  return choice.kind === "ask" ? { kind: "ask", options: Object.fromEntries(choice.options.map(({ name, choice: { files: chosen } }) => [name, chosen])) } : choice;
};
const MONOREPO = [
  "README.md", "README.vi.md", "apps/web/README.md", "apps/docs/README.md", "packages/web/README.md", "packages/web/README.vi.md", "packages/design-system/README.md",
];

describe("which README a request means", () => {
  it("is the project's own one, and says that a translation stays as it is", async () => {
    expect(await choose(["README.md", "packages/web/README.md"])).toEqual({ kind: "files", files: ["README.md"] });
    expect(await choose(MONOREPO)).toEqual({ kind: "files", files: ["README.md"], other: "README.vi.md" });
    expect(await choose(["readme.md"])).toEqual({ kind: "files", files: ["readme.md"] });
    expect(await choose([".github/README.md", "docs/README.md"])).toEqual({ kind: "files", files: [".github/README.md"] });
    expect(await choose(["packages/web/README.md"])).toEqual({ kind: "none", what: "readme", have: [] });
  });

  it("is the one of a part the person names, whatever way they say it", async () => {
    for (const part of ["design system", "Design-System", "packages/design-system", "packages/design-system/", "./packages/design-system"]) {
      expect(await choose(MONOREPO, { parts: [part] }), part).toEqual({ kind: "files", files: ["packages/design-system/README.md"] });
    }
    expect(await choose(MONOREPO, { parts: ["web app", "docs"] })).toEqual({ kind: "files", files: ["apps/docs/README.md"] });
    expect(await choose(MONOREPO, { parts: ["packages/web"] })).toEqual({ kind: "files", files: ["packages/web/README.md"], other: "packages/web/README.vi.md" });
  });

  it("is asked for when two parts have the same name, and never guessed when none has it", async () => {
    expect(await choose(MONOREPO, { parts: ["web"] })).toEqual({ kind: "ask", options: { "apps/web": ["apps/web/README.md"], "packages/web": ["packages/web/README.md"] } });
    expect(await choose(MONOREPO, { parts: ["api"] })).toEqual({ kind: "none", what: "part", have: ["apps/docs", "apps/web", "packages/design-system", "packages/web"] });
    // Only one of the two has a Vietnamese README, so there is nothing to ask.
    expect(await choose(MONOREPO, { parts: ["web"], language: "vi" })).toEqual({ kind: "files", files: ["packages/web/README.vi.md"] });
    // Part of a name is not the name.
    expect(await choose(MONOREPO, { parts: ["system"] })).toMatchObject({ kind: "none", what: "part" });
  });

  it("is the Vietnamese one, or both, when the person asks", async () => {
    expect(await choose(MONOREPO, { language: "vi" })).toEqual({ kind: "files", files: ["README.vi.md"] });
    expect(await choose(MONOREPO, { language: "both" })).toEqual({ kind: "files", files: ["README.md", "README.vi.md"] });
    expect(await choose(MONOREPO, { parts: ["packages/web"], language: "both" })).toEqual({ kind: "files", files: ["packages/web/README.md", "packages/web/README.vi.md"] });
    for (const file of ["README_vi.md", "README-vi-VN.md", "docs/README.vi.md", "docs/vi/README.md", "i18n/README.vi.md", "_readmes/README.vi.md"]) {
      expect(await choose(["README.md", file], { language: "vi" }), file).toEqual({ kind: "files", files: [file] });
      expect(await choose(["README.md", file], { language: "both" }), file).toEqual({ kind: "files", files: ["README.md", file] });
    }
    expect(await choose(["README.md", "docs/README.vi.md", "i18n/README.vi.md"], { language: "vi" })).toEqual({ kind: "ask", options: { "docs/README.vi.md": ["docs/README.vi.md"], "i18n/README.vi.md": ["i18n/README.vi.md"] } });
  });

  it("is the main one when its own prose has the language, and else there is none", async () => {
    expect(await choose(["README.md"], { language: "vi" }, async () => "vi")).toEqual({ kind: "files", files: ["README.md"] });
    expect(await choose(["README.md", "README.en.md"], { language: "en" }, async () => "vi")).toEqual({ kind: "files", files: ["README.en.md"] });
    expect(await choose(["README.md", "README.en.md"], { language: "both" }, async () => "vi")).toEqual({ kind: "files", files: ["README.md", "README.en.md"] });
    expect(await choose(["README.md"], { language: "vi" })).toEqual({ kind: "none", what: "language", have: ["README.md"] });
    expect(await choose(["README.md"], { language: "both" })).toEqual({ kind: "files", files: ["README.md"], alone: true });
    // The translation of a part is not the project's.
    expect(await choose(["README.md", "packages/web/README.md", "packages/web/README.vi.md"], { language: "vi" })).toMatchObject({ kind: "none", what: "language" });
  });
});
