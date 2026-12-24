import { ARTIFACT_KIND_SCHEMA_VERSION, type ArtifactKindDeclaration } from "@clarkcant/contracts";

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
  declaration: ArtifactKindDeclaration;
}

export interface ArtifactKindRegistry {
  /** In order of precedence: the host's specific kinds, the packages' kinds, then the kind that takes what is left. */
  kinds: ArtifactKindDeclaration[];
  problems: { packageId: string; message: string }[];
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
  const problems: ArtifactKindRegistry["problems"] = [];
  for (const { packageId, declaration } of fromPackages) {
    if (claimed.has(declaration.id)) {
      problems.push({ packageId, message: `the artifact kind "${declaration.id}" is already registered` });
      continue;
    }
    claimed.add(declaration.id);
    added.push(declaration);
  }
  return { kinds: [...SPECIFIC_KINDS, ...added, CATCH_ALL_KIND], problems };
}
