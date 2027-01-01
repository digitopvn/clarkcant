/**
 * Whether bytes are a Word document holding only what the document editor writes, and nothing that loads or runs when
 * the saved file is opened.
 *
 * A widget is untrusted code, and Word acts on what a document names: an attached template or a linked picture is
 * fetched from its address, a field can ask for one, and a macro part runs. So the zip is read through its central
 * directory and refused unless every byte of it belongs to a stored entry with a known name, and every XML part is read
 * strictly (`readStrictXml`) against the elements, relationships and content types `docx.js` writes. A new element
 * there has to be added here.
 */

import { crc32 } from "node:zlib";

import { readStrictXml, type XmlElement } from "./strict-xml.ts";

const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006";
const DRAWING = "http://schemas.openxmlformats.org/drawingml/2006";

/** The most entries a document may hold: the parts below and one picture for each chart. */
const MAX_ENTRIES = 2_000;

const MEDIA = /^word\/media\/chart[1-9]\d{0,3}\.png$/u;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const REQUIRED = ["[Content_Types].xml", "_rels/.rels", "word/document.xml"] as const;

/**
 * The entries of a zip in which nothing is left over: every entry stored as it is, its local header saying what the
 * central directory says, one after the other from the first byte, with no extra field, comment, repeated name or
 * bytes after the end. Undefined otherwise, since two readers could then see different files.
 */
function storedEntries(zip: Buffer): Map<string, Buffer> | undefined {
  const end = zip.length - 22;
  if (end < 0 || zip.readUInt32LE(end) !== 0x06054b50 || zip.readUInt16LE(end + 20) !== 0) return undefined;
  const total = zip.readUInt16LE(end + 10);
  const directory = zip.readUInt32LE(end + 16);
  const oneDisk = zip.readUInt16LE(end + 4) === 0 && zip.readUInt16LE(end + 6) === 0 && zip.readUInt16LE(end + 8) === total;
  if (!oneDisk || total === 0 || total > MAX_ENTRIES || directory + zip.readUInt32LE(end + 12) !== end) return undefined;

  const entries = new Map<string, Buffer>();
  let central = directory;
  let local = 0;
  for (let index = 0; index < total; index += 1) {
    if (central + 46 > end || zip.readUInt32LE(central) !== 0x02014b50) return undefined;
    // Version needed, flags, method, time, date, CRC, both sizes, name length and extra length, as both headers hold them.
    const common = zip.subarray(central + 6, central + 32);
    const flags = common.readUInt16LE(2);
    const size = common.readUInt32LE(14);
    const nameLength = common.readUInt16LE(22);
    const stored = common.readUInt16LE(4) === 0 && common.readUInt32LE(18) === size && common.readUInt16LE(24) === 0;
    // Only the flag that says names are UTF-8: no encryption, and no sizes told after the data.
    if (!stored || (flags !== 0 && flags !== 0x0800)) return undefined;
    // Comment length, disk number and both attribute fields.
    if (zip.subarray(central + 32, central + 42).some((byte) => byte !== 0)) return undefined;
    if (zip.readUInt32LE(central + 42) !== local || central + 46 + nameLength > end) return undefined;

    const name = zip.subarray(central + 46, central + 46 + nameLength);
    const data = local + 30 + nameLength;
    if (data + size > directory || zip.readUInt32LE(local) !== 0x04034b50) return undefined;
    if (!zip.subarray(local + 4, local + 30).equals(common) || !zip.subarray(local + 30, data).equals(name)) return undefined;
    const bytes = zip.subarray(data, data + size);
    const title = name.toString("latin1");
    if (crc32(bytes) !== common.readUInt32LE(10) || entries.has(title)) return undefined;
    entries.set(title, bytes);
    local = data + size;
    central += 46 + nameLength;
  }
  return central === end && local === directory ? entries : undefined;
}

/** Whether a part is UTF-8 XML under `root` whose every element `accept` takes. */
function part(bytes: Buffer, root: string, accept: (element: XmlElement) => boolean): boolean {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return false;
  }
  return readStrictXml(text, { comments: false }, (element) =>
    (element.parent === undefined ? element.name === root : element.name !== root) && accept(element),
  );
}

/** Whether every `xmlns` among the attributes binds a prefix to the namespace `namespaces` gives it. */
function declares(attributes: ReadonlyMap<string, string>, namespaces: Record<string, string>): boolean {
  return [...attributes].every(
    ([name, value]) => (name !== "xmlns" && !name.startsWith("xmlns:")) || (Object.hasOwn(namespaces, name) && namespaces[name] === value),
  );
}

/** Whether the attributes are exactly `wanted`. */
function exactly(attributes: ReadonlyMap<string, string>, wanted: Record<string, string>): boolean {
  const names = Object.keys(wanted);
  return attributes.size === names.length && names.every((name) => attributes.get(name) === wanted[name]);
}

const CONTENT_TYPES = `${PACKAGE}/content-types`;
const WORD_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml";
const DEFAULT_TYPES: readonly Record<string, string>[] = [
  { Extension: "rels", ContentType: "application/vnd.openxmlformats-package.relationships+xml" },
  { Extension: "xml", ContentType: "application/xml" },
  { Extension: "png", ContentType: "image/png" },
];
const OVERRIDE_TYPES: readonly Record<string, string>[] = [
  { PartName: "/word/document.xml", ContentType: `${WORD_TYPE}.document.main+xml` },
  { PartName: "/word/styles.xml", ContentType: `${WORD_TYPE}.styles+xml` },
  { PartName: "/word/numbering.xml", ContentType: `${WORD_TYPE}.numbering+xml` },
  { PartName: "/docProps/core.xml", ContentType: "application/vnd.openxmlformats-package.core-properties+xml" },
];

function contentTypes(bytes: Buffer): boolean {
  return part(bytes, "Types", ({ name, attributes, parent }) => {
    if (parent === undefined) return exactly(attributes, { xmlns: CONTENT_TYPES });
    if (parent !== "Types") return false;
    const allowed = name === "Default" ? DEFAULT_TYPES : name === "Override" ? OVERRIDE_TYPES : [];
    return allowed.some((wanted) => exactly(attributes, wanted));
  });
}

interface Relationship {
  type: string;
  target: RegExp;
}

const RELATIONSHIPS: Record<string, readonly Relationship[]> = {
  "_rels/.rels": [
    { type: `${OFFICE}/relationships/officeDocument`, target: /^word\/document\.xml$/u },
    { type: `${PACKAGE}/relationships/metadata/core-properties`, target: /^docProps\/core\.xml$/u },
  ],
  "word/_rels/document.xml.rels": [
    { type: `${OFFICE}/relationships/styles`, target: /^styles\.xml$/u },
    { type: `${OFFICE}/relationships/numbering`, target: /^numbering\.xml$/u },
    { type: `${OFFICE}/relationships/image`, target: /^media\/chart[1-9]\d{0,3}\.png$/u },
  ],
};

/** Each relationship is one of those listed, to a part inside the file: `TargetMode`, which can name an address, is refused. */
function relationships(bytes: Buffer, allowed: readonly Relationship[]): boolean {
  return part(bytes, "Relationships", ({ name, attributes, parent }) => {
    if (parent === undefined) return exactly(attributes, { xmlns: `${PACKAGE}/relationships` });
    if (parent !== "Relationships" || name !== "Relationship" || attributes.size !== 3) return false;
    const type = attributes.get("Type");
    const target = attributes.get("Target") ?? "";
    return /^[A-Za-z]\w*$/u.test(attributes.get("Id") ?? "") && allowed.some((entry) => entry.type === type && entry.target.test(target));
  });
}

const WORD_NAMESPACES: Record<string, string> = {
  "xmlns:w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  "xmlns:r": `${OFFICE}/relationships`,
  "xmlns:wp": `${DRAWING}/wordprocessingDrawing`,
  "xmlns:a": `${DRAWING}/main`,
  "xmlns:pic": `${DRAWING}/picture`,
};

const named = (prefix: string, names: string): string[] => names.split(" ").map((name) => `${prefix}:${name}`);

/** The elements of the document, its styles and its lists. No field, link, embedded object or template is among them. */
const WORD_ELEMENTS = new Set([
  ...named(
    "w",
    "document body p pPr pStyle numPr ilvl numId pBdr bottom r rPr rFonts b i color u t tbl tblPr tblStyle tblW tblGrid gridCol tr trPr tblHeader tc tcPr tcW shd drawing sectPr pgSz pgMar " +
      "styles docDefaults rPrDefault sz lang pPrDefault spacing style name basedOn next qFormat keepNext outlineLvl ind tblBorders top left right insideH insideV tblCellMar " +
      "numbering abstractNum lvl start numFmt lvlText lvlJc num abstractNumId lvlOverride startOverride",
  ),
  ...named("wp", "inline extent docPr"),
  ...named("a", "graphic graphicData blip stretch fillRect xfrm off ext prstGeom avLst"),
  ...named("pic", "pic nvPicPr cNvPr cNvPicPr blipFill spPr"),
]);

function wordPart(bytes: Buffer, root: string): boolean {
  return part(bytes, root, ({ name, attributes }) => {
    if (!WORD_ELEMENTS.has(name) || !declares(attributes, WORD_NAMESPACES)) return false;
    // The one reference these parts make is to a chart's picture, by its relationship.
    return [...attributes].every(([key, value]) => !key.startsWith("r:") || (key === "r:embed" && /^rIdImage\d+$/u.test(value)));
  });
}

const CORE_NAMESPACES: Record<string, string> = {
  "xmlns:cp": `${PACKAGE}/metadata/core-properties`,
  "xmlns:dc": "http://purl.org/dc/elements/1.1/",
};

const PARTS: Record<string, (bytes: Buffer) => boolean> = {
  "[Content_Types].xml": contentTypes,
  "_rels/.rels": (bytes) => relationships(bytes, RELATIONSHIPS["_rels/.rels"] ?? []),
  "word/_rels/document.xml.rels": (bytes) => relationships(bytes, RELATIONSHIPS["word/_rels/document.xml.rels"] ?? []),
  "docProps/core.xml": (bytes) =>
    part(bytes, "cp:coreProperties", ({ name, attributes }) =>
      (name === "cp:coreProperties" || name === "dc:title") && declares(attributes, CORE_NAMESPACES),
    ),
  "word/document.xml": (bytes) => wordPart(bytes, "w:document"),
  "word/styles.xml": (bytes) => wordPart(bytes, "w:styles"),
  "word/numbering.xml": (bytes) => wordPart(bytes, "w:numbering"),
};

export function isPlainDocx(bytes: Uint8Array): boolean {
  const entries = storedEntries(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  if (entries === undefined || !REQUIRED.every((name) => entries.has(name))) return false;
  return [...entries].every(([name, data]) => {
    if (MEDIA.test(name)) return data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
    return Object.hasOwn(PARTS, name) && PARTS[name]?.(data) === true;
  });
}
