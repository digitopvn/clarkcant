import { ARTIFACT_KIND_SCHEMA_VERSION, type ArtifactKindDeclaration } from "@clarkcant/contracts";

/**
 * The document and spreadsheet kinds. Their editors are the reference packages' widgets, so another package can offer a
 * kind of its own beside them; these only say how the library recognises what those widgets and files are.
 */

export const SPREADSHEET_WIDGET = "com.clarkcant.reference.spreadsheet.main@1";
export const DOCUMENT_WIDGET = "com.clarkcant.reference.text-editor.document@1";
export const TEXT_EDITOR_WIDGET = "com.clarkcant.reference.text-editor.main@1";

const v = ARTIFACT_KIND_SCHEMA_VERSION;
const source = { type: "source" } as const;

export const OFFICE_ARTIFACT_KINDS: readonly ArtifactKindDeclaration[] = [
  {
    schemaVersion: v,
    id: "document",
    names: { en: "Document", vi: "Tài liệu" },
    description: { en: "Plans, notes, reports", vi: "Kế hoạch, ghi chú, báo cáo" },
    icon: "document",
    recognise: [
      { type: "widget", definitionIds: [DOCUMENT_WIDGET, TEXT_EDITOR_WIDGET] },
      { type: "file", mimeTypes: ["text/markdown", "text/plain", "application/pdf"] },
    ],
    open: source,
    create: { prompt: { en: "Create a document about ", vi: "Tạo tài liệu về " }, widget: DOCUMENT_WIDGET },
  },
  {
    schemaVersion: v,
    id: "spreadsheet",
    names: { en: "Spreadsheet", vi: "Bảng tính" },
    description: { en: "Figures, formulas, CSV", vi: "Số liệu, công thức, CSV" },
    icon: "sheet",
    recognise: [
      { type: "widget", definitionIds: [SPREADSHEET_WIDGET] },
      { type: "file", mimeTypes: ["text/csv", "text/tab-separated-values"] },
    ],
    open: source,
    create: { prompt: { en: "Create a spreadsheet for ", vi: "Tạo bảng tính về " }, widget: SPREADSHEET_WIDGET },
  },
];
