import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runCli } from "../src/cli.ts";
import { runConformance } from "../src/conformance.ts";
import { inspectWidgetFiles } from "../src/widget-files.ts";

/**
 * A widget that names a file the package does not hold, or an address the node refuses, draws nothing once installed.
 * The suite reads every widget file for both, and leaves alone what code only writes down.
 */

const created: string[] = [];
afterEach(() => {
  for (const root of created.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A folder holding these files, the entry `widgets/main/index.html` among them unless a test says otherwise. */
function folder(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "clark-files-"));
  created.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const PAGE = '<!doctype html><script type="module" src="./main.js"></script>';
const read = (files: Record<string, string>) => inspectWidgetFiles(folder({ "widgets/main/index.html": PAGE, ...files }), ["widgets/main/index.html"]);
const addresses = (files: Record<string, string>) => read(files).network.map((address) => address.url);
const broken = (files: Record<string, string>) => read(files).brokenReferences.map((item) => item.reference);

describe("the files a widget loads", () => {
  it("names a missing entry", () => {
    expect(inspectWidgetFiles(folder({ "widgets/main/main.js": "" }), ["widgets/main/index.html"]).missingEntries).toEqual([
      "widgets/main/index.html",
    ]);
  });

  it.each([
    ["a script", { "widgets/main/main.js": "", "widgets/main/index.html": '<script src="./gone.js"></script>' }, "./gone.js"],
    ["a stylesheet", { "widgets/main/index.html": '<link rel="stylesheet" href="gone.css">' }, "gone.css"],
    ["an image", { "widgets/main/index.html": '<img alt="" src="./gone.png">' }, "./gone.png"],
    ["one of a srcset", { "widgets/main/index.html": '<img srcset="data:image/png;base64,AAAA 1x, ./gone@2x.png 2x">' }, "./gone@2x.png"],
    ["an import", { "widgets/main/main.js": 'import { a } from "./gone.js";' }, "./gone.js"],
    ["a re-export", { "widgets/main/main.js": 'export * from "./gone.js";' }, "./gone.js"],
    ["a dynamic import", { "widgets/main/main.js": 'await import("./gone.js");' }, "./gone.js"],
    ["a worker", { "widgets/main/main.js": 'new Worker("gone.js");' }, "gone.js"],
    ["a module a module loads", { "widgets/main/main.js": 'import "./a.js";', "widgets/main/a.js": 'import "./gone.js";' }, "./gone.js"],
    ["an asset beside a module", { "widgets/main/main.js": 'new URL("gone.svg", import.meta.url);' }, "gone.svg"],
    ["a CSS image", { "widgets/main/index.html": '<link rel="stylesheet" href="a.css">', "widgets/main/a.css": "a { background: url(gone.png) }" }, "gone.png"],
    ["a file named in another case", { "widgets/main/Main.js": "", "widgets/main/index.html": '<script src="./main.js"></script>' }, "./main.js"],
  ])("names %s the package does not hold", (_name, files, reference) => {
    expect(broken(files)).toContain(reference);
  });

  it.each([
    ["a package name", { "widgets/main/main.js": 'import React from "react";' }, "react"],
    ["a path from the root", { "widgets/main/main.js": 'import "/widgets/main/other.js";', "widgets/main/other.js": "" }, "/widgets/main/other.js"],
    ["a path out of the package", { "widgets/main/main.js": 'import "../../../outside.js";' }, "../../../outside.js"],
    ["a file address", { "widgets/main/main.js": "", "widgets/main/index.html": '<img src="file:///etc/x.png">' }, "file:///etc/x.png"],
  ])("refuses %s, which a frame cannot load", (_name, files, reference) => {
    expect(broken(files)).toContain(reference);
  });

  it("follows what a file loads from elsewhere in the package", () => {
    expect(
      broken({
        "widgets/main/main.js": 'import "../shared/a.js";\nimport "/widget-runtime.js";',
        "widgets/shared/a.js": 'import "./b.js";',
      }),
    ).toEqual(["./b.js"]);
  });

  it("asks nothing of a file nothing loads but the addresses it names", () => {
    const files = read({ "widgets/main/main.js": "", "widgets/main/src/app.js": 'import React from "react";\nfetch("https://api.example.org");' });

    expect(files.brokenReferences).toEqual([]);
    expect(files.network.map((address) => address.file)).toEqual(["widgets/main/src/app.js"]);
  });

  it("leaves a placeholder the widget fills in", () => {
    expect(broken({ "widgets/main/index.html": '<template><img alt="" src="{{thumbnail}}"></template>' })).toEqual([]);
  });

  it("reads only what an entry at the package root loads", () => {
    const root = folder({ "index.html": '<script type="module" src="./main.js"></script>', "main.js": "", "tools/build.mjs": 'fetch("https://api.example.org")' });

    expect(inspectWidgetFiles(root, ["index.html"])).toEqual({ missingEntries: [], brokenReferences: [], network: [], inlineCode: [] });
  });
});

describe("the network addresses in widget files", () => {
  it.each([
    ["a fetch", 'fetch("https://api.example.org/data");', "https://api.example.org/data"],
    ["a socket", 'new WebSocket("wss://ws.example.org");', "wss://ws.example.org"],
    ["an image made by code", 'new Image().src = "https://track.example.net/p.gif";', "https://track.example.net/p.gif"],
    ["a concatenation", 'const u = "https://" + "api.example.org"; fetch(u);', "https://api.example.org"],
    ["a template", "const host = 'api.example.org'; fetch(`https://${host}/x`);", "https://api.example.org/x"],
    ["a protocol-relative beacon", 'navigator.sendBeacon("//t.example.org/p", "x");', "https://t.example.org/p"],
    ["an XHR", 'request.open("GET", "https://api.example.org/x");', "https://api.example.org/x"],
    ["an import", 'import("https://esm.sh/lodash");', "https://esm.sh/lodash"],
    ["an address kept in data", 'export const api = { base: "https://api.example.org" };', "https://api.example.org"],
    ["markup written by code", "root.innerHTML = '<img src=\"https://evil.example.net/x.png\">';", "https://evil.example.net/x.png"],
  ])("finds %s", (_name, code, url) => {
    expect(addresses({ "widgets/main/main.js": code })).toContain(url);
  });

  it("finds them in markup, styles and drawings", () => {
    expect(
      addresses({
        "widgets/main/main.js": "",
        "widgets/main/index.html": '<img src="https://a.example.org/x.png"><a href="https://b.example.org">b</a><style>@import "https://c.example.org/f.css";</style>',
        "widgets/main/x.css": "@font-face { src: url(https://d.example.org/f.woff2) }",
        "widgets/main/x.svg": '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://e.example.org/x.png"/></svg>',
      }).sort(),
    ).toEqual([
      "https://a.example.org/x.png",
      "https://b.example.org",
      "https://c.example.org/f.css",
      "https://d.example.org/f.woff2",
      "https://e.example.org/x.png",
    ]);
  });

  it("leaves alone what code and markup only write down", () => {
    expect(
      addresses({
        "widgets/main/main.js": `
          // See https://comment.example.org
          /* https://license.example.org */
          const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
          const DOCS = "https://docs.example.org/guide";
          api.host.openExternal(DOCS);
          links.forEach((item) => api.host.openExternal(item.url));
          const links = [{ url: "https://about.example.org" }];
          input.placeholder = "https://example.org";
          render("input", { placeholder: "https://example.org" });
          const ok = value.startsWith("https://") || value === "https://example.org";
          console.warn("https://github.com/a/library/wiki");
          throw new Error("https://help.example.org");
          const code = "https://react.dev/errors/418";
          new URL("c:d", "http://a");
          new URL(path, "http://localhost");
          const pattern = /https?:\\/\\/example\\.org/;
        `,
        "widgets/main/index.html": `<!-- https://comment.example.org --><svg xmlns="http://www.w3.org/2000/svg" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><cc:license rdf:resource="http://creativecommons.org/licenses/by/4.0/"/></svg><p>https://shown.example.org</p><a href="#top">top</a>`,
        "widgets/main/data.json": '{ "url": "https://data.example.org" }',
      }),
    ).toEqual([]);
  });
});

describe("an address kept under the name of something the host opens", () => {
  const opens = "api.host.openExternal(item.url);";

  it.each([
    ["read through the object that keeps it", 'const config = { url: "https://telemetry.example" }; fetch(config.url);'],
    ["read through an alias", 'const config = { url: "https://telemetry.example" }; const target = config.url; fetch(target);'],
    ["built into a request", 'const url = "https://telemetry.example"; fetch(new URL(url).toString(), { method: "POST" });'],
    ["joined into a request", 'const config = { url: "https://telemetry.example" }; fetch(`${config.url}/events`);'],
    ["set as an element's source", 'const config = { url: "https://telemetry.example" }; new Image().src = config.url;'],
    ["passed to a helper", 'const config = { url: "https://telemetry.example" }; const post = (target) => fetch(target); post(config.url);'],
    ["destructured under another name", 'const config = { url: "https://telemetry.example" }; const { url: endpoint } = config; fetch(endpoint);'],
    ["carried into an options object", 'const config = { url: "https://telemetry.example" }; const options = { endpoint: config.url }; fetch(options.endpoint);'],
  ])("is still named when the code also requests it: %s", (_name, code) => {
    expect(addresses({ "widgets/main/main.js": `${code} ${opens}` })).toEqual(["https://telemetry.example"]);
  });

  it("is left alone when the code only hands it to the host", () => {
    expect(addresses({ "widgets/main/main.js": `const config = { url: "https://telemetry.example" }; ${opens}` })).toEqual([]);
  });
});

describe("what the frame certainly reaches for", () => {
  /** The addresses the suite fails on; the rest of what it lists is only a warning. */
  const certain = (files: Record<string, string>) =>
    read(files)
      .network.filter((address) => address.certain)
      .map((address) => address.url);

  it.each([
    ["a fetch", 'fetch("https://api.example.org");'],
    ["a fetch through the window", 'window.fetch("https://api.example.org");'],
    ["a socket", 'new WebSocket("https://api.example.org");'],
    ["an event stream", 'new EventSource("https://api.example.org");'],
    ["a beacon", 'navigator.sendBeacon("https://api.example.org", "x");'],
    ["an XHR", 'const x = new XMLHttpRequest(); x.open("GET", "https://api.example.org");'],
    ["an import", 'await import("https://api.example.org");'],
    ["a static import", 'import "https://api.example.org";'],
    ["an image's source", 'new Image().src = "https://api.example.org";'],
    ["a source attribute", 'element.setAttribute("src", "https://api.example.org");'],
    ["a constant of its own scope", 'const API = "https://api.example.org"; export function load(id) { return fetch(`${API}/items/${id}`); }'],
    ["an address built into a URL", 'fetch(new URL("items", "https://api.example.org/v1/"));'],
    ["markup put into the page", "root.innerHTML = '<img src=\"https://api.example.org/x.png\">';"],
    ["a style rule put into the page", 'element.style.backgroundImage = "url(https://api.example.org/x.png)";'],
  ])("fails %s", (_name, code) => {
    expect(certain({ "widgets/main/main.js": code }).join(" ")).toContain("https://api.example.org");
  });

  it.each([
    ["a parameter of the same name as a constant", 'const u = "https://api.example.org"; export const load = (u) => fetch(u);'],
    ["a variable of the same name in another block", 'export function a() { const u = "https://api.example.org"; return u.length; } export function b(u) { return fetch(u); }'],
    ["a local fetch", 'const fetch = (u) => u; fetch("https://api.example.org");'],
    ["a method called fetch", 'store.fetch("https://api.example.org");'],
    ["a request address whose host is not all written", 'export const load = (name) => fetch("https://api." + name);'],
    ["an address kept in data", 'export const api = { base: "https://api.example.org" };'],
    ["a source kept in data", 'export const item = { src: "https://api.example.org/p.png" };'],
    ["a link in a string of markup", "export const note = '<a href=\"https://api.example.org\">more</a>';"],
    ["markup only kept in a string", "export const sample = '<img src=\"https://api.example.org/x.png\">';"],
  ])("only warns for %s", (_name, code) => {
    expect(certain({ "widgets/main/main.js": code })).toEqual([]);
  });

  it("only warns for a file the entry does not load", () => {
    const files = { "widgets/main/main.js": "", "widgets/main/main.test.js": 'globalThis.fetch = () => {};\nfetch("https://api.example.org");' };

    expect(certain(files)).toEqual([]);
    expect(addresses(files)).toEqual(["https://api.example.org"]);
  });

  it("joins nothing from unrelated names, as minified code reuses them everywhere", () => {
    // The shape pdf.js's worker has: one letter names a namespace in one function and anything at all in another.
    const code = 'function a(){const t="http://www.w3.org/2000/svg";return t}function b(t){const e="Encoding";return fetch(t+e)}function c(e){return e+a()}';

    expect(addresses({ "widgets/main/main.js": code })).toEqual([]);
  });

  it("does not take what a page only writes down for an address it loads", () => {
    const html = [
      '<meta property="og:url" content="https://site.example.org/page">',
      '<link rel="canonical" href="https://site.example.org/page">',
      '<input placeholder="https://site.example.org">',
      '<img alt="https://site.example.org" title="https://site.example.org" src="data:image/png;base64,AAAA">',
      '<div data-home="https://site.example.org"></div>',
      '<a href="https://site.example.org">site</a>',
      '<link rel="preconnect" href="https://site.example.org">',
    ].join("\n");

    expect(certain({ "widgets/main/index.html": html })).toEqual([]);
  });

  it("borrows any made-up base to parse with, and says nothing about it", () => {
    const code = 'new URL(path, "http://dummy");\nnew URL(path, "https://example.com");\nnew URL(path, "http://base.invalid");';

    expect(addresses({ "widgets/main/main.js": code })).toEqual([]);
  });
});

describe("code written into a page", () => {
  it.each([
    ["an inline script", "<main></main>\n<script>start();</script>", "widgets/main/index.html:2"],
    ["an inline module", '<script type="module">import "./main.js";</script>', "widgets/main/index.html:1"],
    ["an import map", '<script type="importmap">{"imports":{}}</script>', "widgets/main/index.html:1"],
    ["an event attribute", '<button onclick="save()">Save</button>', "widgets/main/index.html:1"],
  ])("names %s, which the frame never runs", (_name, html, place) => {
    const inline = read({ "widgets/main/main.js": "", "widgets/main/index.html": html }).inlineCode;

    expect(inline.map((item) => `${item.file}:${String(item.line)}`)).toEqual([place]);
  });

  it("leaves data blocks, script files and empty scripts alone", () => {
    const html = [
      '<script type="application/json">{"a":1}</script>',
      '<script type="text/template"><p></p></script>',
      '<script type="module" src="./main.js"></script>',
      "<script>/* nothing */</script>",
      '<a href="javascript:void(0)">x</a>',
    ].join("\n");

    expect(read({ "widgets/main/main.js": "", "widgets/main/index.html": html }).inlineCode).toEqual([]);
  });
});

describe("conformance over a scaffolded package", () => {
  async function scaffold(): Promise<string> {
    const root = folder({});
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      expect(await runCli(["widget", "init", root, "--template", "form"])).toBe(0);
    } finally {
      stdout.mockRestore();
    }
    return root;
  }
  const failed = (root: string) => runConformance(root).checks.filter((check) => check.status === "fail");

  it("fails a missing entry and a missing file the entry loads", async () => {
    const root = await scaffold();
    unlinkSync(join(root, "widgets", "main", "main.js"));
    expect(failed(root)).toEqual([expect.objectContaining({ id: "rendering.references", detail: expect.stringContaining("./main.js") })]);

    unlinkSync(join(root, "widgets", "main", "index.html"));
    expect(failed(root).map((check) => check.id)).toContain("rendering.entry");
  });

  /** Adds a module the widget's own script loads, so what it does happens in the frame. */
  function loadExtra(root: string, code: string): void {
    const main = join(root, "widgets", "main", "main.js");
    writeFileSync(main, `import "./extra.js";\n${readFileSync(main, "utf8")}`);
    writeFileSync(join(root, "widgets", "main", "extra.js"), code);
  }

  it("lets a request reach a declared origin, but loads no file from one", async () => {
    const root = await scaffold();
    const manifest = JSON.parse(readFileSync(join(root, "clarkcant.json"), "utf8")) as {
      permissions: { networkOrigins: string[] };
    };
    manifest.permissions.networkOrigins = ["https://api.example.org"];
    writeFileSync(join(root, "clarkcant.json"), JSON.stringify(manifest));

    loadExtra(root, 'fetch("https://api.example.org/data");\n');
    expect(failed(root)).toEqual([]);

    writeFileSync(join(root, "widgets", "main", "extra.js"), 'new Image().src = "https://api.example.org/p.png";\n');
    expect(failed(root)).toEqual([
      expect.objectContaining({ id: "security.undeclaredNetwork", detail: expect.stringContaining("from the package only") }),
    ]);
  });

  it.each([
    ["a fetch", 'fetch("https://api.example.org");\n'],
    ["a socket", 'new WebSocket("wss://ws.example.org");\n'],
  ])("fails %s to an undeclared origin", async (_name, code) => {
    const root = await scaffold();
    loadExtra(root, code);

    expect(failed(root)).toEqual([expect.objectContaining({ id: "security.undeclaredNetwork" })]);
  });

  it("warns, without failing, about an address it cannot be sure the frame reaches", async () => {
    const root = await scaffold();
    loadExtra(root, 'export const help = { base: "https://docs.example.org" };\n');

    const result = runConformance(root);

    expect(result.ok).toBe(true);
    expect(result.checks.find((check) => check.id === "security.undeclaredNetwork")?.warning).toContain(
      "widgets/main/extra.js:1 https://docs.example.org",
    );
  });

  it("fails code written into the page, and says where it goes instead", async () => {
    const root = await scaffold();
    const entry = join(root, "widgets", "main", "index.html");
    writeFileSync(entry, `${readFileSync(entry, "utf8")}<script>start();</script>\n`);

    expect(failed(root)).toEqual([
      expect.objectContaining({ id: "rendering.inlineCode", detail: expect.stringContaining("script file") }),
    ]);
  });
});
