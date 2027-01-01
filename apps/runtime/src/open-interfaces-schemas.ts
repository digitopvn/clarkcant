import { z } from "zod";

import * as api from "@clarkcant/contracts/api";

/**
 * Puts the route table's Zod schemas into the OpenAPI document (`packages/contracts/src/api/`).
 *
 * The prose of a route stays where it is written (`open-interfaces.ts`); this adds what the table knows: every answer's
 * shape, the body a route parses, path parameters, and the routes the prose does not describe at all. Each shape is a
 * named component, so a generated client gets one type per shape instead of the same object inlined everywhere.
 */

type Json = Record<string, unknown>;

interface Converted {
  components: Record<string, Json>;
  responseRefs: Map<z.ZodType, string>;
  requestRefs: Map<z.ZodType, string>;
}

const METHODS = ["get", "put", "post", "patch", "delete"] as const;

const refTo = (id: string): Json => ({ $ref: `#/components/schemas/${id}` });

/** A component name for a route's answer: `GET /conversations/{id}/timeline` 200 is `GetConversationsByIdTimeline`. */
function operationName(method: string, path: string): string {
  const words = path
    .split("/")
    .filter(Boolean)
    .map((segment) => (segment.startsWith("{") ? `By-${segment.slice(1, -1)}` : segment));
  return [method, ...words]
    .join("-")
    .split(/[^A-Za-z0-9]+/u)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");
}

function convertAll(): Converted {
  const responses = z.registry<{ id: string }>();
  const requests = z.registry<{ id: string }>();
  const responseRefs = new Map<z.ZodType, string>();
  const requestRefs = new Map<z.ZodType, string>();
  const register = (registry: typeof responses, refs: Map<z.ZodType, string>, schema: z.ZodType, id: string): void => {
    if (refs.has(schema)) return;
    refs.set(schema, id);
    registry.add(schema, { id });
  };

  for (const [name, schema] of Object.entries(api)) {
    if (name !== "API_OPERATIONS" && schema instanceof z.ZodType) register(responses, responseRefs, schema, name);
  }
  for (const operation of api.API_OPERATIONS) {
    const name = operationName(operation.method, operation.path);
    for (const [status, response] of Object.entries(operation.responses)) {
      if (response.schema !== undefined) register(responses, responseRefs, response.schema, `${name}${status}`);
    }
    if (operation.request !== undefined) register(requests, requestRefs, operation.request, `${name}Request`);
  }

  const components: Record<string, Json> = {};
  for (const [registry, io] of [[responses, "output"], [requests, "input"]] as const) {
    const converted = z.toJSONSchema(registry, {
      io,
      unrepresentable: "any",
      uri: (id: string) => `#/components/schemas/${id}`,
    }).schemas as Record<string, Json>;
    for (const [id, schema] of Object.entries(converted)) {
      // The document names each schema by its key; a `$id` of its own would change what its references resolve against.
      const body = { ...schema };
      delete body.$schema;
      delete body.$id;
      components[id] = body;
    }
  }
  return { components, responseRefs, requestRefs };
}

/** A route's query object as parameters. One the prose already describes keeps its wording. */
function withQuery(written: Json[], query: z.ZodObject): Json[] {
  const converted = z.toJSONSchema(query, { io: "input", unrepresentable: "any" }) as {
    properties?: Record<string, Json>;
    required?: string[];
  };
  const added = Object.entries(converted.properties ?? {})
    .filter(([name]) => !written.some((parameter) => parameter.in === "query" && parameter.name === name))
    .map(([name, property]) => {
      const { description, ...schema } = property;
      return { name, in: "query", required: converted.required?.includes(name) === true, schema, ...(description === undefined ? {} : { description }) };
    });
  return [...written, ...added];
}

let cached: Converted | undefined;

export function withRouteSchemas(paths: Record<string, Record<string, Json>>): {
  paths: Record<string, Record<string, Json>>;
  schemas: Record<string, Json>;
} {
  cached ??= convertAll();
  const { components, responseRefs, requestRefs } = cached;

  for (const operation of api.API_OPERATIONS) {
    const item = (paths[operation.path] ??= {});
    const described = item[operation.method];
    const entry: Json = described ?? { summary: operation.summary ?? "" };
    item[operation.method] = entry;

    const parameters = (entry.parameters as Json[] | undefined) ?? [];
    const missing = [...operation.path.matchAll(/\{(\w+)\}/gu)]
      .map((match) => match[1] as string)
      .filter((name) => !parameters.some((parameter) => parameter.in === "path" && parameter.name === name))
      .map((name) => ({ name, in: "path", required: true, schema: { type: "string" } }));
    if (missing.length > 0 || parameters.length > 0) entry.parameters = [...missing, ...parameters];

    if (operation.query !== undefined) entry.parameters = withQuery((entry.parameters as Json[] | undefined) ?? [], operation.query);
    if (operation.request !== undefined) {
      const body = (entry.requestBody as Json | undefined) ?? {};
      entry.requestBody = {
        ...body,
        // An empty body reads as `{}`, so a body is required only where `{}` would be refused.
        required: !operation.request.safeParse({}).success,
        content: { "application/json": { schema: refTo(requestRefs.get(operation.request) as string) } },
      };
    } else if (operation.noBody === true) {
      delete entry.requestBody;
      entry["x-no-request-body"] = true;
    }
    if (operation.peer === true) entry.security = [{ peer: [] }];

    const answers: Record<string, Json> = { ...(entry.responses as Record<string, Json> | undefined) };
    for (const [status, response] of Object.entries(operation.responses)) {
      const description = (answers[status]?.description as string | undefined) ?? "OK";
      const content =
        response.schema !== undefined
          ? { "application/json": { schema: refTo(responseRefs.get(response.schema) as string) } }
          : { [response.contentType as string]: response.contentType === "text/event-stream" ? { schema: { type: "string" } } : {} };
      answers[status] = { description, content };
    }
    entry.responses = answers;
  }

  // Every refusal carries the same body. One a route describes with a shape of its own keeps it.
  const own = new Set(api.API_OPERATIONS.flatMap((op) => Object.keys(op.responses).map((status) => `${op.method} ${op.path} ${status}`)));
  for (const [path, item] of Object.entries(paths)) {
    for (const method of METHODS) {
      const entry = item[method];
      if (entry === undefined) continue;
      const answers = entry.responses as Record<string, Json>;
      if (!Array.isArray(entry.security) || entry.security.length > 0) answers["401"] ??= { description: "Missing or wrong bearer token" };
      for (const [status, answer] of Object.entries(answers)) {
        if (status.startsWith("2") || own.has(`${method} ${path} ${status}`)) continue;
        const written = (answer.content as Record<string, { schema?: Json }> | undefined)?.["application/json"]?.schema;
        if (written?.allOf !== undefined) continue;
        answers[status] = { description: answer.description, content: { "application/json": { schema: refTo("Error") } } };
      }
    }
  }

  return { paths, schemas: components };
}
