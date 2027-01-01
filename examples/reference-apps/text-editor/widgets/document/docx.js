/*
 * The document as a Word file: the same blocks the editor draws, as Word's own headings, lists, tables and runs, so it
 * stays text there that can be searched and edited. A chart goes in as its picture followed by the table it draws.
 */

import { inlineParts, itemsOf, plainBlock, tableRows } from "./blocks.js";
import { chartRows, isChartBlock } from "./table-data.js";
import { zipOf } from "./zip.js";

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const PACKAGE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
/** English Metric Units, the unit of a drawing's size, in one point. */
const EMU_PER_POINT = 12700;

/** Text as XML holds it: escaped, and without control characters, which XML cannot carry and the node refuses. */
const xml = (value) =>
  String(value)
    .replace(/[^\t\n\r\x20-\x7E\xA0-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "")
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;");

function run(text, style = {}) {
  const properties = [
    style.code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>' : "",
    style.bold ? "<w:b/>" : "",
    style.italic ? "<w:i/>" : "",
    style.link ? '<w:color w:val="1D4ED8"/><w:u w:val="single"/>' : "",
  ].join("");
  return `<w:r>${properties === "" ? "" : `<w:rPr>${properties}</w:rPr>`}<w:t xml:space="preserve">${xml(text)}</w:t></w:r>`;
}

/** A line's bold, italic, code and links as runs. A link keeps its address beside its words. */
function runs(text, base = {}) {
  return inlineParts(text)
    .map((part) => {
      if (part.type === "link") return run(part.text, { ...base, link: true }) + (part.href === part.text ? "" : run(` (${part.href})`, base));
      return run(part.text, { ...base, ...(part.type === "text" ? {} : { [part.type]: true }) });
    })
    .join("");
}

const paragraph = (content, style, extra = "") =>
  `<w:p>${style === undefined && extra === "" ? "" : `<w:pPr>${style === undefined ? "" : `<w:pStyle w:val="${style}"/>`}${extra}</w:pPr>`}${content}</w:p>`;

function table(rows) {
  const columns = Math.max(1, ...rows.map((row) => row.length));
  const width = Math.floor(9000 / columns);
  const cell = (text, header) =>
    `<w:tc><w:tcPr><w:tcW w:w="${String(width)}" w:type="dxa"/>${header ? '<w:shd w:val="clear" w:color="auto" w:fill="EEEEF2"/>' : ""}</w:tcPr>${paragraph(runs(text, header ? { bold: true } : {}), "Cell")}</w:tc>`;
  const line = (row, header) =>
    `<w:tr>${header ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${Array.from({ length: columns }, (_, at) => cell(row[at] ?? "", header)).join("")}</w:tr>`;
  return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="5000" w:type="pct"/></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${String(width)}"/>`.repeat(columns)}</w:tblGrid>${rows.map((row, index) => line(row, index === 0)).join("")}</w:tbl>${paragraph("")}`;
}

function picture(id, image, title) {
  const cx = Math.round(image.width * EMU_PER_POINT);
  const cy = Math.round(image.height * EMU_PER_POINT);
  return paragraph(
    `<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="${String(cx)}" cy="${String(cy)}"/><wp:docPr id="${String(id)}" name="Chart ${String(id)}" descr="${xml(title)}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${String(id)}" name="chart${String(id)}.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImage${String(id)}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${String(cx)}" cy="${String(cy)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`,
  );
}

function styles(language) {
  const style = (id, name, run_, paragraph_ = "") =>
    `<w:style w:type="paragraph"${id === "Normal" ? ' w:default="1"' : ""} w:styleId="${id}"><w:name w:val="${name}"/>${id === "Normal" ? "" : '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/>'}<w:qFormat/><w:pPr>${paragraph_}</w:pPr><w:rPr>${run_}</w:rPr></w:style>`;
  const heading = (level, size) =>
    style(`Heading${String(level)}`, `heading ${String(level)}`, `<w:b/><w:sz w:val="${String(size)}"/>`, `<w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="${String(level - 1)}"/>`);
  const border = (side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="B4B4BE"/>`;
  return `${HEAD}<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:lang w:val="${language}"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>${style("Normal", "Normal", "")}${style("Title", "Title", '<w:b/><w:sz w:val="44"/>', '<w:spacing w:after="240"/>')}${heading(1, 32)}${heading(2, 28)}${heading(3, 24)}${style("Quote", "Quote", '<w:i/><w:color w:val="52525B"/>', '<w:ind w:left="567"/>')}${style("Code", "Code", '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="19"/>', '<w:spacing w:after="0"/><w:shd w:val="clear" w:color="auto" w:fill="F4F4F5"/>')}${style("ListParagraph", "List Paragraph", "", '<w:spacing w:after="60"/>')}${style("Cell", "Cell", "", '<w:spacing w:after="0"/>')}<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(border).join("")}</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style></w:styles>`;
}

/** One list definition for bullets and one for numbers; each numbered list starts again at one. */
function numbering(numberedLists) {
  const level = (format, text) =>
    `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>`;
  const lists = Array.from(
    { length: numberedLists },
    (_, at) => `<w:num w:numId="${String(at + 2)}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`,
  ).join("");
  return `${HEAD}<w:numbering ${W}><w:abstractNum w:abstractNumId="0">${level("bullet", "•")}</w:abstractNum><w:abstractNum w:abstractNumId="1">${level("decimal", "%1.")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${lists}</w:numbering>`;
}

/**
 * The file's bytes. `chartImage(rows)` answers `{ png, width, height }` in points for a chart block, or nothing, and
 * then only its table goes in.
 */
export function docxOf({ title, blocks, locale, chartImage }) {
  const images = [];
  let numberedLists = 0;
  const listItem = (item, id) => paragraph(runs(item), "ListParagraph", `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${String(id)}"/></w:numPr>`);
  const draw = (entry) => {
    if (isChartBlock(entry)) {
      const rows = chartRows(entry);
      const image = chartImage?.(rows);
      let drawn = "";
      if (image !== undefined) {
        images.push(image);
        drawn = picture(images.length, image, rows[0]?.join(", ") ?? "");
      }
      return drawn + table(rows);
    }
    switch (entry.type) {
      case "heading":
        return paragraph(runs(entry.source.replace(/^#{1,6}\s+/u, "")), `Heading${String(Math.min(entry.level, 3))}`);
      case "bullets":
        return itemsOf(entry).map((item) => listItem(item, 1)).join("");
      case "numbers": {
        numberedLists += 1;
        const id = numberedLists + 1;
        return itemsOf(entry).map((item) => listItem(item, id)).join("");
      }
      case "quote":
        return paragraph(runs(itemsOf(entry).join(" ")), "Quote");
      case "table":
        return table(tableRows(entry));
      case "code":
        return plainBlock(entry).split("\n").map((line) => paragraph(run(line), "Code")).join("") + paragraph("");
      case "rule":
        return paragraph("", undefined, '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="B4B4BE"/></w:pBdr>');
      default:
        return paragraph(runs(entry.source.split("\n").join(" ")));
    }
  };

  const content = blocks.map(draw).join("");
  const titled = blocks[0]?.type === "heading" && plainBlock(blocks[0]) === title ? "" : paragraph(run(title), "Title");
  const document = `${HEAD}<w:document ${W}><w:body>${titled}${content}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`;

  const part = (name, type) => `<Override PartName="/${name}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`;
  const types = `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>${part("word/document.xml", "wordprocessingml.document.main")}${part("word/styles.xml", "wordprocessingml.styles")}${part("word/numbering.xml", "wordprocessingml.numbering")}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`;
  const relationships = (items) =>
    `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`).join("")}</Relationships>`;
  const core = `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xml(title)}</dc:title></cp:coreProperties>`;

  return zipOf([
    { name: "[Content_Types].xml", data: types },
    {
      name: "_rels/.rels",
      data: relationships([
        ["rId1", `${PACKAGE_REL}/officeDocument`, "word/document.xml"],
        ["rId2", "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties", "docProps/core.xml"],
      ]),
    },
    { name: "docProps/core.xml", data: core },
    { name: "word/document.xml", data: document },
    { name: "word/styles.xml", data: styles(locale === "vi" ? "vi-VN" : "en-GB") },
    { name: "word/numbering.xml", data: numbering(numberedLists) },
    {
      name: "word/_rels/document.xml.rels",
      data: relationships([
        ["rIdStyles", `${PACKAGE_REL}/styles`, "styles.xml"],
        ["rIdNumbering", `${PACKAGE_REL}/numbering`, "numbering.xml"],
        ...images.map((_, at) => [`rIdImage${String(at + 1)}`, `${PACKAGE_REL}/image`, `media/chart${String(at + 1)}.png`]),
      ]),
    },
    ...images.map((image, at) => ({ name: `word/media/chart${String(at + 1)}.png`, data: image.png })),
  ]);
}
