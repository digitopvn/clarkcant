import { describe, expect, it } from "vitest";

import { MCP_APP_MAX_HTML_BYTES, MCP_APP_MIME_TYPE, mcpToolUi, readMcpAppResource } from "../src/index.ts";

const URI = "ui://demo/app.html";

function contents(extra: Record<string, unknown> = {}): unknown {
  return { contents: [{ uri: URI, mimeType: MCP_APP_MIME_TYPE, text: "<p>app</p>", ...extra }] };
}

describe("a tool's UI metadata", () => {
  it("reads the resource and visibility, with the deprecated flat key still understood", () => {
    expect(mcpToolUi({ _meta: { ui: { resourceUri: URI } } })).toEqual({ resourceUri: URI, visibility: ["model", "app"] });
    expect(mcpToolUi({ _meta: { "ui/resourceUri": URI } })).toEqual({ resourceUri: URI, visibility: ["model", "app"] });
    expect(mcpToolUi({ _meta: { ui: { visibility: ["app"] } } })).toEqual({ visibility: ["app"] });
    expect(mcpToolUi({})).toEqual({ visibility: ["model", "app"] });
  });

  it("keeps a visibility it cannot read away from the app, and ignores a resource that is not ui://", () => {
    expect(mcpToolUi({ _meta: { ui: { visibility: "app" } } }).visibility).toEqual(["model"]);
    expect(mcpToolUi({ _meta: { ui: { visibility: ["admin"] } } }).visibility).toEqual([]);
    for (const uri of ["https://example.com/app.html", "ui://a b", `ui://${"x".repeat(600)}`, 7]) {
      expect(mcpToolUi({ _meta: { ui: { resourceUri: uri } } }).resourceUri, String(uri)).toBeUndefined();
    }
  });
});

describe("a UI resource", () => {
  it("is kept with the domains it declares, and records what this host will not give it", () => {
    const read = readMcpAppResource(
      contents({
        _meta: {
          ui: {
            csp: {
              connectDomains: ["https://api.example.com"],
              resourceDomains: ["https://cdn.example.com"],
              frameDomains: ["https://frames.example.com"],
              baseUriDomains: ["https://base.example.com"],
            },
            permissions: { camera: {}, clipboardWrite: {} },
            domain: "sandbox.example.com",
            prefersBorder: false,
          },
        },
      }),
      URI,
    );
    expect(read).toEqual({
      ok: true,
      resource: {
        uri: URI,
        html: "<p>app</p>",
        csp: { connectDomains: ["https://api.example.com"], resourceDomains: ["https://cdn.example.com"] },
        refused: expect.arrayContaining(["frameDomains", "baseUriDomains", "permissions.camera", "permissions.clipboardWrite", "domain"]),
        prefersBorder: false,
      },
    });
  });

  it("decodes a base64 blob and refuses what is not an app document", () => {
    const blob = Buffer.from("<p>blob</p>").toString("base64");
    expect(readMcpAppResource({ contents: [{ uri: URI, mimeType: MCP_APP_MIME_TYPE, blob }] }, URI)).toMatchObject({
      ok: true,
      resource: { html: "<p>blob</p>" },
    });
    for (const result of [
      contents({ mimeType: "text/html" }),
      contents({ uri: "ui://other/app.html" }),
      contents({ text: "x".repeat(MCP_APP_MAX_HTML_BYTES + 1) }),
      { contents: [{ uri: URI, mimeType: MCP_APP_MIME_TYPE, blob: Buffer.from([0xff, 0xfe]).toString("base64") }] },
      { contents: [] },
      "nonsense",
    ]) {
      expect(readMcpAppResource(result, URI).ok).toBe(false);
    }
  });
});
