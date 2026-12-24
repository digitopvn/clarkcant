/*
 * A PDF whose pages are pictures: each page holds one JPEG, which PDF stores as it is (DCTDecode), so no compressor or
 * library is needed. Sizes are in points.
 */

export function pdfOfJpegs(pages, width = 960, height = 540) {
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

  // The comment of high bytes tells a reader the file is binary.
  push("%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n");
  // Objects 1 and 2 are the catalog and the page tree; each page then takes three: page, drawing, picture.
  const first = 3;
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, `<< /Type /Pages /Count ${String(pages.length)} /Kids [${pages.map((_, index) => `${String(first + index * 3)} 0 R`).join(" ")}] >>`);
  pages.forEach((page, index) => {
    const number = first + index * 3;
    object(number, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${String(width)} ${String(height)}] /Resources << /XObject << /I ${String(number + 2)} 0 R >> >> /Contents ${String(number + 1)} 0 R >>`);
    const draw = `q ${String(width)} 0 0 ${String(height)} 0 0 cm /I Do Q`;
    object(number + 1, `<< /Length ${String(draw.length)} >>\nstream\n${draw}\nendstream`);
    object(
      number + 2,
      `<< /Type /XObject /Subtype /Image /Width ${String(page.width)} /Height ${String(page.height)} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${String(page.jpeg.byteLength)} >>\nstream\n`,
      page.jpeg,
      "\nendstream",
    );
  });
  const count = first + pages.length * 3;
  const table = length;
  push(`xref\n0 ${String(count)}\n0000000000 65535 f \n`);
  for (let number = 1; number < count; number += 1) push(`${String(offsets[number]).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size ${String(count)} /Root 1 0 R >>\nstartxref\n${String(table)}\n%%EOF\n`);

  const all = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return all;
}
