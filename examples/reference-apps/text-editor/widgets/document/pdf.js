/*
 * A PDF of the document: each page is a picture of it, painted by the browser, so every script reads as it does on
 * screen, with the same words laid over it as invisible text a reader can select, search and copy. The text needs no
 * letter shapes, so its font holds none: it only says which characters stand where.
 */

import { concatBytes } from "./zip.js";

/** Every glyph of the text layer is this wide, in thousandths of the size; a line is stretched to its drawn width. */
const ADVANCE = 500;

const u16 = (value) => [(value >>> 8) & 0xff, value & 0xff];
const u32 = (value) => [...u16(value >>> 16), ...u16(value & 0xffff)];

/** The smallest TrueType font a reader accepts: two glyphs, neither with a shape. */
function blankFont() {
  const tables = {
    glyf: [],
    head: [...u32(0x00010000), ...u32(0x00010000), ...u32(0), ...u32(0x5f0f3cf5), ...u16(0x0009), ...u16(1000), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u16(0), ...u16(0), ...u16(ADVANCE), ...u16(1000), ...u16(0), ...u16(8), ...u16(2), ...u16(0), ...u16(0)],
    hhea: [...u32(0x00010000), ...u16(800), ...u16(0x10000 - 200), ...u16(0), ...u16(ADVANCE), ...u16(0), ...u16(0), ...u16(ADVANCE), ...u16(1), ...u16(0), ...u16(0), ...u32(0), ...u32(0), ...u16(0), ...u16(2)],
    hmtx: [...u16(ADVANCE), ...u16(0), ...u16(ADVANCE), ...u16(0)],
    loca: [...u16(0), ...u16(0), ...u16(0)],
    // Version 1: two glyphs, one zone, and no points, functions or components.
    maxp: [...u32(0x00010000), ...[2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0].flatMap(u16)],
  };
  const names = Object.keys(tables);
  const padded = (bytes) => [...bytes, ...Array.from({ length: (4 - (bytes.length % 4)) % 4 }, () => 0)];
  const sum = (bytes) => {
    const all = padded(bytes);
    let total = 0;
    for (let at = 0; at < all.length; at += 4) total = (total + ((all[at] << 24) | (all[at + 1] << 16) | (all[at + 2] << 8) | all[at + 3])) >>> 0;
    return total;
  };
  let offset = 12 + names.length * 16;
  const directory = [];
  const body = [];
  for (const name of names) {
    directory.push(...[...name].map((char) => char.charCodeAt(0)), ...u32(sum(tables[name])), ...u32(offset), ...u32(tables[name].length));
    body.push(...padded(tables[name]));
    offset += padded(tables[name]).length;
  }
  return new Uint8Array([...u32(0x00010000), ...u16(names.length), ...u16(64), ...u16(2), ...u16(names.length * 16 - 64), ...directory, ...body]);
}

const hex4 = (value) => value.toString(16).padStart(4, "0").toUpperCase();

const utf16Hex = (char) => Array.from({ length: char.length }, (_, at) => hex4(char.charCodeAt(at))).join("");

/** Which character each code of the text layer stands for. */
function toUnicode(characters) {
  const entries = characters.map((char, at) => `<${hex4(at + 1)}> <${utf16Hex(char)}>`);
  const blocks = [];
  for (let at = 0; at < entries.length; at += 100) {
    const part = entries.slice(at, at + 100);
    blocks.push(`${String(part.length)} beginbfchar\n${part.join("\n")}\nendbfchar`);
  }
  return `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange\n${blocks.join("\n")}\nendcmap CMapName currentdict /CMap defineresource pop end end`;
}

/**
 * `pages` are `{ jpeg, width, height, words }`: the page's picture, its size in pixels, and its lines of text as
 * `{ x, y, size, width, text }` in points from the top left, `y` the baseline. `size` is the page's in points.
 */
export function pdfOfPages(pages, size = { width: 595, height: 842 }) {
  const encoder = new globalThis.TextEncoder();
  const chunks = [];
  const offsets = [];
  let length = 0;
  const push = (part) => {
    const bytes = typeof part === "string" ? encoder.encode(part) : part;
    chunks.push(bytes);
    length += bytes.byteLength;
  };
  const object = (number, ...parts) => {
    offsets[number] = length;
    push(`${String(number)} 0 obj\n`);
    for (const part of parts) push(part);
    push("\nendobj\n");
  };
  const stream = (number, dictionary, data) => {
    const bytes = typeof data === "string" ? encoder.encode(data) : data;
    object(number, `<< ${dictionary}/Length ${String(bytes.byteLength)} >>\nstream\n`, bytes, "\nendstream");
  };

  const characters = [];
  const codes = new Map();
  const codeOf = (char) => {
    let code = codes.get(char);
    if (code === undefined) {
      characters.push(char);
      code = characters.length;
      codes.set(char, code);
    }
    return code;
  };
  const layers = pages.map((page) =>
    page.words
      .map((line) => {
        const chars = [...line.text.replace(/\u00a0/gu, " ").normalize("NFC")];
        const natural = (chars.length * ADVANCE * line.size) / 1000;
        const stretch = natural > 0 ? (line.width / natural) * 100 : 100;
        return `/F ${line.size.toFixed(2)} Tf ${stretch.toFixed(2)} Tz 1 0 0 1 ${line.x.toFixed(2)} ${(size.height - line.y).toFixed(2)} Tm <${chars.map((char) => hex4(codeOf(char))).join("")}> Tj`;
      })
      .join("\n"),
  );

  // The comment of high bytes tells a reader the file is binary.
  push("%PDF-1.5\n");
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  // 1 the catalog, 2 the page tree, 3 to 8 the text layer's font; each page then takes three: page, drawing, picture.
  const first = 9;
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, `<< /Type /Pages /Count ${String(pages.length)} /Kids [${pages.map((_, index) => `${String(first + index * 3)} 0 R`).join(" ")}] >>`);
  object(3, "<< /Type /Font /Subtype /Type0 /BaseFont /TextLayer /Encoding /Identity-H /DescendantFonts [4 0 R] /ToUnicode 6 0 R >>");
  object(4, `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /TextLayer /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 5 0 R /DW ${String(ADVANCE)} /CIDToGIDMap 8 0 R >>`);
  object(5, "<< /Type /FontDescriptor /FontName /TextLayer /Flags 4 /FontBBox [0 0 500 1000] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 7 0 R >>");
  stream(6, "", toUnicode(characters));
  const font = blankFont();
  stream(7, `/Length1 ${String(font.byteLength)} `, font);
  // Every code draws the second, empty glyph.
  stream(8, "", new Uint8Array((characters.length + 1) * 2).map((_, at) => (at % 2 === 1 && at > 1 ? 1 : 0)));
  pages.forEach((page, index) => {
    const number = first + index * 3;
    object(number, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${String(size.width)} ${String(size.height)}] /Resources << /XObject << /I ${String(number + 2)} 0 R >> /Font << /F 3 0 R >> >> /Contents ${String(number + 1)} 0 R >>`);
    const text = layers[index] === "" ? "" : `\nBT 3 Tr\n${layers[index]}\nET`;
    stream(number + 1, "", `q ${String(size.width)} 0 0 ${String(size.height)} 0 0 cm /I Do Q${text}`);
    stream(number + 2, `/Type /XObject /Subtype /Image /Width ${String(page.width)} /Height ${String(page.height)} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode `, page.jpeg);
  });
  const count = first + pages.length * 3;
  const table = length;
  push(`xref\n0 ${String(count)}\n0000000000 65535 f \n`);
  for (let number = 1; number < count; number += 1) push(`${String(offsets[number]).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size ${String(count)} /Root 1 0 R >>\nstartxref\n${String(table)}\n%%EOF\n`);
  return concatBytes(chunks);
}
