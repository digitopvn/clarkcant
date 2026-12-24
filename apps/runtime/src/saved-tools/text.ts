import type { AppIntentLocale, SavedToolFieldType, SavedToolNeed } from "@clarkcant/contracts";

/**
 * The words the node writes on a saved tool itself, in the person's language: names for places that had none, and the
 * tool described in sentences. What the pages say around it is theirs (`messages-saved-tools.ts`).
 */

export type ContentPlace =
  | "title" | "subtitle" | "meta" | "label" | "description" | "longitude" | "latitude" | "code" | "at" | "actor" | "value" | "detail" | "max";

export interface SavedToolText {
  /** The column that names a row, where the tool gives it no name of its own. */
  rowCode: string;
  places: Record<ContentPlace, string>;
  dataName: string;
  sampleTitle: (title: string) => string;
  types: Record<SavedToolFieldType, string>;
  needs: Record<SavedToolNeed["kind"], string>;
  fallback: {
    inputs: string;
    field: (label: string, type: string, unit: string | undefined, required: boolean) => string;
    shows: string;
    uses: (needs: string) => string;
  };
  defaultName: string;
}

const VI: SavedToolText = {
  rowCode: "Mã dòng",
  places: {
    title: "Tên mục",
    subtitle: "Dòng phụ",
    meta: "Thông tin thêm",
    label: "Tên",
    description: "Mô tả",
    longitude: "Kinh độ",
    latitude: "Vĩ độ",
    code: "Mã liên kết",
    at: "Ngày",
    actor: "Người",
    value: "Giá trị",
    detail: "Chi tiết",
    max: "Tối đa",
  },
  dataName: "Dữ liệu",
  sampleTitle: (title) => `${title} (dữ liệu mẫu)`,
  types: { text: "chữ", number: "số", date: "ngày", datetime: "ngày giờ", boolean: "có hoặc không" },
  needs: { tasks: "việc trên thiết bị này", calendar: "lịch của bạn", pictures: "ảnh đã nhập" },
  fallback: {
    inputs: "Cần dữ liệu:",
    field: (label, type, unit, required) =>
      `${label} (${type}${unit === undefined ? "" : `, ${unit}`}${required ? "" : ", không bắt buộc"})`,
    shows: "Hiển thị:",
    uses: (needs) => `Có thể dùng thêm: ${needs}.`,
  },
  defaultName: "Công cụ của tôi",
};

const EN: SavedToolText = {
  rowCode: "Row code",
  places: {
    title: "Item name",
    subtitle: "Second line",
    meta: "More detail",
    label: "Name",
    description: "Description",
    longitude: "Longitude",
    latitude: "Latitude",
    code: "Link code",
    at: "Date",
    actor: "Person",
    value: "Value",
    detail: "Detail",
    max: "Maximum",
  },
  dataName: "Data",
  sampleTitle: (title) => `${title} (example data)`,
  types: { text: "text", number: "number", date: "date", datetime: "date and time", boolean: "yes or no" },
  needs: { tasks: "tasks on this device", calendar: "your calendar", pictures: "imported pictures" },
  fallback: {
    inputs: "Needs data:",
    field: (label, type, unit, required) =>
      `${label} (${type}${unit === undefined ? "" : `, ${unit}`}${required ? "" : ", optional"})`,
    shows: "Shows:",
    uses: (needs) => `Can also use: ${needs}.`,
  },
  defaultName: "My tool",
};

export const savedToolText = (locale: AppIntentLocale): SavedToolText => (locale === "vi" ? VI : EN);
