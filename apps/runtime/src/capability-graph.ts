import { createHash } from "node:crypto";

import {
  CAPABILITY_DISCOVERY_VERSION,
  CAPABILITY_SOURCES,
  type CapabilityCandidate,
  type CapabilityGraphResponse,
  type CapabilityProvider,
  type CapabilityQuery,
  type CapabilityReadiness,
  type CapabilityRef,
  type CapabilitySource,
  type DiscoveryProviderReport,
  type Instant,
  type RuntimeInventoryList,
  RUNTIME_INVENTORY_KINDS,
  capabilityCandidateIdSchema,
  capabilityCandidateSchema,
  capabilityQuerySchema,
  discoveryProviderIdSchema,
  isUsable,
  nodeIdSchema,
  redactSecrets,
  sourceWithinBudget,
} from "@clarkcant/contracts";
import { getCapability, listCapabilitySummaries, listInstalledPackages, packageProvidedCapabilities } from "@clarkcant/core";
import { listPeers, listProjects } from "@clarkcant/storage";

import { readCodingAgents } from "./coding-agents/host.ts";
import { findLocalCodingClis } from "./coding-agents/local-clis.ts";
import { directoryListings } from "./directory-candidates.ts";
import { ownerHostText } from "./host-text.ts";
import { machineName } from "./machine-names.ts";
import { inspectProjectDirectory } from "./project-finder.ts";
import { installedManifest } from "./package-resources.ts";
import { askPeerCapabilities } from "./peer-capabilities.ts";
import { oneLine } from "./read-inbox-tool.ts";
import { readNodeDirectory } from "./application/widget-dev-store.ts";
import type { NodeServices } from "./services.ts";
import { nodeToolCatalogue } from "./tool-catalogue.ts";

/**
 * The resource and capability graph: one question, "what could help with X?", over what this node already knows.
 *
 * Read-only. It is computed from the registry, the installed package generations, the tools and services running here,
 * what pi loads, the indexed projects still inside an approved folder, the coding agents found installed and what they say they have, known coding command-line tools on
 * PATH, what paired nodes say they will run for this one and what the configured directories list. It keeps no
 * second registry, scans no folder and runs no tool it found on PATH. A candidate is information: nothing here grants, enables or installs, and no
 * setting value, credential, token or file path is read into one.
 *
 * It is the owner's view. A peer is answered by `capabilitySummaryFor`, from that peer's allowance, and never by this.
 */

export type CapabilityGraphServices = Pick<
  NodeServices,
  "runtime" | "conductor" | "serviceHost" | "skills" | "extensions" | "codingAgents" | "projects"
>;

export const DEFAULT_DISCOVERY_BUDGET: CapabilityQuery["budget"] = {
  maxWallClockMs: 8_000,
  maxProviders: 16,
  maxCandidates: 40,
  // The furthest source that exists today: known endpoints and the Internet are not searched.
  furthestSource: "directory",
};

type Draft = Omit<CapabilityCandidate, "version" | "candidateId" | "provenance" | "requires"> & {
  key: string;
  requires?: Partial<CapabilityCandidate["requires"]>;
  origin?: string;
  trust: CapabilityCandidate["provenance"]["trust"];
  digest?: string;
};

const INVENTORY_FORM: Record<RuntimeInventoryList, CapabilityCandidate["form"]> = {
  skills: "skill",
  extensions: "extension",
  mcpServers: "mcp-server",
};

interface Gathered {
  drafts: Draft[];
  note?: string;
}

/**
 * Absolute paths on this machine or a paired one, quoted or not. A service's error carries them, and nothing that reads
 * the graph needs them. A URL's own path is left as it is. An unquoted last
 * segment holding a space cannot be told from the sentence after it, so only its first word goes.
 */
const HOST_PATH = new RegExp(
  [
    String.raw`file:\/\/[^\s'"]+`,
    String.raw`(?<=['"\x60])(?:~|[A-Za-z]:)?[\\/][^'"\x60]+(?=['"\x60])`,
    // A network share, which opens with two backslashes.
    String.raw`\\\\[^\s'"]+`,
    String.raw`(?<![\w./\\-])(?!(?<=:)\/\/)(?:~|[A-Za-z]:)?(?:[\\/](?:[^\s\\/'"():,;]+(?: [^\s\\/'"():,;]+)*(?=[\\/])|[^\s\\/'"():,;]+)){2,}[\\/]?`,
  ].join("|"),
  "gu",
);

export function redactHostPaths(value: string): string {
  return value.replace(HOST_PATH, "[path]");
}

/** Text someone else may have written, made one bounded line with anything secret-shaped or path-shaped removed. */
function text(value: string, max: number, fallback: string): string {
  const flat = oneLine(redactHostPaths(redactSecrets(value)), max);
  return flat === "" ? fallback : flat;
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}

function provider(
  name: string,
  sources: readonly CapabilitySource[],
  now: () => Instant,
  gather: (query: CapabilityQuery) => Promise<Gathered>,
): CapabilityProvider & { lastNote(): string | undefined } {
  const providerId = discoveryProviderIdSchema.parse(`dprov_${name}`);
  let note: string | undefined;
  const inventory = async (query: CapabilityQuery): Promise<CapabilityCandidate[]> => {
    const gathered = await gather(query);
    note = gathered.note;
    return gathered.drafts.flatMap((draft) => {
      const { key, origin, trust, digest, requires, title, summary, ...rest } = draft;
      const parsed = capabilityCandidateSchema.safeParse({
        ...rest,
        version: CAPABILITY_DISCOVERY_VERSION,
        candidateId: capabilityCandidateIdSchema.parse(`cand_${hash(`${name}\n${key}`)}`),
        title: text(title, 120, "unnamed"),
        summary: text(summary, 500, "no description"),
        requires: { install: false, credential: false, networkOrigins: [], ...requires },
        provenance: {
          providerId,
          origin: text(origin ?? "local", 500, "local"),
          trust,
          ...(digest !== undefined && /^sha256:[0-9a-f]{64}$/u.test(digest) ? { digest } : {}),
          observedAt: now(),
        },
      });
      // One record that does not fit the contract is left out, never repaired into something it does not say.
      return parsed.success ? [parsed.data] : [];
    });
  };
  return {
    providerId,
    sources,
    inventory,
    search: async (query) => matching(await inventory(query), query).map((entry) => entry.candidate),
    inspect: async (candidateId) =>
      (await inventory(listQuery())).find((candidate) => candidate.candidateId === candidateId),
    lastNote: () => note,
  };
}

function listQuery(): CapabilityQuery {
  return { version: CAPABILITY_DISCOVERY_VERSION, need: "*", reason: "user-asked", budget: DEFAULT_DISCOVERY_BUDGET };
}

/** What a registry entry's readiness says it would take to use it. */
function fromReadiness(readiness: CapabilityReadiness): Pick<Draft, "availability" | "readiness" | "requires"> {
  const shown: CapabilityReadiness = {
    ...readiness,
    ...(readiness.blockedReason === undefined ? {} : { blockedReason: text(readiness.blockedReason, 500, "blocked") }),
  };
  if (isUsable(readiness)) return { availability: "available", readiness: shown };
  if (readiness.installed && !readiness.authenticated) {
    return { availability: "needs-connection", readiness: shown, requires: { credential: true } };
  }
  if (readiness.installed && !readiness.authorized) return { availability: "needs-enable", readiness: shown };
  return { availability: "unavailable", readiness: shown };
}

export function capabilityGraphProviders(services: CapabilityGraphServices, now: () => Instant): ReturnType<typeof provider>[] {
  const { db, identity, dataDir } = services.runtime;
  const nodeId = nodeIdSchema.parse(identity.nodeId);
  const registry = { db, nodeId };
  const installDeps = { db, nodeId, now, newId: services.conductor.newId };
  const here = { nodeId };

  const registered = provider("registry", ["granted", "local"], now, async () => ({
    drafts: listCapabilitySummaries(registry, { limit: 500 }).flatMap((summary): Draft[] => {
      const descriptor = getCapability(registry, summary.ref, summary.executionNodeId);
      if (descriptor === undefined) return [];
      return [{
        key: `${summary.executionNodeId}\n${summary.ref}`,
        source: summary.usable ? "granted" : "local",
        form: "capability",
        title: summary.ref,
        summary: summary.summary,
        provides: [summary.ref],
        location: { nodeId: nodeIdSchema.parse(summary.executionNodeId) },
        trust: "verified",
        ...(descriptor.providedBy === undefined
          ? {}
          : { origin: `package ${descriptor.providedBy.packageId}@${descriptor.providedBy.version}` }),
        ...fromReadiness(descriptor.readiness),
      }];
    }),
  }));

  const tools = provider("tools", ["granted"], now, async () => ({
    drafts: nodeToolCatalogue().map((tool): Draft => ({
      key: tool.name,
      source: "granted",
      form: "capability",
      title: tool.name,
      summary: `${tool.label}: ${tool.description}`,
      availability: "available",
      location: here,
      trust: "verified",
    })),
  }));

  const packages = provider("packages", ["package"], now, async () => {
    const provided = packageProvidedCapabilities(registry);
    const index = readNodeDirectory(dataDir);
    const generations = new Map(
      (db.prepare("SELECT package_id, generation_id FROM package_generations WHERE node_id = ? AND superseded_at IS NULL")
        .all(nodeId) as { package_id: string; generation_id: string }[]).map((row) => [row.package_id, row.generation_id]),
    );
    return {
      drafts: listInstalledPackages(installDeps).map((installed): Draft => {
        const manifest = installedManifest(installed, dataDir, index);
        const refs = provided
          .filter((entry) => entry.generation === generations.get(installed.packageId))
          .map((entry) => entry.ref);
        const readiness = refs.flatMap((ref) => {
          const descriptor = getCapability(registry, ref, nodeId);
          return descriptor === undefined ? [] : [descriptor.readiness];
        });
        const usable = readiness.length === 0 || readiness.some(isUsable);
        const signIn = !usable && readiness.some((entry) => entry.installed && !entry.authenticated);
        const described = manifest === "unreadable" ? undefined : (manifest as { description?: string }).description;
        return {
          key: installed.packageId,
          source: "package",
          form: "package",
          title: `${installed.packageId}@${installed.version}`,
          summary: described ?? `Installed package (${installed.lane}); its description could not be read`,
          ...(refs.length === 0 ? {} : { provides: refs.slice(0, 16) }),
          availability: usable ? "available" : signIn ? "needs-connection" : "unavailable",
          ...(signIn ? { requires: { credential: true } } : {}),
          location: here,
          origin: `installed package (${installed.source.sourceTier})`,
          trust: "publisher-claimed",
          digest: installed.digest,
        };
      }),
    };
  });

  const mcpServers = provider("mcpservers", ["package"], now, async () => ({
    drafts: (services.serviceHost?.status() ?? []).map((service): Draft => ({
      key: service.key,
      source: "package",
      form: "mcp-server",
      title: service.packageId,
      summary: `MCP server run by package ${service.packageId}: ${service.state}${service.reason === undefined ? "" : ` (${service.reason})`}`,
      ...(service.refs.length === 0 ? {} : { provides: service.refs.slice(0, 16) }),
      availability: service.state === "running" ? "available" : "unavailable",
      location: here,
      trust: "verified",
    })),
  }));

  const pi = provider("pi", ["local"], now, async () => {
    const [skills, extensions] = await Promise.all([services.skills?.list() ?? [], services.extensions?.() ?? []]);
    return {
      drafts: [
        ...skills.map((skill): Draft => ({
          key: `skill\n${skill.source}\n${skill.name}`,
          source: "local",
          form: "skill",
          title: skill.name,
          summary: skill.description,
          availability: "available",
          location: here,
          origin: `pi ${skill.source} skill`,
          trust: "unverified",
        })),
        ...extensions.map((extension): Draft => ({
          key: `extension\n${extension.kind}\n${extension.name}`,
          source: "local",
          form: "extension",
          title: extension.name,
          summary: `Extension in pi's own directory (a ${extension.kind})`,
          availability: "available",
          location: here,
          origin: "pi extension",
          trust: "unverified",
        })),
      ],
    };
  });

  // Indexed projects that are still inside an approved folder. Nothing is scanned, and no path goes into a candidate.
  const projects = provider("projects", ["local"], now, async () => {
    const roots = services.projects.roots();
    return {
      drafts: listProjects(db, nodeId, 200)
        .filter((project) => inspectProjectDirectory(roots, project.path).ok)
        .map((project): Draft => ({
          key: project.projectId,
          source: "local",
          form: "project",
          title: project.name,
          summary: "Project in an approved folder on this machine",
          availability: "available",
          location: here,
          trust: "verified",
        })),
    };
  });

  const runtimes = provider("runtimes", ["runtime"], now, async () => {
    if (services.codingAgents === undefined) return { drafts: [] };
    const { agents } = await readCodingAgents(services.codingAgents);
    return {
      drafts: agents.filter((agent) => agent.state !== "not-installed").map((agent): Draft => {
        const signedOut = agent.state === "not-signed-in";
        return {
          key: agent.descriptor.runtimeId,
          source: "runtime",
          form: "runtime",
          title: agent.descriptor.displayName,
          summary: `Coding agent installed here (${agent.descriptor.displayName}${agent.descriptor.runtimeVersion === undefined ? "" : ` ${agent.descriptor.runtimeVersion}`}): ${agent.state}. Hand coding work to it.`,
          availability: agent.state === "available" ? "available" : signedOut ? "needs-connection" : "unavailable",
          ...(signedOut ? { requires: { credential: true } } : {}),
          location: { nodeId, runtimeId: agent.descriptor.runtimeId },
          trust: "verified",
        };
      }),
    };
  });

  // Coding tools on PATH that no adapter handles: looked for by name and never run.
  const localClis = provider("localclis", ["local"], now, async () => {
    const env = services.codingAgents?.source();
    if (env === undefined) return { drafts: [] };
    const handled = new Set((services.codingAgents?.agents ?? []).map((agent) => agent.adapter.command));
    return {
      drafts: findLocalCodingClis(env.PATH ?? env.Path)
        .filter((cli) => !handled.has(cli.command))
        .map((cli): Draft => ({
          key: cli.command,
          source: "local",
          form: "cli",
          title: `${cli.name} (${cli.command})`,
          summary: `Coding command-line tool found on this machine's PATH. It was not run, so its version and sign-in are not known. Clark cannot hand work to it as to a coding agent; ${
            cli.startable ? "it can only be run as a command, under the execution policy" : "and this machine cannot start its command file"
          }.`,
          availability: cli.startable ? "available" : "unavailable",
          location: here,
          origin: "PATH",
          trust: "unverified",
        })),
    };
  });

  // What those agents have of their own. Asked apart from the list of agents, so a slow one costs only its inventory.
  const inventories = provider("runtimeinventory", ["runtime"], now, async () => {
    const agents = services.codingAgents?.agents ?? [];
    const answers = await Promise.all(
      agents.map(async (agent) => ({ agent, inventory: await agent.inventory().catch(() => undefined) })),
    );
    const silent = answers.filter((entry) => entry.inventory === undefined).length;
    return {
      ...(silent === 0 ? {} : { note: `${String(silent)} coding agents could not list what they have` }),
      drafts: answers.flatMap(({ agent, inventory }): Draft[] => {
        if (inventory === undefined || (agent.state !== "available" && agent.state !== "not-signed-in")) return [];
        const { runtimeId, displayName } = agent.adapter;
        const signedOut = agent.state === "not-signed-in";
        return RUNTIME_INVENTORY_KINDS.flatMap(({ list }) => inventory[list].map((entry): Draft => ({
          key: `${runtimeId}\n${list}\n${entry.name}`,
          source: "runtime",
          form: INVENTORY_FORM[list],
          title: entry.name,
          summary: `${displayName} has this; only work handed to ${displayName} uses it.${entry.description === undefined ? "" : ` ${entry.description}`}`,
          availability: signedOut ? "needs-connection" : "available",
          ...(signedOut ? { requires: { credential: true } } : {}),
          location: { nodeId, runtimeId },
          origin: `${displayName} inventory`,
          trust: "unverified",
        })));
      }),
    };
  });

  const peers = provider("peers", ["peer"], now, async (query) => {
    const paired = listPeers(db).filter((peer) => peer.trustedAt !== null && peer.revokedAt === null);
    const say = ownerHostText(services.runtime);
    const answers = await Promise.all(
      paired.map(async (peer) => ({
        peer,
        answer: await askPeerCapabilities(services.runtime, peer.peerNodeId, {
          timeoutMs: Math.max(1, Math.min(5_000, query.budget.maxWallClockMs - 100)),
        }),
      })),
    );
    const silent = answers.filter((entry) => !entry.answer.ok).length;
    return {
      ...(silent === 0 ? {} : { note: `${String(silent)} of ${String(paired.length)} paired nodes could not say what they run` }),
      drafts: answers.flatMap(({ peer, answer }): Draft[] => {
        if (!answer.ok || !answer.summary.allowed) return [];
        const name = machineName(peer, say);
        return answer.summary.capabilities.map((capability): Draft => ({
          key: `${peer.peerNodeId}\n${capability.ref}`,
          source: "peer",
          form: "capability",
          title: capability.ref,
          summary: `${name} says it can run ${capability.ref} for this node${capability.ready ? "" : ", but not right now"}`,
          provides: [capability.ref],
          availability: capability.ready ? "available" : "unavailable",
          location: { nodeId: nodeIdSchema.parse(peer.peerNodeId) },
          origin: `paired node ${name}`,
          trust: "publisher-claimed",
        }));
      }),
    };
  });

  const directory = provider("directory", ["directory"], now, async () => {
    const installed = new Set(listInstalledPackages(installDeps).map((entry) => entry.packageId));
    const { listings, incomplete } = directoryListings({ env: process.env, dataDir }, installed);
    return {
      ...(incomplete === 0 ? {} : { note: `${String(incomplete)} directory sources could not be read from their saved copy` }),
      drafts: listings.map((listing): Draft => ({
        ...listing,
        source: "directory",
        trust: "publisher-claimed",
      })),
    };
  });

  return [registered, tools, packages, mcpServers, pi, projects, localClis, runtimes, inventories, peers, directory];
}

/** Lower case without diacritics, so "lịch" and "lich" find each other. */
function fold(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/đ/gu, "d");
}

const FILLER = new Set(["the", "and", "for", "with", "can", "help", "what", "that", "this", "from", "cho", "voi", "cua", "gi", "toi", "giup", "duoc", "cai", "nao", "la", "to", "a", "an", "of"]);

export function needWords(value: string): string[] {
  return fold(value).split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 1 && !FILLER.has(word));
}

/** Candidates that match the need, best first. `*` or a need with no usable word lists everything. */
function matching(candidates: readonly CapabilityCandidate[], query: CapabilityQuery): { candidate: CapabilityCandidate; score: number }[] {
  const wanted = [...new Set(needWords(query.need))];
  const refs = new Set<CapabilityRef>(query.capabilityRefs ?? []);
  const all = wanted.length === 0 && refs.size === 0;
  return candidates
    .map((candidate) => {
      const named = new Set(needWords(`${candidate.title} ${candidate.summary} ${(candidate.provides ?? []).join(" ")}`));
      const exact = (candidate.provides ?? []).some((ref) => refs.has(ref)) ? 100 : 0;
      return { candidate, score: exact + wanted.filter((word) => named.has(word)).length };
    })
    .filter((entry) => all || entry.score > 0)
    .sort((left, right) =>
      right.score - left.score ||
      Number(right.candidate.availability === "available") - Number(left.candidate.availability === "available") ||
      CAPABILITY_SOURCES.indexOf(left.candidate.source) - CAPABILITY_SOURCES.indexOf(right.candidate.source) ||
      left.candidate.title.localeCompare(right.candidate.title),
    );
}

const TIMED_OUT = Symbol("timed-out");

/** Ask every provider the budget allows, at once, and answer with what came back inside it. */
export async function searchCapabilityGraph(
  providers: readonly (CapabilityProvider & { lastNote?: () => string | undefined })[],
  input: CapabilityQuery,
): Promise<CapabilityGraphResponse> {
  const query = capabilityQuerySchema.parse(input);
  let asked = 0;
  const results = await Promise.all(
    providers.map(async (one): Promise<{ report: DiscoveryProviderReport; candidates: CapabilityCandidate[] }> => {
      const report = { providerId: one.providerId, found: 0 };
      const reachable = one.sources.some((source) => sourceWithinBudget(source, query.budget));
      if (!reachable || asked >= query.budget.maxProviders) {
        return { report: { ...report, state: "skipped" }, candidates: [] };
      }
      asked += 1;
      let timer: NodeJS.Timeout | undefined;
      try {
        const answer = await Promise.race([
          one.inventory(query),
          new Promise<typeof TIMED_OUT>((resolve) => {
            timer = setTimeout(() => resolve(TIMED_OUT), query.budget.maxWallClockMs);
          }),
        ]);
        if (answer === TIMED_OUT) return { report: { ...report, state: "timed-out" }, candidates: [] };
        const candidates = answer.filter((candidate) => sourceWithinBudget(candidate.source, query.budget));
        const note = one.lastNote?.();
        return { report: { ...report, state: "answered", found: candidates.length, ...(note === undefined ? {} : { note }) }, candidates };
      } catch {
        // The error stays on the node: it can name a table, a path or a command line.
        return { report: { ...report, state: "failed" }, candidates: [] };
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  const matched = matching(results.flatMap((result) => result.candidates), query);
  return {
    version: CAPABILITY_DISCOVERY_VERSION,
    ...(query.need === "*" ? {} : { need: query.need }),
    candidates: matched.slice(0, query.budget.maxCandidates).map((entry) => entry.candidate),
    matched: matched.length,
    providers: results.map((result) => result.report),
  };
}

/** The one query path the route, the agent's tool and the slash command all take. */
export function queryCapabilityGraph(
  services: CapabilityGraphServices,
  input: { need?: string | undefined; limit?: number | undefined; furthestSource?: CapabilitySource | undefined; reason?: CapabilityQuery["reason"] },
  now: () => Instant,
): Promise<CapabilityGraphResponse> {
  const need = input.need?.trim().slice(0, 500);
  return searchCapabilityGraph(capabilityGraphProviders(services, now), {
    version: CAPABILITY_DISCOVERY_VERSION,
    need: need === undefined || need === "" ? "*" : need,
    reason: input.reason ?? "user-asked",
    budget: {
      ...DEFAULT_DISCOVERY_BUDGET,
      ...(input.limit === undefined ? {} : { maxCandidates: Math.max(1, Math.min(100, Math.trunc(input.limit))) }),
      ...(input.furthestSource === undefined ? {} : { furthestSource: input.furthestSource }),
    },
  });
}
