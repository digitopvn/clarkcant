import { NODE_ENVIRONMENT_VERSION, type NodeEnvironment } from "@clarkcant/contracts";
import { listPeers, listProjects, readCredential } from "@clarkcant/storage";

import { clarkVersion } from "../application/changelog.ts";
import { ownerHostText } from "../host-text.ts";
import { machineName } from "../machine-names.ts";
import type { NodeServices } from "../services.ts";
import { voiceCredential } from "../voice-live-check.ts";
import { VOICE_CREDENTIAL_NAME } from "../voice-session.ts";
import { type GatewayRequest, type GatewayResponse, fail, json } from "./http.ts";

/**
 * `GET /environment`: what this node has to work with, for a page that may be on another machine.
 *
 * Only the node's own half. What the browser offers — a microphone, a camera, files the person can pick — is known by
 * the browser alone, and the page puts the two side by side without this node being told. A paired computer is named
 * here because it can be asked for something, not because what it has is known: that is asked of it when it is needed.
 */
export interface EnvironmentRouteDeps {
  services: Pick<NodeServices, "runtime" | "terminals" | "model" | "webAccess">;
  request: GatewayRequest;
  segments: string[];
  /** The process environment, so a test can say which machine this is. */
  variables?: NodeJS.ProcessEnv;
}

/** Counting past this says nothing more to a person, and a machine with more is still "many". */
const PROJECT_COUNT_MAX = 10_000;

export async function handleEnvironmentRoute(deps: EnvironmentRouteDeps): Promise<GatewayResponse | undefined> {
  const { request, segments, services } = deps;
  if (segments[0] !== "environment") return undefined;
  if (segments.length !== 1) return fail(404, "NOT_FOUND", `no handler for ${request.method} ${request.path}`);
  if (request.method !== "GET") return fail(405, "METHOD_NOT_ALLOWED", "what this node offers is read with GET");

  const variables = deps.variables ?? process.env;
  const { db, identity } = services.runtime;
  const terminals = await services.terminals.availability();
  const projects = listProjects(db, identity.nodeId, PROJECT_COUNT_MAX).length;
  const voice = voiceCredential({
    env: variables,
    vaultCredential: readCredential(db, identity.ownerPrincipalId, VOICE_CREDENTIAL_NAME),
  });

  const environment: NodeEnvironment = {
    version: NODE_ENVIRONMENT_VERSION,
    node: { nodeId: identity.nodeId, label: identity.label, platform: process.platform, clarkVersion: clarkVersion() },
    workspaceId: services.webAccess.workspaceId,
    headless: isHeadless(variables, process.platform),
    resources: {
      projects:
        projects === 0
          ? { available: false, count: 0, reason: "no project folder has been found on this node yet" }
          : { available: true, count: projects },
      commands: { available: true },
      terminals: terminals.ok ? { available: true } : { available: false, reason: terminals.reason.slice(0, 400) },
      model: services.model === null ? { available: false, reason: "no model is configured on this node" } : { available: true },
      voice: voice.value === undefined ? { available: false, reason: "no voice provider key is stored on this node" } : { available: true },
    },
    pairedNodes: listPeers(db)
      .filter((peer) => peer.trustedAt !== null && peer.revokedAt === null)
      .slice(0, 200)
      .map((peer) => ({ nodeId: peer.peerNodeId, label: machineName(peer, ownerHostText(services.runtime)) })),
  };
  return { ...json(200, environment), cache: "no-store" };
}

/** Whether this process has no screen to put a window on. Only Linux can say: elsewhere a session always has one. */
export function isHeadless(variables: NodeJS.ProcessEnv, platform: string): boolean {
  return platform === "linux" && (variables["DISPLAY"] ?? "") === "" && (variables["WAYLAND_DISPLAY"] ?? "") === "";
}
