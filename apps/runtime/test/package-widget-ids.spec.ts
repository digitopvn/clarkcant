import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { cachedNpmPath, digestOfDirectory } from "@clarkcant/core";
import { migrate, openDatabase, type Database } from "@clarkcant/storage";
import { packageGenerationSchema, type PackageGeneration } from "@clarkcant/contracts";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { installedWidgetIdsReader } from "../src/application/package-widget-ids.ts";

/**
 * The widget ids of an install made before they were recorded come from the files it installed, so they stay protected
 * once the directory lists only newer versions.
 */

const AT = "2026-09-24T06:00:00.000Z";
const PACKAGE = "com.example.board";
const WIDGET = "com.example.board.main@1";

let dataDir: string;
let db: Database;
let installed: string;
let generation: PackageGeneration;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "widget-ids-"));
  db = openDatabase({ path: ":memory:" });
  migrate(db);
  installed = cachedNpmPath(join(dataDir, "package-cache"), "board", "1.0.0");
  mkdirSync(installed, { recursive: true });
  writeFileSync(
    join(installed, "clarkcant.json"),
    JSON.stringify({
      schemaVersion: 1,
      id: PACKAGE,
      version: "1.0.0",
      displayName: "Board",
      description: "A task board.",
      hostApi: { min: 1, max: 1 },
      facets: [{ kind: "widget", id: WIDGET, entry: "index.html", definition: "widget.json", isolation: "isolated-ui" }],
      requestedCapabilities: [],
      permissions: { networkOrigins: [], filesystem: [], microphone: false, camera: false, lifecycleScripts: [] },
      platforms: ["linux-x64"],
      publisher: { id: "example", sourceUrl: "https://example.com", license: "MIT" },
    }),
  );
  const digest = digestOfDirectory(installed);
  if (!digest.ok) throw new Error(digest.message);
  generation = packageGenerationSchema.parse({
    generationId: `${PACKAGE}@1.0.0:code_1`,
    packageId: PACKAGE,
    version: "1.0.0",
    digest: digest.digest,
    nodeId: "node_a",
    codeGeneration: "code_1",
    activatedAt: AT,
    uiOnlyFacets: ["ui"],
    grantedCapabilities: [],
  });
  const candidate = { id: PACKAGE, version: "1.0.0", digest: digest.digest, artifactUrl: `file:${installed}` };
  db.prepare(
    `INSERT INTO install_plans
       (plan_id, requirement_key, owner_principal_id, target_node_id, candidate, plan_digest, document, state,
        consented_digest, consented_at, created_at, expires_at)
     VALUES ('plan_1', 'pkg', 'prin_owner', 'node_a', ?, 'sha256:plan', '{}', 'active', 'sha256:plan', ?, ?, ?)`,
  ).run(JSON.stringify(candidate), AT, AT, AT);
});

afterEach(() => {
  db.close();
  removeTestDirectory(dataDir);
});

const read = () => installedWidgetIdsReader(dataDir, { db, nodeId: "node_a" })(generation);

describe("the widget ids of an install made before they were recorded", () => {
  it("come from the installed bytes when no listing names that version", () => {
    expect(read()).toEqual([WIDGET]);
  });

  it("are not read from a copy whose bytes are no longer the ones installed", () => {
    appendFileSync(join(installed, "clarkcant.json"), "\n");

    expect(read()).toEqual([]);
  });
});
