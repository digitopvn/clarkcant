import { UnsupportedReadme } from "@clarkcant/contracts";
import { describe, expect, it } from "vitest";

import { insertPictures, readmePictureLinks } from "../src/readme-layout.ts";
import { GALLERY_TITLE, readmeLanguage } from "../src/readme-words.ts";
import { REFUSED, SHAPES } from "./fixtures/readmes.ts";

const wide = { link: "docs/images/homepage.png", alt: "Homepage", width: 1280, height: 720 };
const second = { link: "docs/images/map.png", alt: "Map", width: 1280, height: 720 };
const phone = { link: "docs/images/phone.png", alt: "Phone", width: 390, height: 844 };

/** The bytes around the insertion, or nothing when anything else changed. */
function inserted(before: string, after: string) {
  let head = 0;
  while (head < before.length && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < before.length - head && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  return head + tail === before.length ? after.slice(head, after.length - tail) : undefined;
}

describe("in READMEs of many shapes", () => {
  it.each(SHAPES.map((shape) => [shape.name, shape] as const))("%s", (_, { readme, heading, after, before }) => {
    for (const text of [readme, readme.replace(/\r?\n/g, "\r\n"), readme.replace(/(?:\r?\n)+$/, ""), readme.startsWith("\uFEFF") ? readme : "\uFEFF" + readme]) {
      const language = readmeLanguage(text);
      const made = insertPictures(text, "README.md", language, [wide, second]);
      expect(inserted(text, made)).toBeDefined();
      const lines = made.replace("\uFEFF", "").split(/\r?\n/);
      const at = lines.indexOf("![Homepage](docs/images/homepage.png)");
      expect(lines.slice(at, at + 3)).toEqual(["![Homepage](docs/images/homepage.png)", "", "![Map](docs/images/map.png)"]);
      // The section the pictures are in, whether it was there or is new.
      const title = /^#{2,6} (.*)$/.exec(lines[at - 2] ?? "")?.[1];
      const count = (all: string[]) => all.filter((line) => line === lines[at - 2]).length;
      const fresh = title === GALLERY_TITLE[language] && count(lines) > count(text.split(/\r?\n/));
      const above = lines.slice(0, fresh ? at - 2 : at).findLast((line) => line.trim());
      const own = lines.slice(0, at).findLast((line, i) => /^#+ /.test(line) || /^(?:-+|=+)$/.test(lines[i + 1] ?? "") && line.trim());
      expect(fresh ? title : own?.replace(/^#+ /, "")).toBe(heading);
      expect((above ?? "").trimEnd()).toBe(after);
      expect(lines.slice(at + 3).find((line) => line.trim())).toBe(before);
      // Every kind of line ending stays what it was, the new ones included.
      if (!/(?<!\r)\n/.test(text) && text.includes("\r\n")) expect(made).not.toMatch(/(?<!\r)\n/);
      if (!text.includes("\r")) expect(made).not.toContain("\r");
    }
  });
});

describe("in READMEs whose end of a part is not certain", () => {
  it.each(Object.entries(REFUSED))("writes nothing: %s", (_, readme) => {
    let cause: unknown;
    try {
      insertPictures(readme, "README.md", "en", [wide]);
    } catch (thrown) {
      cause = thrown;
    }
    expect(cause).toBeInstanceOf(UnsupportedReadme);
    // The line it names is where that part starts, so the person can go to it.
    const { line } = cause as UnsupportedReadme;
    expect(readme.split("\n")[line! - 1]).toMatch(/^(?:<|```)/);
  });
});

describe("pictures of a tall screen", () => {
  const readme = "# Atlas\n\nMaps.\n\n## Install\n\nRun it.\n";
  it("stand side by side at a width a page can hold, and a wide one keeps the whole width", () => {
    const made = insertPictures(readme, "README.md", "en", [wide, phone, { ...phone, link: "docs/images/detail.png", alt: "Detail" }]);
    expect(made).toBe(readme.replace("## Install", [
      "## Screenshots", "", "![Homepage](docs/images/homepage.png)", "",
      '<img src="docs/images/phone.png" alt="Phone" width="296">', '<img src="docs/images/detail.png" alt="Detail" width="296">', "", "## Install",
    ].join("\n")));
  });

  it("are read back as pictures of the section they are in", () => {
    expect(readmePictureLinks(insertPictures(readme, "README.md", "en", [wide, phone]), "README.md"))
      .toEqual([{ path: wide.link, gallery: true }, { path: phone.link, gallery: true }]);
  });
});
