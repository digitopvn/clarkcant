import { expect, it } from "vitest";

import { readmeGalleryLines } from "../src/readme-gallery-lines.ts";

const logo = '    <td width="120" align="center"><a href="https://example.org" target="_blank"><img alt="Logo" src="logo.png" width="80" /></a></td>';
const name = '    <td><strong><a href="https://example.org">Example</a></strong></td>';
const description = "    <td>Our long-time partner.</td>";
const row = ["  <tr>", logo, name, description, "  </tr>"].join("\n");
const table = ["<table>", row, "", row, "</table>"].join("\n");
const picture = [
  '<p align="center">', '  <a href="https://example.org"><picture>',
  '    <source srcset="dark.svg" media="(prefers-color-scheme: dark)" height="42px" alt="A logo" />',
  '    <img src="light.svg" height="42px" alt="A logo" />', "  </picture></a>", "</p>",
].join("\n");

it.each([["sponsor rows", table], ["picture heights", picture]])("keeps the original lines of %s separate from Markdown", (_, block) => {
  const markdown = "\uFEFF# Project\r\n\r\n" + block.replaceAll("\n", "\r\n") + "\r\n\r\n## Next\r\n";
  const { bom, lines, kinds } = readmeGalleryLines(markdown);
  expect(bom + lines.join("")).toBe(markdown);
  expect(kinds).toEqual(["markdown", "markdown", ...block.split("\n").map(() => "decoration"), "markdown", "markdown"]);
});

it("only allows blank lines between complete sponsor rows", () => {
  const compact = ["<table>", row, row, "</table>"].join("\n");
  expect(readmeGalleryLines(compact).kinds.every((kind) => kind === "decoration")).toBe(true);
  for (const line of ["<table>", "  <tr>", logo, name, description]) {
    expect(() => readmeGalleryLines(compact.replace(line, line + "\n"))).toThrow();
  }
  expect(() => readmeGalleryLines(compact.replace("</table>", "\n</table>"))).toThrow();
});

it("refuses incomplete rows, data tables, active attributes and ambiguous Markdown boundaries", () => {
  for (const input of [
    "<table>\n</table>", "<table>\n<tr>\n<td>Revenue</td>\n</tr>\n</table>",
    table.replace("</tr>", ""), table.replace("</td>", ""), table.replace("</table>", ""),
    table.replace("<tr>", "<tr hidden>"), table.replace('align="center"', 'align="right"'),
    table.replace('width="80"', 'width="0"'), table.replace('width="120"', 'width="12345"'),
    table.replace("logo.png", "javascript:alert(1)"), table.replace("<img ", '<img onerror="run()" '),
    table.replace("<td>", '<td style="display:none">'), table.replace("<strong>", '<strong id="hidden">'),
    table.replace(name, logo), table.replace(description, "<td>## Usage</td>"),
    table.replace(description, "<td>![Shot](demo.png)</td>"), table.replace(name, "<table>\n" + row + "\n</table>"),
    table.replace("\n\n", "\n## Demo\n"), "Text\n" + table, table + "\n## Next",
    table.replace("partner", "x".repeat(16_384)), "<table>\n" + (row + "\n").repeat(26) + "</table>",
  ]) expect(() => readmeGalleryLines(input), input.slice(0, 160)).toThrow();
});

it("limits pixel heights to positive integers and keeps source attributes restricted to pictures", () => {
  for (const value of ["0px", "000px", "10000px", "-1px", "1.5px", "50%", "1em", "1px 2px"]) {
    expect(() => readmeGalleryLines(picture.replace("42px", value)), value).toThrow();
    expect(() => readmeGalleryLines(picture.replace('src="light.svg" height="42px"', `src="light.svg" height="${value}"`)), value).toThrow();
  }
  for (const invalid of [
    picture.replace("alt=", 'alt="other" alt='), picture.replace("A logo", "<img>"),
    picture.replace('<source ', '<source width="42px" '), picture.replace("<picture>", "").replace("</picture>", ""),
    picture.replace("dark.svg", "data:text/html,bad"), picture.replace("srcset=", 'onload="run()" srcset='),
  ]) expect(() => readmeGalleryLines(invalid)).toThrow();
});
