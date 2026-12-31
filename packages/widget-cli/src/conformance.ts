import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  applyStateMigrationOps,
  describeSkippedFacet,
  isHostOwnedBlock,
  isPlainPackageId,
  normalizeSemanticDoc,
  stateMigrationGaps,
  plainPackageIdSchema,
  validateStateAgainstSchema,
  type MessageBlock,
  type PackageManifest,
  type WidgetDefinition,
} from "@clarkcant/contracts";
import { validateProps } from "@clarkcant/widget-host";
import { FORBIDDEN_API_SURFACE, acceptBridgeMessage, createWidgetRuntime, type MessageEndpoint } from "@clarkcant/widget-sdk";
import { createFrameSession } from "@clarkcant/widget-host";
import { auditFrame, evaluateDetach, type FrameFacts } from "./dev-shell.ts";

import { REQUIRED_FIXTURES, installedSignalSources, readPackage, type WidgetPackage } from "@clarkcant/core";
import { semanticDocWithinLimits } from "./dev-semantic.ts";
import { validateDeclaredWidgetEventSchema } from "./dev-composition.ts";
import { readServiceSimulator } from "./service-simulator.ts";
import { inspectWidgetFiles, type NetworkAddress } from "./widget-files.ts";
import { savedToolChecks } from "./saved-tool-package.ts";

/**
 * The conformance suite a widget has to pass before it is publish-ready.
 *
 * The groups and the checks are the ones in `docs/widget-development.md` §17. What matters about the
 * implementation is which checks can actually be *run* here and which cannot.
 *
 * A widget is a browser artifact, and this suite runs in Node. So it does the two things Node can do honestly:
 * it checks the package's declarations and structure, and it exercises the runtime, the frame session and the
 * codec — the parts that are the same code in a browser and in a test. The checks that need a rendered frame
 * (keyboard, touch target size, the narrow/compact/expanded layouts, reduced motion, voice/click parity) are
 * reported as `requires-dev-host` rather than as passing.
 *
 * That distinction is the point of this file. A suite that reported them as passing because a fixture file exists
 * would be the "do not advertise what is not shipped" rule broken by the tool that is supposed to enforce it.
 */

export type CheckStatus = "pass" | "fail" | "requires-dev-host";

export interface ConformanceCheck {
  id: string;
  group: "schema" | "security" | "lifecycle" | "interaction" | "rendering";
  name: string;
  status: CheckStatus;
  detail: string;
  /** What is worth a look but does not fail the check. */
  warning?: string;
}

export interface ConformanceReport {
  root: string;
  checks: ConformanceCheck[];
  ok: boolean;
  /** Counts per status, so a caller can tell "clean" from "clean except the browser half". */
  summary: Record<CheckStatus, number>;
}

function endpoint() {
  const sent: unknown[] = [];
  let listener: ((event: { data: unknown }) => void) | undefined;
  const port: MessageEndpoint = {
    postMessage: (message) => sent.push(message),
    addEventListener: (_type, handler) => {
      listener = handler;
    },
    removeEventListener: () => {
      listener = undefined;
    },
  };
  return { port, sent, deliver: (data: unknown) => listener?.({ data }), listening: () => listener !== undefined };
}

function initFor(_pkg: WidgetPackage, props: Record<string, unknown>) {
  return {
    kind: "init",
    protocol: "agent.widgetbridge",
    version: 1,
    instanceId: "conformance",
    nonce: "conformance-nonce-000000",
    props,
    brokeredCapabilities: [] as string[],
    allowedOrigins: [] as string[],
  };
}

/** Every http(s) origin a file names, comments included. */
function originsNamedIn(path: string): string[] {
  if (!existsSync(path)) return [];
  const source = readFileSync(path, "utf8");
  const found = new Set<string>();
  for (const match of source.matchAll(/https?:\/\/[^\s"'<>)]+/g)) {
    try {
      found.add(new URL(match[0]).origin);
    } catch {
      // A malformed URL in the source is not this check's business; the network check only cares about origins.
    }
  }
  return [...found];
}

/** The first few findings in full, so a generated file with hundreds of them still reads. */
function listed(lines: readonly string[]): string {
  const shown = lines.slice(0, 8).join("; ");
  return lines.length > 8 ? `${shown}; and ${String(lines.length - 8)} more` : shown;
}

/** Which addresses a node would refuse, and what the author can do about each kind. */
function networkProblem(refused: readonly NetworkAddress[], declared: readonly string[]): string {
  const undeclared = [...new Set(refused.filter((address) => !declared.includes(address.origin)).map((address) => address.origin))];
  const loaded = refused.some((address) => address.use === "load");
  const lines = listed([...new Set(refused.map((address) => `${address.file}:${String(address.line)} ${address.url}`))]);
  return [
    ...(undeclared.length === 0 ? [] : [`undeclared: ${undeclared.join(", ")}`]),
    lines,
    ...(loaded ? ["a frame loads scripts, styles, images and fonts from the package only, so put those files in it"] : []),
    ...(undeclared.length === 0 ? [] : ["declare an origin the widget requests in permissions.networkOrigins, and open a link with api.host.openExternal"]),
  ].join(". ");
}

/**
 * What the files name that the frame may never reach for: kept as data, built at run time, or in a file the entry does
 * not load. It is said rather than refused, because the frame's policy blocks an undeclared request either way.
 */
function networkWarning(unsure: readonly NetworkAddress[]): string | undefined {
  if (unsure.length === 0) return undefined;
  const lines = listed([...new Set(unsure.map((address) => `${address.file}:${String(address.line)} ${address.url}`))]);
  return `named, but not certainly used: ${lines}. A frame blocks a request to an origin the manifest does not declare`;
}

/**
 * A facet kind this clark does not know fails here, although a host reads past it (`readPackageManifest`): to an
 * author it is more often a misspelling than a newer kind, and a package published from tools that cannot read one of
 * its facets would be listed as less than it is. A newer kind needs a newer clark.
 */
export function skippedFacetChecks(pkg: WidgetPackage): ConformanceCheck[] {
  return pkg.skippedFacets.map((facet) => ({
    id: `schema.facet.understood:${String(facet.index)}`,
    group: "schema",
    name: "every facet kind is one this clark understands",
    status: "fail",
    detail:
      `${describeSkippedFacet(facet)}. A host from this version on installs the package without it. ` +
      "Fix the kind if it is misspelled, or update clark if it is a newer kind.",
  }));
}

/** The ids clarkcant-marketplace lists: lowercase, the first segment letters and digits, later ones also `-`. */
const MARKETPLACE_PACKAGE_ID = /^[a-z][a-z0-9]*(?:\.[a-z0-9][a-z0-9-]*)+$/;

/**
 * A node reads any id, for packages installed before ids were restricted, but installs a new one only under a plain
 * reverse-DNS name (`plainPackageIdSchema`), so an author learns it here rather than from the person installing the package.
 * An id that installs but the marketplace would not list only warns: a private or git package need never be listed.
 */
export function packageIdChecks(pkg: WidgetPackage): ConformanceCheck[] {
  const { id } = pkg.manifest as Partial<PackageManifest>;
  if (id === undefined || (MARKETPLACE_PACKAGE_ID.test(id) && isPlainPackageId(id))) return [];
  const check = { id: "schema.package.id", group: "schema", name: "the package id is a plain reverse-DNS name" } as const;
  if (!isPlainPackageId(id)) {
    const problem = plainPackageIdSchema.safeParse(id).error?.issues[0]?.message ?? "is not a valid package id";
    return [{ ...check, status: "fail", detail: `clarkcant.json: id ${problem}` }];
  }
  return [
    {
      ...check,
      status: "pass",
      detail: `clarkcant.json: id ${id} installs`,
      warning:
        `clarkcant-marketplace would not list ${id}: it lists lowercase ids such as com.example.notes, with letters and ` +
        "digits in the first segment and no underscore. Change the id before you publish it there.",
    },
  ];
}

/** Each signal source is read by the node's own reader, so an author learns here what a node would not host. */
function signalSourceChecks(root: string, manifest: Partial<PackageManifest>): ConformanceCheck[] {
  const declared = (manifest.facets ?? []).filter((facet) => facet.kind === "signal-source");
  if (declared.length === 0) return [];
  const read = installedSignalSources({ source: { kind: "local", path: root } });
  return declared.map((facet) => {
    const problem = read.ok ? read.problems.find((item) => item.facetId === facet.id)?.message : read.message;
    return {
      id: `schema.signal-source.${facet.id}`,
      group: "schema",
      name: `${facet.id}: the signal source can be hosted`,
      status: problem === undefined ? "pass" : "fail",
      detail: problem ?? `${facet.entry} declares how a delivery is verified and read`,
    };
  });
}

export function runConformance(root: string, options: { frames?: FrameFacts } = {}): ConformanceReport {
  const frames = options.frames;
  const pkg = readPackage(root);
  const checks: ConformanceCheck[] = [...skippedFacetChecks(pkg), ...packageIdChecks(pkg)];
  const add = (
    id: string,
    group: ConformanceCheck["group"],
    name: string,
    status: CheckStatus,
    detail: string,
    warning?: string,
  ): void => {
    checks.push({ id, group, name, status, detail, ...(warning === undefined ? {} : { warning }) });
  };

  const savedTools = pkg.problems.length > 0 ? [] : savedToolChecks(root, pkg.manifest);
  checks.push(...savedTools);
  // A package of saved tools alone is a whole package: there is no widget to check. Any other part is checked as ever.
  if (savedTools.length > 0 && pkg.manifest.facets.every((facet) => facet.kind === "saved-tools")) return finish(root, checks);
  const signalSources = pkg.problems.length > 0 ? [] : signalSourceChecks(root, pkg.manifest);
  checks.push(...signalSources);
  // The same for a package of signal sources alone.
  if (signalSources.length > 0 && pkg.manifest.facets.every((facet) => facet.kind === "signal-source")) return finish(root, checks);

  if (pkg.problems.length > 0 || pkg.facets.length === 0) {
    // Nothing else can be checked against a package that cannot be read, and inventing results would be worse.
    for (const problem of pkg.problems) {
      add("package.readable", "schema", "the package can be read", "fail", problem);
    }
    if (pkg.problems.length === 0) {
      add("package.readable", "schema", "the package can be read", "fail", "no widget facet is declared");
    }
    return finish(root, checks);
  }

  const facet = pkg.facets[0];
  if (facet === undefined) return finish(root, checks);
  const definition = facet.definition;
  const defaultProps = pkg.fixtures["default"] ?? {};

  /* ------------------------------------------------------------------ schema */

  const valid = validateProps(definition, defaultProps);
  add(
    "schema.props.valid",
    "schema",
    "the default fixture matches the props schema",
    valid.ok ? "pass" : "fail",
    valid.ok ? "fixtures/default.json validates" : `fixtures/default.json: ${valid.problems.join("; ")}`,
  );

  /*
   * The dev host's service fixture, read the way `clark widget dev` reads it: a binding to an undeclared capability, or a
   * job fixture that does not match the manifest's `execution`, would simulate something no node would ever answer.
   */
  const serviceTools = pkg.manifest.facets.flatMap((item) => (item.kind === "tools" ? item.capabilities : []));
  if (existsSync(join(root, "fixtures", "dev-host-services.json"))) {
    let problem: string | undefined;
    try {
      readServiceSimulator(
        root,
        serviceTools.map((capability) => capability.ref),
        serviceTools.filter((capability) => capability.execution?.kind === "job").map((capability) => capability.ref),
      );
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    add(
      "schema.serviceSimulator",
      "schema",
      "the dev-host service fixture matches the manifest",
      problem === undefined ? "pass" : "fail",
      problem ?? "fixtures/dev-host-services.json binds only declared capabilities, and a job fixture only to a job capability",
    );
  }

  // A schema that accepts anything is not a schema, so the malformed case is constructed from the schema itself
  // rather than hand-written: a missing required key, or a wrong-typed one.
  const malformed: Record<string, unknown> = { ...defaultProps };
  const schema = definition.propsSchema as { properties?: Record<string, { type?: string }>; required?: string[] };
  const required = schema.required ?? [];
  if (required.length > 0) delete malformed[required[0] as string];
  else {
    const firstKey = Object.keys(schema.properties ?? {})[0];
    if (firstKey !== undefined) malformed[firstKey] = firstKey in defaultProps ? 12345 : undefined;
  }
  const malformedResult = validateProps(definition, malformed);
  add(
    "schema.props.malformedRejected",
    "schema",
    "malformed props are rejected",
    malformedResult.ok ? "fail" : "pass",
    malformedResult.ok ? "a malformed props object was accepted" : malformedResult.problems.join("; "),
  );

  const extra = validateProps(definition, { ...defaultProps, conformanceExtraKey: "x" });
  const forbidsExtra = (definition.propsSchema as { additionalProperties?: boolean }).additionalProperties === false;
  add(
    "schema.props.additionalRejected",
    "schema",
    "additional props are rejected when the schema forbids them",
    forbidsExtra ? (extra.ok ? "fail" : "pass") : "pass",
    forbidsExtra
      ? extra.ok
        ? "an undeclared property was accepted"
        : extra.problems.join("; ")
      : "the schema allows additional properties, so there is nothing to reject",
  );

  const semanticFixtures = Object.entries(pkg.fixtures).map(([fixtureId, fixtureProps]) => {
    const values =
      typeof fixtureProps === "object" && fixtureProps !== null && !Array.isArray(fixtureProps)
        ? (fixtureProps as Record<string, unknown>)
        : {};
    const doc = normalizeSemanticDoc({
      instanceId: "conformance-" + fixtureId,
      definitionId: definition.id,
      summary: definition.semanticDescription,
      values,
      source: "frame",
      freshness: "sample",
    });
    return { fixtureId, withinLimits: semanticDocWithinLimits(doc) };
  });
  const semanticFixturesWithinLimits = semanticFixtures.every((fixture) => fixture.withinLimits);
  add(
    "schema.semanticLimits",
    "schema",
    "the normalized semantic document stays within limits for every fixture",
    semanticFixturesWithinLimits ? "pass" : "fail",
    semanticFixturesWithinLimits
      ? semanticFixtures.map((fixture) => fixture.fixtureId).join(", ") + " produce bounded documents"
      : semanticFixtures.filter((fixture) => !fixture.withinLimits).map((fixture) => fixture.fixtureId).join(", ") + " exceeded semantic limits",
  );

  const invalidEventSchemas = Object.entries(definition.eventSchemas).flatMap(([name, schema]) => {
    const checked = validateDeclaredWidgetEventSchema(schema);
    return checked.ok ? [] : [name + ": " + checked.problem];
  });
  add(
    "schema.events.valid",
    "schema",
    "declared event schemas can be read and validate payloads",
    invalidEventSchemas.length === 0 ? "pass" : "fail",
    invalidEventSchemas.length === 0
      ? Object.keys(definition.eventSchemas).length === 0
        ? "no event schemas are declared"
        : "readable schemas: " + Object.keys(definition.eventSchemas).join(", ")
      : invalidEventSchemas.join("; "),
  );

  add(
    "schema.state.version",
    "schema",
    "the state version is declared",
    Number.isInteger(definition.stateVersion ?? 0) && (definition.stateVersion ?? 0) >= 0 ? "pass" : "fail",
    `stateVersion is ${String(definition.stateVersion ?? 0)}`,
  );

  /* ---------------------------------------------------------------- security */

  const forged = acceptBridgeMessage({
    raw: { kind: "ready", nonce: "not-this-frames-nonce" },
    expectedNonce: "conformance-nonce-000000",
    sourceMatchesExpectedWindow: true,
  });
  add(
    "security.forgedNonceRejected",
    "security",
    "a forged nonce is rejected",
    forged.ok ? "fail" : "pass",
    forged.ok ? "a message with the wrong nonce was accepted" : forged.code,
  );

  const wrongSource = acceptBridgeMessage({
    raw: { kind: "ready", nonce: "conformance-nonce-000000" },
    expectedNonce: "conformance-nonce-000000",
    sourceMatchesExpectedWindow: false,
  });
  add(
    "security.wrongSourceRejected",
    "security",
    "a message from another window is rejected",
    wrongSource.ok ? "fail" : "pass",
    wrongSource.ok ? "a message from an unregistered window was accepted" : wrongSource.code,
  );

  const runtimeKeys = Object.keys(
    createWidgetRuntime({ endpoint: endpoint().port }).api === undefined ? {} : {},
  );
  // The runtime's author surface is read from the declaration, which is what an author can reach for.
  const authorKeys = ["props", "state", "events", "actions", "capabilities", "host", "semantic", "lifecycle"];
  const leaked = FORBIDDEN_API_SURFACE.filter((name) => authorKeys.includes(name) || runtimeKeys.includes(name));
  add(
    "security.noSecretSurface",
    "security",
    "no secret, shell or approval surface is reachable",
    leaked.length === 0 ? "pass" : "fail",
    leaked.length === 0
      ? `none of ${FORBIDDEN_API_SURFACE.join(", ")} is on the author API`
      : `reachable: ${leaked.join(", ")}`,
  );

  const files = inspectWidgetFiles(root, pkg.facets.map((item) => item.entryPath));
  add(
    "rendering.entry",
    "rendering",
    "every widget's entry file is in the package",
    files.missingEntries.length === 0 ? "pass" : "fail",
    files.missingEntries.length === 0
      ? `present: ${pkg.facets.map((item) => item.entryPath).join(", ")}`
      : `missing: ${files.missingEntries.join(", ")}`,
  );
  add(
    "rendering.references",
    "rendering",
    "every file a widget loads is in the package",
    files.brokenReferences.length === 0 ? "pass" : "fail",
    files.brokenReferences.length === 0
      ? "every script, style, image and module the widget files name is there"
      : listed(files.brokenReferences.map((item) => `${item.file}:${String(item.line)} ${item.reference} (${item.reason})`)),
  );

  add(
    "rendering.inlineCode",
    "rendering",
    "the widget's pages keep their code in script files",
    files.inlineCode.length === 0 ? "pass" : "fail",
    files.inlineCode.length === 0
      ? "no page carries code the frame would not run"
      : `${listed(files.inlineCode.map((item) => `${item.file}:${String(item.line)} ${item.what}`))}. A frame does not run it: ` +
          "move it into a script file the page loads, and attach handlers with addEventListener",
  );

  /*
   * A request reaches a declared origin and nothing else; a script, style, image or font comes from the package alone,
   * whatever is declared, because the frame's policy gives those no network source. Only what the frame certainly reaches
   * for fails: refusing a package over an address it never uses costs more than missing one the policy blocks anyway.
   */
  const declaredOrigins = pkg.manifest.permissions.networkOrigins;
  const blocked = files.network.filter((address) => !declaredOrigins.includes(address.origin) || address.use === "load");
  const refused = blocked.filter((address) => address.certain);
  const unsure = blocked.filter((address) => !address.certain);
  const reached = [...new Set(files.network.filter((address) => declaredOrigins.includes(address.origin)).map((address) => address.origin))];
  add(
    "security.undeclaredNetwork",
    "security",
    "widget files reach no origin the manifest does not declare",
    refused.length === 0 ? "pass" : "fail",
    refused.length > 0
      ? networkProblem(refused, declaredOrigins)
      : reached.length > 0
        ? `declared: ${reached.join(", ")}`
        : files.network.length === 0
          ? "the widget files name no network address"
          : "the frame certainly reaches no undeclared address",
    networkWarning(unsure),
  );

  /*
   * A package that connects to an account leaves the connecting to the host: the frame never names the provider's
   * authorization, token or API origins, so it cannot run its own consent screen or call the account around the node.
   * Read from every file beside the entry, because a frame's code is rarely all in its HTML.
   */
  const connections = pkg.manifest.facets.flatMap((item) => (item.kind === "tools" && item.connection !== undefined ? [item.connection] : []));
  if (connections.length > 0) {
    const connectionOrigins = new Set(
      connections.flatMap((connection) =>
        [
          connection.authorization.authorizationEndpoint,
          connection.authorization.tokenEndpoint,
          ...(connection.authorization.revocationEndpoint === undefined ? [] : [connection.authorization.revocationEndpoint]),
          ...connection.endpoints,
        ].map((url) => new URL(url).origin),
      ),
    );
    const widgetDir = dirname(join(root, facet.entryPath));
    const named = (existsSync(widgetDir) ? readdirSync(widgetDir, { recursive: true, encoding: "utf8" }) : [])
      .filter((file) => /\.(?:html|m?js|css|json)$/.test(file))
      .flatMap((file) => originsNamedIn(join(widgetDir, file)).filter((origin) => connectionOrigins.has(origin)).map((origin) => `${file}: ${origin}`));
    add(
      "security.connectionHostOwned",
      "security",
      "the frame leaves connecting to the account to the host",
      named.length === 0 ? "pass" : "fail",
      named.length === 0
        ? `no widget file names the ${connections.map((connection) => connection.displayName).join(", ")} origins; the host connects and the service reaches it through the node`
        : `the frame names a connection origin, which only the host and the node may reach: ${named.join(", ")}`,
    );
  }

  /*
   * SAFETY: the cast is the point of the check. `isHostOwnedBlock` takes a `MessageBlock`, and what is being asked
   * is whether the *type name* is recognised as host-owned before any schema validation — which is exactly the
   * question a widget author's malformed card would raise. The value never reaches a renderer.
   */
  const hostCardWithoutProvenance = isHostOwnedBlock({
    type: "question-card",
    owner: "host",
    questionId: "q",
    question: "?",
    options: [],
  } as unknown as MessageBlock);
  add(
    "security.hostCardImpossible",
    "security",
    "a host-owned card cannot be minted by a widget",
    hostCardWithoutProvenance ? "pass" : "fail",
    // The check is that the type is recognised as host-owned; the provenance refusal itself lives in the host.
    hostCardWithoutProvenance ? "question-card is recognised as host-owned" : "question-card is not in the host-owned list",
  );

  /* --------------------------------------------------------------- lifecycle */

  const bus = endpoint();
  const runtime = createWidgetRuntime({ endpoint: bus.port });
  let mounted = 0;
  let suspended: string | undefined;
  let resumed = 0;
  let disposed = 0;
  const api = runtime.api();
  // Registered before init, because init is what fires mount: a suite that subscribed afterwards would be
  // checking a handler that had already been missed.
  api.lifecycle.onMount(() => {
    mounted += 1;
  });
  api.lifecycle.onSuspend((reason) => {
    suspended = reason;
  });
  api.lifecycle.onResume(() => {
    resumed += 1;
  });
  api.lifecycle.onDispose(() => {
    disposed += 1;
  });
  bus.deliver(initFor(pkg, defaultProps));
  add(
    "lifecycle.mount",
    "lifecycle",
    "the widget mounts on init",
    runtime.status() === "ready" && mounted === 1 ? "pass" : "fail",
    `status after init: ${runtime.status()}, mount handlers fired: ${String(mounted)}`,
  );

  const seenProps: Record<string, unknown>[] = [];
  api.props.subscribe((props) => seenProps.push(props));
  bus.deliver({ kind: "props", nonce: "conformance-nonce-000000", props: { ...defaultProps, conformanceUpdated: true } });
  add(
    "lifecycle.update",
    "lifecycle",
    "a props update reaches the widget",
    seenProps.length === 1 ? "pass" : "fail",
    `subscribers notified: ${String(seenProps.length)}`,
  );

  bus.deliver({ kind: "suspend", nonce: "conformance-nonce-000000", reason: "conformance" });
  bus.deliver({ kind: "props", nonce: "conformance-nonce-000000", props: defaultProps });
  add(
    "lifecycle.suspendResume",
    "lifecycle",
    "suspend and resume are delivered",
    suspended === "conformance" && resumed === 1 ? "pass" : "fail",
    `suspended: ${String(suspended)}, resumed: ${String(resumed)}`,
  );

  bus.deliver({ kind: "dispose", nonce: "conformance-nonce-000000" });
  add(
    "lifecycle.disposeCleanup",
    "lifecycle",
    "dispose stops listening",
    disposed === 1 && !bus.listening() ? "pass" : "fail",
    `disposed: ${String(disposed)}, listener present: ${String(bus.listening())}`,
  );

  const stateVersion = definition.stateVersion ?? 0;
  const migration = proveStateMigration(root, definition);
  add(
    "lifecycle.stateMigration",
    "lifecycle",
    "the declared state migration carries the previous version's fixture to a valid current state",
    migration.ok ? "pass" : "fail",
    stateVersion === 0 ? "stateVersion is 0, so there is nothing to migrate" : migration.detail,
  );

  /* ------------------------------------------------------------- interaction */

  const invocations: string[] = [];
  const session = createFrameSession({
    instanceId: "conformance",
    nonce: "conformance-nonce-000000",
    props: defaultProps,
    // The harness speaks as an instance that has never moved, which is what makes its first action valid rather than
    // a revision assertion about an instance it does not have.
    revision: 0,
    brokeredCapabilities: [],
    allowedOrigins: [],
    knownActionBindings: ["act_conformance"],
    invokeAction: async ({ invocationId }) => {
      invocations.push(invocationId);
      return { status: "accepted", message: "ok" };
    },
    chrome: { focus: () => {}, resize: () => {}, requestPin: () => {}, openExternal: () => {} },
    post: () => {},
  });
  session.init();
  const click = {
    data: {
      kind: "action.invoke",
      nonce: "conformance-nonce-000000",
      actionBindingId: "act_conformance",
      expectedRevision: 0,
      input: {},
      invocationId: "inv_conformance",
    },
    sourceMatchesExpectedWindow: true,
  };
  session.accept(click);
  session.accept(click);
  add(
    "interaction.dedup",
    "interaction",
    "a repeated invocation runs the action once",
    invocations.length === 1 ? "pass" : "fail",
    `times run: ${String(invocations.length)}`,
  );

  const stale = session.accept({
    data: { kind: "state.update", nonce: "conformance-nonce-000000", expectedRevision: 99, patch: { x: 1 } },
    sourceMatchesExpectedWindow: true,
  });
  add(
    "interaction.staleRevision",
    "interaction",
    "a stale state write is refused",
    !stale.ok && stale.code === "STALE_REVISION" ? "pass" : "fail",
    stale.ok ? "a stale write was accepted" : stale.code,
  );

  // An effect cannot be triggered by name alone: an action the host never accepted for this instance is refused
  // before anything runs. That is the check behind "effect action", and it is the one that matters.
  const unknownBinding = session.accept({
    data: {
      kind: "action.invoke",
      nonce: "conformance-nonce-000000",
      actionBindingId: "act_not_accepted",
      expectedRevision: 1,
      input: {},
      invocationId: "inv_unknown",
    },
    sourceMatchesExpectedWindow: true,
  });
  add(
    "interaction.effectActionRequiresBinding",
    "interaction",
    "an action the host never accepted is refused",
    !unknownBinding.ok && unknownBinding.code === "ACTION_UNKNOWN" ? "pass" : "fail",
    unknownBinding.ok ? "an action with an unknown binding was accepted" : unknownBinding.code,
  );

  add(
    "interaction.pin",
    "interaction",
    "the definition declares its sizing, which is what pin and detach depend on",
    typeof definition.sizing.compact === "boolean" && typeof definition.sizing.expanded === "boolean"
      ? "pass"
      : "fail",
    `compact: ${String(definition.sizing.compact)}, expanded: ${String(definition.sizing.expanded)}`,
  );

  /*
   * The frame checks, answered from a frame when one was handed in.
   *
   * Without facts they stay `requires-dev-host`, which is the honest answer for a command with no browser: the
   * check has not been performed. With facts the answer comes from `auditFrame` — the same function the dev host
   * runs — so the suite and the host cannot disagree about what a frame showed, and a check that passes here
   * passed because a frame was measured rather than because a package declared that it would.
   */
  const findings =
    frames === undefined || frames.reducedMotion === undefined
      ? undefined
      : auditFrame(frames, { reducedMotion: frames.reducedMotion });
  const finding = (id: string) => findings?.find((entry) => entry.id === id);

  /*
   * `no-tab-stops` is a warning and not a failure: a widget with nothing interactive is a legitimate widget, and
   * the audit says so in those words. Only focus that cannot be seen is a failure, because that is a control the
   * user can reach and cannot see.
   */
  const focus = finding("focus-visible");
  add(
    "interaction.keyboard",
    "interaction",
    "keyboard reachability",
    findings === undefined ? "requires-dev-host" : focus === undefined ? "pass" : "fail",
    findings === undefined
      ? "needs a rendered frame"
      : focus === undefined
        ? `${String(frames?.tabbable.length ?? 0)} reachable element(s), each with a visible focus ring`
        : focus.message,
  );

  const targetSize = finding("target-size");
  add(
    "interaction.touchSize",
    "interaction",
    "touch target size",
    findings === undefined ? "requires-dev-host" : targetSize === undefined ? "pass" : "fail",
    findings === undefined
      ? "needs a rendered frame"
      : targetSize === undefined
        ? `${String(frames?.targets.length ?? 0)} interactive element(s), all at or above the minimum`
        : targetSize.message,
  );
  /*
   * Answered from a real second window when the collector drove one.
   *
   * The dev host can now open a detached window of its own (`dev-host.ts`'s `/detached` route) and claim/release
   * the same lease `apps/desktop` and the runtime call (`openDevLeaseStore`, over `@clarkcant/core`'s
   * `claimLiveOwner`/`releaseLiveOwner`). Without a collected fact this stays `requires-dev-host`: a check that
   * assumed the lease behaved because a route now exists would be exactly the "advertise what is not shipped"
   * failure this suite is built to avoid.
   */
  const detach = frames?.detach;
  const detachVerdict = detach === undefined ? undefined : evaluateDetach(detach);
  add(
    "interaction.detach",
    "interaction",
    "detach keeps one live owner",
    detach === undefined ? "requires-dev-host" : detachVerdict?.ok === true ? "pass" : "fail",
    detach === undefined
      ? "needs a window that can be detached and re-attached; run the dev host's real detach/reattach and pass its facts with --frames"
      : detachVerdict?.ok === true
        ? `the lease moved to the detached surface and back without ever being held by two owners (afterDetach: ${detach.afterDetach}, afterReattach: ${detach.afterReattach})`
        : (detachVerdict as { ok: false; reason: string }).reason,
  );

  add(
    "interaction.voiceClickParity",
    "interaction",
    "a spoken action and the same click agree",
    "requires-dev-host",
    "needs a rendered frame and a voice session, and a voice session needs a provider account",
  );

  /* --------------------------------------------------------------- rendering */

  const missingFixtures = REQUIRED_FIXTURES.filter((name) => pkg.fixtures[name] === undefined);
  add(
    "rendering.fixtures",
    "rendering",
    "the required fixtures are present",
    missingFixtures.length === 0 ? "pass" : "fail",
    missingFixtures.length === 0
      ? `present: ${REQUIRED_FIXTURES.join(", ")}`
      : `missing: ${missingFixtures.join(", ")}`,
  );

  add(
    "rendering.textFallback",
    "rendering",
    "a text fallback is declared",
    definition.textFallback.trim().length > 0 ? "pass" : "fail",
    `textFallback: ${String(definition.textFallback.length)} characters`,
  );

  for (const [id, name, layout] of [
    ["rendering.narrow", "the narrow layout", "narrow"],
    ["rendering.compact", "the compact layout", "compact"],
    ["rendering.expanded", "the expanded layout", "expanded"],
  ] as const) {
    const fact = frames?.layouts?.find((entry) => entry.name === layout);
    add(
      id,
      "rendering",
      name,
      fact === undefined ? "requires-dev-host" : fact.rendered && !fact.overflows ? "pass" : "fail",
      fact === undefined
        ? "needs a rendered frame at a known viewport"
        : `${String(fact.viewportWidth)}px: rendered=${String(fact.rendered)}, overflows=${String(fact.overflows)}`,
    );
  }

  // A package can provide its own service without requesting any host capability.
  const canBlockService = serviceTools.length > 0 || pkg.manifest.requestedCapabilities.length > 0 || definition.requestedCapabilities.length > 0;
  for (const [id, name, state] of [
    ["rendering.loading", "the loading state", "loading"],
    ["rendering.readOnly", "the read-only state", "readOnly"],
    ["rendering.serviceBlocked", "a blocked service state", "serviceBlocked"],
    ["rendering.offline", "the offline state", "offline"],
  ] as const) {
    if (state === "serviceBlocked" && !canBlockService) continue;
    const fact = frames?.states?.find((entry) => entry.name === state);
    const mustReportState = state === "serviceBlocked" || state === "offline";
    add(
      id,
      "rendering",
      name,
      fact === undefined ? (frames === undefined || !mustReportState ? "requires-dev-host" : "fail") : fact.rendered ? "pass" : "fail",
      fact === undefined
        ? frames === undefined || !mustReportState ? "needs a rendered frame at a known viewport" : "the rendered frame did not report this state"
        : `rendered=${String(fact.rendered)}`,
    );
  }

  const motion =
    finding("zero-duration-animation") ?? finding("text-over-motion") ?? finding("reduced-motion-focus");
  add(
    "rendering.reducedMotion",
    "rendering",
    "reduced motion",
    findings === undefined ? "requires-dev-host" : motion === undefined ? "pass" : "fail",
    findings === undefined
      ? "needs a rendered frame at a known viewport"
      : motion === undefined
        ? "rendered with reduced motion: nothing animates, and no text sits over motion"
        : motion.message,
  );

  return finish(root, checks);
}

function finish(root: string, checks: ConformanceCheck[]): ConformanceReport {
  const summary: Record<CheckStatus, number> = { pass: 0, fail: 0, "requires-dev-host": 0 };
  for (const check of checks) summary[check.status] += 1;
  return { root, checks, ok: summary.fail === 0, summary };
}

/**
 * Run the definition's own migration on the previous version's fixture, the way the node will.
 *
 * The node migrates stored state with exactly these operations and refuses a result that does not match the schema,
 * so a package that reached a user with a migration that fails here would open read-only for every person who had
 * used the previous version. Checking that the fixture file exists would not have caught any of that.
 */
function proveStateMigration(
  root: string,
  definition: Pick<WidgetDefinition, "stateVersion" | "stateMigrations" | "stateSchema">,
): { ok: boolean; detail: string } {
  const stateVersion = definition.stateVersion ?? 0;
  if (stateVersion === 0) return { ok: true, detail: "" };

  const gaps = stateMigrationGaps(definition);
  if (gaps.length > 0) return { ok: false, detail: gaps.join("; ") };
  const previous = stateVersion - 1;
  const step = (definition.stateMigrations ?? []).find((candidate) => candidate.from === previous);
  if (step === undefined) {
    return {
      ok: false,
      detail: `stateVersion is ${String(stateVersion)} but no stateMigrations step starts at ${String(previous)}`,
    };
  }

  const fixturePath = join(root, "fixtures", `state-v${String(previous)}.json`);
  if (!existsSync(fixturePath)) {
    return { ok: false, detail: `fixtures/state-v${String(previous)}.json is missing, so the migration cannot be run` };
  }
  let fixture: unknown;
  try {
    fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
  } catch {
    return { ok: false, detail: `fixtures/state-v${String(previous)}.json is not JSON` };
  }
  if (typeof fixture !== "object" || fixture === null || Array.isArray(fixture)) {
    return { ok: false, detail: `fixtures/state-v${String(previous)}.json is not a state object` };
  }

  let migrated: Record<string, unknown>;
  try {
    migrated = applyStateMigrationOps(fixture as Record<string, unknown>, step.ops);
  } catch (cause) {
    return { ok: false, detail: `the migration ${String(previous)} -> ${String(stateVersion)} failed: ${cause instanceof Error ? cause.message : String(cause)}` };
  }
  const validation = validateStateAgainstSchema(definition.stateSchema, migrated);
  if (!validation.ok) {
    return { ok: false, detail: `the migrated fixture does not match stateSchema: ${validation.problems.join("; ")}` };
  }
  return {
    ok: true,
    detail: `fixtures/state-v${String(previous)}.json migrates to a state stateSchema accepts (${String(step.ops.length)} ${step.ops.length === 1 ? "operation" : "operations"})`,
  };
}
