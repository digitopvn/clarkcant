import {
  codingAgentCopiesResponseSchema, codingAgentsResponseSchema, isPersonOnlyRoute, machineSurfaceOf, personOnlyRefusal, removeCodingAgentCopySchema,
} from "@clarkcant/contracts";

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
 * `GET /coding-agents/copies`: the copies they worked in that are still here. `POST …/copies/:id/open` shows one in the
 * file manager and `POST …/copies/:id/remove` takes one away; both are the person's (`isPersonOnlyRoute`).
 */
export async function handleCodingAgentRoutes(deps: {
  services: Pick<NodeServices, "codingAgents" | "runtime" | "conductor">; request: GatewayRequest; segments: string[];
  open?: (path: string) => Promise<boolean>;
}): Promise<GatewayResponse | undefined> {
  const { services, request, segments } = deps;
  const [family, part, copyId, action] = segments;
  if (family !== "coding-agents") return undefined;
  const surface = machineSurfaceOf(request.headers[SURFACE_HEADER]);
  if (surface !== undefined && isPersonOnlyRoute(request.method, request.path)) {
    const refusal = personOnlyRefusal(surface, request.method, request.path);
    return fail(403, refusal.code, refusal.message, { surface });
  }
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
