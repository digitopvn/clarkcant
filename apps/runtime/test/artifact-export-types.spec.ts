import { describe, expect, it } from "vitest";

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
