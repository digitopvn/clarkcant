import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runCli } from "../src/cli.ts";
import { runConformance } from "../src/conformance.ts";
import type { FrameFacts } from "../src/dev-shell.ts";
import { packageManifestSchema } from "@clarkcant/contracts";
import { readPackage } from "@clarkcant/core";

/**
 * The author's three commands, run for real.
 *
 * The tests scaffold into temporary directories so they can also exercise invalid edits. Service checks use the
 * dev host's notes fixture and a reference package with its own service.
 *
 * The status split is the other thing worth testing. A widget is a browser artifact and this runs in Node, so the
 * checks that need a rendered frame are reported as `requires-dev-host`. A suite that marked them passing because a
 * fixture file exists would be the "do not advertise what is not shipped" rule broken by the tool that is meant to
 * enforce it — so the count is asserted, not just the absence of failures.
 */

const created: string[] = [];
const notesService = join(import.meta.dirname, "../../../apps/web/e2e/fixtures/notes-service");

async function tempPackage(template: "blank" | "form" | "dashboard" = "blank"): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), "clark-widget-"));
  created.push(root);
  const code = await runCli(["widget", "init", root, "--template", template]);
  expect(code).toBe(0);
  return root;
}

afterEach(() => {
  for (const root of created.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("clark widget init", () => {
  it("scaffolds the layout the standard describes", async () => {
    const root = await tempPackage("dashboard");

    for (const path of [
      "clarkcant.json",
      "widgets/main/widget.json",
      "widgets/main/index.html",
      "fixtures/default.json",
      "fixtures/empty.json",
      "fixtures/error.json",
      "fixtures/compact.json",
      "README.md",
      "LICENSE",
    ]) {
      expect(existsSync(join(root, path)), `${path} was not created`).toBe(true);
    }
  });

  it("creates a package that passes its own conformance suite", async () => {
    const result = runConformance(await tempPackage("form"));

    // The template is the first thing an author runs the suite against, so a template that fails would teach them
    // the wrong lesson about what the suite is for.
    expect(result.checks.filter((check) => check.status === "fail").map((check) => check.id)).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("writes the canonical manifest, not the widget-only format it still reads", async () => {
    const root = await tempPackage();
    const manifest: unknown = JSON.parse(readFileSync(join(root, "clarkcant.json"), "utf8"));

    expect(packageManifestSchema.safeParse(manifest).success).toBe(true);
    expect(manifest).toMatchObject({ schemaVersion: 2, facets: [{ kind: "ui", isolation: "isolated-ui" }] });
  });

  it("refuses an unknown template instead of quietly scaffolding blank", async () => {
    const root = join(tmpdir(), "clark-widget-unknown");
    const code = await runCli(["widget", "init", root, "--template", "nope"]);

    expect(code).toBe(2);
    expect(existsSync(root)).toBe(false);
  });
});

describe("the conformance status split", () => {
  it("checks semantic limits for every fixture and refuses an unreadable declared event schema", async () => {
    const root = await tempPackage("form");
    const definitionPath = join(root, "widgets/main/widget.json");
    const definition = JSON.parse(readFileSync(definitionPath, "utf8")) as Record<string, unknown>;
    const valid = runConformance(root);
    expect(valid.checks.find((check) => check.id === "schema.semanticLimits")).toMatchObject({ status: "pass" });
    expect(valid.checks.find((check) => check.id === "schema.events.valid")).toMatchObject({ status: "pass" });

    definition.eventSchemas = { "selection.change": { type: "unsupported-schema-type" } };
    writeFileSync(definitionPath, JSON.stringify(definition, null, 2) + "\n");
    const invalid = runConformance(root);
    expect(invalid.checks.find((check) => check.id === "schema.events.valid")).toMatchObject({ status: "fail" });
    expect(invalid.ok).toBe(false);
  });

  it("reports the browser checks as unverified rather than as passing", async () => {
    const result = runConformance(await tempPackage());
    const unverified = result.checks.filter((check) => check.status === "requires-dev-host").map((check) => check.id);

    // Named individually: the point is that this command does not claim them.
    expect(unverified).toContain("interaction.keyboard");
    expect(unverified).toContain("interaction.touchSize");
    expect(unverified).toContain("interaction.voiceClickParity");
    expect(unverified).toContain("rendering.reducedMotion");
    expect(unverified).toContain("rendering.narrow");
    expect(result.checks.some((check) => check.id === "rendering.serviceBlocked")).toBe(false);
    expect(runConformance(notesService).checks.find((check) => check.id === "rendering.serviceBlocked")?.status).toBe("requires-dev-host");
    expect(unverified).toContain("rendering.offline");
    expect(result.summary["requires-dev-host"]).toBe(unverified.length);
  });

  it("does the checks Node can honestly do", async () => {
    const result = runConformance(await tempPackage());
    const passed = result.checks.filter((check) => check.status === "pass").map((check) => check.id);

    // These are real: the runtime, the frame session and the codec are the same code in a browser and in a test.
    expect(passed).toContain("schema.props.valid");
    expect(passed).toContain("schema.props.malformedRejected");
    expect(passed).toContain("schema.props.additionalRejected");
    expect(passed).toContain("security.forgedNonceRejected");
    expect(passed).toContain("security.wrongSourceRejected");
    expect(passed).toContain("security.noSecretSurface");
    expect(passed).toContain("lifecycle.mount");
    expect(passed).toContain("lifecycle.suspendResume");
    expect(passed).toContain("lifecycle.disposeCleanup");
    expect(passed).toContain("interaction.dedup");
    expect(passed).toContain("interaction.staleRevision");
  });
});

describe("the frame checks, when a frame was measured", () => {
  /** Example frame facts for the standalone form. */
  const clean: FrameFacts = {
    tabbable: [{ name: "Nút", focusVisible: true }],
    targets: [{ name: "Nút", width: 40, height: 32 }],
    images: [{ src: "a.png", alt: "mô tả" }],
    textOverMotion: false,
    zeroDurationAnimation: false,
    declaredTextFallback: "fallback",
    reducedMotion: false,
    layouts: [
      { name: "narrow", viewportWidth: 320, rendered: true, overflows: false },
      { name: "compact", viewportWidth: 480, rendered: true, overflows: false },
      { name: "expanded", viewportWidth: 1024, rendered: true, overflows: false },
    ],
    states: [
      { name: "loading", rendered: true },
      { name: "readOnly", rendered: true },
      { name: "offline", rendered: true },
    ],
  };

  it("answers the checks a frame can answer, and leaves the ones it cannot", async () => {
    const result = runConformance(await tempPackage("form"), { frames: clean });
    const byId = new Map(result.checks.map((check) => [check.id, check.status]));

    for (const id of [
      "interaction.keyboard",
      "interaction.touchSize",
      "rendering.narrow",
      "rendering.compact",
      "rendering.expanded",
      "rendering.loading",
      "rendering.readOnly",
      "rendering.offline",
      "rendering.reducedMotion",
    ]) {
      expect(byId.get(id), id).toBe("pass");
    }

    expect(byId.has("rendering.serviceBlocked")).toBe(false);
    expect(result.ok).toBe(true);

    /*
     * And two stay unverified: detach needs a window that can be detached and re-attached, and this command drives a
     * browser dev host, which has none to drive - the desktop's own detached window is covered by the desktop and
     * browser suites, not here. Voice/click parity needs a voice session, whose precondition is a live provider
     * account. Answering those from a frame would be the report inventing a measurement nobody took.
     */
    expect(byId.get("interaction.detach")).toBe("requires-dev-host");
    expect(byId.get("interaction.voiceClickParity")).toBe("requires-dev-host");
  });

  it("fails a check the frame showed a problem with, and says what it saw", async () => {
    const result = runConformance(await tempPackage("form"), {
      frames: { ...clean, targets: [{ name: "Nút", width: 16, height: 16 }] },
    });
    const target = result.checks.find((check) => check.id === "interaction.touchSize");

    expect(target?.status).toBe("fail");
    expect(target?.detail).toContain("16x16");
    expect(result.ok).toBe(false);
  });

  it("reports a layout that overflowed rather than passing it because it rendered", async () => {
    const result = runConformance(await tempPackage("form"), {
      frames: { ...clean, layouts: [{ name: "narrow", viewportWidth: 320, rendered: true, overflows: true }] },
    });
    const narrow = result.checks.find((check) => check.id === "rendering.narrow");

    expect(narrow?.status).toBe("fail");
    expect(narrow?.detail).toContain("320px");
    expect(narrow?.detail).toContain("overflows=true");
  });

  it("keeps a check unverified when the fact it needs was not collected", async () => {
    const { layouts: _layouts, ...withoutLayouts } = clean;
    const result = runConformance(await tempPackage("form"), { frames: withoutLayouts });

    // A collector that did not ask about the layouts is not a reason to assume they were fine.
    expect(result.checks.find((check) => check.id === "rendering.narrow")?.status).toBe("requires-dev-host");
  });

  it("still requires an offline state for a standalone widget", async () => {
    const root = await tempPackage("form");
    for (const states of [[], [{ name: "offline", rendered: false }]] as const) {
      const report = runConformance(root, { frames: { ...clean, states } });
      expect(report.checks.find((check) => check.id === "rendering.offline")?.status).toBe("fail");
      expect(report.ok).toBe(false);
    }
  });

  it("requires blocked-state evidence for a widget that requests a host capability", async () => {
    const root = await tempPackage("form");
    for (const file of ["clarkcant.json", "widgets/main/widget.json"]) {
      const path = join(root, file);
      const source = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
      writeFileSync(path, JSON.stringify({ ...source, requestedCapabilities: ["dataset.read@1"] }));
    }
    const report = runConformance(root, { frames: clean });
    expect(report.checks.filter((check) => check.status === "fail").map((check) => check.id)).toEqual(["rendering.serviceBlocked"]);
  });

  it("requires evidence for a service even without host capability requests or a simulator fixture", () => {
    const connected = join(import.meta.dirname, "../../../examples/reference-apps/connected-app");
    const missing = runConformance(connected, { frames: clean });
    expect(missing.checks.filter((check) => check.status === "fail").map((check) => check.id)).toEqual(["rendering.serviceBlocked"]);
    const observed = runConformance(connected, {
      frames: { ...clean, states: [...(clean.states ?? []), { name: "serviceBlocked", rendered: true }] },
    });
    expect(observed.checks.find((check) => check.id === "rendering.serviceBlocked")?.status).toBe("pass");
    expect(observed.ok).toBe(true);
  });

  it("fails blocked and offline rendering when the frame collected a blank state", () => {
    const result = runConformance(notesService, {
      frames: {
        ...clean,
        states: [
          { name: "serviceBlocked", rendered: false },
          { name: "offline", rendered: false },
        ],
      },
    });
    expect(result.checks.find((check) => check.id === "rendering.serviceBlocked")?.status).toBe("fail");
    expect(result.checks.find((check) => check.id === "rendering.offline")?.status).toBe("fail");
  });

  it("fails blocked and offline rendering when the frame omits either state", () => {
    const { states: _states, ...withoutStates } = clean;
    const result = runConformance(notesService, { frames: withoutStates });
    expect(result.checks.find((check) => check.id === "rendering.serviceBlocked")?.status).toBe("fail");
    expect(result.checks.find((check) => check.id === "rendering.offline")?.status).toBe("fail");
  });

  it("does not treat a widget with nothing to tab to as a keyboard failure", async () => {
    // The audit calls that a warning and says why: a widget with nothing interactive is a legitimate widget.
    const result = runConformance(await tempPackage("blank"), { frames: { ...clean, tabbable: [] } });
    expect(result.checks.find((check) => check.id === "interaction.keyboard")?.status).toBe("pass");
  });

  describe("detach, once a real second window reported facts", () => {
    it("passes when the lease moved to the detached surface and back with one owner throughout", async () => {
      const result = runConformance(await tempPackage("form"), {
        frames: { ...clean, detach: { afterDetach: "detached", everDoubleOwned: false, afterReattach: "inline" } },
      });
      const check = result.checks.find((c) => c.id === "interaction.detach");
      expect(check?.status).toBe("pass");
      expect(check?.detail).toContain("afterDetach: detached");
    });

    it("fails when the lease was ever held by two owners at once", async () => {
      const result = runConformance(await tempPackage("form"), {
        frames: { ...clean, detach: { afterDetach: "detached", everDoubleOwned: true, afterReattach: "inline" } },
      });
      const check = result.checks.find((c) => c.id === "interaction.detach");
      expect(check?.status).toBe("fail");
      expect(check?.detail).toContain("two owners at once");
    });

    it("fails when detaching never moved the lease off the shell", async () => {
      const result = runConformance(await tempPackage("form"), {
        frames: { ...clean, detach: { afterDetach: "inline", everDoubleOwned: false, afterReattach: "inline" } },
      });
      const check = result.checks.find((c) => c.id === "interaction.detach");
      expect(check?.status).toBe("fail");
      expect(check?.detail).toContain("did not move the lease");
    });

    it("fails when closing the detached window never handed the lease back", async () => {
      const result = runConformance(await tempPackage("form"), {
        frames: { ...clean, detach: { afterDetach: "detached", everDoubleOwned: false, afterReattach: "detached" } },
      });
      const check = result.checks.find((c) => c.id === "interaction.detach");
      expect(check?.status).toBe("fail");
      expect(check?.detail).toContain("did not hand the lease back");
    });
  });

  it("reads frame facts from a file, and refuses one it cannot read", async () => {
    const root = await tempPackage("form");
    const framesPath = join(root, "frames.json");
    writeFileSync(framesPath, JSON.stringify(clean));

    expect(await runCli(["widget", "test", root, "--frames", framesPath])).toBe(0);
    // Exit 2 rather than a silent fallback: a suite that quietly reported the package unchecked when somebody had
    // already measured it would erase the distinction this report exists for.
    expect(await runCli(["widget", "test", root, "--frames", join(root, "not-there.json")])).toBe(2);
  });
});

describe("what the suite refuses", () => {
  it("refuses a package whose manifest does not match the schema", async () => {
    const root = await tempPackage();
    writeFileSync(join(root, "clarkcant.json"), JSON.stringify({ schemaVersion: 1, id: "x" }));

    const result = runConformance(root);

    expect(result.ok).toBe(false);
    expect(result.checks.some((check) => check.id === "package.readable" && check.status === "fail")).toBe(true);
  });

  it("refuses a package missing the fixtures the standard requires", async () => {
    const root = await tempPackage();
    rmSync(join(root, "fixtures", "error.json"));

    const result = runConformance(root);

    expect(result.ok).toBe(false);
    const check = result.checks.find((c) => c.id === "rendering.fixtures");
    expect(check?.status).toBe("fail");
    // Named, so an author knows which one is missing rather than that "a fixture" is.
    expect(check?.detail).toContain("error");
  });

  it("refuses an entry that reaches an origin the manifest does not declare", async () => {
    const root = await tempPackage();
    const entry = join(root, "widgets", "main", "index.html");
    writeFileSync(entry, `${readFileSync(entry, "utf8")}\n<script src="https://cdn.example.test/x.js"></script>\n`);

    const result = runConformance(root);

    expect(result.ok).toBe(false);
    const check = result.checks.find((c) => c.id === "security.undeclaredNetwork");
    expect(check?.status).toBe("fail");
    expect(check?.detail).toContain("https://cdn.example.test");
  });

  it("refuses props the schema does not allow", async () => {
    const root = await tempPackage();
    // A fixture that violates the schema it is a fixture for: the suite's job is to notice, not to trust the file.
    writeFileSync(join(root, "fixtures", "default.json"), JSON.stringify({ title: "ok", undeclared: true }));

    const result = runConformance(root);

    const check = result.checks.find((c) => c.id === "schema.props.valid");
    expect(check?.status).toBe("fail");
    expect(check?.detail).toContain("undeclared");
  });

  it("refuses a package whose props schema holds a pattern that could stall the node, and says what to write", async () => {
    const root = await tempPackage();
    const definitionPath = join(root, "widgets", "main", "widget.json");
    const definition = JSON.parse(readFileSync(definitionPath, "utf8")) as { propsSchema: { properties: Record<string, unknown> } };
    definition.propsSchema.properties["code"] = { type: "string", pattern: "(\\w+\\s?)*$" };
    writeFileSync(definitionPath, JSON.stringify(definition));

    const result = runConformance(root);

    expect(result.ok).toBe(false);
    const check = result.checks.find((c) => c.id === "package.readable");
    expect(check?.status).toBe("fail");
    expect(check?.detail).toContain("propsSchema.properties.code.pattern");
    expect(check?.detail).toContain("could stall this node");
    expect(check?.detail).toContain("instead of (\\w+\\s?)*");
  });

  it("fails a package whose facet id disagrees with its definition id", async () => {
    const root = await tempPackage();
    const definitionPath = join(root, "widgets", "main", "widget.json");
    const definition = JSON.parse(readFileSync(definitionPath, "utf8")) as Record<string, unknown>;
    definition["id"] = "com.example.something-else@1";
    writeFileSync(definitionPath, JSON.stringify(definition));

    // Two places saying the same thing, disagreeing: the instance would not resolve to what it renders.
    expect(readPackage(root).problems.join(" ")).toContain("does not match the manifest facet id");
  });
});

describe("the state migration check runs the migration", () => {
  /** Raise the package's stateVersion to 1 with the given migration and previous-version fixture. */
  function bumpState(
    root: string,
    input: { stateSchema: Record<string, unknown>; migrations?: unknown[]; fixture?: unknown },
  ): void {
    const definitionPath = join(root, "widgets", "main", "widget.json");
    const definition = JSON.parse(readFileSync(definitionPath, "utf8")) as Record<string, unknown>;
    definition["stateVersion"] = 1;
    definition["stateSchema"] = input.stateSchema;
    if (input.migrations !== undefined) definition["stateMigrations"] = input.migrations;
    writeFileSync(definitionPath, JSON.stringify(definition));
    if (input.fixture !== undefined) writeFileSync(join(root, "fixtures", "state-v0.json"), JSON.stringify(input.fixture));
  }

  const SCHEMA = {
    type: "object",
    properties: { notes: { type: "array", items: { type: "string" } } },
    additionalProperties: false,
  };

  it("passes when the previous version's fixture migrates to a state the schema accepts", async () => {
    const root = await tempPackage();
    bumpState(root, {
      stateSchema: SCHEMA,
      migrations: [{ from: 0, to: 1, ops: [{ op: "rename", from: "items", to: "notes" }] }],
      fixture: { items: ["a"] },
    });

    const check = runConformance(root).checks.find((c) => c.id === "lifecycle.stateMigration");

    expect(check?.status).toBe("pass");
    expect(check?.detail).toContain("state-v0.json migrates");
  });

  it("fails when the migrated fixture does not match the schema, even though the fixture file exists", async () => {
    const root = await tempPackage();
    // The migration forgets the rename, so the old key survives and the schema refuses it.
    bumpState(root, {
      stateSchema: SCHEMA,
      migrations: [{ from: 0, to: 1, ops: [{ op: "default", key: "notes", value: [] }] }],
      fixture: { items: ["a"] },
    });

    const check = runConformance(root).checks.find((c) => c.id === "lifecycle.stateMigration");

    expect(check?.status).toBe("fail");
    expect(check?.detail).toContain("state.items: not a declared property");
  });

  it("fails when stateVersion was raised without a migration step", async () => {
    const root = await tempPackage();
    bumpState(root, { stateSchema: SCHEMA, fixture: { notes: [] } });

    const check = runConformance(root).checks.find((c) => c.id === "lifecycle.stateMigration");

    expect(check?.status).toBe("fail");
    expect(check?.detail).toContain("no stateMigrations step starts at 0");
  });

  it("fails when the previous version's fixture is missing, so the migration cannot be run", async () => {
    const root = await tempPackage();
    bumpState(root, { stateSchema: SCHEMA, migrations: [{ from: 0, to: 1, ops: [{ op: "remove", key: "x" }] }] });

    const check = runConformance(root).checks.find((c) => c.id === "lifecycle.stateMigration");

    expect(check?.status).toBe("fail");
    expect(check?.detail).toContain("state-v0.json is missing");
  });
});

describe("clark widget pack", () => {
  it("writes an artifact with a digest, and records what was not verified", async () => {
    const root = await tempPackage();

    expect(await runCli(["widget", "pack", root])).toBe(0);

    const artifact = JSON.parse(readFileSync(join(root, "dist", "artifact.json"), "utf8")) as {
      authorDigest: string;
      files: { path: string }[];
      unverifiedChecks: string[];
      definitionDigest: string;
    };
    expect(artifact.authorDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(artifact.definitionDigest).toMatch(/^sha256:/);
    expect(artifact.files.map((file) => file.path)).toContain("widgets/main/widget.json");
    // The artifact says what it did not verify, so a reader of the metadata is not left assuming the browser checks
    // passed.
    expect(artifact.unverifiedChecks).toContain("rendering.reducedMotion");
  });

  it("refuses to repack the same version after its bytes changed", async () => {
    const root = await tempPackage();
    expect(await runCli(["widget", "pack", root])).toBe(0);

    const entry = join(root, "widgets", "main", "index.html");
    writeFileSync(entry, `${readFileSync(entry, "utf8")}\n<!-- changed after packing -->\n`);

    // A version whose bytes changed is a different package wearing the same number, and the install path assumes
    // the opposite.
    expect(await runCli(["widget", "pack", root])).toBe(1);
  });

  it("refuses to pack a package that fails conformance", async () => {
    const root = await tempPackage();
    rmSync(join(root, "fixtures", "empty.json"));

    expect(await runCli(["widget", "pack", root])).toBe(1);
    expect(existsSync(join(root, "dist", "artifact.json"))).toBe(false);
  });
});

describe("commands that are not implemented", () => {
  it("prints usage for an unknown command", async () => {
    expect(await runCli(["widget"])).toBe(2);
    expect(await runCli(["nonsense"])).toBe(2);
  });

  it("prepares the submission rather than claiming to have submitted it", async () => {
    /*
     * The plan scopes this as "may initially prepare directory submission", and the difference matters: the command
     * writes what a directory would receive and says that sending it needs an account. A command that looked as
     * though it had already published would be a control whose action does not exist.
     */
    const root = await tempPackage();
    expect(await runCli(["widget", "publish", root])).toBe(0);
    expect(existsSync(join(root, "dist", "directory-entry.json"))).toBe(true);
  });

});

describe("clark widget publish", () => {
  it("prepares a directory entry with the artifact's own digest and the declared risk lane", async () => {
    const root = await tempPackage("dashboard");

    expect(await runCli(["widget", "publish", root])).toBe(0);

    const entry = JSON.parse(readFileSync(join(root, "dist", "directory-entry.json"), "utf8")) as Record<string, unknown>;
    const artifact = JSON.parse(readFileSync(join(root, "dist", "artifact.json"), "utf8")) as { npm: { contentDigest: string } };

    /*
     * The digest is the artifact's, read from what `pack` produced rather than recomputed. Two computations of the
     * same thing is how a listing comes to name an artifact nobody can produce.
     */
    expect(entry["digest"]).toBe(artifact.npm.contentDigest);
    const manifest = JSON.parse(readFileSync(join(root, "clarkcant.json"), "utf8")) as { id: string };
    expect(entry["packageId"]).toBe(manifest.id);
    expect(entry["riskTier"]).toBe("isolated-ui");
    expect(entry["facets"]).toEqual(["ui"]);
    expect(entry["sizeBytes"]).toBeGreaterThan(0);
    // Every field the standard requires, present — a directory would reject the entry otherwise.
    for (const field of ["version", "displayName", "description", "publisher", "platforms", "hostApi", "permissionsSummary", "preview"]) {
      expect(entry[field], field).toBeDefined();
    }
  });

  it("lists every facet the package declares, with the lane of its least isolated one", async () => {
    const root = await tempPackage();
    const manifest = JSON.parse(readFileSync(join(root, "clarkcant.json"), "utf8")) as { id: string; facets: unknown[] };
    manifest.facets.push({
      kind: "tools",
      id: `${manifest.id}.service`,
      entry: "service/server.mjs",
      isolation: "service",
      protocol: "mcp-stdio",
      capabilities: [{ tool: "list", ref: `${manifest.id}.items.list@1`, summary: "List items", effectCategory: "read" }],
    });
    writeFileSync(join(root, "clarkcant.json"), JSON.stringify(manifest, null, 2));
    // A local package: the entry's facet fields are the subject, and they do not depend on where the bytes come from.
    rmSync(join(root, "package.json"));

    expect(await runCli(["widget", "publish", root])).toBe(0);

    const entry = JSON.parse(readFileSync(join(root, "dist", "directory-entry.json"), "utf8")) as Record<string, unknown>;
    expect(entry["facets"]).toEqual(["ui", "tools"]);
    expect(entry["isolations"]).toEqual([
      { facetKind: "ui", isolation: "isolated-ui" },
      { facetKind: "tools", isolation: "service" },
    ]);
    expect(entry["riskTier"]).toBe("service");
  });

  it("writes the resource profile the package requests, which an install holds the artifact to, and none for the default", async () => {
    const plain = await tempPackage();
    expect(await runCli(["widget", "publish", plain])).toBe(0);
    expect(JSON.parse(readFileSync(join(plain, "dist", "directory-entry.json"), "utf8"))).not.toHaveProperty("resources");

    const root = await tempPackage();
    const manifest = JSON.parse(readFileSync(join(root, "clarkcant.json"), "utf8")) as Record<string, unknown> & { id: string; facets: unknown[] };
    manifest.facets.push({
      kind: "tools",
      id: `${manifest.id}.service`,
      entry: "service/server.mjs",
      isolation: "service",
      protocol: "mcp-stdio",
      capabilities: [{ tool: "list", ref: `${manifest.id}.items.list@1`, summary: "List items", effectCategory: "read" }],
    });
    manifest["resources"] = { version: 1, profile: "interactive-heavy" };
    writeFileSync(join(root, "clarkcant.json"), JSON.stringify(manifest, null, 2));
    // A local package, as above: the resource request travels the same way whatever the source.
    rmSync(join(root, "package.json"));

    expect(await runCli(["widget", "publish", root])).toBe(0);
    const entry = JSON.parse(readFileSync(join(root, "dist", "directory-entry.json"), "utf8")) as Record<string, unknown>;
    expect(entry["resources"]).toEqual({ version: 1, profile: "interactive-heavy" });

    // Asking for the default by name says nothing an absent field does not, so it is left out and a node from before
    // the field can still read the index.
    const named = await tempPackage();
    const namedManifest = JSON.parse(readFileSync(join(named, "clarkcant.json"), "utf8")) as Record<string, unknown>;
    namedManifest["resources"] = { version: 1, profile: "interactive-light" };
    writeFileSync(join(named, "clarkcant.json"), JSON.stringify(namedManifest, null, 2));
    expect(await runCli(["widget", "publish", named])).toBe(0);
    expect(JSON.parse(readFileSync(join(named, "dist", "directory-entry.json"), "utf8"))).not.toHaveProperty("resources");
  });

  it("refuses to publish a package that fails conformance", async () => {
    const root = await tempPackage();
    rmSync(join(root, "fixtures", "error.json"));

    expect(await runCli(["widget", "publish", root])).toBe(1);
    expect(existsSync(join(root, "dist", "directory-entry.json"))).toBe(false);
  });

  it("refuses to prepare the same version twice after its bytes changed", async () => {
    const root = await tempPackage();
    expect(await runCli(["widget", "publish", root])).toBe(0);

    const entry = join(root, "widgets", "main", "index.html");
    writeFileSync(entry, readFileSync(entry, "utf8") + "\n<!-- changed -->\n");

    // A version whose bytes changed is a different package wearing the same number, and a directory that received
    // both would hold two entries nobody can tell apart.
    expect(await runCli(["widget", "publish", root])).toBe(1);
  });
});

describe("a package id that is not a plain reverse-DNS name", () => {
  it("fails conformance, so it is not packed or published", async () => {
    const root = await tempPackage();
    const path = join(root, "clarkcant.json");
    const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    writeFileSync(path, JSON.stringify({ ...manifest, id: "com.example.My Board" }));

    const result = runConformance(root);

    expect(result.ok).toBe(false);
    expect(result.checks.filter((check) => check.status === "fail").map((check) => check.id)).toEqual(["schema.package.id"]);
  });
});

describe("a package id the marketplace would not list", () => {
  it.each(["com.Example.notes", "com.example.my_notes", "my-org.notes", "1com.example.notes"])(
    "warns about %s without failing conformance",
    async (id) => {
      const root = await tempPackage();
      const path = join(root, "clarkcant.json");
      const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
      writeFileSync(path, JSON.stringify({ ...manifest, id }));

      const check = runConformance(root).checks.find((entry) => entry.id === "schema.package.id");

      expect(check?.status).toBe("pass");
      expect(check?.warning).toContain("clarkcant-marketplace would not list");
    },
  );

  it.each(["com.example.notes-", `com.example.${"n".repeat(160)}`])("fails %s, which looks listable and would not install", async (id) => {
    const root = await tempPackage();
    const path = join(root, "clarkcant.json");
    const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    writeFileSync(path, JSON.stringify({ ...manifest, id }));

    expect(runConformance(root).ok).toBe(false);
  });

  it("says so when it is published, and prepares the entry all the same", async () => {
    const root = await tempPackage();
    const path = join(root, "clarkcant.json");
    const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    writeFileSync(path, JSON.stringify({ ...manifest, id: "com.Example.notes" }));
    const written: string[] = [];
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => written.push(String(chunk)) > 0);
    try {
      expect(await runCli(["widget", "publish", root])).toBe(0);
    } finally {
      stderr.mockRestore();
    }
    expect(written.join("")).toContain("warning: clarkcant-marketplace would not list com.Example.notes");
  });

  it("says nothing about an id it lists", async () => {
    const root = await tempPackage();
    const path = join(root, "clarkcant.json");
    const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    writeFileSync(path, JSON.stringify({ ...manifest, id: "com.example.my-notes" }));

    expect(runConformance(root).checks.some((entry) => entry.id === "schema.package.id")).toBe(false);
  });
});
