/*
 * The document as a PDF or a Word file, made in this frame from the text on screen: the browser measures and paints it,
 * so what a PDF shows is what the person reads here.
 */

import { docxOf } from "./docx.js";
import { chartOps, fontOf, layoutDocument, PAGE, paint } from "./page-layout.js";
import { pdfOfPages } from "./pdf.js";

/** More pages than this would not fit in one file the node holds. */
export const MAX_PDF_PAGES = 100;
const SCALE = 2;

function surface(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width * SCALE);
  canvas.height = Math.ceil(height * SCALE);
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.scale(SCALE, SCALE);
  return { canvas, context };
}

function bytesOf(canvas, type) {
  const data = canvas.toDataURL(type, 0.9);
  if (!data.startsWith(`data:${type}`)) throw new Error("the page could not be drawn");
  return Uint8Array.from(window.atob(data.slice(data.indexOf(",") + 1)), (char) => char.charCodeAt(0));
}

function measurer() {
  const context = document.createElement("canvas").getContext("2d");
  return (text, font) => {
    context.font = fontOf(font);
    return context.measureText(text).width;
  };
}

/** The PDF's bytes, or nothing when the document has more pages than one export holds. */
export function pdfBytes({ title, blocks, locale }) {
  const pages = layoutDocument({ title, blocks, locale, measure: measurer() });
  if (pages.length > MAX_PDF_PAGES) return undefined;
  return pdfOfPages(
    pages.map((page) => {
      const { canvas, context } = surface(PAGE.width, PAGE.height);
      paint(context, page.ops);
      return { jpeg: bytesOf(canvas, "image/jpeg"), width: canvas.width, height: canvas.height, words: page.words };
    }),
    PAGE,
  );
}

export function docxBytes({ title, blocks, locale }) {
  const measure = measurer();
  return docxOf({
    title,
    blocks,
    locale,
    chartImage: (rows) => {
      const width = 440;
      const chart = chartOps(rows, locale, width, measure);
      if (chart === undefined) return undefined;
      const { canvas, context } = surface(width, chart.height);
      paint(context, chart.ops);
      return { png: bytesOf(canvas, "image/png"), width, height: chart.height };
    },
  });
}
