import { inflateSync, crc32 } from "node:zlib";

import { describe, expect, it } from "vitest";

import { parseBlocks } from "../widgets/document/blocks.js";
import { docxOf } from "../widgets/document/docx.js";
import { layoutDocument, PAGE } from "../widgets/document/page-layout.js";
import { pdfOfPages } from "../widgets/document/pdf.js";
import { asChartSource, chartOf, chartRows, EMBED_LIMITS, numberOf, parseDelimited, tableMarkdown } from "../widgets/document/table-data.js";
import { zipOf } from "../widgets/document/zip.js";

const SOURCE = [
  "# Kế hoạch ra mắt",
  "",
  "Bản beta đến **nhóm thử** ngày 28/12 ở <Đà Lạt> & Hà Nội.",
  "",
  "- Khoá tính năng",
  "- Ra mắt",
  "",
  "| Mốc | Ngày |",
  "|---|---|",
  "| Đóng băng | 24/12 |",
  "",
  "```chart",
  "| Nhà cung cấp | Chi phí |",
  "|---|---|",
  "| Gemini | 412,60 |",
  "| DeepSeek | 96,30 |",
  "```",
].join("\n");
const BLOCKS = parseBlocks(SOURCE);

/** A text measure as regular as a typewriter, so the layout's lines do not depend on a font. */
const measure = (text: string, font: { size: number }) => [...text].length * font.size * 0.5;

/** The stored entries of a ZIP, read from its local headers, each checked against its CRC. */
function entriesOf(bytes: Uint8Array): Map<string, Buffer> {
  const zip = Buffer.from(bytes);
  const found = new Map<string, Buffer>();
  let at = 0;
  while (zip.readUInt32LE(at) === 0x04034b50) {
    const size = zip.readUInt32LE(at + 18);
    const nameLength = zip.readUInt16LE(at + 26);
    const extra = zip.readUInt16LE(at + 28);
    const name = zip.subarray(at + 30, at + 30 + nameLength).toString("utf8");
    const data = zip.subarray(at + 30 + nameLength + extra, at + 30 + nameLength + extra + size);
    expect(crc32(data)).toBe(zip.readUInt32LE(at + 14));
    found.set(name, data);
    at += 30 + nameLength + extra + size;
  }
  expect(zip.readUInt32LE(at)).toBe(0x02014b50);
  return found;
}

/** The invisible text of a PDF, read back through the font's own map from glyph to character. */
function textLayer(pdf: Buffer): string {
  const raw = pdf.toString("latin1");
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/gu)].map((match) => {
    const bytes = Buffer.from(match[1]!, "latin1");
    try {
      return inflateSync(bytes).toString("latin1");
    } catch {
      return match[1]!;
    }
  });
  const characters = new Map<string, string>();
  for (const stream of streams) {
    for (const [, glyph, unicode] of stream.matchAll(/<([0-9A-F]{4})> <((?:[0-9A-F]{4})+)>/gu)) {
      characters.set(glyph!, String.fromCharCode(...unicode!.match(/.{4}/gu)!.map((hex) => Number.parseInt(hex, 16))));
    }
  }
  return streams
    .flatMap((stream) => [...stream.matchAll(/<([0-9A-F]+)> Tj/gu)])
    .map((match) => match[1]!.match(/.{4}/gu)!.map((glyph) => characters.get(glyph) ?? "").join(""))
    .join(" ");
}

describe("a sheet copied into a document", () => {
  it("reads quoted cells, and writes them as a table that says when it was cut", () => {
    expect(parseDelimited('a,"b,c","d ""e""\nf"\r\n1,2,3\n', ",")).toEqual([
      ["a", "b,c", 'd "e"\nf'],
      ["1", "2", "3"],
    ]);
    const wide = [Array.from({ length: EMBED_LIMITS.columns + 1 }, (_, n) => `c${n}`)];
    expect(tableMarkdown(wide)?.cut).toBe(true);
    // The document's table reader knows no escapes, so a bar inside a cell is written as its full-width form.
    expect(tableMarkdown([["a|b"], ["x\ny"]])?.markdown).toBe("| a\uff5cb |\n| --- |\n| x y |");
    expect(tableMarkdown([])).toBeUndefined();
  });

  it("reads figures the way the document's language writes them", () => {
    expect(numberOf("412,60", "vi")).toBeCloseTo(412.6);
    expect(numberOf("1.234,5", "vi")).toBeCloseTo(1234.5);
    expect(numberOf("1,234.5", "en")).toBeCloseTo(1234.5);
    expect(numberOf("24/12", "vi")).toBeUndefined();
  });

  it("charts a table that has figures, and keeps the table it came from", () => {
    const rows = [
      ["Nhà cung cấp", "Chi phí"],
      ["Gemini", "412,60"],
    ];
    expect(chartOf(rows, "vi")?.points).toEqual([{ label: "Gemini", value: 412.6, text: "412,60" }]);
    const chart = parseBlocks(asChartSource("| Nhà cung cấp | Chi phí |\n|---|---|\n| Gemini | 412,60 |"))[0]!;
    expect(chartRows(chart)).toEqual(rows);
  });
});

describe("a Word file of the document", () => {
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = entriesOf(docxOf({ title: "Kế hoạch ra mắt", blocks: BLOCKS, locale: "vi", chartImage: () => ({ png, width: 400, height: 80 }) }));

  it("holds the parts a reader needs, with the chart's picture", () => {
    expect([...parts.keys()]).toEqual(expect.arrayContaining(["[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/styles.xml", "word/media/chart1.png"]));
    expect(parts.get("word/media/chart1.png")).toEqual(Buffer.from(png));
  });

  it("writes the text as text, escaped, in Vietnamese", () => {
    const body = parts.get("word/document.xml")!.toString("utf8");
    expect(body).toContain("&lt;Đà Lạt&gt; &amp; Hà Nội");
    expect(body).toContain("Đóng băng");
    expect(body).toContain("412,60");
    expect(body).not.toContain("<Đà Lạt>");
  });

  it("names its entries so a ZIP reader takes them as UTF-8", () => {
    expect(Buffer.from(zipOf([{ name: "à.txt", data: new Uint8Array() }])).readUInt16LE(6) & 0x0800).toBe(0x0800);
  });
});

describe("a PDF of the document", () => {
  const pages = layoutDocument({ title: "Kế hoạch ra mắt", blocks: BLOCKS, locale: "vi", measure });
  const picture = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const pdf = Buffer.from(pdfOfPages(pages.map((page) => ({ jpeg: picture, width: 1190, height: 1684, words: page.words })), PAGE));

  it("is well formed: every offset in its table points at the object it names", () => {
    expect(pdf.subarray(0, 8).toString()).toMatch(/^%PDF-1\.\d$/u);
    const raw = pdf.toString("latin1");
    const xref = Number(/startxref\n(\d+)/u.exec(raw)![1]);
    const table = raw.slice(xref).split("\n");
    expect(table[0]).toBe("xref");
    const count = Number(table[1]!.split(" ")[1]);
    for (let number = 1; number < count; number += 1) {
      const offset = Number(table[2 + number]!.split(" ")[0]);
      expect(raw.slice(offset, offset + 12).startsWith(`${number} 0 obj`)).toBe(true);
    }
  });

  it("keeps every word selectable, the table's cells and the chart's figures with them", () => {
    const words = textLayer(pdf);
    for (const part of ["Kế hoạch ra mắt", "nhóm thử", "Đà Lạt", "Khoá tính năng", "Đóng băng", "24/12", "Gemini", "412,60", "96,30"]) {
      expect(words).toContain(part);
    }
  });

  it("starts a new page when one is full", () => {
    const long = parseBlocks(Array.from({ length: 120 }, (_, n) => `Đoạn ${n} của một tài liệu dài.`).join("\n\n"));
    const many = layoutDocument({ title: "Dài", blocks: long, locale: "vi", measure });
    expect(many.length).toBeGreaterThan(1);
    expect(many.flatMap((page) => page.words).map((word: { text: string }) => word.text).join(" ")).toContain("Đoạn 119");
  });
});
