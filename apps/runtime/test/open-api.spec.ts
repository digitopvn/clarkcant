import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Validator } from "@seriousme/openapi-schema-validator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { API_OPERATIONS } from "@clarkcant/contracts/api";

import { handleRequest, type GatewayDeps } from "../src/gateway.ts";
import { recordNodeNotice } from "../src/notices.ts";
import { openApiDocument } from "../src/open-interfaces.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

/**
 * `/openapi.json` is checked three ways: it is a valid OpenAPI 3.1 document with a schema behind every answer, every
 * path the node's route modules match is in it, and what the node really answers fits the schema it publishes.
 */

type Content = Record<string, { schema?: Record<string, unknown> }>;
type Operation = {
  parameters?: { name: string; in: string }[];
  requestBody?: { content?: Content };
  responses: Record<string, { content?: Content }>;
};
const document = openApiDocument() as unknown as {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, unknown> };
};

describe("the OpenAPI document", () => {
  it("is valid OpenAPI 3.1", async () => {
    const result = await new Validator().validate(structuredClone(document) as unknown as Record<string, unknown>);
    expect(result.errors ?? []).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it("has a concrete schema for every successful answer", () => {
    const stubs: string[] = [];
    for (const [path, methods] of Object.entries(document.paths)) {
      for (const [method, operation] of Object.entries(methods)) {
        for (const [status, response] of Object.entries(operation.responses)) {
          if (!status.startsWith("2") || status === "202" && response.content === undefined || status === "204") continue;
          const contents = Object.entries(response.content ?? {});
          const stub = contents.some(([type, content]) => {
            if (type !== "application/json") return false;
            const schema = content.schema;
            if (schema === undefined) return true;
            return Object.keys(schema).every((key) => key === "type" || key === "description");
          });
          if (contents.length === 0 || stub) stubs.push(`${method} ${path} ${status}`);
        }
      }
    }
    expect(stubs).toEqual([]);
  });

  it("leaves no schema unsaid at any depth of an answer or a body", () => {
    const untyped: string[] = [];
    const annotations = new Set(["description", "title", "default", "readOnly"]);
    const visit = (schema: unknown, at: string): void => {
      if (schema === null || typeof schema !== "object") return;
      const node = schema as Record<string, unknown>;
      if (node["x-any-json"] === true) return;
      const said = Object.keys(node).filter((key) => !annotations.has(key));
      const properties = node.properties as Record<string, unknown> | undefined;
      const open = node.additionalProperties;
      if (said.length === 0) untyped.push(at);
      // An object or array that says nothing about what is inside it.
      if (node.type === "object" && properties === undefined && node.additionalProperties === undefined) untyped.push(at);
      if (node.type === "array" && node.items === undefined && node.prefixItems === undefined) untyped.push(at);
      for (const [name, value] of Object.entries(properties ?? {})) visit(value, `${at}.${name}`);
      // A loose object keeps `{}` here so a route may add a field; a record with no named members has to type its values.
      if (typeof open === "object" && (properties === undefined || Object.keys(open ?? {}).length > 0)) visit(open, `${at}.*`);
      if (node.items !== undefined) visit(node.items, `${at}[]`);
      for (const key of ["anyOf", "oneOf", "allOf", "prefixItems"]) {
        for (const [index, member] of ((node[key] as unknown[] | undefined) ?? []).entries()) visit(member, `${at}|${String(index)}`);
      }
    };
    for (const [name, schema] of Object.entries(document.components.schemas)) visit(schema, name);
    for (const [path, methods] of Object.entries(document.paths)) {
      for (const [method, operation] of Object.entries(methods)) {
        for (const [type, content] of Object.entries(operation.requestBody?.content ?? {})) {
          if (type === "application/json") visit(content.schema, `${method} ${path} body`);
        }
        for (const [status, response] of Object.entries(operation.responses)) {
          const schema = response.content?.["application/json"]?.schema;
          if (status.startsWith("2") && schema !== undefined) visit(schema, `${method} ${path} ${status}`);
        }
      }
    }
    expect(untyped).toEqual([]);
  });

  it("says for every write whether it reads a body, and publishes that", () => {
    const unsaid: string[] = [];
    for (const [path, methods] of Object.entries(document.paths)) {
      for (const [method, operation] of Object.entries(methods)) {
        const declared = API_OPERATIONS.find((entry) => entry.method === method && entry.path === path);
        const write = method === "post" || method === "put" || method === "patch";
        if (write && (declared === undefined || (declared.request === undefined) === (declared.noBody !== true))) {
          unsaid.push(`${method} ${path}: exactly one of request and noBody`);
        }
        if ((declared?.request !== undefined) !== (operation.requestBody !== undefined)) unsaid.push(`${method} ${path}: requestBody`);
      }
    }
    expect(unsaid).toEqual([]);
  });

  it("publishes every query parameter a route module names", () => {
    const published = new Set(
      Object.values(document.paths).flatMap((methods) =>
        Object.values(methods).flatMap((operation) => (operation.parameters ?? []).filter((p) => p.in === "query").map((p) => p.name)),
      ),
    );
    const source = fileURLToPath(new URL("../src/routes/", import.meta.url));
    const missing = new Set<string>();
    for (const file of readdirSync(source)) {
      if (file.includes("fixture")) continue;
      const text = readFileSync(join(source, file), "utf8");
      for (const [, dotted, quoted] of text.matchAll(/(?:\brequest\.query|(?<![\w.])query)(?:\.([A-Za-z]\w*)|\["(\w+)"\])/g)) {
        const name = dotted ?? quoted ?? "";
        // `query.success` and `query.data` are a parsed query object, and `query.length` the text typed into a search.
        if (!["success", "data", "length"].includes(name) && !published.has(name)) missing.add(`${name} in ${file}`);
      }
    }
    expect([...missing]).toEqual([]);
  });

  it("names every path segment the route modules match", () => {
    const source = fileURLToPath(new URL("../src/", import.meta.url));
    const files = [
      join(source, "gateway.ts"),
      ...readdirSync(join(source, "routes")).map((name) => join(source, "routes", name)),
    ];
    const documented = Object.keys(document.paths).map((path) => path.split("/").filter(Boolean));
    // Not part of the public API: package bytes behind a frame grant, and the routes a test fixture serves.
    const internal = /fixture|widget-serving|web-app/;
    const missing = new Set<string>();
    for (const file of files) {
      if (internal.test(file)) continue;
      const text = readFileSync(file, "utf8");
      for (const [, index, literal] of text.matchAll(/segments\[(\d)\] === "([^"]+)"/g)) {
        if (literal?.endsWith("-fixture") !== true && !documented.some((segments) => segments[Number(index)] === literal)) missing.add(`${literal ?? ""} at ${index ?? ""}`);
      }
      for (const [, path] of text.matchAll(/request\.path === "(\/[^"]*)"/g)) {
        if (path !== undefined && document.paths[path] === undefined) missing.add(path);
      }
    }
    expect([...missing]).toEqual([]);
  });
});

describe("what the node answers", () => {
  let dir: string;
  let services: NodeServices;
  let gateway: GatewayDeps;
  let conversationId: string;

  const send = async (method: string, path: string, body?: unknown) =>
    handleRequest(gateway, {
      method,
      path,
      query: {},
      headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
      body: body === undefined ? "" : JSON.stringify(body),
    });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "clarkcant-openapi-"));
    services = bootNodeServices({ dataDir: dir, label: "openapi" });
    gateway = { services, now: () => new Date().toISOString(), newConversationId: () => "conv_openapi" };
    const created = await send("POST", "/conversations", { title: "schemas" });
    conversationId = (created.body as { conversationId: string }).conversationId;
    await send("POST", `/conversations/${conversationId}/messages`, { text: "hello" });
    recordNodeNotice(services, {
      sourceKind: "background",
      category: "result",
      severity: "success",
      title: "Done",
      dedupKey: "background:openapi",
      at: new Date().toISOString() as never,
    });
  });

  afterAll(() => {
    services.runtime.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads no body or query parameter the table does not declare", async () => {
    const undeclared = new Set<string>();
    // Read before the method is looked at and then ignored, so there is nothing for a caller to send.
    const ignored = (where: string): boolean =>
      (where.includes(" /saved-tools/{toolId}") && where.endsWith("query version")) || where === "post /search/sessions: query q";
    for (const operation of API_OPERATIONS) {
      if (operation.peer === true) continue;
      const path = operation.path.replace("{conversationId}", conversationId).replace(/\{[^}]+\}/g, "missing");
      const where = `${operation.method} ${operation.path}`;
      const known = Object.keys(operation.query?.shape ?? {});
      const query = new Proxy({} as Record<string, string>, {
        get: (_target, name) => {
          if (typeof name === "string" && !known.includes(name)) undeclared.add(`${where}: query ${name}`);
          return undefined;
        },
      });
      await handleRequest(gateway, {
        method: operation.method.toUpperCase(),
        path,
        query,
        headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
        get body(): string {
          if (operation.request === undefined) undeclared.add(`${where}: body`);
          // Refused by every route that parses it, so probing a write changes nothing.
          return operation.request === undefined && operation.noBody !== true ? "" : "not json";
        },
      });
    }
    expect([...undeclared].filter((where) => !ignored(where))).toEqual([]);
  });

  it("carries the references an ask_clark call names to the message it sends", async () => {
    const references = { version: 1, items: [{ kind: "conversation", conversationId: "conv_missing", label: "gone" }] };
    const answered = await send("POST", "/mcp", {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "ask_clark", arguments: { text: "look at this", conversationId, references } },
    });
    // The message route checks them, so a reference that does not hold refuses the call, naming the reason.
    const result = (answered.body as { result: { isError?: boolean; content: { text: string }[] } }).result;
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("REFERENCE_NOT_AVAILABLE");
  });

  it("answers every documented read with its schema", async () => {
    const unrouted: string[] = [];
    const mismatched: string[] = [];
    let checked = 0;
    for (const operation of API_OPERATIONS) {
      if (operation.method !== "get" || operation.peer === true) continue;
      const path = operation.path.replace("{conversationId}", conversationId).replace(/\{[^}]+\}/g, "missing");
      const answered = await send("GET", path);
      const message = (answered.body as { message?: unknown } | null)?.message;
      if (typeof message === "string" && message.startsWith("no handler for")) unrouted.push(operation.path);
      const schema = operation.responses[String(answered.status)]?.schema;
      if (schema === undefined || answered.stream !== undefined || Buffer.isBuffer(answered.body)) continue;
      checked += 1;
      // Through JSON, so a field left undefined is absent as it is on the wire.
      const parsed = schema.safeParse(JSON.parse(JSON.stringify(answered.body)));
      if (!parsed.success) mismatched.push(`${operation.path} ${parsed.error.message.slice(0, 300)}`);
    }
    expect(unrouted).toEqual([]);
    expect(mismatched).toEqual([]);
    expect(checked).toBeGreaterThan(40);
  });
});
