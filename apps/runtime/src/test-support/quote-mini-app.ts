/**
 * One client's quote, over tables a person can change: what was hired, what each thing costs, a table of rates the
 * formulas read and a total. Everything that names the client, the file or an assumed number is in the data, in the
 * tables' own words about where they came from, or in what the person typed since.
 */
export const quoteMiniApp = {
  title: "Báo giá sự kiện",
  state: { status: { type: "string", initial: "" } },
  data: {
    items: {
      rows: [
        { item: "Hoa lan An Phú", quantity: 3, price: 250000, zone: "gan", status: "Đã chốt" },
        { item: "Loa Minh Khai", quantity: 2, price: 900000, zone: "xa", status: "Chờ duyệt" },
      ],
    },
    zones: { rows: [{ id: "gan", name: "Kho An Phú", fee: 45000 }, { id: "xa", name: "Kho Bến Lức", fee: 137500 }] },
  },
  tables: [
    {
      key: "items", label: "Hạng mục", origin: "file", source: "bao-gia-an-phu.xlsx, sheet 2",
      columns: [
        { key: "item", label: "Tên", type: "text" },
        { key: "quantity", label: "Số lượng", type: "number", min: 0 },
        { key: "price", label: "Đơn giá", type: "number", unit: "VND", origin: "assumed" },
        { key: "zone", label: "Kho", type: "text" },
        { key: "status", label: "Tình trạng", type: "choice", options: ["Chờ duyệt", "Đã chốt", "Hủy"] },
        {
          key: "cost", label: "Thành tiền", type: "number", unit: "VND",
          calculate: { op: "if", args: [
            { op: "equals", args: [{ field: "status" }, "Hủy"] },
            0,
            { op: "add", args: [{ op: "multiply", args: [{ field: "quantity" }, { field: "price" }] }, { lookup: { table: "zones", by: "zone", field: "fee" } }] },
          ] },
        },
      ],
      roles: { label: "item" },
      totals: [{ label: "Tổng cộng", total: "sum", of: "cost", unit: "VND" }],
    },
    {
      key: "zones", label: "Phí giao", origin: "assumed", rowId: "id",
      columns: [{ key: "id", label: "Mã kho", type: "text" }, { key: "name", label: "Tên kho", type: "text" }, { key: "fee", label: "Phí", type: "number", unit: "VND" }],
      roles: { label: "name" },
    },
  ],
  transforms: [{ name: "Giảm giá 10%", table: "items", set: [{ field: "price", to: { op: "multiply", args: [{ field: "price" }, 0.9] } }] }],
  layout: {
    kind: "stack",
    children: [
      { kind: "widget", widget: "canvas.table@1", rows: "items", props: { title: "Bảng báo giá" }, feed: [{ op: "filter-equals", field: "status", key: "status" }] },
      { kind: "widget", widget: "canvas.details@1", rows: "items", props: { title: "Tổng" } },
    ],
  },
} as const;

/** Words that only this client's quote holds. None may be in a tool made from it, in its file or where it is opened. */
export const FIRST_QUOTE_TRACES = [
  "An Phú", "An Phu", "an-phu", "Minh Khai", "Bến Lức", "250000", "900000", "137500", "45000", "sheet 2", "Tiệc nhà Trang", "777000",
];

/** Another client's quote: other names for the columns, another order, one row without a price yet. */
export const SECOND_QUOTE_CSV = [
  "Trạng thái,Đơn giá (VND),SL,Món hàng,Mã kho",
  "Đã chốt,120000,4,Bàn tròn,q1",
  "Đang hỏi,80000,10,Ghế xếp,q1",
  "Hủy,500000,1,Máy chiếu,q7",
].join("\n");
export const SECOND_ZONES_CSV = "Mã kho,Tên kho,Phí (VND)\nq1,Kho Quận 1,20000\nq7,Kho Quận 7,35000";
