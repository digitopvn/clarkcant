import type { CompositionDataSpec, CompositionEdit, CompositionEditContext, CompositionSourceRows } from "../src/index.ts";

/** A shot list with a voice-over that was recorded for it: scenes end to end, audio lying free over them. */
export const FILM: CompositionDataSpec = {
  tables: [
    {
      key: "scenes",
      label: "Cảnh",
      origin: "file",
      source: "kịch bản.csv",
      rowId: "id",
      columns: [
        { key: "id", label: "Mã", type: "text" },
        { key: "title", label: "Tên cảnh", type: "text" },
        { key: "start", label: "Bắt đầu", type: "number", unit: "s" },
        { key: "length", label: "Dài", type: "number", unit: "s", min: 0.5, max: 120, step: 0.5, required: true },
        { key: "rate", label: "Đơn giá", type: "number", unit: "đ/s", origin: "assumed" },
        { key: "cost", label: "Chi phí", type: "number", unit: "đ", calculate: { op: "multiply", args: [{ field: "length" }, { field: "rate" }] } },
      ],
      roles: { label: "title", interval: { start: "start", duration: "length", arrange: "packed" } },
      totals: [
        { label: "Tổng thời lượng", total: "sum", of: "length" },
        { label: "Tổng chi phí", total: "sum", of: "cost" },
      ],
    },
    {
      key: "audio",
      label: "Âm thanh",
      origin: "file",
      rowId: "id",
      columns: [
        { key: "id", label: "Mã", type: "text" },
        { key: "title", label: "Tên", type: "text" },
        { key: "scene", label: "Cảnh", type: "text" },
        { key: "start", label: "Bắt đầu", type: "number", unit: "s" },
        { key: "length", label: "Dài", type: "number", unit: "s" },
      ],
      roles: { label: "title", interval: { start: "start", duration: "length", arrange: "free" } },
      follows: [{ table: "scenes", by: "scene", fields: ["start", "length"], label: "Lời đọc không còn khớp cảnh" }],
    },
  ],
};

export const FILM_ROWS: CompositionSourceRows = {
  scenes: [
    { id: "s1", title: "Mở đầu", length: 4, rate: 1000 },
    { id: "s2", title: "Chợ sớm", length: 10, rate: 2000 },
    { id: "s3", title: "Kết", length: 6, rate: 1500 },
  ],
  audio: [
    { id: "a1", title: "Lời dẫn", scene: "s1", start: 0, length: 4 },
    { id: "a2", title: "Tiếng chợ", scene: "s2", start: 4, length: 9 },
    { id: "a3", title: "Nhạc nền", scene: null, start: 0, length: 20 },
  ],
};

export const SHORTEN: Extract<CompositionEdit, { kind: "transform" }> = {
  kind: "transform",
  transform: {
    name: "Rút ngắn mỗi cảnh 10%",
    table: "scenes",
    set: [{ field: "length", to: { op: "multiply", args: [{ field: "length" }, 0.9] } }],
  },
};

export function editContext(spec: CompositionDataSpec, extra: Partial<CompositionEditContext> = {}): CompositionEditContext {
  return { spec, sections: [], at: "2026-12-23T08:00:00.000Z", by: "person", ...extra };
}
