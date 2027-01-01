import { crc32 } from "node:zlib";

import { describe, expect, it } from "vitest";

import { DOCX_MIME_TYPE } from "@clarkcant/contracts";

import { parseBlocks } from "../../../examples/reference-apps/text-editor/widgets/document/blocks.js";
import { docxOf } from "../../../examples/reference-apps/text-editor/widgets/document/docx.js";
import { sniffArtifactType } from "../src/blobs.ts";

/**
 * The two kinds of file a widget makes only to be saved are opened outside ClarkCant, by a browser or by Word. Each case
 * here is one way such a file could run or load something there, or could read differently to that program than to the
 * check.
 */

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const takes = (mime: string, content: Uint8Array): boolean => sniffArtifactType(content, mime).ok;

/* --------------------------------------------------------------- SVG */

const SVG = "image/svg+xml";
const NS = 'xmlns="http://www.w3.org/2000/svg"';
const ESC = String.fromCharCode(0x1b);
/** Past the first kilobyte, which is as far as the text sniff looks for control characters. */
const FAR = "-".padEnd(1100, " x");
const drawing = (inside: string, before = "", root = ""): string => `${before}<svg ${NS}${root}>${inside}</svg>`;
const rect = (attributes: string): string => drawing(`<rect ${attributes}/>`);

describe("an SVG a widget saves", () => {
  it.each([
    ["colours, transforms and references to itself", rect(`fill="rgb(1, 2, 3)" stroke="HSL(0 50% 50%)" transform="translate(1 2) rotate(45) matrix(1 0 0 1 0 0)"`)],
    ["a local url, quoted or not", rect(`fill="url(#a)" stroke="url(&quot;#b&quot;)" mask="url( '#c' )" clip-path="url(&apos;#d&apos;)"`)],
    ["a UTF-8 declaration in any case", drawing("", `<?xml version="1.0" encoding="utf-8" standalone="no"?>\n`)],
    ["a byte order mark and comments", drawing("<!-- a <script> in a comment -->", '\uFEFF<?xml version="1.0"?><!-- ok -->')],
    ["words that only talk about markup", drawing('<text font-family="\'A\', sans-serif">&lt;script&gt; image-set( &#233; Đà Lạt\t\r\n</text>')],
  ])("takes %s", (_, source) => {
    expect(takes(SVG, bytes(source))).toBe(true);
  });

  it("reads a very long value at once, since the widget chooses its length", () => {
    const long = "a".repeat(400_000);
    const started = performance.now();
    expect(takes(SVG, bytes(rect(`id="${long}"`)))).toBe(true);
    expect(takes(SVG, bytes(rect(`id="${long}("`)))).toBe(false);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  // A pattern that reads by code point keeps a step for every character of such a file, and runs out of stack.
  it("reads long runs in a file with letters outside Latin-1", () => {
    const long = (unit: string): string => unit.repeat(3_000_000);
    for (const inside of [`<path d="${long("M 1")}"/>`, `<text>${long("abc")}</text>`, `<!--${long("abc")}-->`, `<rect${long("   ")}/>`]) {
      expect(takes(SVG, bytes(drawing(`<title>ệ</title>${inside}`)))).toBe(true);
    }
    // A name no drawing has is read to its end and refused.
    expect(takes(SVG, bytes(drawing(`<title>ệ</title><g${long("abc")}/>`)))).toBe(false);
  });

  it("reads a long url in such a file", () => {
    const value = `url(${" ".repeat(8_400_000)}#a)`;
    expect(takes(SVG, bytes(drawing(`<title>ệ</title><rect fill="${value}"/>`)))).toBe(true);
  });

  it("reads each reference once", () => {
    expect(takes(SVG, bytes(rect(`fill="url(&amp;quot;x)"`)))).toBe(false);
    expect(takes(SVG, bytes(rect(`id="&amp;lt;a&gt;"`)))).toBe(true);
  });

  it("refuses a tag with more attributes than an editor writes, without running out of stack", () => {
    const many = (count: number): Uint8Array => bytes(rect(Array.from({ length: count }, (_, at) => `data-a${at}=""`).join(" ")));
    expect(takes(SVG, many(1_000))).toBe(true);
    expect(takes(SVG, many(1_001))).toBe(false);
    expect(takes(SVG, many(600_000))).toBe(false);
  });

  it.each([
    // The declared encoding is honoured by what opens the file: here ESC ( B ends a "comment" the check still sees.
    ["ISO-2022-JP hiding a script", `<?xml version="1.0" encoding="ISO-2022-JP"?><svg ${NS}><!--${FAR}-${ESC}(B-><script>alert(1)</script><!-- --></svg>`],
    ["UTF-7", drawing("<title>+ADw-script+AD4-</title>", `<?xml version="1.0" encoding="UTF-7"?>`)],
    ["a UTF-16 declaration", drawing("", `<?xml version="1.0" encoding="UTF-16"?>`)],
    ["a Latin-1 declaration", drawing("", `<?xml version='1.0' encoding='ISO-8859-1'?>`)],
    ["a second encoding after UTF-8", drawing("", `<?xml version="1.0" encoding="UTF-8" encoding="ISO-2022-JP"?>`)],
    ["a declaration after white space", drawing("", ` <?xml version="1.0"?>`)],
    ["a style sheet instruction", drawing("", `<?xml-stylesheet href="http://127.0.0.1/a.css"?>`)],
    ["an instruction inside", drawing(`<?xml version="1.0" encoding="ISO-2022-JP"?>`)],
    ["an escape character far into the file", drawing(`<!--${FAR}${ESC}(B-->`)],
    ["a NUL far into the file", drawing(`<!--${FAR}\u0000-->`)],
    ["a form feed", drawing(`<title>${FAR}\f</title>`)],
    ["a delete character", drawing(`<title>\u007f</title>`)],
    ["a C1 control", drawing(`<title>\u009b</title>`)],
    ["a document type with an address", drawing("", `<!DOCTYPE svg SYSTEM "http://127.0.0.1/a.dtd">`)],
    ["a CDATA section", drawing("<title><![CDATA[x]]></title>")],
    ["a script under a prefix", drawing(`<x:script xmlns:x="http://www.w3.org/2000/svg">x()</x:script>`)],
    ["another namespace for the xlink prefix", drawing("", "", ' xmlns:xlink="http://www.w3.org/1999/xhtml"')],
    ["an entity of its own", rect('fill="&x;"')],
    ["a character reference spelling a function", rect('fill="u&#x72;l(http://127.0.0.1/a)"')],
    ["a character reference spelling a bracket", rect('mask="image-set&#40;&apos;http://127.0.0.1/a&apos; 1x)"')],
    ["a CSS escape", rect(`mask="\\69mage-set('http://127.0.0.1/a' 1x)"`)],
    ["image-set", rect(`mask="image-set('http://127.0.0.1/a' 1x)"`)],
    ["image-set in a cursor", rect(`cursor="image-set('http://127.0.0.1/a' 1x), auto"`)],
    ["-webkit-image-set in capitals", rect(`mask="-WEBKIT-IMAGE-SET('http://127.0.0.1/a' 1x)"`)],
    ["image-set with an entity quote", rect('mask="image-set(&quot;http://127.0.0.1/a&quot; 1x)"')],
    ["image-set after an allowed function", rect(`mask="url(#a), image-set('http://127.0.0.1/a' 1x)"`)],
    ["cross-fade", rect(`mask="cross-fade('http://127.0.0.1/a', url(#a), 50%)"`)],
    ["image()", rect(`mask="image('http://127.0.0.1/a')"`)],
    ["src()", rect(`filter="src('http://127.0.0.1/a')"`)],
    ["a variable with a fallback", rect(`mask="var(--a, 'http://127.0.0.1/a')"`)],
    ["a comment before the bracket", rect(`mask="image-set/**/('http://127.0.0.1/a' 1x)"`)],
    ["a new line before the bracket", rect(`mask="image-set\n('http://127.0.0.1/a' 1x)"`)],
    ["a url elsewhere, quoted", rect('fill="url( &quot;http://127.0.0.1/a&quot; )"')],
    ["a second url elsewhere", rect('fill="url(#a) URL(http://127.0.0.1/a)"')],
    ["an href elsewhere", drawing('<use href="&#x23;a"/>')],
    ["an href elsewhere under a prefix", drawing('<use xlink:href="http://127.0.0.1/a.svg#b"/>', "", ' xmlns:xlink="http://www.w3.org/1999/xlink"')],
    ["a space XML does not read as one", drawing(`<rect\u00a0onload="x()"/>`)],
    ["a repeated attribute", rect('fill="red" fill="url(#a)"')],
    ["a tag closed by another name", `<svg ${NS}><g></svg></g>`],
    ["words outside the root", `${drawing("")}x`],
  ])("refuses %s", (_, source) => {
    expect(takes(SVG, bytes(source))).toBe(false);
  });
});

/* -------------------------------------------------------------- Word */

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const SOURCE = [
  "# Một",
  "## Hai",
  "### Ba",
  "#### Bốn",
  "**đậm** *nghiêng* `mã` [liên kết](https://example.com/?a=1&b=\"2\") <http://example.com> thường\u0007",
  "- a\n- b",
  "1. một\n2. hai",
  "Đoạn giữa.",
  "1. lại từ một",
  "> trích",
  "| Nhà | Chi phí |\n|---|---|\n| A | 1 |",
  "```\nmã <b> & thô\n```",
  "```chart\n| Nhà | Chi phí |\n|---|---|\n| A | 1 |\n```",
  "---",
].join("\n\n");

const made = docxOf({ title: "Tất cả <các> khối \u0085", blocks: parseBlocks(SOURCE), locale: "vi", chartImage: () => ({ png: PNG, width: 40, height: 20 }) }) as Uint8Array;

type Entry = { name: string; data: Uint8Array | string };
type Said = { name?: string; method?: number | undefined; flags?: number | undefined; crc?: number | undefined; size?: number };
type Twist = {
  /** What the local header says, where it differs from the central directory. */
  local?: Said;
  method?: number;
  flags?: number;
  crc?: number;
  extra?: number;
  centralExtra?: number;
  /** Bytes put before this entry's local header. */
  gap?: number;
  /** Written to the file and left out of the directory. */
  hidden?: boolean;
};

const le = (size: 2 | 4, value: number): number[] => Array.from({ length: size }, (_, at) => (value >>> (8 * at)) & 0xff);

/** A stored zip, each entry as asked. */
function zip(entries: readonly (Entry & Twist)[], tail: number[] = [], comment = 0): Uint8Array {
  const out: number[] = [];
  const central: number[] = [];
  let listed = 0;
  for (const entry of entries) {
    const data = typeof entry.data === "string" ? bytes(entry.data) : entry.data;
    out.push(...Array<number>(entry.gap ?? 0).fill(0));
    const offset = out.length;
    const common = (name: string, say: Said, extra: number): number[] => [
      ...le(2, 20),
      ...le(2, say.flags ?? 0x0800),
      ...le(2, say.method ?? 0),
      ...le(2, 0),
      ...le(2, 0x21),
      ...le(4, say.crc ?? crc32(data)),
      ...le(4, say.size ?? data.length),
      ...le(4, say.size ?? data.length),
      ...le(2, bytes(name).length),
      ...le(2, extra),
    ];
    const said = { flags: entry.flags, method: entry.method, crc: entry.crc };
    const localName = entry.local?.name ?? entry.name;
    out.push(...le(4, 0x04034b50), ...common(localName, { ...said, ...entry.local }, entry.extra ?? 0));
    out.push(...bytes(localName), ...Array<number>(entry.extra ?? 0).fill(0), ...data);
    if (entry.hidden === true) continue;
    listed += 1;
    central.push(...le(4, 0x02014b50), ...le(2, 20), ...common(entry.name, said, entry.centralExtra ?? 0));
    central.push(...le(2, 0), ...le(2, 0), ...le(2, 0), ...le(4, 0), ...le(4, offset), ...bytes(entry.name));
    central.push(...Array<number>(entry.centralExtra ?? 0).fill(0));
  }
  const directory = out.length;
  out.push(...central, ...le(4, 0x06054b50), ...le(2, 0), ...le(2, 0), ...le(2, listed), ...le(2, listed));
  out.push(...le(4, central.length), ...le(4, directory), ...le(2, comment), ...tail);
  return Uint8Array.from(out);
}

/** The parts of the editor's own file, read back so each case changes one thing about a document that passes. */
function partsOf(docx: Uint8Array): Entry[] {
  const file = Buffer.from(docx);
  const parts: Entry[] = [];
  let at = 0;
  while (file.readUInt32LE(at) === 0x04034b50) {
    const size = file.readUInt32LE(at + 18);
    const nameLength = file.readUInt16LE(at + 26);
    const name = file.subarray(at + 30, at + 30 + nameLength).toString("utf8");
    parts.push({ name, data: Uint8Array.from(file.subarray(at + 30 + nameLength, at + 30 + nameLength + size)) });
    at += 30 + nameLength + size;
  }
  return parts;
}

const PARTS = partsOf(made);
const textOf = (name: string): string => new TextDecoder().decode(PARTS.find((part) => part.name === name)?.data as Uint8Array);
/** The parts with one of them written again. */
const withText = (name: string, change: (text: string) => string): Entry[] => {
  const next = change(textOf(name));
  expect(next, `${name} was changed`).not.toBe(textOf(name));
  return PARTS.map((part) => (part.name === name ? { name, data: next } : part));
};
const inBody = (markup: string): Entry[] => withText("word/document.xml", (text) => text.replace("<w:body>", `<w:body>${markup}`));
const inRels = (markup: string): Entry[] => withText("word/_rels/document.xml.rels", (text) => text.replace("</Relationships>", `${markup}</Relationships>`));
const plus = (name: string, data = "x"): Entry[] => [...PARTS, { name, data }];
const twisted = (twist: Twist, name = "word/document.xml"): Uint8Array => zip(PARTS.map((part) => (part.name === name ? { ...part, ...twist } : part)));

const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

describe("a Word document a widget saves", () => {
  it("is what the document editor writes, with every kind of block", () => {
    expect(PARTS.map((part) => part.name)).toContain("word/media/chart1.png");
    expect(takes(DOCX_MIME_TYPE, made)).toBe(true);
    // The same parts through this file's own zip writer, so the cases below differ from a passing file by one thing.
    expect(takes(DOCX_MIME_TYPE, zip(PARTS))).toBe(true);
  });

  it.each<[string, () => Entry[]]>([
    ["a macro project", () => plus("word/vbaProject.bin")],
    ["a settings part", () => plus("word/settings.xml", "<w:settings/>")],
    ["another relationships part", () => plus("word/_rels/settings.xml.rels")],
    ["a name in another case", () => plus("Word/Document.xml")],
    ["a path that climbs", () => plus("word/media/../vbaProject.bin")],
    ["the same name twice", () => [...PARTS, PARTS.find((part) => part.name === "word/document.xml") as Entry]],
    ["a missing main part", () => PARTS.filter((part) => part.name !== "word/document.xml")],
    ["an archive that only mentions the names", () => [{ name: "payload.exe", data: "[Content_Types].xml word/document.xml" }]],
    ["a picture that is not a PNG", () => PARTS.map((part) => (part.name === "word/media/chart1.png" ? { ...part, data: "MZ" } : part))],
    ["an external relationship", () => inRels(`<Relationship Id="rId9" Type="${OFFICE}/attachedTemplate" Target="http://127.0.0.1/a.dotm" TargetMode="External"/>`)],
    ["a picture fetched from an address", () => inRels(`<Relationship Id="rId9" Type="${OFFICE}/image" Target="http://127.0.0.1/a.png"/>`)],
    ["an external target on a listed one", () => withText("word/_rels/document.xml.rels", (text) => text.replace('Target="styles.xml"', 'Target="styles.xml" TargetMode="External"'))],
    ["an address spelled in character references", () => inRels(`<Relationship Id="rId9" Type="${OFFICE}/image" Target="&#104;ttp://127.0.0.1/a.png"/>`)],
    ["a template in the package relationships", () => withText("_rels/.rels", (text) => text.replace('Target="word/document.xml"', 'Target="http://127.0.0.1/a"'))],
    ["a field instruction", () => inBody("<w:p><w:r><w:instrText>INCLUDEPICTURE \"http://127.0.0.1/a\"</w:instrText></w:r></w:p>")],
    ["a simple field", () => inBody('<w:p><w:fldSimple w:instr="DDEAUTO a b"/></w:p>')],
    ["a field character", () => inBody('<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p>')],
    ["a field under another prefix", () => inBody(`<x:instrText xmlns:x="${W}">DDEAUTO</x:instrText>`)],
    ["a prefix bound to something else", () => inBody('<w:p xmlns:w="urn:other"/>')],
    ["a default namespace", () => inBody(`<w:p xmlns="${W}"/>`)],
    ["an imported chunk", () => inBody('<w:altChunk r:id="rIdStyles"/>')],
    ["a linked picture", () => withText("word/document.xml", (text) => text.replace(/r:embed=/u, "r:link="))],
    ["another encoding", () => withText("word/document.xml", (text) => text.replace('encoding="UTF-8"', 'encoding="UTF-7"'))],
    ["a document type", () => withText("word/document.xml", (text) => text.replace("<w:document", '<!DOCTYPE w:document SYSTEM "http://127.0.0.1/a"><w:document'))],
    ["a CDATA section", () => inBody("<w:t><![CDATA[x]]></w:t>")],
    ["a comment", () => inBody("<!-- x -->")],
    ["an escape character", () => inBody(`<w:t>${ESC}</w:t>`)],
    ["a part in UTF-16", () => PARTS.map((part) => (part.name === "word/document.xml" ? { ...part, data: Buffer.from(`\uFEFF${textOf(part.name)}`, "utf16le") } : part))],
    ["a second root", () => withText("word/styles.xml", (text) => `${text}<w:styles/>`)],
    ["a macro-enabled main part", () => withText("[Content_Types].xml", (text) => text.replace("wordprocessingml.document.main+xml", "ms-word.document.macroEnabled.main+xml"))],
    ["a content type for a macro", () => withText("[Content_Types].xml", (text) => text.replace("</Types>", '<Default Extension="bin" ContentType="application/vnd.ms-office.vbaProject"/></Types>'))],
    ["another element in the properties", () => withText("docProps/core.xml", (text) => text.replace("</cp:coreProperties>", "<cp:template>x</cp:template></cp:coreProperties>"))],
  ])("refuses %s", (_, parts) => {
    expect(takes(DOCX_MIME_TYPE, zip(parts()))).toBe(false);
  });

  it.each<[string, () => Uint8Array]>([
    ["a local header naming another file", () => twisted({ local: { name: "word/vbaProject.b" } })],
    ["a local header with another method", () => twisted({ local: { method: 8 } })],
    ["a local header with another size", () => twisted({ local: { size: 1 } })],
    ["a local header with another checksum", () => twisted({ local: { crc: 1 } })],
    ["a compressed entry", () => twisted({ method: 8 })],
    ["sizes told after the data", () => twisted({ flags: 0x0808 })],
    ["an encrypted entry", () => twisted({ flags: 0x0801 })],
    ["a wrong checksum", () => twisted({ crc: 1 })],
    ["an extra field in the local header", () => twisted({ extra: 4 })],
    ["an extra field in the directory", () => twisted({ centralExtra: 4 })],
    ["bytes before the first entry", () => twisted({ gap: 8 }, "[Content_Types].xml")],
    ["bytes between entries", () => twisted({ gap: 8 })],
    ["an entry the directory leaves out", () => zip([...PARTS, { name: "word/vbaProject.bin", data: "x", hidden: true }])],
    ["bytes after the end", () => zip(PARTS, [0])],
    ["a second archive after the end", () => Uint8Array.from([...zip(PARTS), ...zip([{ name: "payload.exe", data: "x" }])])],
    ["an archive comment", () => zip(PARTS, [0x21], 1)],
    ["an archive with nothing in it", () => zip([])],
    ["a cut-off file", () => made.subarray(0, made.length - 1)],
    ["a zip signature alone", () => bytes("PK\u0003\u0004 [Content_Types].xml word/document.xml")],
  ])("refuses %s", (_, file) => {
    expect(takes(DOCX_MIME_TYPE, file())).toBe(false);
  });
});
