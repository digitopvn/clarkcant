import {
  forgetProjectRequestSchema, learnedNameEditRequestSchema, learnedNameListSchema, learnedNameWriteRequestSchema, machineSurfaceOf,
  memoryEditRequestSchema, memoryFileSchema, memoryWriteRequestSchema, personOnlyRefusal,
} from "@clarkcant/contracts";
import type { z } from "zod";

import { learnedNameDeps } from "../heard-name-offer.ts";
import { changeName, forgetName, listNames, type LearnedNameOutcome, writeName } from "../learned-names.ts";
import { editNote, exportMemory, forgetProject, importMemory, type NoteOutcome, writeNote } from "../memory-control.ts";
import { restoreMemoryVersion } from "../memory-learning.ts";
import type { NodeServices } from "../services.ts";
import { type GatewayRequest, type GatewayResponse, SURFACE_HEADER, fail, json, readJson } from "./http.ts";

/**
 * What the owner does with what Clark remembers, and the background check that keeps some of it.
 *
 * Every write here decides what Clark will take as the owner's own words later, so it is theirs alone: an AI client, a
 * widget or another machine is refused, whatever it asks. Reading and removing one note stay with `handleMemoryRoutes`.
 */
export interface MemoryControlRouteDeps {
  services: Pick<NodeServices, "runtime" | "projects" | "memoryLearning">;
  request: GatewayRequest;
  segments: string[];
}

export function handleMemoryControlRoutes({ services, request, segments }: MemoryControlRouteDeps): GatewayResponse | undefined {
  const { method } = request;
  if (segments[0] !== "memory" || segments.length === 1 || (method === "DELETE" && segments.length === 2)) return undefined;
  const surface = machineSurfaceOf(request.headers[SURFACE_HEADER]);
  if (surface !== undefined && (method !== "GET" || segments[1] === "export")) {
    const refusal = personOnlyRefusal(surface, method, request.path);
    return fail(403, refusal.code, refusal.message);
  }
  const deps = learnedNameDeps(services);

  switch (segments[1]) {
    case "learning": return learning(services, request, segments);
    case "names": return names(services, request, segments);
    case "versions": {
      if (method !== "POST" || segments.length !== 4 || segments[3] !== "restore" || !/^\d{1,9}$/u.test(segments[2] ?? "")) return notHere(request);
      const restored = restoreMemoryVersion(services.runtime.db, deps.principalId, Number(segments[2]), deps.projects.now());
      if (restored.ok) return json(200, { version: restored.version });
      return restored.reason === "missing"
        ? fail(404, "MEMORY_VERSION_NOT_FOUND", "that version is no longer kept")
        : fail(409, "MEMORY_VERSION_CURRENT", "the notes already read as that version does");
    }
    case "notes": {
      if (method !== "POST" || segments.length !== 2) return notHere(request);
      const body = parsed(request, memoryWriteRequestSchema);
      return body.ok ? noteAnswer(writeNote(deps, body.value), 201) : body.response;
    }
    case "export":
      return method === "GET" && segments.length === 2 ? json(200, exportMemory(deps)) : notHere(request);
    case "import": {
      if (method !== "POST" || segments.length !== 2) return notHere(request);
      const body = parsed(request, memoryFileSchema);
      return body.ok ? json(200, importMemory(deps, body.value)) : body.response;
    }
    case "forget-project": {
      if (method !== "POST" || segments.length !== 2) return notHere(request);
      const body = parsed(request, forgetProjectRequestSchema);
      if (!body.ok) return body.response;
      const forgotten = forgetProject(deps, body.value.projectId);
      return forgotten === undefined ? fail(404, "MEMORY_PROJECT_NOT_FOUND", "nothing is remembered about that project") : json(200, forgotten);
    }
    default: {
      if (method !== "PUT" || segments.length !== 2) return notHere(request);
      const body = parsed(request, memoryEditRequestSchema);
      return body.ok ? noteAnswer(editNote(deps, segments[1] ?? "", body.value), 200) : body.response;
    }
  }
}

function learning(services: MemoryControlRouteDeps["services"], request: GatewayRequest, segments: string[]): GatewayResponse {
  const { memoryLearning } = services;
  if (memoryLearning === undefined) return fail(503, "MEMORY_LEARNING_UNAVAILABLE", "this node does not look for things to remember");
  if (segments.length === 2 && request.method === "GET") return json(200, memoryLearning.view());
  if (segments.length !== 3 || request.method !== "POST") return notHere(request);
  switch (segments[2]) {
    case "check": {
      const outcome = memoryLearning.check();
      return json(outcome === "running" ? 202 : 200, { outcome, view: memoryLearning.view() });
    }
    case "stop":
      return json(200, { stopped: memoryLearning.stop() });
    default:
      return notHere(request);
  }
}

function names(services: MemoryControlRouteDeps["services"], request: GatewayRequest, segments: string[]): GatewayResponse {
  const { method } = request;
  const deps = learnedNameDeps(services);
  if (segments.length === 2) {
    if (method === "GET") return json(200, learnedNameListSchema.parse({ names: listNames(deps) }));
    if (method !== "POST") return notHere(request);
    const body = parsed(request, learnedNameWriteRequestSchema);
    return body.ok ? nameAnswer(services, writeName(deps, { ...body.value, origin: "typed" }), 201) : body.response;
  }
  if (segments.length !== 3) return notHere(request);
  const nameId = segments[2] ?? "";
  if (method === "DELETE") return forgetName(deps, nameId) ? json(200, { removed: true }) : fail(404, "NAME_NOT_FOUND", "that name is no longer kept");
  if (method !== "PUT") return notHere(request);
  const body = parsed(request, learnedNameEditRequestSchema);
  return body.ok ? nameAnswer(services, changeName(deps, nameId, body.value), 200) : body.response;
}

const NOTE_REFUSAL = {
  missing: "that note is no longer kept",
  unclear: "a note needs some words",
  secret: "it holds a password, a key, an e-mail address, a phone number or a private folder; take that out first",
  known: "that is already remembered",
  "no-conversation": "the conversation it belongs to is gone",
} as const;

function noteAnswer(outcome: NoteOutcome, status: number): GatewayResponse {
  if (outcome.ok) return json(status, { note: outcome.note });
  return fail(outcome.reason === "missing" ? 404 : 409, `MEMORY_${codeOf(outcome.reason)}`, NOTE_REFUSAL[outcome.reason]);
}

const NAME_REFUSAL = {
  missing: "that name is no longer kept",
  "no-project": "the project is gone, moved or no longer in an approved folder",
  "no-conversation": "the conversation it belongs to is gone",
  "name-taken": "another project already has that name",
  limit: "that project already has eight names",
  unclear: "that spelling cannot be used as a name",
} as const;

function nameAnswer(services: MemoryControlRouteDeps["services"], outcome: LearnedNameOutcome, status: number): GatewayResponse {
  if (!outcome.ok) return fail(outcome.reason === "missing" ? 404 : 409, `NAME_${codeOf(outcome.reason)}`, NAME_REFUSAL[outcome.reason]);
  return json(status, { name: listNames(learnedNameDeps(services)).find((name) => name.nameId === outcome.nameId) });
}

const codeOf = (reason: string): string => (reason === "missing" ? "NOT_FOUND" : reason.toUpperCase().replaceAll("-", "_"));

function notHere(request: GatewayRequest): GatewayResponse {
  return fail(404, "NOT_FOUND", `no memory handler for ${request.method} ${request.path}`);
}

function parsed<T extends z.ZodType>(request: GatewayRequest, schema: T): { ok: true; value: z.infer<T> } | { ok: false; response: GatewayResponse } {
  const body = readJson(request);
  if (!body.ok) return body;
  const result = schema.safeParse(body.value);
  if (result.success) return { ok: true, value: result.data };
  // The path and the rule, never the value: a field here can hold something the person did not mean to send.
  const issue = result.error.issues[0];
  return { ok: false, response: fail(400, "INVALID_SCHEMA", `${issue?.path.join(".") || "request"}: ${issue?.message ?? "invalid"}`) };
}
