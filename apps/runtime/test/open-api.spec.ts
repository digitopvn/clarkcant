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

type Operation = { responses: Record<string, { content?: Record<string, { schema?: Record<string, unknown> }> }> };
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
