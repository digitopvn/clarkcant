import {
  ARTIFACT_KIND_SCHEMA_VERSION,
  artifactKindFor,
  type ArtifactKindDeclaration,
  type ArtifactKindProblem,
} from "@clarkcant/contracts";

import { OFFICE_ARTIFACT_KINDS } from "./artifact-kinds-office.ts";
import { DASHBOARD_KIND, DESIGN_CANVAS_KIND, SLIDES_KIND } from "./artifact-kinds-studio.ts";

/**
 * The kinds the host registers itself, for what it already keeps: files widgets made or people attached, saved tools,
 * and the widgets of the reference document and spreadsheet editors (`artifact-kinds-office.ts`). They are written in the same declarative form
 * an installed package uses, so the library has one path for both.
 */

const v = ARTIFACT_KIND_SCHEMA_VERSION;
const source = { type: "source" } as const;

// The order is the order of the create tiles: documents, canvas, sheets, slides, dashboards, mini apps.
const SPECIFIC_KINDS: readonly ArtifactKindDeclaration[] = [
  ...OFFICE_ARTIFACT_KINDS.slice(0, 1),
  DESIGN_CANVAS_KIND,
  ...OFFICE_ARTIFACT_KINDS.slice(1),
  SLIDES_KIND,
  DASHBOARD_KIND,
  {
    schemaVersion: v,
    id: "mini-app",
    names: { en: "Mini app", vi: "Ứng dụng nhỏ" },
    description: { en: "Small tools you reuse", vi: "Công cụ nhỏ dùng lại được" },
    icon: "mini-app",
    recognise: [{ type: "saved-tool" }],
    open: source,
    // A mini app is composed by the host itself, so nothing has to be installed. Saving it is what lists it here.
    create: { prompt: { en: "Make and save a small tool that ", vi: "Tạo và lưu một công cụ nhỏ để " } },
  },
  {
    schemaVersion: v,
    id: "image",
    names: { en: "Image", vi: "Hình ảnh" },
    icon: "image",
    recognise: [{ type: "file", mimeTypes: ["image/*"] }],
    open: source,
  },
];

/** Whatever file no other kind claims, so nothing the node keeps goes missing from the list. */
const CATCH_ALL_KIND: ArtifactKindDeclaration = {
  schemaVersion: v,
  id: "file",
  names: { en: "File", vi: "Tệp khác" },
  icon: "file",
  recognise: [{ type: "file", mimeTypes: ["application/*", "audio/*", "video/*", "text/*"] }],
  open: source,
};

export interface PackageArtifactKind {
  packageId: string;
  /** The widgets the package ships. */
  widgets: readonly string[];
  declaration: ArtifactKindDeclaration;
}

export interface ArtifactKindRegistry {
  /** In order of precedence: the host's specific kinds, the packages' kinds, then the kind that takes what is left. */
  kinds: ArtifactKindDeclaration[];
  /** For each package kind, the widgets its package ships. The host's kinds are not listed. */
  packageWidgets: ReadonlyMap<string, ReadonlySet<string>>;
  problems: ArtifactKindProblem[];
}

/**
 * The host's kinds with the installed packages' added.
 *
 * A package adds kinds and takes nothing over: the first to claim an id keeps it, so a package cannot replace a kind of
 * the host's or of another package's, and a file type the host already recognises stays with the host's kind.
 */
export function artifactKindRegistry(fromPackages: readonly PackageArtifactKind[]): ArtifactKindRegistry {
  const claimed = new Set<string>([...SPECIFIC_KINDS, CATCH_ALL_KIND].map((kind) => kind.id));
  const added: ArtifactKindDeclaration[] = [];
  const packageWidgets = new Map<string, ReadonlySet<string>>();
  const problems: ArtifactKindProblem[] = [];
  for (const { packageId, widgets, declaration } of fromPackages) {
    if (claimed.has(declaration.id)) {
      problems.push({ packageId, code: "duplicate", kindId: declaration.id, message: `the artifact kind "${declaration.id}" is already registered` });
      continue;
    }
    claimed.add(declaration.id);
    added.push(declaration);
    packageWidgets.set(declaration.id, new Set(widgets));
  }
  return { kinds: [...SPECIFIC_KINDS, ...added, CATCH_ALL_KIND], packageWidgets, problems };
}

/**
 * The kind of a file. A package's file rule takes a file the person brought or one the package's own widgets made, never
 * one another widget made: that work stays listed where it was before the package was installed.
 */
export function artifactKindForFile(
  registry: ArtifactKindRegistry,
  file: { mimeType: string; madeBy?: string | undefined },
): ArtifactKindDeclaration | undefined {
  const { madeBy } = file;
  const open = registry.kinds.filter((kind) => {
    const widgets = registry.packageWidgets.get(kind.id);
    return widgets === undefined || madeBy === undefined || widgets.has(madeBy);
  });
  return artifactKindFor(open, { source: "file", mimeType: file.mimeType });
}
