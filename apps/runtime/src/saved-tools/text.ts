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
  /** Why the tool cannot open with this data. Every name in it is the tool's own. */
  problem: {
    nothingLeft: string;
    partMissing: (part: string) => string;
    cannotShow: (part: string) => string;
    twoUnitsInPart: (part: string) => string;
    twoUnitsTogether: (what: string, first: string, second: string) => string;
    tooManyValues: (part: string) => string;
    needsRate: (what: string, was: string, now: string) => string;
    rangeNeedsRate: (column: string, was: string, now: string) => string;
    noData: (table: string) => string;
    sameRowName: (table: string, name: string) => string;
    /** The rules a table is held to are written for whoever builds one, so what is left of them is one sentence. */
    tablesDoNotFit: string;
  };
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
  problem: {
    nothingLeft: "Không còn gì để hiển thị: mọi phần đều đã được bỏ ra.",
    partMissing: (part) => `Clark trên máy này không có phần “${part}” giống như lúc lưu công cụ.`,
    cannotShow: (part) => `Phần “${part}” không hiển thị được dữ liệu này.`,
    twoUnitsInPart: (part) => `Phần “${part}” sẽ vẽ các số tiền khác đơn vị trên cùng một thang.`,
    twoUnitsTogether: (what, first, second) => `“${what}” sẽ tính chung số tiền bằng ${first} và ${second}.`,
    tooManyValues: (part) => `“${part}” có quá nhiều giá trị khác nhau để chọn.`,
    needsRate: (what, was, now) => `“${what}” có sẵn một số tiền bằng ${was}, nên cần tỷ giá cho số tiền bằng ${now}.`,
    rangeNeedsRate: (column, was, now) => `Bộ lọc khoảng của “${column}” tính bằng ${was}, nên cần tỷ giá cho số tiền bằng ${now}.`,
    noData: (table) => `“${table}” chưa có dữ liệu.`,
    sameRowName: (table, name) => `“${table}” có hai dòng cùng mã “${name}”.`,
    tablesDoNotFit: "Dữ liệu này không khớp với các bảng của công cụ.",
  },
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
  problem: {
    nothingLeft: "There is nothing left to show: every part was left out.",
    partMissing: (part) => `Clark on this computer does not have the part “${part}” as it was when the tool was saved.`,
    cannotShow: (part) => `“${part}” cannot show this data.`,
    twoUnitsInPart: (part) => `“${part}” would draw amounts in different units on one scale.`,
    twoUnitsTogether: (what, first, second) => `“${what}” would put amounts in ${first} and ${second} together.`,
    tooManyValues: (part) => `“${part}” has too many different values to choose from.`,
    needsRate: (what, was, now) => `“${what}” holds an amount of its own in ${was}, so amounts in ${now} need a rate.`,
    rangeNeedsRate: (column, was, now) => `The range control for “${column}” counts in ${was}, so amounts in ${now} need a rate.`,
    noData: (table) => `“${table}” has no data.`,
    sameRowName: (table, name) => `“${table}” has two rows called “${name}”.`,
    tablesDoNotFit: "This data does not fit the tool's tables.",
  },
};

export const savedToolText = (locale: AppIntentLocale): SavedToolText => (locale === "vi" ? VI : EN);
