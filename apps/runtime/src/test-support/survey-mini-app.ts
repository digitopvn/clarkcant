/**
 * A site survey a model might lay out for one client, and the next client's data for it. Every name and number is made up.
 *
 * The first project is in Vietnamese and in đồng; the second has other column names in another order, in English, and
 * another currency. Runtime tests compose the first directly; a browser journey sends it through the fixture model.
 */

/** Values only the first project has. None of them may appear in a tool, a file, or another project. */
export const FIRST_PROJECT_TRACES = [
  "Nhà máy An Khê", "Kho Bình Sơn", "Phòng khách sạn Mường Thanh", "Vé tàu SE7", "Thuê xe Phú Tài", "ankhe", "binhson",
  "1450000", "820000", "1270000", "108.655", "13.955", "108.764", "15.301",
] as const;

export const surveyMiniApp = {
  title: "Khảo sát hiện trường",
  state: { place: { type: "string", initial: "" } },
  data: {
    expenses: {
      columns: ["item", "place", "cost", "day"],
      rows: [
        { item: "Phòng khách sạn Mường Thanh", place: "ankhe", cost: 1450000, day: "2026-11-03" },
        { item: "Vé tàu SE7", place: "binhson", cost: 820000, day: "2026-11-04" },
        { item: "Thuê xe Phú Tài", place: "ankhe", cost: 1270000, day: "2026-11-05" },
      ],
    },
  },
  layout: {
    kind: "stack",
    children: [
      {
        kind: "widget",
        widget: "canvas.map@1",
        props: {
          title: "Điểm khảo sát",
          features: [
            { id: "ankhe", label: "Nhà máy An Khê", geometry: { type: "Point", coordinates: [108.655, 13.955] } },
            { id: "binhson", label: "Kho Bình Sơn", geometry: { type: "Point", coordinates: [108.764, 15.301] } },
          ],
        },
        on: [{ event: "map.select", steps: [{ op: "select-field", key: "place", field: "selectedId" }] }],
      },
      {
        kind: "widget",
        widget: "canvas.choice@1",
        props: {
          label: "Địa điểm",
          kind: "select",
          options: [{ value: "all", label: "Tất cả" }, { value: "ankhe", label: "Nhà máy An Khê" }, { value: "binhson", label: "Kho Bình Sơn" }],
        },
        on: [{ event: "choice.change", steps: [{ op: "map-field", key: "place", field: "value", map: { all: "", ankhe: "ankhe", binhson: "binhson" } }] }],
      },
      {
        kind: "widget",
        widget: "canvas.table@1",
        props: {
          title: "Chi phí khảo sát",
          datasetRef: "expenses",
          columns: [
            { key: "item", label: "Hạng mục" },
            { key: "place", label: "Mã nơi" },
            { key: "cost", label: "Chi phí", type: "number", format: { unit: "₫" } },
            { key: "day", label: "Ngày" },
          ],
          totals: [{ column: "cost", fn: "sum" }],
        },
        feed: [{ op: "filter-equals", field: "place", key: "place" }],
      },
      { kind: "widget", widget: "canvas.bar@1", props: { title: "Chi phí theo ngày", datasetRef: "expenses", series: ["cost"], unit: "₫" } },
    ],
  },
} as const;

/** The second project's table: English headings, another order, euros written the English way, and two map columns. */
export const SECOND_PROJECT_CSV = [
  "Date,Amount (EUR),Site code,Expense item,Site name,Longitude,Latitude",
  "2027-02-10,\"1,240.50\",porto,Hotel Aurora,Porto depot,-8.611,41.149",
  "2027-02-11,86.20,braga,Train 131,Braga plant,-8.429,41.545",
  "2027-02-12,310.00,porto,Van rental,Porto depot,-8.611,41.149",
].join("\n");
