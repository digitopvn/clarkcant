import { ARTIFACT_KIND_SCHEMA_VERSION, DASHBOARD_PART_IDS, type ArtifactKindDeclaration } from "@clarkcant/contracts";

/**
 * The design canvas, slides and dashboard kinds.
 *
 * The canvas and slides editors are the studio reference package's widgets, so their create tiles are offered only while
 * that package is installed. A dashboard is a composed surface the host draws itself, so nothing has to be installed.
 */

export const DESIGN_CANVAS_WIDGET = "com.clarkcant.reference.studio.design@1";
export const SLIDES_WIDGET = "com.clarkcant.reference.studio.slides@1";

const v = ARTIFACT_KIND_SCHEMA_VERSION;
const source = { type: "source" } as const;

export const DESIGN_CANVAS_KIND: ArtifactKindDeclaration = {
  schemaVersion: v,
  id: "design-canvas",
  names: { en: "Design canvas", vi: "Canvas thiết kế" },
  description: { en: "Screens, logos, posters", vi: "Màn hình, logo, poster" },
  icon: "canvas",
  recognise: [{ type: "widget", definitionIds: [DESIGN_CANVAS_WIDGET] }],
  open: source,
  create: { prompt: { en: "Design a canvas for ", vi: "Tạo canvas thiết kế cho " }, widget: DESIGN_CANVAS_WIDGET },
};

export const SLIDES_KIND: ArtifactKindDeclaration = {
  schemaVersion: v,
  id: "slides",
  names: { en: "Slides", vi: "Slide" },
  description: { en: "Presentations, PDF export", vi: "Bài trình bày, xuất PDF" },
  icon: "slides",
  recognise: [{ type: "widget", definitionIds: [SLIDES_WIDGET] }],
  open: source,
  create: { prompt: { en: "Create slides about ", vi: "Tạo slide về " }, widget: SLIDES_WIDGET },
};

export const DASHBOARD_KIND: ArtifactKindDeclaration = {
  schemaVersion: v,
  id: "dashboard",
  names: { en: "Dashboard", vi: "Dashboard" },
  description: { en: "Figures and charts", vi: "Số liệu và biểu đồ" },
  icon: "dashboard",
  recognise: [{ type: "composed", parts: [...DASHBOARD_PART_IDS] }],
  open: source,
  create: { prompt: { en: "Build a dashboard of ", vi: "Tạo dashboard về " } },
};

/** The sentences, in the bare spelling `normaliseIntentText` writes, that open the library for these kinds. */
export const STUDIO_LIBRARY_SENTENCES: readonly string[] = [
  "open my designs",
  "show my designs",
  "open my canvases",
  "show my canvases",
  "open my slides",
  "show my slides",
  "open my presentations",
  "show my presentations",
  "open my dashboards",
  "show my dashboards",
  "mo thiet ke cua toi",
  "xem thiet ke cua toi",
  "mo canvas cua toi",
  "xem canvas cua toi",
  "mo slide cua toi",
  "xem slide cua toi",
  "mo dashboard cua toi",
  "xem dashboard cua toi",
];
