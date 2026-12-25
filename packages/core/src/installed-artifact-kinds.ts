import {
  artifactKindDeclarationSchema,
  type ArtifactKindDeclaration,
  type ArtifactKindProblem,
  type PackageSource,
  type SkippedFacetsRecord,
} from "@clarkcant/contracts";

import { readPackageFile } from "./package-files.ts";
import { parseManifest } from "./widget-package.ts";

/**
 * The artifact kinds an installed package declares, read and validated by the host.
 *
 * A kind is an `artifact-kinds` facet on the package's one manifest, whose `entry` is a JSON declaration inside the
 * package. It is data: the host reads its names and rules and never runs anything from it. It is read like a theme:
 * inside the package only, bounded, from this node's own bytes, and one broken facet does not hide the others.
 *
 * A package may only speak for its own widgets. A rule or a create tile that names a widget the package does not ship
 * is refused, and so is a file rule for a whole family of types, which would take files the package knows nothing
 * about. A file rule that is kept applies only to files no other widget made (`artifact-kinds.ts`), so installing one
 * package never changes how another's work is listed or made.
 */

/** A declaration larger than this is refused unread. The contract's largest valid one is a few KiB. */
export const ARTIFACT_KIND_DOCUMENT_MAX_BYTES = 16 * 1024;

export type InstalledArtifactKindsOutcome =
  | {
      ok: true;
      manifestId: string;
      /** The widgets this package ships, which are the only ones its kinds may speak for. */
      widgets: string[];
      kinds: ArtifactKindDeclaration[];
      problems: Omit<ArtifactKindProblem, "packageId">[];
    }
  | { ok: false; code: "NOT_LOCAL" | "UNREADABLE"; message: string };

export function installedArtifactKinds(input: {
  source: PackageSource;
  /** The facets the generation's install skipped, kept inert. */
  skippedAtInstall?: SkippedFacetsRecord | undefined;
}): InstalledArtifactKindsOutcome {
  if (input.source.kind !== "local") {
    return { ok: false, code: "NOT_LOCAL", message: `this node has no bytes for a ${input.source.kind} package` };
  }
  const entry = { source: input.source };

  const manifestFile = readPackageFile({ entry, relativePath: "clarkcant.json" });
  if (!manifestFile.ok) return { ok: false, code: "UNREADABLE", message: `clarkcant.json: ${manifestFile.message}` };
  const manifestJson = parseJson(manifestFile.bytes);
  if (!manifestJson.ok) return { ok: false, code: "UNREADABLE", message: `clarkcant.json: ${manifestJson.message}` };
  const parsed = parseManifest(manifestJson.value, { skippedAtInstall: input.skippedAtInstall });
  if (!parsed.ok) return { ok: false, code: "UNREADABLE", message: `clarkcant.json: ${parsed.problems.join("; ")}` };
  const manifest = parsed.manifest;

  const ownWidgets = new Set(manifest.facets.filter((facet) => facet.kind === "ui").map((facet) => facet.id));
  const kinds: ArtifactKindDeclaration[] = [];
  const problems: Omit<ArtifactKindProblem, "packageId">[] = [];
  for (const facet of manifest.facets) {
    if (facet.kind !== "artifact-kinds") continue;
    const problem = (code: ArtifactKindProblem["code"], reason: string): void => {
      problems.push({ code, kindId: facet.id, message: `artifact kind ${facet.id} (${facet.entry}): ${reason}` });
    };
    const file = readPackageFile({ entry, relativePath: facet.entry });
    if (!file.ok) {
      problem("unreadable", file.message);
      continue;
    }
    if (file.bytes.length > ARTIFACT_KIND_DOCUMENT_MAX_BYTES) {
      problem("too-large", `the declaration is ${String(file.bytes.length)} bytes, over the ${String(ARTIFACT_KIND_DOCUMENT_MAX_BYTES)}-byte limit`);
      continue;
    }
    const json = parseJson(file.bytes);
    if (!json.ok) {
      problem("not-json", json.message);
      continue;
    }
    const checked = artifactKindDeclarationSchema.safeParse(json.value);
    if (!checked.success) {
      problem("invalid", checked.error.issues.slice(0, 4).map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
      continue;
    }
    const declaration = checked.data;
    const refused = outsideThePackage(declaration, facet.id, ownWidgets);
    if (refused !== undefined) {
      problem(refused.code, refused.reason);
      continue;
    }
    kinds.push(declaration);
  }
  return { ok: true, manifestId: manifest.id, widgets: [...ownWidgets], kinds, problems };
}

/** Why a declaration reaches past its own package, or `undefined` when it does not. */
function outsideThePackage(
  declaration: ArtifactKindDeclaration,
  facetId: string,
  ownWidgets: ReadonlySet<string>,
): { code: ArtifactKindProblem["code"]; reason: string } | undefined {
  if (declaration.id !== facetId) return { code: "id-mismatch", reason: `id "${declaration.id}" does not match the manifest facet id "${facetId}"` };
  for (const rule of declaration.recognise) {
    if (rule.type === "saved-tool") return { code: "saved-tool", reason: "saved tools are the person's own and belong to the host's kinds" };
    if (rule.type === "composed") return { code: "composed", reason: "composed surfaces are drawn by the host and belong to the host's kinds" };
    if (rule.type === "widget") {
      const other = rule.definitionIds.find((id) => !ownWidgets.has(id));
      if (other !== undefined) return { code: "foreign-widget", reason: `it recognises "${other}", which this package does not ship` };
    }
    if (rule.type === "file") {
      const family = rule.mimeTypes.find((pattern) => pattern.endsWith("/*"));
      if (family !== undefined) return { code: "wildcard-type", reason: `it recognises "${family}": a package names each file type exactly` };
    }
  }
  const create = declaration.create;
  if (create === undefined) return undefined;
  if (create.widget === undefined) return { code: "create-without-widget", reason: "create must name one of this package's widgets" };
  if (!ownWidgets.has(create.widget)) {
    return { code: "create-foreign-widget", reason: `create names "${create.widget}", which this package does not ship` };
  }
  return undefined;
}

function parseJson(bytes: Buffer): { ok: true; value: unknown } | { ok: false; message: string } {
  try {
    return { ok: true, value: JSON.parse(bytes.toString("utf8")) as unknown };
  } catch {
    return { ok: false, message: "is not valid JSON" };
  }
}
