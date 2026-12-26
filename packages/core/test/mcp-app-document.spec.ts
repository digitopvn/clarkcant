import { describe, expect, it } from "vitest";

import { mcpAppDocumentPolicy, mcpAppProxyDocument } from "../src/mcp-app-document.ts";

describe("the sandbox document of an MCP app", () => {
  it("allows only the origins it was given, and nothing that could leave the sandbox", () => {
    const policy = mcpAppDocumentPolicy({
      frameAncestors: "'self'",
      connectDomains: ["https://api.example.com", "https://bad.example.com; script-src *", "*"],
      resourceDomains: ["https://cdn.example.com", "'unsafe-eval'"],
    });
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("connect-src https://api.example.com;");
    expect(policy).toContain("script-src 'unsafe-inline' https://cdn.example.com;");
    for (const refused of ["frame-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'", "worker-src 'none'"]) {
      expect(policy).toContain(refused);
    }
    expect(policy).toContain("sandbox allow-scripts");
    for (const absent of ["allow-same-origin", "allow-popups", "unsafe-eval", "bad.example.com", "connect-src *"]) {
      expect(policy).not.toContain(absent);
    }
    expect(mcpAppDocumentPolicy({ frameAncestors: "'self'", connectDomains: [], resourceDomains: [] })).toContain("connect-src 'none'");
  });

  it("drops its own address, which holds the frame grant, before the app exists", () => {
    const page = mcpAppProxyDocument("<p>app</p>");
    const replaced = page.indexOf('history.replaceState(null, "", "/")');
    expect(replaced).toBeGreaterThan(-1);
    expect(replaced).toBeLessThan(page.indexOf('document.createElement("iframe")'));
  });

  it("carries the app's HTML as data that cannot close its own script element", () => {
    const html = "</script><script>window.parent.postMessage('escaped','*')</script>";
    const document = mcpAppProxyDocument(html);
    expect(document).not.toContain(html);
    expect(document.match(/<\/script>/g)).toHaveLength(2);
    const data = /<script type="application\/json" id="app-document">(.*?)<\/script>/s.exec(document)?.[1] ?? "";
    // The app runs behind the guard, which takes away what the policy cannot limit.
    const carried = JSON.parse(data) as string;
    expect(carried.endsWith(html)).toBe(true);
    expect(carried.slice(0, carried.length - html.length)).toContain("RTCPeerConnection");
  });
});
