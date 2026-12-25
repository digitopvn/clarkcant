import {
  CODING_AGENT_ACTIVITY_LIMITS, codingAgentCopiesResponseSchema, codingAgentRunDetailSchema, codingAgentRunsResponseSchema,
  codingAgentsResponseSchema, isPersonOnlyRoute, machineSurfaceOf, personOnlyRefusal, removeCodingAgentCopySchema,
} from "@clarkcant/contracts";
import { z } from "zod";

import { listCodingAgentRuns, readCodingAgentRun } from "../coding-agents/activity-view.ts";
import { readCodingAgents } from "../coding-agents/host.ts";
import { keptCopyPath, listKeptCopies, removeKeptCopy, type RemovedCopy } from "../coding-agents/kept-copies.ts";
import { openFolder } from "../open-folder.ts";
import type { NodeServices } from "../services.ts";
import { type GatewayRequest, type GatewayResponse, SURFACE_HEADER, fail, json, readJson } from "./http.ts";

/**
 * `GET /coding-agents`: which coding agents this node found installed, whether each can be handed work, and how much
 * the next run may touch. Looks again on every request, asks each only for its version and whether it is signed in, and
 * starts no session. How much they may touch is changed as the registered preference it is, by the person only.
 *
 * `GET /coding-agents/runs`: the runs open now and the latest that ended, each summed up. `GET …/runs/:runId`: one of
 * them, with what it reported since a cursor and what its copy holds. Both only read what is stored.
 *
 * `GET /coding-agents/copies`: the copies they worked in that are still here. `POST …/copies/:id/open` shows one in the
 * file manager and `POST …/copies/:id/remove` takes one away; both are the person's (`isPersonOnlyRoute`).
 */
const RUNS = 20;
const PAGE = 200;
const listQuery = z.object({
  conversationId: z.string().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(CODING_AGENT_ACTIVITY_LIMITS.runs).default(RUNS),
});
const runQuery = z.object({
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(CODING_AGENT_ACTIVITY_LIMITS.page).default(PAGE),
});

export async function handleCodingAgentRoutes(deps: {
  services: Pick<NodeServices, "codingAgents" | "runtime" | "conductor">; request: GatewayRequest; segments: string[];
  open?: (path: string) => Promise<boolean>;
}): Promise<GatewayResponse | undefined> {
  const { services, request, segments } = deps;
  if (segments[0] !== "coding-agents") return undefined;
  const [, part, copyId, action] = segments;
  const surface = machineSurfaceOf(request.headers[SURFACE_HEADER]);
  if (surface !== undefined && isPersonOnlyRoute(request.method, request.path)) {
    const refusal = personOnlyRefusal(surface, request.method, request.path);
    return fail(403, refusal.code, refusal.message, { surface });
  }
  if (part === "runs" && request.method === "GET" && segments.length <= 3) return readRuns(services, request, segments[2]);
  if (segments.length === 1 && request.method === "GET") {
    if (services.codingAgents === undefined) return fail(503, "CODING_AGENTS_UNAVAILABLE", "this node runs no coding agents");
    return json(200, codingAgentsResponseSchema.parse(await readCodingAgents(services.codingAgents, true)));
  }
  if (part !== "copies") return undefined;
  // Copies stay when a node stops running agents, so none of this asks whether it still does.
  if (segments.length === 2 && request.method === "GET") return json(200, codingAgentCopiesResponseSchema.parse(await listKeptCopies(services)));
  if (segments.length !== 4 || copyId === undefined || request.method !== "POST") return undefined;
  if (action === "open") {
    const path = keptCopyPath(services, copyId);
    if (path === undefined) return refused("COPY_NOT_FOUND");
    if (!(await (deps.open ?? openFolder)(path))) return fail(409, "OPEN_UNAVAILABLE", "this machine has nothing that can show the folder");
    return json(200, { opened: true });
  }
  if (action !== "remove") return undefined;
  const parsed = readJson(request);
  if (!parsed.ok) return parsed.response;
  const body = removeCodingAgentCopySchema.safeParse(parsed.value);
  if (!body.success) return fail(400, "INVALID_SCHEMA", "removing a copy names the digest it was listed with, and whether what is only in it may go");
  const outcome = await removeKeptCopy(services, copyId, body.data);
  return outcome.ok ? json(200, { removed: true }) : refused(outcome.code);
}

function readRuns(services: Pick<NodeServices, "runtime" | "conductor">, request: GatewayRequest, runId: string | undefined): GatewayResponse {
  if (runId === undefined) {
    const asked = listQuery.safeParse(request.query);
    if (!asked.success) return fail(400, "INVALID_SCHEMA", `limit is from 1 to ${String(CODING_AGENT_ACTIVITY_LIMITS.runs)}`);
    const { conversationId, limit } = asked.data;
    const listed = listCodingAgentRuns(services, { limit, ...(conversationId === undefined ? {} : { conversationId }) });
    return { ...json(200, codingAgentRunsResponseSchema.parse(listed)), cache: "no-store" };
  }
  const asked = runQuery.safeParse(request.query);
  if (!asked.success) return fail(400, "INVALID_SCHEMA", `after is a cursor this route gave, and limit is from 1 to ${String(CODING_AGENT_ACTIVITY_LIMITS.page)}`);
  const found = readCodingAgentRun(services, runId, asked.data);
  if (found === undefined) return fail(404, "RUN_NOT_FOUND", "there is no such coding agent run on this node");
  return { ...json(200, codingAgentRunDetailSchema.parse(found)), cache: "no-store" };
}

const REFUSED: Record<Extract<RemovedCopy, { ok: false }>["code"], string> = {
  COPY_NOT_FOUND: "there is no such copy on this machine",
  COPY_IN_USE: "an agent is working in this copy, or work that goes on in it is waiting",
  COPY_CHANGED: "the copy has changed since it was listed; nothing was removed",
  COPY_HOLDS_WORK: "the copy holds work that is nowhere else, or that could not be read; nothing was removed",
  COPY_NOT_REMOVED: "the copy could not be removed whole",
};

function refused(code: keyof typeof REFUSED): GatewayResponse {
  return fail(code === "COPY_NOT_FOUND" ? 404 : 409, code, REFUSED[code]);
}
