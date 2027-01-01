import {
  SIGNAL_SOURCE_DOCUMENT_MAX_BYTES,
  signalSourceDocumentSchema,
  type PackageSource,
  type SignalSourceDocument,
  type SkippedFacetsRecord,
} from "@clarkcant/contracts";

import { readPackageFile } from "./package-files.ts";
import { parseManifest } from "./widget-package.ts";

/**
 * The signal sources an installed package declares, read and checked by the host from this node's own bytes.
 *
 * A source the node cannot host is named rather than dropped, and one broken source leaves the package's others working.
 */

export interface InstalledSignalSource {
  facetId: string;
  document: SignalSourceDocument;
}

export type InstalledSignalSourcesOutcome =
  | { ok: true; manifestId: string; sources: InstalledSignalSource[]; problems: { facetId: string; message: string }[] }
  | { ok: false; message: string };

export function installedSignalSources(input: {
  source: PackageSource;
  /** The facets the generation's install skipped, kept inert. */
  skippedAtInstall?: SkippedFacetsRecord | undefined;
}): InstalledSignalSourcesOutcome {
  if (input.source.kind !== "local") return { ok: false, message: `this node has no bytes for a ${input.source.kind} package` };
  const entry = { source: input.source };
  const manifestFile = readPackageFile({ entry, relativePath: "clarkcant.json" });
  if (!manifestFile.ok) return { ok: false, message: `clarkcant.json: ${manifestFile.message}` };
  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(manifestFile.bytes.toString("utf8"));
  } catch {
    return { ok: false, message: "clarkcant.json: is not valid JSON" };
  }
  const parsed = parseManifest(manifestJson, { skippedAtInstall: input.skippedAtInstall });
  if (!parsed.ok) return { ok: false, message: `clarkcant.json: ${parsed.problems.join("; ")}` };

  const sources: InstalledSignalSource[] = [];
  const problems: { facetId: string; message: string }[] = [];
  for (const facet of parsed.manifest.facets) {
    if (facet.kind !== "signal-source") continue;
    const problem = (message: string): void => {
      problems.push({ facetId: facet.id, message: `signal source ${facet.id}: ${message}` });
    };
    if (facet.ingress !== "webhook" && facet.ingress !== "poll") {
      problem(`this node does not host ${facet.ingress} sources yet`);
      continue;
    }
    const file = readPackageFile({ entry, relativePath: facet.entry });
    if (!file.ok) {
      problem(file.message);
      continue;
    }
    if (file.bytes.length > SIGNAL_SOURCE_DOCUMENT_MAX_BYTES) {
      problem(`the file is over the ${String(SIGNAL_SOURCE_DOCUMENT_MAX_BYTES)}-byte limit`);
      continue;
    }
    let json: unknown;
    try {
      json = JSON.parse(file.bytes.toString("utf8"));
    } catch {
      problem("is not valid JSON");
      continue;
    }
    const read = signalSourceDocumentSchema.safeParse(json);
    if (!read.success) {
      problem(read.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
      continue;
    }
    if (facet.ingress === "webhook" ? read.data.verify === undefined : read.data.poll === undefined) {
      problem(`a ${facet.ingress} source needs ${facet.ingress === "webhook" ? "verify" : "poll"}`);
      continue;
    }
    const polled = read.data.poll === undefined ? undefined : new URL(read.data.poll.url).origin;
    if (polled !== undefined && facet.origins?.some((entry) => entry.origin === polled) !== true) {
      problem(`${polled} is not an origin this source declared`);
      continue;
    }
    sources.push({ facetId: facet.id, document: read.data });
  }
  return { ok: true, manifestId: parsed.manifest.id, sources, problems };
}
