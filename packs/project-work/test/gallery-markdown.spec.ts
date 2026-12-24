import { describe, expect, it } from "vitest";

import { composeGalleryMarkdown } from "../src/gallery-markdown.ts";

const home = { path: "docs/images/site-home.webp", alt: "Home page" };
const guide = { path: "docs/images/guide_1.png", alt: "Installation guide" };
const images = "![Home page](docs/images/site-home.webp)\n\n![Installation guide](docs/images/guide_1.png)";

describe("README gallery composition", () => {
  it("retains the introduction, original table, heading style and following sections byte for byte", () => {
    const start = "\uFEFF# Tool\r\n\r\n[![Build](badge.svg)](ci/)  \r\n\r\n  ## DEMO  ##\r\n";
    const rest = "\r\n| Website | Quick start |\r\n|---|---|\r\n| ![Old](old.png) | Instructions |\r\n\r\n## Install\nDone";
    expect(composeGalleryMarkdown(start + rest, "Demo", [home, guide]))
      .toBe(start + "\r\n" + images.replaceAll("\n", "\r\n") + "\r\n" + rest);
  });

  it("places a new section after the introduction and before the first real H2", () => {
    const intro = "# Tool\n\n<!-- site -->\n\n````markdown\n## Demo\n```\n## Other\n````\n\n~~~text\n## Demo\n~~~~\n\n";
    const rest = "## [Docs](docs/)\n\n### Install\n\nRun it.\n";
    expect(composeGalleryMarkdown(intro + rest, "Demo", [home, guide])).toBe(intro + "## Demo\n\n" + images + "\n\n" + rest);
  });

  it("preserves a centered introduction and sponsor block, inserting only at a Markdown section", () => {
    const intro = [
      '\uFEFF<p align="center">', '  <br>', '  <a href="https://example.org" target="_blank" rel="noopener noreferrer">',
      '    <picture>', '      <source media="(prefers-color-scheme: dark)" srcset="https://example.org/logo.svg">',
      '      <img alt="Logo" src="https://example.org/logo.svg" height="60">', '    </picture>', '  </a>', '</p>', '',
      '<h1 align="center">', 'Tool', '</h1>', '<p align="center">', 'A description.', '<p>',
      '<p align="center">', '  <a href="https://example.org"><img src="https://example.org/badge?label=&x=1"></a>', '<p>', '',
      '<p align="center">', '<a href="https://example.org"><b>Contribute!</b></a> | <a href="guide">中文文档</a>', '</p>', '',
      '<h4 align="center">', '', '</h4>', '<br>', '<br>', '', '',
    ].join("\r\n");
    const rest = "## Features\n\n## Sponsors\n\n<p align='center'>\n  <img src='logo.svg' alt=\"Tool's sponsors\"/>\n</p>\n\n## Credits";
    const updated = composeGalleryMarkdown(intro + rest, "Demo", [home, guide]);
    expect(updated).toBe(intro + "## Demo\r\n\r\n" + images.replaceAll("\n", "\r\n") + "\r\n\r\n" + rest);
    expect(composeGalleryMarkdown(updated, "Demo", [home, guide])).toBe(updated);
    expect(() => composeGalleryMarkdown(updated.replace("logo.svg' alt", "./docs/images/guide_1.png' alt"), "Demo", [home, guide]))
      .toThrow(/already in use/);
  });

  it("refuses ambiguous, active or oversized decorations without interpreting markup in code fences", () => {
    const start = '<p align="center">';
    for (const input of [
      start, start + "\n## Demo\n</p>", start + "\n\n## Demo\n\n</p>", start + "\n<p>",
      start + "\nDemo\n----\n</p>", start + "\n- Setup\n</p>", start + "</p>\n\u00a0\n## Demo",
      "<!-- ok -->" + start + "</p>", start + "<picture><a href='page'></a></picture></p>",
      start + "\n~~~\n</p>\n~~~", start + "\n<!--\n</p>\n-->", "<!--\n" + start + "</p>\n-->",
      start + '<a href="doc"></p></a>', 'Text\n' + start + '</p>', start + '</p>\n## Demo',
      start + '<img src="image.png" onerror="alert(1)"></p>', start + '<img src="a" src="b"></p>',
      start + '<a href="javascript:alert(1)">Click</a></p>', start + '<img src="data:image/svg+xml,abc"></p>',
      start + '<script>alert(1)</script></p>', start + '<style>img{display:none}</style></p>',
      '<p align="center" style="display:none">Title</p>', start + "a".repeat(17_000) + "</p>", "<br>\n".repeat(129),
    ]) expect(() => composeGalleryMarkdown(input, "Demo", [guide]), input.slice(0, 80)).toThrow();
    const code = "```html\n" + start + "\n## Demo\n</p>\n```\n\n";
    expect(composeGalleryMarkdown(code + "## Use", "Demo", [home, guide])).toBe(code + "## Demo\n\n" + images + "\n\n## Use");
  });

  it("excludes the separating blank line from the decoration limit", () => {
    const intro = "<br>\n".repeat(128) + "\n";
    expect(composeGalleryMarkdown(intro + "## Use", "Demo", [home, guide])).toBe(intro + "## Demo\n\n" + images + "\n\n## Use");
  });

  it("respects a missing final newline and adds spacing around adjacent content", () => {
    expect(composeGalleryMarkdown("# Tool", "Demo", [home, guide])).toBe("# Tool\n\n## Demo\n\n" + images);
    expect(composeGalleryMarkdown("## Demo\nText\n", "Demo", [home, guide])).toBe("## Demo\n\n" + images + "\n\nText\n");
    expect(composeGalleryMarkdown("## Demo\n", "Demo", [home, guide])).toBe("## Demo\n\n" + images + "\n");
  });

  it("recognizes paths despite edits to descriptions and leaves human changes intact", () => {
    const initial = composeGalleryMarkdown("# Tool\n\n## Install\n", "Demo", [home, guide]);
    const edited = initial.replace("Home page", "A preview of docs/images/site-home.webp").replace("## Install", "New note.\n\n## Install");
    expect(composeGalleryMarkdown(edited, "Demo", [home, { ...guide, alt: "Another guide" }])).toBe(edited);
  });

  it("preserves Unicode and displays Markdown formatting characters literally in descriptions", () => {
    const shots = [{ ...guide, alt: "Cấu hình: a_b & **x**" }];
    const edited = composeGalleryMarkdown("", "Ảnh chụp", shots);
    expect(edited).toBe("## Ảnh chụp\n\n![Cấu hình: a&#95;b &#38; &#42;&#42;x&#42;&#42;](docs/images/guide_1.png)");
    expect(composeGalleryMarkdown(edited, "Ảnh chụp", shots)).toBe(edited);
  });

  it("refuses ambiguous or malformed blocks", () => {
    for (const input of [
      "## Demo\n## demo ##", "Demo\n----", "~~~txt\n## Demo\n```", "    text\r## Demo",
      "<!--\n## Demo\n-->", "<pre>\n## Demo\n</pre>", "---\n## Demo\n---", "binary\0data",
    ]) expect(() => composeGalleryMarkdown(input, "Demo", [home])).toThrow();
  });

  it("refuses partial, repeated, misplaced and ambiguous image references", () => {
    for (const input of [
      "## Demo\n\n![Site](docs/images/site-home.webp)", "## Demo\n\n" + images + "\n\n" + images,
      "## Demo\n\n## Other\n\n" + images, "## Demo\n\n```md\n" + images + "\n```",
      "[guide]: ./docs/images/guide_1.png", "![Site](docs/images/SITE-home.webp)",
      "![Site](././docs/images/site-home.webp)", "![Site](other/../docs/images/site-home.webp)",
    ]) expect(() => composeGalleryMarkdown(input, "Demo", [home, guide])).toThrow(/already in use/);
  });

  it("rejects path traversal, external destinations, Markdown injection and case aliases", () => {
    expect(() => composeGalleryMarkdown("", "Demo", [])).toThrow();
    expect(() => composeGalleryMarkdown("", "Demo", [home, { ...home, path: home.path.toUpperCase() }])).toThrow();
    for (const path of [
      "../file.png", "a/../file.png", "/file.png", "a//file.png", "a/./file.png", "a\\file.png", "C:/file.png", ".git/file.png",
      "https://host/image.png", "a.svg", "a.png?x", "a.png)\n![hidden](b.png", "a%29.png", "a b.png",
    ]) expect(() => composeGalleryMarkdown("", "Demo", [{ path, alt: "Site" }])).toThrow();
  });

  it("rejects headings and descriptions that could introduce new Markdown or hidden content", () => {
    for (const text of ["", "  ", "A\n## Heading", "A\u2028more", "A\u202emore", "A](url)", "<script>", "escape\\"]) {
      expect(() => composeGalleryMarkdown("", text, [home])).toThrow();
      expect(() => composeGalleryMarkdown("", "Demo", [{ ...home, alt: text }])).toThrow();
    }
  });
});

describe("a newer picture of a page", () => {
  const picture = (page: string, id: string, folder = "docs/images/") =>
    ({ path: `${folder}${page}-${id}.png`, alt: page.replace("-", " ") });
  const line = ({ path, alt }: { path: string; alt: string }) => `![${alt}](${path})`;
  const [before, after] = ["0123456789ab", "ba9876543210"] as const;
  const readme = (...lines: string[]) => `# Tool\r\n\r\n## Screenshots\r\n\r\n${lines.join("\r\n\r\n")}\r\n\r\n## Install\r\n`;

  it("takes the line of the earlier picture of that page, wherever the file was, and leaves the rest", () => {
    const old = [line(picture("website-homepage", before, "assets/")), "![Mine](docs/images/mine.png)", line(picture("website-pricing", before))];
    const fresh = [picture("website-homepage", after), picture("website-pricing", after)];
    expect(composeGalleryMarkdown(readme(...old), "Screenshots", fresh))
      .toBe(readme(line(fresh[0]!), old[1]!, line(fresh[1]!)));
  });

  it("adds the pages the README does not show yet", () => {
    const home = picture("website-homepage", after);
    const guide = picture("website-guide", after);
    expect(composeGalleryMarkdown(readme(line(picture("website-homepage", before))), "Screenshots", [home, guide]))
      .toBe(readme(line(guide), line(home)));
  });

  it("never takes a line a person wrote or reworded, or one inside an example", () => {
    const home = picture("website-homepage", after);
    for (const kept of [
      `![The shop on a quiet day](docs/images/website-homepage-${before}.png)`,
      "![website homepage](docs/images/website-homepage.png)",
      `\`\`\`\r\n${line(picture("website-homepage", before))}\r\n\`\`\``,
    ]) {
      expect(composeGalleryMarkdown(readme(kept), "Screenshots", [home])).toBe(readme(line(home), kept));
    }
  });
});
