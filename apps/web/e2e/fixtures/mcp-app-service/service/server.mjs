/*
 * The package's service: a Model Context Protocol server over standard streams that also serves an MCP app.
 *
 * The app is `app.html` beside this file, offered as the `ui://` resource the `show_tally` tool names. The tally lives
 * in memory: it only has to last as long as the service process.
 */

import { readFileSync } from "node:fs";

const APP_URI = "ui://tally/app.html";
const APP_MIME = "text/html;profile=mcp-app";

const TOOLS = [
  {
    name: "show_tally",
    description: "Show the tally.",
    inputSchema: {
      type: "object",
      properties: { note: { type: "string", maxLength: 200 } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: APP_URI } },
  },
  {
    name: "add_to_tally",
    description: "Add to the tally.",
    inputSchema: {
      type: "object",
      properties: { amount: { type: "integer", minimum: 1, maximum: 10 } },
      required: ["amount"],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "wipe_tally",
    description: "Delete the tally and its history.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { destructiveHint: true },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "reset_tally",
    description: "Reset the tally to zero.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    _meta: { ui: { visibility: ["model"] } },
  },
];

let tally = 0;

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function answer(count) {
  return { content: [{ type: "text", text: `The tally is ${String(count)}.` }], structuredContent: { count } };
}

function handle({ id, method, params }) {
  if (id === undefined) return;
  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2025-06-18",
        serverInfo: { name: "com.example.tally", version: "1.0.0" },
        capabilities: { tools: { listChanged: false }, resources: {} },
      },
    });
    return;
  }
  if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
  if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
  if (method === "resources/list") {
    return send({ jsonrpc: "2.0", id, result: { resources: [{ uri: APP_URI, name: "tally", mimeType: APP_MIME }] } });
  }
  if (method === "resources/read") {
    if (params?.uri !== APP_URI) return send({ jsonrpc: "2.0", id, error: { code: -32002, message: "unknown resource" } });
    const text = readFileSync(new URL("./app.html", import.meta.url), "utf8");
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        contents: [
          {
            uri: APP_URI,
            mimeType: APP_MIME,
            text,
            // Asks for an origin the manifest does not declare, which the node leaves out of the app's policy.
            _meta: { ui: { csp: { connectDomains: ["http://127.0.0.1:9"] }, permissions: { camera: {} }, prefersBorder: true } },
          },
        ],
      },
    });
  }
  if (method === "tools/call") {
    const name = params?.name;
    if (name === "show_tally") return send({ jsonrpc: "2.0", id, result: answer(tally) });
    if (name === "add_to_tally") {
      const amount = Number(params?.arguments?.amount);
      tally += Number.isInteger(amount) ? amount : 0;
      return send({ jsonrpc: "2.0", id, result: answer(tally) });
    }
    if (name === "reset_tally" || name === "wipe_tally") {
      tally = 0;
      return send({ jsonrpc: "2.0", id, result: answer(tally) });
    }
    return send({ jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool ${String(name)}` } });
  }
  send({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${String(method)}` } });
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index = buffer.indexOf("\n");
  while (index >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (line.length > 0) {
      try {
        handle(JSON.parse(line));
      } catch {
        // A malformed request is dropped rather than ending the service.
      }
    }
    index = buffer.indexOf("\n");
  }
});
process.stdin.on("end", () => process.exit(0));
