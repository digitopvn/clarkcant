import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { digestSchema } from "@clarkcant/contracts";
import { planReadmeImages } from "../src/readme-placement.ts";

function source(file: string, filename: string) {
  const bytes = readFileSync(new URL(file, import.meta.url));
  const digest = digestSchema.parse(`sha256:${createHash("sha256").update(bytes).digest("hex")}`);
  return { filename, digest, bytes };
}

const first = source("../../../apps/desktop/assets/icon.png", "Cài_đặt.PNG");
const second = source("../../../docs/system-architecture.png", "Cài đặt.png");

describe("placing selected PNGs in a README", () => {
  it("follows a documentation site's existing nested image directory", () => {
    const draft = planReadmeImages("## Demo\n\n| ![Old](docs-portal/public/images/overview.webp) |\n", [first]);
    expect(draft.images[0]?.path).toMatch(/^docs-portal\/public\/images\//);
  });

  it("uses the gallery's local folder, preserves Unicode and keeps same-name images distinct in selection order", () => {
    const intro = "# Công cụ\r\n\r\n![Logo](assets/logo.png)\r\n\r\n## Ảnh chụp màn hình ##\r\n";
    const rest = "\r\n| ![Old](./docs/images/old.webp) | Guide |\r\n\r\n## Use\r\n";
    const draft = planReadmeImages(intro + rest, [second, first]);
    expect(draft.heading).toBe("Ảnh chụp màn hình");
    const [a, b] = draft.images.map((image) => image.path);
    expect(a).toBe(`docs/images/cai-dat-${second.digest.slice(7, 19)}.png`);
    expect(b).toBe(`docs/images/cai-dat-${first.digest.slice(7, 19)}.png`);
    expect(draft.images[0]?.bytes).toBe(second.bytes);
    expect(draft.images[1]?.bytes).toBe(first.bytes);
    expect(draft.after).toBe(intro + `\r\n![Cài đặt](${a})\r\n\r\n![Cài đặt](${b})\r\n` + rest);
    expect(planReadmeImages(draft.after, [second, first]).after).toBe(draft.after);
    expect(planReadmeImages(intro + rest, [first, second]).images.map((image) => image.path)).toEqual([b, a]);
  });

  it("finds the gallery a README already has under the names people give it", () => {
    for (const heading of ["📸 Screenshots", "Preview", "Screenshots:", "Hình ảnh", "Ảnh minh hoạ", "🖼️ Xem trước"]) {
      const draft = planReadmeImages(`# Tool\n\n## ${heading}\n\n![Old](docs/images/old.png)\n\n## Use\n`, [first]);
      expect(draft.heading, heading).toBe(heading);
      expect(draft.images[0]?.path, heading).toMatch(/^docs\/images\//);
      expect(draft.after.match(/^## /gm), heading).toHaveLength(2);
    }
  });

  it("puts the pictures where they are seen, never into a folded part", () => {
    const folded = "<details>\n<summary>Old</summary>\n\n## Screenshots\n\n</details>\n\n";
    const draft = planReadmeImages("# Tool\n\n" + folded + "## Use\n", [first]);
    expect(draft.after.startsWith("# Tool\n\n" + folded + "## Screenshots\n\n![Cài đặt](")).toBe(true);
  });

  it("ends a folded part where it ends, also when it shows a command between three backticks on one line", () => {
    const folded = (command: string) => "<details>\n<summary>More</summary>\n\n```" + command + "```\n\n</details>\n\n";
    const readme = "# Tool\n\n" + folded("brew install tool") + "## Screenshots\n\n![Old](docs/images/old.png)\n\n" + folded("apt install tool") + "## Use\n";
    const draft = planReadmeImages(readme, [first]);
    expect(draft.images[0]?.path).toMatch(/^docs\/images\//);
    expect(draft.after.match(/^## .+/gm)).toEqual(["## Screenshots", "## Use"]);
  });

  it("starts a section of its own when the one an image stands in shares its name with another", () => {
    const readme = "# Tool\n\n## Usage\n\n![Old](images/old.png)\n\n## Usage\n\nMore.\n";
    expect(planReadmeImages(readme.replace("## Usage\n\nMore", "## Notes\n\nMore"), [first], "images/old.png").heading).toBe("Usage");
    expect(planReadmeImages(readme, [first], "images/old.png").heading).toBe("Screenshots");
  });

  it("ignores examples and unsafe or unrelated targets when finding a local convention", () => {
    const intro = "# Tool\n\n````md\n## Demo\n```\n![Old](gallery/old.png)\n````\n\n";
    const links = [
      "/assets/old.png", "//assets/old.png", "https://site/images/old.png", "C:/docs/images/old.png", "docs\\img\\old.png",
      "../assets/old.png", "images/../../assets/old.png", "docs/.private/old.png", "hooks/old.png", "images/%2f.png",
      "docs/images/old.png?token=1", "docs/images/old.png#top", "assets/old.png",
    ].map((path) => `![Old](${path})`).join("\n");
    const draft = planReadmeImages(intro + links + "\n\n## Usage", [first]);
    expect(draft.heading).toBe("Screenshots");
    expect(draft.images[0]?.path).toMatch(/^assets\/cai-dat-[a-f0-9]{12}\.png$/);
    expect(draft.after).toContain(links + "\n\n## Screenshots\n\n![Cài đặt](");
  });

  it("keeps file locations and Markdown syntax out of the image description and path", () => {
    const draft = planReadmeImages("", [
      { ...first, filename: "C:\\private\\secret.png" },
      { ...second, filename: "CON](x)\n![<script>\u202e.png" },
    ]);
    expect(draft.images.map((image) => image.alt)).toEqual(["Screenshot 1", "CON x script"]);
    expect(draft.images[0]?.path).toMatch(/^screenshot-[a-f0-9]{12}\.png$/);
    expect(draft.images[1]?.path).toMatch(/^con-x-script-[a-f0-9]{12}\.png$/);
    expect(draft.after.match(/!\[/g)).toHaveLength(2);
    expect(draft.after).not.toMatch(/private|secret|[<>\u202e]/);
  });

  it("uses portable distinct paths even for identical reserved names and an existing Screenshots section", () => {
    const readme = "## Demo\n![Logo](assets/icon.svg)\n\n## Screenshots\n![Guide](images/guide.png)";
    const draft = planReadmeImages(readme, [first, second].map((shot) => ({ ...shot, filename: "CON.png" })));
    const paths = draft.images.map((image) => image.path);
    expect(new Set(paths).size).toBe(2);
    for (const path of paths) expect(path).toMatch(/^images\/con-[a-f0-9]{12}\.png$/);
    expect(draft.after).toContain("## Screenshots\n\n![CON](images/");
  });

  it("falls back to the root when galleries and local folders disagree, and refuses duplicate writes", () => {
    const readme = "## Demo\n![Home](docs/home.png)\n\n## Gallery\n![Guide](images/guide.png)";
    const draft = planReadmeImages(readme, [first]);
    expect(draft.after).toMatch(/^## Screenshots\n\n!\[Cài đặt\]\(cai-dat-[a-f0-9]{12}\.png\)/);
    expect(planReadmeImages(draft.after, [first]).after).toBe(draft.after);
    expect(() => planReadmeImages("", [first, { ...first, filename: "Copy.png" }])).toThrow(/distinct/);
    expect(() => planReadmeImages("## Screenshots\n## screenshots", [first])).toThrow(/Multiple matching/);
    expect(() => planReadmeImages(draft.after, [first, second])).toThrow(/already in use/);
  });
});
