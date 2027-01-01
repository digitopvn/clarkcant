import {
  type Instant,
  capabilityGraphResponseSchema,
  capabilitySourceSchema,
  improvementsResponseSchema,
  skillRevisionAnswerSchema,
  skillRevisionRequestSchema,
  skillStatusListSchema,
  machineSurfaceOf,
  parseModelPool,
  personOnlyRefusal,
  validateProfileAgainstCatalogue,
} from "@clarkcant/contracts";
import { z } from "zod";
import {
  autonomySettingsFromPolicy,
  listCapabilitySummaries,
  readExecutionPolicy,
} from "@clarkcant/core";
import { credentialNames } from "@clarkcant/storage";
import { nowInstant } from "@clarkcant/contracts";

import { queryCapabilityGraph } from "../capability-graph.ts";
import { readImprovements } from "../improvements.ts";
import { actOnSkill, skillStatuses } from "../skill-revisions.ts";
import { DEFAULT_NARROWING, readAutonomySettings, saveAutonomySettings } from "../autonomy-settings.ts";
import { cycleModelPool, readCurrentAlias, readModelPool, selectModelProfile, writeModelPool } from "../model-registry.ts";
import { availableCredentials, credentialSources } from "../readiness.ts";
import { commandIsolation } from "../execution-scope.ts";
import { ownerLocale } from "../host-text.ts";
import { toolsTab } from "../tool-catalogue.ts";
import { type NodeServices } from "../services.ts";
import { storeModelChoice } from "../application/model-choice.ts";
import { clarkVersion, readChangelog } from "../application/changelog.ts";
import { type GatewayRequest, type GatewayResponse, SURFACE_HEADER, fail, json, readJson } from "./http.ts";

const capabilityGraphQuery = z.object({
  need: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  furthest: capabilitySourceSchema.optional(),
});

/**
 * The node's own description, and the configuration a person sets on it.
 *
 * Identity (`/node`), what it can do (`/capabilities`, `/tools`, `/readiness`, `/extensions`,
 * `/pi-settings`), and the settings that decide what it runs (`/model`, `/model-pool`, `/autonomy`).
 *
 * The route owns its own HTTP: parsing a write, mapping a refusal to a status, and the shape of the
 * answer. Every dependency is a parameter, narrowed to the node fields these routes read, so nothing
 * here reaches for state it was not handed.
 *
 * `undefined` means "not one of mine", which is how the dispatch keeps the route order it had when
 * these branches lived in the gateway.
 */
export interface NodeRouteDeps {
  services: Pick<
    NodeServices,
    "runtime" | "model" | "currentModel" | "modelCatalogue" | "extensions" | "piSettings" | "turnControl" | "providerAuth"
    | "conductor" | "serviceHost" | "skills" | "codingAgents" | "projects" | "skillModel"
  >;
  request: GatewayRequest;
  segments: string[];
  at: () => string;
}

/**
 * The node and settings family. `undefined` means the request is not one of these routes.
 */
export async function handleNodeRoutes(deps: NodeRouteDeps): Promise<GatewayResponse | undefined> {
  const { request, segments } = deps;
  const { runtime } = deps.services;

  if (request.method === "GET" && request.path === "/node") {
    return json(200, {
      nodeId: runtime.identity.nodeId,
      label: runtime.identity.label,
      createdAt: runtime.identity.createdAt,
      // The device key's fingerprint is what a peer compares when pairing, so it is reported here
      // rather than only inside the pairing flow: a person asked "is this the right machine?" needs
      // to be able to read it out from the node they are standing at.
      fingerprint: runtime.identity.fingerprint,
      // Reported here rather than inferred by the client, so the settings surface can say what
      // this node is configured for before it has answered anything. `null` means no model, which
      // is a state worth showing plainly: the node answers from scripts and capabilities only.
      model: liveModel(deps.services),
      // The Clark version this node runs, so an app that cannot read one of its answers can say whether the node is
      // newer than it, rather than only that the answer did not read. "unknown" when the build record cannot be read.
      clarkVersion: clarkVersion(),
      // Whether commands here are kept inside their project, so a surface can say so rather than let a person assume it.
      commandIsolation: commandIsolation(),
    });
  }

  /*
   * What this version of Clark changed: the release notes embedded with the build, as Settings shows them. The same
   * read `/changelog` and `show_changelog` make (`application/changelog.ts`); `?since=1.4` keeps the releases after it.
   */
  if (request.method === "GET" && request.path === "/changelog") {
    const answer = readChangelog({ since: request.query.since });
    if (answer.ok) return json(200, answer.view);
    return answer.code === "invalid-version"
      ? fail(400, "INVALID_SCHEMA", answer.message)
      : fail(503, "CHANGELOG_UNAVAILABLE", answer.message);
  }

  if (request.method === "GET" && request.path === "/model") {
    // The catalogue comes from the SDK, so a provider added by upgrading pi appears here without this node changing,
    // and the current selection is reported beside it rather than inferred from it: a node configured for a model its
    // installation no longer offers is a state worth showing plainly instead of hiding.
    const catalogue = await (deps.services.modelCatalogue?.() ?? Promise.resolve([]));
    return json(200, { current: liveModel(deps.services), catalogue });
  }

  /*
   * A model a person chose.
   *
   * Stored, and read by the turn on every message: an open conversation switches to it from its next message, and a
   * node that runs no model yet starts with it the next time it starts. The answer names which, rather than implying a
   * change the person will not see.
   *
   * The choice is checked first, against the catalogue and the sign-ins: a stored model this installation cannot run,
   * or one whose provider is signed out, would fail every later turn with a message about a provider rather than about
   * the choice that caused it.
   */
  if (segments.length === 1 && segments[0] === "model" && request.method === "POST") {
    const parsed = readJson(request);
    if (!parsed.ok) return parsed.response;
    const provider = typeof parsed.value.provider === "string" ? parsed.value.provider.trim() : "";
    const id = typeof parsed.value.id === "string" ? parsed.value.id.trim() : "";
    if (provider === "" || id === "") {
      return fail(400, "INVALID_SCHEMA", "a model choice needs a provider and a model id");
    }
    const [catalogue, providerAuth] = await Promise.all([
      deps.services.modelCatalogue?.() ?? Promise.resolve([]),
      // A sign-in list that cannot be read leaves the choice checked against the catalogue alone, not refused.
      deps.services.providerAuth?.providerAuth().catch(() => undefined),
    ]);
    const stored = storeModelChoice(
      {
        db: runtime.db,
        ownerPrincipalId: runtime.identity.ownerPrincipalId,
        catalogue,
        hasTurnControl: deps.services.turnControl !== undefined,
        ...(providerAuth === undefined ? {} : { providerAuth }),
        locale: ownerLocale(runtime),
      },
      { provider, id },
    );
    if (!stored.ok) {
      return stored.code === "provider-signed-out"
        ? fail(409, "CAPABILITY_NOT_AUTHENTICATED", stored.message, { provider })
        : fail(400, "INVALID_SCHEMA", stored.message);
    }
    // When the choice takes effect, told rather than implied; the client turns either code into the
    // sentence beside the field.
    return json(200, { ok: true, stored: { provider, id }, applies: stored.applies });
  }

  /*
   * The autonomy settings, as the panel that predates the canonical policy reads and writes them.
   *
   * Both directions go through the one policy: the read projects it into the five legacy fields, and the write
   * translates those fields back into it — keeping the rules the legacy shape has no way to name, because a
   * write through a shape that cannot express a refusal must not delete one. Nothing here is a second copy of
   * the policy, and the narrowing table travels with the read because the panel shows what the guardrail is
   * allowed to ask for — a list the host owns and a model may only pick from.
   */
  if (request.method === "GET" && request.path === "/autonomy") {
    return json(200, {
      settings: readAutonomySettings(
        { db: runtime.db, now: () => nowInstant() },
        runtime.identity.ownerPrincipalId,
      ),
      policy: readExecutionPolicy(
        { db: runtime.db, now: () => nowInstant() },
        runtime.identity.ownerPrincipalId,
      ),
      narrowing: DEFAULT_NARROWING.map((entry) => ({ id: entry.id, description: entry.description })),
    });
  }

  if (request.method === "POST" && request.path === "/autonomy") {
    // The execution policy is the person's to write in this shape too (`isPersonOnlyRoute`).
    const surface = machineSurfaceOf(request.headers[SURFACE_HEADER]);
    if (surface !== undefined) {
      const refusal = personOnlyRefusal(surface, request.method, request.path);
      return fail(403, refusal.code, refusal.message, { surface });
    }
    const parsed = readJson(request);
    if (!parsed.ok) return parsed.response;
    const saved = saveAutonomySettings(
      { db: runtime.db, now: () => nowInstant() },
      runtime.identity.ownerPrincipalId,
      parsed.value.settings ?? parsed.value,
    );
    /*
     * A refused write is answered as a refusal. The panel renders the answer as the state of the node, so
     * reporting `ok: true` with a policy the registry would not store would describe a change that did not
     * happen — and the fields it names are the ones the user has to fix.
     */
    if (!saved.ok) return fail(400, saved.code, saved.message);
    // The scope is stated rather than implied: this node reads the policy per command, so the next command
    // already runs under it, and a panel that said "restart to apply" would be lying about that.
    return json(200, {
      ok: true,
      settings: autonomySettingsFromPolicy(saved.stored),
      policy: saved.stored,
      applies: "the next command this node runs",
    });
  }

  // The resource and capability graph, for the owner only: a paired node is answered by `/peers/capabilities`.
  if (segments.length === 2 && segments[0] === "capabilities" && segments[1] === "graph" && request.method === "GET") {
    const asked = capabilityGraphQuery.safeParse(request.query);
    if (!asked.success) return fail(400, "INVALID_SCHEMA", "need is at most 500 characters, limit is from 1 to 100, and furthest is a discovery source");
    const { need, limit, furthest } = asked.data;
    const answer = await queryCapabilityGraph(deps.services, { need, limit, furthestSource: furthest }, () => new Date().toISOString() as Instant);
    return { ...json(200, capabilityGraphResponseSchema.parse(answer)), cache: "no-store" };
  }

  // What keeps going wrong, worked out from this node's records when asked. Read only.
  if (segments.length === 1 && segments[0] === "improvements" && request.method === "GET") {
    const answer = readImprovements(deps.services, { at: nowInstant(), locale: ownerLocale(runtime) });
    return { ...json(200, improvementsResponseSchema.parse(answer)), cache: "no-store" };
  }

  // The skills kept under revisions. Every change is the person's (`isPersonOnlyRoute`).
  if (segments.length === 1 && segments[0] === "skill-revisions") {
    if (request.method === "GET") {
      return { ...json(200, skillStatusListSchema.parse({ skills: await skillStatuses(deps.services) })), cache: "no-store" };
    }
    if (request.method === "POST") {
      const body = readJson(request);
      if (!body.ok) return body.response;
      const asked = skillRevisionRequestSchema.safeParse(body.value);
      if (!asked.success) return fail(400, "INVALID_SCHEMA", "this is not a skill revision action in the expected form");
      const done = await actOnSkill(deps.services, asked.data);
      return done.ok ? json(200, skillRevisionAnswerSchema.parse(done.value)) : fail(409, done.code, done.message);
    }
  }

  if (segments.length === 1 && segments[0] === "capabilities" && request.method === "GET") {
    return json(200, {
      // Summaries only: dumping every tool schema into every turn is both expensive and a
      // prompt-injection surface, so a schema is loaded once a capability is chosen.
      capabilities: listCapabilitySummaries({ db: runtime.db, nodeId: runtime.identity.nodeId }),
    });
  }

  /*
   * The pool of models a person keeps.
   *
   * Read and written whole, like the autonomy settings, and checked against pi's own catalogue on the way in: a
   * stored profile this installation cannot run would fail every later turn with a message about a provider rather
   * than about the choice that caused it. The catalogue is not copied into the pool — it is consulted.
   */
  if (request.method === "GET" && request.path === "/model-pool") {
    const catalogue = await (deps.services.modelCatalogue?.() ?? Promise.resolve([]));
    const owner = runtime.identity.ownerPrincipalId;
    const pool = readModelPool(runtime.db, owner);
    return json(200, {
      pool,
      currentAlias: readCurrentAlias(runtime.db, owner),
      // Which profiles this node can actually run, so a panel can say so instead of leaving a row looking usable.
      checked: pool.profiles.map((profile) => ({
        alias: profile.alias,
        ...validateProfileAgainstCatalogue(profile, catalogue),
      })),
    });
  }

  if (request.method === "POST" && request.path === "/model-pool") {
    const parsed = readJson(request);
    if (!parsed.ok) return parsed.response;
    const catalogue = await (deps.services.modelCatalogue?.() ?? Promise.resolve([]));
    const pool = parseModelPool(parsed.value.pool ?? parsed.value);
    // Refused before it is stored: a profile this node cannot run is a promise it cannot keep, and the refusal names
    // which of the two identifiers was wrong.
    if (catalogue.length > 0) {
      for (const profile of pool.profiles) {
        const check = validateProfileAgainstCatalogue(profile, catalogue);
        if (!check.ok) return fail(400, "INVALID_SCHEMA", check.message);
      }
    }
    const stored = writeModelPool(runtime.db, runtime.identity.ownerPrincipalId, pool, nowInstant());
    return json(200, { ok: true, pool: stored });
  }

  /*
   * The hotkey: one press moves to the next enabled profile and writes what the next generation will run.
   *
   * What it deliberately does not do is touch the session underneath a running turn. Pi resolves a model when a
   * session is created, so the change is applied as a new generation at the next turn boundary — which is what the
   * answer says, rather than implying the running turn changed models mid-sentence.
   */
  if (request.method === "POST" && request.path === "/model-pool/cycle") {
    const cycled = cycleModelPool(runtime.db, runtime.identity.ownerPrincipalId, nowInstant());
    if (cycled.next === undefined) {
      return fail(409, "NO_MODEL_PROFILE", "pool này không có profile nào đang bật, nên không có gì để chuyển tới.");
    }
    return json(200, {
      ok: true,
      ...(cycled.current === undefined ? {} : { previous: cycled.current }),
      alias: cycled.next.alias,
      provider: cycled.next.provider,
      modelId: cycled.next.modelId,
      applies: "a new generation; the running turn is not touched",
    });
  }

  /*
   * Select a specific configured profile by alias, the counterpart of the hotkey above for the
   * app-control vocabulary (`model.select`): a click, an agent tool call and a voice request all name
   * a profile the same way, and this is the one route all three end up calling.
   */
  if (request.method === "POST" && request.path === "/model-pool/select") {
    const parsed = readJson(request);
    if (!parsed.ok) return parsed.response;
    const alias = typeof parsed.value.alias === "string" ? parsed.value.alias.trim() : "";
    if (alias === "") return fail(400, "INVALID_SCHEMA", "an alias is required");
    const selected = selectModelProfile(runtime.db, runtime.identity.ownerPrincipalId, alias, nowInstant());
    if (selected.next === undefined) {
      return fail(
        409,
        "NO_MODEL_PROFILE",
        `pool này không có profile "${alias}" nào đang bật, nên không đổi được model.`,
      );
    }
    return json(200, {
      ok: true,
      ...(selected.current === undefined ? {} : { previous: selected.current }),
      alias: selected.next.alias,
      provider: selected.next.provider,
      modelId: selected.next.modelId,
      applies: "a new generation; the running turn is not touched",
    });
  }

  /*
   * What pi loads on this machine.
   *
   * Names and kinds, never contents: an extension can hold a credential, and a listing that read files would be the place
   * it leaked from. Reported apart from this harness's own tools for the same reason the tab reports two lists - a reader
   * deciding whether something is possible needs to know which half would do it.
   */
  if (segments.length === 1 && segments[0] === "extensions" && request.method === "GET") {
    return json(200, { extensions: await (deps.services.extensions?.() ?? Promise.resolve([])) });
  }

  /*
   * What this node has already been told.
   *
   * Built for the first run, which should not ask for a provider, a model and a key that are already configured - and it
   * says nothing an operator could not read out of their own .env file. Names only, never values, and never a length.
   */
  if (segments.length === 1 && segments[0] === "readiness" && request.method === "GET") {
    const held = { env: process.env, vault: credentialNames(runtime.db, runtime.identity.ownerPrincipalId) };
    return json(200, {
      model: deps.services.model !== null,
      credentials: availableCredentials(held),
      // Where each key in effect comes from (`vault`, `environment` or `none`), so a card can say which one the node
      // uses when both places hold one. A source, never a value.
      sources: credentialSources(held),
    });
  }

  /*
   * pi's own configuration.
   *
   * Scalars, with anything whose name sounds like a secret already redacted by the adapter, which is also where the
   * decision not to read auth.json lives. A panel showing configuration has no business near a credentials file, and the
   * redaction happens at the one place that can see the file rather than on the way out of here.
   */
  if (segments.length === 1 && segments[0] === "pi-settings" && request.method === "GET") {
    return json(200, { settings: await (deps.services.piSettings?.() ?? Promise.resolve([])) });
  }

  /*
   * What this node can do, and what the agent it drives can do.
   *
   * Two lists rather than one, because they are two different things and a reader needs to know which is which: the
   * harness's tools are this node's own, and the agent's are pi's. An extension's tools are not listed because they
   * depend on pi's own configuration, and a list that guessed at them would be wrong in the one direction that
   * matters - claiming a capability this node does not have.
   */
  if (segments.length === 1 && segments[0] === "tools" && request.method === "GET") {
    // Labels and the note are the host's words, in the owner's interface language, read now.
    return json(200, toolsTab(ownerLocale(deps.services.runtime)));
  }

  return undefined;
}

/**
 * The model as it stands now: the boot configuration with the model, thinking level and turn limit the person has
 * since chosen.
 *
 * The boot snapshot alone would keep reporting what the node started with after a pick, so Settings and the
 * composer's statusline would name a model or a level the next turn no longer runs.
 */
function liveModel(services: Pick<NodeServices, "model" | "currentModel">): NodeServices["model"] {
  if (services.model === null) return null;
  const current = services.currentModel?.();
  if (current === undefined) return services.model;
  const { thinkingLevel: _bootThinking, maxWallClockMs: _bootLimit, ...boot } = services.model;
  return {
    ...boot,
    provider: current.provider,
    id: current.id,
    ...(current.thinkingLevel === undefined ? {} : { thinkingLevel: current.thinkingLevel }),
    ...(current.maxWallClockMs === undefined ? {} : { maxWallClockMs: current.maxWallClockMs }),
  };
}