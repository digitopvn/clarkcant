#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { definitionDigest } from "@clarkcant/widget-host";
import {
  packageManifestSchemaVersionFor,
  directoryEntrySchema,
  type DirectoryEntry,
  type PackageManifest,
} from "@clarkcant/contracts";

import { runConformance, type ConformanceReport } from "./conformance.ts";
import { initFromTool } from "./saved-tool-package.ts";
import type { FrameFacts } from "./dev-shell.ts";
import { startDevHost, type DevHost } from "./dev-host.ts";
import { publishedDefinitions, versionRuleViolations, type PublishedDefinitions } from "./version-rules.ts";
import { directoryEntryOf, inspectNpmTarball, installedThemes, readPackage } from "@clarkcant/core";
import { credentialShaped, pnpmPack, readNpmPackageJson, scaffoldPackageJson } from "./npm-package.ts";
import { packageFiles } from "./package-files.ts";
import { packageVersion, skippedFromReference } from "./package-assets.ts";
import { REFERENCE_TEMPLATES, referenceCopy, type ReferenceTemplate } from "./reference-templates.ts";
import { packageDisplayName, packageSlug, writeNewPackage, type ScaffoldFile } from "./scaffold.ts";
import { STARTER_TEMPLATES, starterStateSchema, starterWidgetFiles, type StarterTemplate } from "./starter-widgets.ts";
import { runThemeCli, THEME_COMMANDS } from "./theme-cli.ts";

/**
 * `clark widget …` — the author's commands, from `docs/widget-development.md` §16.
 *
 * This comment used to say `dev` was not implemented, and the help text used to say the same thing while `runCli`
 * ran it. Both are corrected here, and the shape of the fix is the point: the list below is what the dispatch
 * accepts *and* what the help prints, so the two cannot disagree. A hand-written help block beside a chain of `if`s
 * drifts exactly as that shape invites — it already had, twice over, with `publish` missing from the help as well.
 *
 * `pack` is where the interesting decision lives. It refuses to pack a package that fails conformance, and it
 * refuses to overwrite an artifact for a version that was already packed at a different digest — because a version
 * whose bytes changed is a different package wearing the same number, and the host's install path assumes the
 * opposite.
 */

const TEMPLATES = [...STARTER_TEMPLATES, ...REFERENCE_TEMPLATES] as const;
type Template = (typeof TEMPLATES)[number];

/**
 * The commands this CLI accepts, with the line each shows in the help.
 *
 * One list, read twice: `runCli` refuses a command that is not here, and `usage()` prints exactly these. That is the
 * whole design — the previous shape was a chain of `if`s plus a hand-written block of text, and the text had gone
 * stale in two ways at once (`dev` described as unimplemented while it ran, `publish` never mentioned while it also
 * ran). A list both sides read has nothing to disagree with.
 */
export const WIDGET_COMMANDS = [
  { name: "init", options: ["--template", "--from-tool"], usage: `clark widget init <dir> [--template ${TEMPLATES.join("|")}]   scaffold a package` },
  { name: "test", options: ["--frames"], usage: "clark widget test [dir]                                     run the conformance suite" },
  { name: "pack", options: [], usage: "clark widget pack [dir]                                     build the npm archive and its digests" },
  {
    name: "dev",
    options: ["--port", "--builtin"],
    usage: "clark widget dev [dir] [--port N] [--builtin <id>]          run the dev host and its browser shell",
  },
  {
    name: "publish",
    options: ["--source"],
    usage: "clark widget publish [dir] [--source npm|local]              prepare the directory entry (does not upload)",
  },
] as const;

/** Shown under `init`: the same command, starting from a tool the person exported instead of a template. */
const FROM_TOOL_USAGE = "clark widget init <dir> --from-tool <file>                  package an exported saved tool";

function usage(): string {
  return [
    "clark widget <command> [dir]",
    "",
    ...WIDGET_COMMANDS.flatMap((entry) => [`  ${entry.usage}`, ...(entry.name === "init" ? [`  ${FROM_TOOL_USAGE}`] : [])]),
    ...THEME_COMMANDS.map((entry) => `  ${entry.usage}`),
    "",
    // Named because it is the product decision behind the whole surface: a local path needs no account.
    "A local path needs no account. init, test, pack and dev all work without a directory or a login.",
  ].join("\n");
}

/**
 * Flags that carry a value, so the argument after one belongs to the flag rather than to the command.
 *
 * Declared once because two readers have to agree on it: `flag` reads the value that follows a name, and
 * `positional` has to step over that same value. While only the first of them knew, `clark widget dev --port 4000`
 * read `4000` as the package directory.
 */
const FLAGS_WITH_VALUES: readonly string[] = ["--template", "--from-tool", "--frames", "--port", "--builtin", "--source"];

function flag(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

/**
 * The command's positional argument: the first argument that is neither a flag nor a flag's value.
 *
 * `dev --port 4000 .` names `.`, and `dev --port 4000` names nothing at all rather than naming `4000`. What nothing
 * means is the caller's decision, because it is not the same for every command: `dev` falls back to the working
 * directory, while a command that needs a directory can refuse instead.
 */
export function positional(args: readonly string[]): string | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (!arg.startsWith("--")) return arg;
    if (FLAGS_WITH_VALUES.includes(arg)) index += 1;
  }
  return undefined;
}

/**
 * Why a command's arguments cannot be read, or undefined when they can. Every option here takes a value. Refused rather
 * than skipped, so a mistyped option never leaves its value to be read as the directory.
 */
function argumentProblem(args: readonly string[], options: readonly string[]): string | undefined {
  const directories: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (!arg.startsWith("-")) {
      directories.push(arg);
      continue;
    }
    if (!options.includes(arg)) return `unknown option ${arg}`;
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) return `${arg} needs a value`;
    index += 1;
  }
  return directories.length > 1 ? `expected one directory, got ${directories.map((name) => JSON.stringify(name)).join(" and ")}` : undefined;
}

/* ------------------------------------------------------------------ init */

function definitionFor(id: string, template: StarterTemplate): Record<string, unknown> {
  const props =
    template === "form"
      ? { title: { type: "string", maxLength: 200 }, fields: { type: "number" } }
      : template === "dashboard"
        ? { title: { type: "string", maxLength: 200 }, series: { type: "number" } }
        : { title: { type: "string", maxLength: 200 } };
  return {
    id,
    version: "0.1.0",
    renderer: "isolated-app",
    propsSchema: {
      type: "object",
      properties: props,
      required: ["title"],
      // Declared, so the conformance suite can prove an undeclared property is refused rather than accepted.
      additionalProperties: false,
    },
    eventSchemas: {},
    stateSchema: starterStateSchema(template),
    stateVersion: 0,
    semanticDescription: `A ${template} widget.`,
    requestedCapabilities: [],
    sizing: { compact: true, expanded: true, minHeight: 160 },
    textFallback: `${template} widget: nội dung chưa xem được trong chế độ chỉ có chữ.`,
    effectCategories: [],
    datasetRefs: [],
  };
}

// Defined beside the asset lists the release build reads, so the published templates leave out the same files.
export { skippedFromReference };

/** Files whose text can name the reference's id — a skill names a capability ref. Anything else is copied byte for byte. */
const REFERENCE_TEXT = /\.(json|js|mjs|html|css|md)$/;

const asJson = (document: Record<string, unknown>): string => `${JSON.stringify(document, null, 2)}\n`;

/**
 * The one copier every reference template goes through (`reference-templates.ts` says what each one copies).
 *
 * The reference's id becomes the new package's everywhere its text names it — the manifest, the facets, a capability
 * ref, the frame code — so the copy is a package of its own and its capabilities are named under its own id.
 */
export function initFromReference(root: string, id: string, template: ReferenceTemplate, name?: string): void {
  const copy = referenceCopy(template, name);
  if (!existsSync(join(copy.source, "clarkcant.json"))) {
    throw new Error(`the ${template} template is copied from ${copy.source}, which is missing from this checkout`);
  }
  const files: ScaffoldFile[] = [];
  let manifest: PackageManifest | undefined;
  for (const { path, bytes } of packageFiles(copy.source)) {
    if (skippedFromReference(path) || copy.skip?.(path) === true) continue;
    if (!REFERENCE_TEXT.test(path)) {
      files.push({ path, contents: bytes });
      continue;
    }
    const text = bytes.toString("utf8").split(copy.referenceId).join(id);
    if (path === "clarkcant.json") {
      const renamed = {
        ...(JSON.parse(text) as Record<string, unknown>),
        version: "0.1.0",
        displayName: copy.displayName,
        description: copy.description,
        publisher: { id: "example", sourceUrl: copy.sourceUrl, license: "MIT" },
      };
      const written = copy.manifest?.(renamed) ?? renamed;
      manifest = written as unknown as PackageManifest;
      files.push({ path, contents: asJson(written) });
    } else if (path === "widgets/main/widget.json") {
      const definition = { ...(JSON.parse(text) as Record<string, unknown>), version: "0.1.0" };
      files.push({ path, contents: asJson(copy.definition?.(definition) ?? definition) });
    } else {
      files.push({ path, contents: text });
    }
  }
  if (manifest === undefined) throw new Error(`the ${template} template has no clarkcant.json`);
  files.push({ path: "README.md", contents: copy.readme }, { path: "LICENSE", contents: "MIT\n" });
  // What the archive ships: every top-level entry the copy holds except its tests and the reference's own dev
  // fixtures, which describe this repository's checks rather than the package a person installs. Read from what is
  // being written, so nothing already in the folder is ever added to it.
  const shipped = [
    ...new Set(
      files
        .map(({ path }) => (path.includes("/") ? `${path.slice(0, path.indexOf("/"))}/` : path))
        .filter((name) => !["test/", "dev/", "dist/", "README.md", "LICENSE", "package.json"].includes(name)),
    ),
  ].sort();
  files.push({ path: "package.json", contents: asJson(scaffoldPackageJson({ name: npmNameFor(id), manifest, files: shipped, repository: copy.sourceUrl })) });
  writeNewPackage(root, files, ["test"]);
}

/**
 * The npm name a new package starts with: the last segment of its id, which is already lower case and hyphenated.
 * Unscoped, because a scope is an npm account the author has to own; they rename it before publishing if they want one.
 */
export function npmNameFor(id: string): string {
  return id.split(".").at(-1) ?? "widget";
}

const isReferenceTemplate = (template: Template): template is ReferenceTemplate => (REFERENCE_TEMPLATES as readonly string[]).includes(template);

function init(root: string, template: Template): void {
  const id = `com.example.${packageSlug(root, "widget")}`;
  const displayName = packageDisplayName(root, "My Widget");
  if (isReferenceTemplate(template)) {
    initFromReference(root, id, template, displayName);
    return;
  }

  const manifest = {
    // The oldest version that carries a widget, so the package installs on every host that reads widgets.
    schemaVersion: packageManifestSchemaVersionFor([{ kind: "ui" }]),
    id,
    version: "0.1.0",
    displayName,
    description: `A ${template} widget.`,
    hostApi: { min: 1, max: 1 },
    facets: [
      {
        kind: "ui",
        id: `${id}.main@1`,
        entry: "widgets/main/index.html",
        definition: "widgets/main/widget.json",
        isolation: "isolated-ui",
      },
    ],
    requestedCapabilities: [],
    // Empty by default, so a widget that reaches a network has to say so and the conformance suite can notice.
    permissions: { networkOrigins: [], filesystem: [], microphone: false, camera: false, lifecycleScripts: [] },
    // Windows is listed because this repository's own desktop app is Electron on Windows: a template that could
    // not declare it would scaffold a package unable to say where it runs.
    platforms: ["darwin-arm64", "linux-x64", "win32-x64"],
    publisher: { id: "example", sourceUrl: "https://github.com/example/my-widget", license: "MIT" },
    dependencies: [],
  };
  const definition = { ...definitionFor(`${id}.main@1`, template), id: `${id}.main@1` };
  // The four states the standard requires, because a widget that has only ever been seen with data is a widget
  // whose empty and error paths have never been looked at.
  const fixtures = { default: "Xin chào", empty: "", error: "Không tải được", compact: "Gọn" };

  writeNewPackage(
    root,
    [
      { path: "clarkcant.json", contents: asJson(manifest) },
      { path: "widgets/main/widget.json", contents: asJson(definition) },
      ...starterWidgetFiles(template, displayName),
      ...Object.entries(fixtures).map(([name, title]) => ({ path: `fixtures/${name}.json`, contents: asJson({ title }) })),
      {
        path: "README.md",
        contents:
          `# ${displayName}\n\n` +
          "Edit `widgets/main/main.js`, and see it with `clark widget dev`. Run `clark widget test`, then\n" +
          "`clark widget pack` to build the npm archive in `dist/`, then `clark widget publish` to prepare its directory\n" +
          "entry. Publishing to npm is `npm publish dist/<archive>.tgz`.\n",
      },
      { path: "LICENSE", contents: "MIT\n" },
      {
        path: "package.json",
        contents: asJson(
          scaffoldPackageJson({
            name: npmNameFor(id),
            manifest: manifest as unknown as PackageManifest,
            files: ["clarkcant.json", "widgets/", "fixtures/", "previews/"],
          }),
        ),
      },
    ],
    ["previews", "test"],
  );
}

/* ------------------------------------------------------------------ test */

function report(result: ConformanceReport): string {
  const lines: string[] = [];
  for (const group of ["schema", "security", "lifecycle", "interaction", "rendering"] as const) {
    const checks = result.checks.filter((check) => check.group === group);
    if (checks.length === 0) continue;
    lines.push(`\n${group}`);
    for (const check of checks) {
      const mark = check.status === "pass" ? "ok  " : check.status === "fail" ? "FAIL" : "n/a ";
      lines.push(`  ${mark} ${check.name} — ${check.detail}`);
      if (check.warning !== undefined) lines.push(`  warn ${check.name} — ${check.warning}`);
    }
  }
  lines.push(
    `\n${String(result.summary.pass)} passed, ${String(result.summary.fail)} failed, ` +
      `${String(result.summary["requires-dev-host"])} need the dev host`,
  );
  if (result.summary["requires-dev-host"] > 0) {
    // Named, because "n/a" without a reason reads as "not important" rather than "not verified here".
    lines.push("The checks marked n/a are not verified by this command: they need a rendered frame.");
  }
  return lines.join("\n");
}

/* ------------------------------------------------------------------ pack */

/**
 * Frame facts a browser collected, read from a file.
 *
 * This is how the checks that need a rendered frame are answered: the dev host collects the facts in the page and
 * posts them, and the suite reads them here. Without a file they stay `requires-dev-host`, which is the honest
 * answer — the check has not been performed — rather than a guess about what the browser would have shown.
 */
function readFrames(path: string): FrameFacts | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof parsed === "object" && parsed !== null ? (parsed as FrameFacts) : undefined;
  } catch {
    return undefined;
  }
}

/** A pack decided but not yet written: the refusals are all behind it. */
interface PreparedPack {
  ok: true;
  artifact: { authorDigest: string; files: { path: string; bytes: number; sha256: string }[]; npm?: NpmArtifact };
  /** This version had been packed with other bytes and never prepared, so it is being packed again. */
  repacked: boolean;
  /** Writes `dist/` and says what was packed. */
  write: () => void;
}

/**
 * Whether `publish` has prepared this version. From then on a directory may name its digest, so its bytes are fixed. A
 * record that cannot be read counts as one that names it.
 */
function preparedVersion(dist: string, version: string): boolean {
  return ["directory-entry.json", "published-definitions.json"].some((name) => {
    const path = join(dist, name);
    if (!existsSync(path)) return false;
    try {
      return (JSON.parse(readFileSync(path, "utf8")) as { version?: unknown }).version === version;
    } catch {
      return true;
    }
  });
}

/** `replaceUnprepared` lets a version that was only packed be packed again with other bytes, which `publish` does. */
function preparePack(
  root: string,
  result: ConformanceReport,
  conform: (root: string) => ConformanceReport,
  { replaceUnprepared = false }: { replaceUnprepared?: boolean } = {},
): PreparedPack | { ok: false; message: string } {
  const refuse = (message: string): { ok: false; message: string } => ({ ok: false, message });
  if (!result.ok) return refuse(`${report(result)}\n\nRefusing to pack a package that fails conformance.`);
  const pkg = readPackage(root);
  const facet = pkg.facets[0];
  const themes = installedThemes({ source: { kind: "local", path: root } });
  const carriesTool = pkg.problems.length === 0 && pkg.manifest.facets.some((item) => item.kind === "saved-tools");
  if (facet === undefined && !carriesTool && (!themes.ok || themes.themes.length === 0)) return refuse("no widget, theme or saved tool facet is declared");

  let files: { path: string; bytes: number; sha256: string }[];
  try {
    files = packageFiles(root).map(({ path, bytes }) => ({ path, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }));
  } catch (error) {
    return refuse(error instanceof Error ? error.message : String(error));
  }
  const definition = facet === undefined ? undefined : definitionDigest(facet.definition);
  const themeDigests = themes.ok && themes.themes.length > 0 ? Object.fromEntries(themes.themes.map((theme) => [
    theme.facetId, `sha256:${createHash("sha256").update(JSON.stringify(theme.document)).digest("hex")}`,
  ])) : undefined;

  /*
   * The digest covers identity and content: the manifest's id and version, the definition's own digest (which is
   * derived from its schema), and the hash of every file. Two packages with the same id and version but different
   * bytes therefore have different digests, which is what the immutability check below turns into a refusal.
   */
  const canonical = {
    id: pkg.manifest.id,
    version: pkg.manifest.version,
    ...(definition === undefined ? {} : { definition }),
    ...(themeDigests === undefined ? {} : { themes: themeDigests }),
    files,
  };
  const authorDigest = `sha256:${createHash("sha256").update(JSON.stringify(canonical)).digest("hex")}`;

  // The npm archive, when the package has a package.json. Without one the package stays a local/git package and
  // the artifact describes the author bytes alone, as it always has.
  const npmJson = readNpmPackageJson(root, pkg.manifest);
  if (npmJson.kind === "invalid") {
    return refuse(`package.json is not ready for npm:\n${npmJson.problems.map((problem) => `  - ${problem}`).join("\n")}`);
  }
  let npm: { artifact: NpmArtifact; bytes: Buffer } | undefined;
  if (npmJson.kind === "ok") {
    const archived = packNpmArchive(root, pkg.manifest.version, npmJson.packageJson.name, conform);
    if (!archived.ok) return refuse(archived.message);
    npm = archived;
  }

  const dist = join(root, "dist");
  const artifactPath = join(dist, "artifact.json");
  let repacked = false;
  if (existsSync(artifactPath)) {
    let previous: { version?: string; digest?: string; authorDigest?: string; npm?: { contentDigest?: string } } | undefined;
    try {
      previous = JSON.parse(readFileSync(artifactPath, "utf8")) as typeof previous;
    } catch {
      // A previous artifact that cannot be read is not a reason to overwrite it: refusing is the safe half of an
      // immutability check, since the alternative is silently replacing bytes nobody can compare against.
      return refuse(`${artifactPath} exists but is not readable JSON; refusing to overwrite it.`);
    }
    // `digest` is what a schemaVersion 1 artifact called the author digest.
    const previousAuthor = previous?.authorDigest ?? previous?.digest;
    const previousContent = previous?.npm?.contentDigest;
    const contentChanged = previousContent !== undefined && npm !== undefined && previousContent !== npm.artifact.contentDigest;
    if (previous?.version === pkg.manifest.version && (previousAuthor !== authorDigest || contentChanged)) {
      if (!replaceUnprepared || preparedVersion(dist, pkg.manifest.version)) {
        return refuse(
          `version ${pkg.manifest.version} was already packed with a different digest.\n` +
            `A version whose bytes changed is a different package wearing the same number; bump the version.`,
        );
      }
      repacked = true;
    }
  }

  const artifact = {
    schemaVersion: 2,
    id: pkg.manifest.id,
    version: pkg.manifest.version,
    authorDigest,
    ...(definition === undefined ? {} : { definitionDigest: definition }),
    ...(themeDigests === undefined ? {} : { themeDigests }),
    files,
    ...(npm === undefined ? {} : { npm: npm.artifact }),
    // Recorded rather than omitted: the artifact says what was not verified, so a reader of the metadata is not
    // left assuming the browser checks passed.
    unverifiedChecks: result.checks.filter((check) => check.status === "requires-dev-host").map((check) => check.id),
    platforms: pkg.manifest.platforms,
    publisher: pkg.manifest.publisher,
  };
  return {
    ok: true,
    artifact,
    repacked,
    write: () => {
      mkdirSync(dist, { recursive: true });
      if (npm !== undefined) writeFileSync(join(dist, npm.artifact.tarball), npm.bytes);
      writeFileSync(artifactPath, `${JSON.stringify(artifact, null, 2)}\n`);
      process.stdout.write(
        `${report(result)}\n\npacked ${pkg.manifest.id}@${pkg.manifest.version}\n  author digest:  ${authorDigest}\n` +
          (npm === undefined
            ? "  no package.json, so no npm archive (a local or git package needs none)\n"
            : `  npm archive:    ${join(dist, npm.artifact.tarball)}\n  integrity:      ${npm.artifact.integrity}\n  content digest: ${npm.artifact.contentDigest}\n`) +
          `  ${artifactPath}\n`,
      );
    },
  };
}

function pack(root: string, result = runConformance(root), conform: (root: string) => ConformanceReport = runConformance): number {
  const prepared = preparePack(root, result, conform);
  if (!prepared.ok) {
    process.stderr.write(`${prepared.message}\n`);
    return 1;
  }
  prepared.write();
  return 0;
}

/**
 * The npm block of `dist/artifact.json`: what `pnpm pack` produced, measured the way a node measures it.
 *
 * Three digests, three questions. `integrity` is npm's: are these the bytes the registry serves? `contentDigest` is
 * the runtime's: is what was extracted the package the directory entry named? The artifact's `authorDigest` is the
 * author's own: did this version's files change since it was last packed?
 */
export interface NpmArtifact {
  name: string;
  version: string;
  /** The archive's file name inside `dist/`. */
  tarball: string;
  /** npm's `dist.integrity` for exactly these bytes. */
  integrity: string;
  /** The runtime content digest of the extracted archive: what an npm directory entry publishes as `digest`. */
  contentDigest: string;
  fileCount: number;
  unpackedBytes: number;
}

/**
 * Build the npm archive and check it the way an install will see it: extracted by the runtime's own reader, with
 * nothing credential-shaped inside, the same `clarkcant.json` as the source, and passing the conformance suite on
 * its own — so a `files` list that forgot a runtime asset is caught here rather than on someone else's machine.
 */
function packNpmArchive(
  root: string,
  version: string,
  name: string,
  conform: (root: string) => ConformanceReport,
): { ok: true; artifact: NpmArtifact; bytes: Buffer } | { ok: false; message: string } {
  const packed = pnpmPack(root);
  if (!packed.ok) return packed;
  const problems: string[] = [];
  // A directory of this run's own, removed afterwards: a fixed shared name would be raced by two packs at once.
  const scratch = mkdtempSync(join(tmpdir(), "clark-pack-inspect-"));
  let inspected: ReturnType<typeof inspectNpmTarball>;
  try {
    inspected = inspectNpmTarball(packed.bytes, scratch, (extracted) => {
      const archivedManifest = join(extracted, "clarkcant.json");
      if (!existsSync(archivedManifest)) {
        problems.push('the archive has no clarkcant.json; add it to package.json "files"');
        return;
      }
      if (!readFileSync(archivedManifest).equals(readFileSync(join(root, "clarkcant.json")))) {
        problems.push("the archived clarkcant.json differs from the package's own");
      }
      const archivedReport = conform(extracted);
      if (!archivedReport.ok) {
        const failed = archivedReport.checks.filter((check) => check.status === "fail").map((check) => `${check.name} — ${check.detail}`);
        problems.push(
          `the archive does not pass the conformance suite on its own, so package.json "files" leaves out something it needs:\n    ${failed.join("\n    ")}`,
        );
      }
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  if (!inspected.ok) return { ok: false, message: `the npm archive is unsafe: ${inspected.message}` };
  const credentials = inspected.facts.files.filter((file) => credentialShaped(file.path)).map((file) => file.path);
  if (credentials.length > 0) {
    problems.push(`the archive would publish ${credentials.join(", ")}; narrow package.json "files" so it does not`);
  }
  if (problems.length > 0) return { ok: false, message: `Refusing to pack the npm archive:\n  - ${problems.join("\n  - ")}` };
  return {
    ok: true,
    bytes: packed.bytes,
    artifact: {
      name,
      version,
      tarball: packed.filename,
      integrity: inspected.facts.integrity,
      contentDigest: inspected.facts.contentDigest,
      fileCount: inspected.facts.files.length,
      unpackedBytes: inspected.facts.files.reduce((sum, file) => sum + file.bytes, 0),
    },
  };
}

/* --------------------------------------------------------------- publish */

/**
 * `clark widget publish` — prepare the directory entry.
 *
 * "Prepare" is the whole of it. It writes the entry a directory would carry — every field the standard requires,
 * plus the digest of the packed artifact — and stops there. It never uploads to npm and never submits to a
 * Marketplace, and it says so in its output, because a command that looked as though it had already published would
 * be a control whose action does not exist. npm publication is the author's `npm publish` of the packed archive.
 *
 * The entry is built from the same pack it then writes, so its digest is by construction the digest of the artifact
 * in `dist/`. Every refusal comes before the first write: a version refused here is not recorded as packed, so the
 * fixed build of it can still be published. An npm entry names the archive's runtime content digest — what a node
 * computes after fetching that exact version — and a local entry keeps the author digest it always named, under the
 * package's absolute path, which a node on this machine can open from any working folder.
 */
function publish(root: string, requested: "npm" | "local" | undefined): number {
  const result = runConformance(root);
  if (!result.ok) {
    process.stderr.write(`${report(result)}\n\nRefusing to publish a package that fails conformance.\n`);
    return 1;
  }
  const packed = preparePack(root, result, runConformance, { replaceUnprepared: true });
  if (!packed.ok) {
    process.stderr.write(`${packed.message}\n`);
    return 1;
  }
  const { artifact } = packed;
  const npm = artifact.npm;
  if (requested === "npm" && npm === undefined) {
    process.stderr.write("--source npm needs a package.json, so that pack builds an npm archive to name.\n");
    return 1;
  }
  const source = requested ?? (npm === undefined ? "local" : "npm");
  const digest = (source === "npm" ? npm?.contentDigest : artifact.authorDigest) ?? "";
  if (digest === "") {
    // An entry with no digest names bytes nobody can check, and "no digest" must never behave like a match.
    process.stderr.write("the packed artifact carries no digest, so an entry would name bytes nobody can check.\n");
    return 1;
  }

  const pkg = readPackage(root);
  const publisher = pkg.manifest.publisher;
  if (publisher === undefined) {
    // Optional for a private package, required for a listing: a directory names who a package comes from.
    process.stderr.write("clarkcant.json declares no publisher, and a directory entry has to say who a package comes from.\n");
    return 1;
  }
  const entry: DirectoryEntry = directoryEntryOf(pkg.manifest, {
    // The exact npm version the archive will be published as, or the package's own directory for a local entry.
    source:
      source === "npm" && npm !== undefined ? { kind: "npm", name: npm.name, version: npm.version } : { kind: "local", path: resolve(root) },
    publisher: { id: publisher.id, sourceUrl: publisher.sourceUrl, license: publisher.license },
    sizeBytes: source === "npm" && npm !== undefined ? npm.unpackedBytes : artifact.files.reduce((sum, file) => sum + file.bytes, 0),
    digest,
  });

  const parsed = directoryEntrySchema.safeParse(entry);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    process.stderr.write(
      "the entry this package would produce is not valid: " +
        (first?.path.join(".") ?? "") +
        " " +
        (first?.message ?? "does not match the schema") +
        "\n",
    );
    return 1;
  }

  const entryPath = join(root, "dist", "directory-entry.json");
  if (existsSync(entryPath)) {
    let previous: { version?: string; digest?: string; source?: { kind?: string } } | undefined;
    try {
      previous = JSON.parse(readFileSync(entryPath, "utf8")) as typeof previous;
    } catch {
      process.stderr.write(entryPath + " exists but is not readable JSON; refusing to overwrite it.\n");
      return 1;
    }
    // The same rule as packing: a version whose bytes changed is a different package wearing the same number. An
    // npm entry and a local entry name different digests of the same version, so only like is held against like.
    if (previous?.version === entry.version && previous.source?.kind === entry.source.kind && previous.digest !== digest) {
      process.stderr.write("version " + entry.version + " was already prepared with a different digest; bump the version.\n");
      return 1;
    }
  }

  // What this version promises about stored state and bindings, held against what the last prepared version promised.
  const definitionsPath = join(root, "dist", "published-definitions.json");
  const nextDefinitions = publishedDefinitions(entry.version, pkg.facets.map((facet) => facet.definition));
  if (existsSync(definitionsPath)) {
    let previousDefinitions: PublishedDefinitions;
    try {
      previousDefinitions = JSON.parse(readFileSync(definitionsPath, "utf8")) as PublishedDefinitions;
    } catch {
      process.stderr.write(definitionsPath + " exists but is not readable JSON; refusing to overwrite it.\n");
      return 1;
    }
    const violations = versionRuleViolations(previousDefinitions, nextDefinitions);
    if (violations.length > 0) {
      process.stderr.write("Refusing to publish " + entry.packageId + "@" + entry.version + ":\n");
      for (const violation of violations) process.stderr.write("  " + violation + "\n");
      return 1;
    }
  } else if (existsSync(entryPath)) {
    // An entry was prepared before but its definitions are gone (a fresh clone, a cleaned dist): say the rules were
    // not applied rather than let a pass here read as "this version keeps its promises".
    process.stderr.write(
      "warning: " + definitionsPath + " is missing, so this version was not checked against the last one; keep that file under version control.\n",
    );
  }
  // Said on success too, where the report is not printed: a listing that would be refused later is worth knowing now.
  for (const check of result.checks) {
    if (check.warning !== undefined) process.stderr.write(`warning: ${check.warning}\n`);
  }
  packed.write();
  writeFileSync(entryPath, JSON.stringify(parsed.data, null, 2));
  writeFileSync(definitionsPath, JSON.stringify(nextDefinitions, null, 2));
  const lines = [
    ...(packed.repacked
      ? [`${entry.version} had been packed with other bytes and never prepared, so it was packed again. If you already ran npm publish on that archive, bump the version.`]
      : []),
    `prepared the directory entry for ${entry.packageId}@${entry.version}`,
    `  source:    ${source === "npm" && npm !== undefined ? `npm ${npm.name}@${npm.version}` : "local"}`,
    `  risk lane: ${entry.riskTier}`,
    `  digest:    ${digest}`,
    `  ${entryPath}`,
    "",
    // Three outcomes, stated separately, so preparing is never read as having published or submitted anything.
    "  prepared:               yes",
  ];
  if (source === "npm" && npm !== undefined) {
    lines.push(
      `  published to npm:       no; publish this exact archive with: npm publish ${join(root, "dist", npm.tarball)}`,
      `                          (its integrity is ${npm.integrity})`,
      '  Marketplace submission: no; a Marketplace indexes npm packages carrying the "clarkcant" keyword, or takes a submission',
    );
  } else {
    // Named, so the limit is not mistaken for a failure: a local path needs no account, which is why dev and pack do not.
    lines.push("  published to npm:       not applicable (local entry)", "  Marketplace submission: no; a local path needs no account");
  }
  process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}
/* ------------------------------------------------------------------- run */

export async function runCli(argv: readonly string[]): Promise<number> {
  const [group, command, ...rest] = argv;
  if (group === "theme") return runThemeCli(argv.slice(1), { pack, report });
  // Help that was asked for is a success; help shown because the command was wrong is not.
  if (group === "--help" || group === "-h" || group === "help") {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }
  if (group === "--version" || group === "-v" || group === "version") {
    process.stdout.write(`${packageVersion()}\n`);
    return 0;
  }
  if (group !== "widget" || command === undefined) {
    process.stdout.write(`${usage()}\n`);
    return 2;
  }
  if (command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }

  /*
   * The list is the gate, not just the help text. An unknown command is refused here rather than falling through
   * the chain of `if`s to the same help output, so "is this a command?" has exactly one answer and adding one means
   * editing one place.
   */
  const known = WIDGET_COMMANDS.find((entry) => entry.name === command);
  if (known === undefined) {
    process.stdout.write(`${usage()}\n`);
    return 2;
  }
  // Before anything reads a directory: help asked for on a command changes nothing on disk.
  if (rest.includes("--help") || rest.includes("-h")) {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }
  const problem = argumentProblem(rest, known.options);
  if (problem !== undefined) {
    const usage = known.name === "init" ? [known.usage, FROM_TOOL_USAGE] : [known.usage];
    process.stderr.write(`${problem}; usage:\n  ${usage.join("\n  ")}\n`);
    return 2;
  }
  const dir = positional(rest) ?? process.cwd();

  if (command === "init") {
    const toolFile = flag(rest, "--from-tool");
    if (toolFile !== undefined) {
      if (flag(rest, "--template") !== undefined) {
        process.stderr.write("--from-tool and --template each say what the package holds; name one\n");
        return 2;
      }
      try {
        const made = initFromTool(dir, toolFile, npmNameFor);
        process.stdout.write(
          `created a saved tool package in ${dir}\n\n` +
            `Publishing makes everything in ${made.path} public. Its words and numbers:\n` +
            `${made.words.map((word) => `  - ${JSON.stringify(word)}`).join("\n")}\n\n` +
            `next: set "publisher" in clarkcant.json and "name" in package.json, then clark widget publish ${dir}\n`,
        );
      } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        return 1;
      }
      return 0;
    }
    const template = (flag(rest, "--template") ?? "blank") as Template;
    if (!TEMPLATES.includes(template)) {
      process.stderr.write(`unknown template "${template}"; expected one of ${TEMPLATES.join(", ")}\n`);
      return 2;
    }
    try {
      init(dir, template);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
    process.stdout.write(`created a ${template} widget package in ${dir}\nnext: clark widget test ${dir}\n`);
    return 0;
  }
  if (command === "test") {
    const framesPath = flag(rest, "--frames");
    const frames = framesPath === undefined ? undefined : readFrames(framesPath);
    if (framesPath !== undefined && frames === undefined) {
      // Reported rather than ignored: a suite that silently fell back would call a package unchecked when somebody
      // had already checked it, which is the one thing this report exists to distinguish.
      process.stderr.write(`--frames ${framesPath} could not be read as frame facts\n`);
      return 2;
    }
    const result = runConformance(dir, frames === undefined ? {} : { frames });
    process.stdout.write(`${report(result)}\n`);
    return result.ok ? 0 : 1;
  }
  if (command === "pack") return pack(dir);
  if (command === "dev") {
    const requested = flag(rest, "--port");
    const port = requested === undefined ? 0 : Number(requested);
    if (requested?.trim() === "" || !Number.isInteger(port) || port < 0 || port > 65535) {
      process.stderr.write(`--port must be a whole number from 0 to 65535, not ${JSON.stringify(requested)}\n`);
      return 2;
    }
    const builtin = flag(rest, "--builtin");
    let host: DevHost;
    try {
      host = await startDevHost({ ...(builtin === undefined ? { root: dir } : { builtin }), port });
    } catch (error) {
      // A missing folder or a port in use is something the author fixes, so it is said in a sentence, not as a stack.
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
    process.stdout.write(`dev host: ${host.url}
  ${builtin === undefined ? `package: ${dir}` : `catalog widget: ${builtin}`}
  ctrl-c để dừng
`);
    // Stay alive until ctrl-c or a termination request, then close the host the way `clark theme dev` does, so its
    // module server's scratch cache and the lease store are released rather than left behind by the exit.
    await new Promise<void>((done, failed) => {
      const stop = (): void => {
        process.removeListener("SIGINT", stop);
        process.removeListener("SIGTERM", stop);
        void host.close().then(done, failed);
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    return 0;
  }
  if (command === "publish") {
    const source = flag(rest, "--source");
    if (source !== undefined && source !== "npm" && source !== "local") {
      process.stderr.write(`unknown source "${source}"; expected npm or local\n`);
      return 2;
    }
    return publish(dir, source);
  }
  process.stdout.write(`${usage()}\n`);
  return 2;
}

export { runConformance } from "./conformance.ts";
export { startDevHost } from "./dev-host.ts";
export { applyShellAction, auditFrame, initialState, renderShell } from "./dev-shell.ts";

/*
 * The bin entry.
 *
 * Guarded by comparing this module's file to argv[1], so importing this file — which the exports above exist for —
 * does not start a server or run a command.
 *
 * Both sides are compared as real paths. Started through a package manager's bin shim, argv[1] is the path inside
 * the consumer's dependency folder, a symlink or junction into this workspace, while `import.meta.url` is the
 * resolved file — so comparing the two URLs made `clark` a silent no-op. Windows paths are case-insensitive, and a
 * drive letter can arrive in either case.
 */
export function isMainModule(entry: string | undefined, moduleUrl: string): boolean {
  if (entry === undefined) return false;
  let entryPath: string;
  try {
    entryPath = realpathSync(entry);
  } catch {
    return false;
  }
  const modulePath = realpathSync(fileURLToPath(moduleUrl));
  return process.platform === "win32"
    ? entryPath.toLowerCase() === modulePath.toLowerCase()
    : entryPath === modulePath;
}

if (isMainModule(process.argv[1], import.meta.url)) {
  process.exitCode = await runCli(process.argv.slice(2));
}
export { readPackage, parseManifest, widgetManifestV1Schema } from "@clarkcant/core";
