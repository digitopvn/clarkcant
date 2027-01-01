/*
 * A spreadsheet in its own frame.
 *
 * Files come and go through `api.artifacts`: the person picks a CSV or TSV file in the host's chrome, the widget reads it
 * in bounded chunks and stops at the sheet's ceiling, and an export is written as a new file the host offers to save.
 * The widget never sees a path, and the frame has no network.
 *
 * The widget's durable state is small on purpose: the file the sheet came from, the edits made since and the formats.
 * The sheet itself is rebuilt from the file on mount. When the edits grow too large for the state, the widget writes
 * the whole sheet as its own file and starts again from that one (see `store.js`). The active cell and the selection are
 * view state the host keeps for the frame but never writes to the node.
 *
 * A spreadsheet has up to eight sheets, named in tabs, and a formula may read another one (`Prices!B2`). One sheet is
 * saved as CSV; several as one JSON workbook file (`workbook.js`).
 *
 * Clark can fill cells (`fill` in `offeredActions`): the filled cells stay marked, with Keep and Undo, until the person
 * decides. A chart reads one column of the sheet and changes with it.
 *
 * Clark can format the selection through the one bound action the host attached to this instance. The press sends
 * nothing; the host reads the selection from what this widget published, and Clark's reply is applied only when it is
 * exactly the instruction the widget expects for that selection. The selection is held still until the reply is in.
 */

import { chartData, defaultChartColumn } from "./chart.js";
import { delimiterFor, writeDelimited } from "./csv.js";
import { MAX_FILL_RECORD_BYTES, fillRecord, planFill, readFillRecord, undoFill } from "./fill.js";
import { matchingRows, positionOf, rowAfter } from "./filter.js";
import { evaluateWorkbook, isError } from "./formula.js";
import { FORMAT_KINDS, MAX_FORMATS, applyFormat, displayValue, formatAt, readFormatDirective } from "./formats.js";
import { noticeFrom, readNoticed } from "./noticed.js";
import { renameSheetReferences } from "./refs.js";
import { headerRow, semanticDocument } from "./semantic.js";
import {
  MAX_CELLS,
  MAX_COLUMNS,
  MAX_ROWS,
  cellName,
  classifyInput,
  clearRange,
  columnIndex,
  columnName,
  createSheet,
  normalizeRange,
  parseCellName,
  parseRangeName,
  rangeName,
  truncationNotice,
} from "./sheet.js";
import { createStore, readSheetFile, readTruncated, writeTextFile } from "./store.js";
import { MAX_SHEETS, editKey, freshSheetName, parseEditKey, readSheetNames, sheetNameProblem } from "./workbook.js";

const ROW_HEIGHT = 28;
const COLUMN_WIDTH = 96;
const HEADER_WIDTH = 52;
const OVERSCAN = 6;
/** Moving the cursor writes view state no sooner than this after the last move. */
const CURSOR_SAVE_MS = 250;
/** Format changes Undo can step back through. */
const MAX_UNDO = 20;

const TEXT = {
  vi: {
    import: "Nhập CSV/TSV",
    exportCsv: "Xuất CSV",
    exportTsv: "Xuất TSV",
    askFormat: "Nhờ Clark định dạng phần trăm",
    selectRange: "Chọn vùng",
    undoFormat: "Hoàn tác định dạng",
    grid: "Bảng tính",
    formula: "Nội dung ô",
    exportName: "bang-tinh",
    empty: "Chưa có dữ liệu. Nhập một tệp CSV hoặc TSV, hoặc gõ vào ô.",
    noFiles: "Host này không cho dùng tệp, nên không nhập hay xuất được.",
    picking: "Đang chờ bạn chọn tệp…",
    cancelled: "Bạn đã đóng hộp chọn tệp; bảng tính giữ nguyên.",
    reading: "Đang đọc tệp…",
    loaded: (name, rows, columns) => `Đã nhập ${name}: ${String(rows)} hàng × ${String(columns)} cột.`,
    exporting: "Đang ghi tệp xuất…",
    saved: "Đã lưu tệp xuất.",
    notSaved: "Bạn đã không lưu; bảng tính giữ nguyên.",
    asking: "Đang hỏi Clark… Vùng chọn được giữ nguyên cho tới khi có trả lời.",
    applied: (range) => `Clark đã định dạng ${range} thành phần trăm.`,
    appliedOther: (range, format) => `Clark đã định dạng ${range} (${format}).`,
    dropped: (ranges) =>
      `Định dạng cũ nhất (${ranges}) đã bị bỏ vì bảng tính giữ tối đa ${String(MAX_FORMATS)} định dạng.`,
    undone: "Đã hoàn tác định dạng.",
    rangeMode: (cell) => `Chạm một ô để chọn vùng từ ${cell}. Bấm “Chọn vùng” lần nữa để tắt.`,
    refusedReply: "Câu trả lời của Clark không phải lệnh bảng tính này áp dụng được; không có gì thay đổi.",
    refusedRange: (range) => `Clark trả lời cho vùng ${range}, không phải vùng đang chọn; không có gì thay đổi.`,
    failed: (message) => `Không làm được: ${message}. Bảng tính giữ nguyên.`,
    performBusy: "Bảng tính đang bận (đang mở, nhập, xuất hoặc chờ Clark); không có gì thay đổi.",
    performRange: (range) => `“${range}” không phải một vùng ô của bảng tính này; không có gì thay đổi.`,
    performFormat: (format) => `“${format}” không phải định dạng bảng tính này có; không có gì thay đổi.`,
    loading: "Đang mở bảng tính…",
    restoreFailed: (message) =>
      `Không đọc được bảng tính đã lưu: ${message}. Bảng tính đã lưu vẫn giữ nguyên; ở đây chỉ hiện các sửa đổi sau đó và không sửa được. Mở lại cuộc trò chuyện để thử lại, hoặc nhập một tệp để bắt đầu lại.`,
    checkpointFailed: (message) =>
      `Không ghi được bảng tính ra tệp: ${message}. Các thay đổi vẫn còn trong khung này nhưng chưa được lưu; lần sửa tiếp theo sẽ thử lưu lại.`,
    full: `Bảng tính giữ tối đa ${String(MAX_CELLS)} ô; ô này nằm ngoài giới hạn nên không được ghi.`,
    stateRefused: "Không lưu được trạng thái; thay đổi chỉ còn trong khung này.",
    circular: (cells) => `Tham chiếu vòng: ${cells}.`,
    limited: "Một số công thức tham chiếu quá nhiều ô nên không được tính và hiện #LIMIT!.",
    sheetName: (number) => `Trang ${String(number)}`,
    sheets: "Các trang",
    addSheet: "Thêm trang",
    renameSheet: "Tên trang",
    renameHint: "Bấm đúp hoặc F2 để đổi tên",
    badName: "Tên trang chỉ gồm chữ, số, khoảng trắng, _ và -, tối đa 30 ký tự, và không trùng tên khác.",
    tooManySheets: `Bảng tính giữ tối đa ${String(MAX_SHEETS)} trang.`,
    added: (name) => `Đã thêm trang ${name}.`,
    renamed: (from, to) => `Đã đổi tên ${from} thành ${to}.`,
    imported: (name, sheet) => `Đã nhập ${name} vào trang mới ${sheet}.`,
    filled: (count, where) => `Clark đã điền ${String(count)} ô ở ${where}`,
    keep: "Giữ",
    undoFill: "Hoàn tác",
    kept: "Đã giữ các ô Clark điền.",
    fillUndone: "Đã hoàn tác các ô Clark điền.",
    fillUndoneKept: (changed) => `Đã hoàn tác; ${String(changed)} ô bạn đã sửa sau đó được giữ nguyên.`,
    fillPending: "Đang có ô Clark điền chờ bạn Giữ hoặc Hoàn tác; hãy quyết định trước.",
    fillRange: (range) => `“${range}” không phải một vùng hay một cột của bảng tính; không có gì thay đổi.`,
    fillNoRows: "Cột này chưa có hàng dữ liệu dưới tiêu đề để điền; hãy nêu vùng cụ thể. Không có gì thay đổi.",
    fillOneOf: "Cần đúng một trong hai: công thức hoặc danh sách giá trị. Không có gì thay đổi.",
    fillTooMany: "Một lần điền tối đa 200 ô. Không có gì thay đổi.",
    fillFormula: "Công thức không đọc được hoặc tham chiếu ra ngoài bảng. Không có gì thay đổi.",
    fillCount: (count) => `Vùng này có ${String(count)} ô nên cần đúng ${String(count)} giá trị. Không có gì thay đổi.`,
    fillTooLong: "Một giá trị dài quá giới hạn của ô. Không có gì thay đổi.",
    fillSheet: (name) => `Không tạo được trang “${name}”. Không có gì thay đổi.`,
    fillBounds: `Bảng tính giữ tối đa ${String(MAX_CELLS)} ô. Không có gì thay đổi.`,
    fillUndoTooBig: "Vùng này có quá nhiều nội dung cũ để giữ bản hoàn tác. Không có gì thay đổi.",
    chart: "Biểu đồ",
    chartColumn: "Cột của biểu đồ",
    chartTitle: (title) => `Biểu đồ: ${title}`,
    chartNote: (column) => `Đọc từ cột ${column}, tự đổi theo bảng.`,
    chartTotals: "Hàng tổng không vẽ.",
    chartOmitted: (count) => `Còn ${String(count)} hàng không vẽ.`,
    chartEmpty: "Cột này chưa có số nào để vẽ.",
    chartShown: (column) => `Đã vẽ biểu đồ cột ${column}.`,
    chartHidden: "Đã ẩn biểu đồ.",
    chartColumnBad: (column) => `“${column}” không phải một cột của bảng tính; không có gì thay đổi.`,
    filter: "Lọc",
    filterColumn: "Cột",
    filterText: "Chứa chữ",
    filterClear: "Bỏ lọc",
    filterCount: (shown, all) => `Đang hiện ${String(shown)}/${String(all)} hàng. Lọc chỉ ẩn hàng; xuất tệp và biểu đồ vẫn dùng tất cả.`,
    noticed: "Clark để ý",
    noticedShow: "Xem ô",
    noticedDismiss: "Bỏ qua",
    noticedSaid: "Clark đã để một ghi chú cạnh bảng.",
    noticedEmpty: "Ghi chú không có chữ nào; không có gì thay đổi.",
  },
  en: {
    import: "Import CSV/TSV",
    exportCsv: "Export CSV",
    exportTsv: "Export TSV",
    askFormat: "Ask Clark to format as percent",
    selectRange: "Select range",
    undoFormat: "Undo format",
    grid: "Spreadsheet",
    formula: "Cell contents",
    exportName: "spreadsheet",
    empty: "No data yet. Import a CSV or TSV file, or type into a cell.",
    noFiles: "This host does not offer files, so import and export are unavailable.",
    picking: "Waiting for you to choose a file…",
    cancelled: "You closed the file prompt; the sheet is unchanged.",
    reading: "Reading the file…",
    loaded: (name, rows, columns) => `Imported ${name}: ${String(rows)} rows × ${String(columns)} columns.`,
    exporting: "Writing the export…",
    saved: "The export was saved.",
    notSaved: "You did not save; the sheet is unchanged.",
    asking: "Asking Clark… The selection is held until the answer arrives.",
    applied: (range) => `Clark formatted ${range} as percent.`,
    appliedOther: (range, format) => `Clark formatted ${range} (${format}).`,
    dropped: (ranges) => `The oldest format (${ranges}) was removed because the sheet keeps at most ${String(MAX_FORMATS)} formats.`,
    undone: "The format was undone.",
    rangeMode: (cell) => `Tap a cell to select the range from ${cell}. Press “Select range” again to stop.`,
    refusedReply: "Clark's reply was not an instruction this sheet can apply; nothing was changed.",
    refusedRange: (range) => `Clark answered for ${range}, not the selected range; nothing was changed.`,
    failed: (message) => `That did not work: ${message}. The sheet is unchanged.`,
    performBusy: "The sheet is busy (opening, importing, exporting or waiting for Clark); nothing was changed.",
    performRange: (range) => `“${range}” is not a range of cells in this sheet; nothing was changed.`,
    performFormat: (format) => `“${format}” is not a format this sheet has; nothing was changed.`,
    loading: "Opening the sheet…",
    restoreFailed: (message) =>
      `The saved sheet could not be read: ${message}. The saved sheet is kept as it was; only the edits made since are shown here, and they cannot be changed. Reopen the conversation to try again, or import a file to start over.`,
    checkpointFailed: (message) =>
      `The sheet could not be written to a file: ${message}. Your changes are still in this frame but not saved; the next edit tries to save them again.`,
    full: `The sheet holds at most ${String(MAX_CELLS)} cells; that cell is outside the bound and was not written.`,
    stateRefused: "The state could not be saved; changes live only in this frame.",
    circular: (cells) => `Circular reference: ${cells}.`,
    limited: "Some formulas reach too many cells to evaluate and show #LIMIT!.",
    sheetName: (number) => `Sheet ${String(number)}`,
    sheets: "Sheets",
    addSheet: "Add sheet",
    renameSheet: "Sheet name",
    renameHint: "Double-click or press F2 to rename",
    badName: "A sheet name takes letters, digits, spaces, _ and -, at most 30 characters, and no other sheet's name.",
    tooManySheets: `A spreadsheet holds at most ${String(MAX_SHEETS)} sheets.`,
    added: (name) => `Added sheet ${name}.`,
    renamed: (from, to) => `Renamed ${from} to ${to}.`,
    imported: (name, sheet) => `Imported ${name} into the new sheet ${sheet}.`,
    filled: (count, where) => `Clark filled ${String(count)} cells in ${where}`,
    keep: "Keep",
    undoFill: "Undo",
    kept: "Kept the cells Clark filled.",
    fillUndone: "Undid the cells Clark filled.",
    fillUndoneKept: (changed) => `Undone; ${String(changed)} cells you edited since were left as they are.`,
    fillPending: "Cells Clark filled are waiting for Keep or Undo; decide on those first.",
    fillRange: (range) => `“${range}” is not a range or a column of this sheet; nothing was changed.`,
    fillNoRows: "That column has no rows under a header to fill; name a range. Nothing was changed.",
    fillOneOf: "Give exactly one of a formula or a list of values. Nothing was changed.",
    fillTooMany: "One fill writes at most 200 cells. Nothing was changed.",
    fillFormula: "The formula cannot be read, or it reaches outside the sheet. Nothing was changed.",
    fillCount: (count) => `That range has ${String(count)} cells, so it takes exactly ${String(count)} values. Nothing was changed.`,
    fillTooLong: "A value is longer than a cell holds. Nothing was changed.",
    fillSheet: (name) => `The sheet “${name}” cannot be made. Nothing was changed.`,
    fillBounds: `The sheet holds at most ${String(MAX_CELLS)} cells. Nothing was changed.`,
    fillUndoTooBig: "Those cells hold too much to keep an undo for. Nothing was changed.",
    chart: "Chart",
    chartColumn: "Chart column",
    chartTitle: (title) => `Chart: ${title}`,
    chartNote: (column) => `Read from column ${column}; it changes with the sheet.`,
    chartTotals: "Total rows are not drawn.",
    chartOmitted: (count) => `${String(count)} more rows are not drawn.`,
    chartEmpty: "That column has no numbers to draw.",
    chartShown: (column) => `Drew a chart of column ${column}.`,
    chartHidden: "Hid the chart.",
    chartColumnBad: (column) => `“${column}” is not a column of this sheet; nothing was changed.`,
    filter: "Filter",
    filterColumn: "Column",
    filterText: "Contains",
    filterClear: "Clear filter",
    filterCount: (shown, all) => `Showing ${String(shown)} of ${String(all)} rows. Filtering only hides rows; export and charts use them all.`,
    noticed: "Clark noticed",
    noticedShow: "Show cells",
    noticedDismiss: "Dismiss",
    noticedSaid: "Clark left a note beside the sheet.",
    noticedEmpty: "The note had no words; nothing was changed.",
  },
};

const root = document.getElementById("root");

function element(tag, attributes = {}, text) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

function randomId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function messageOf(error) {
  return String(error && error.message ? error.message : error);
}

/** Host colours, applied as CSS variables; the stylesheet's own light and dark values stand in until they arrive. */
function applyAppearance(snapshot) {
  const style = document.documentElement.style;
  if (snapshot === undefined) return;
  const color = snapshot.tokens?.color ?? {};
  const pairs = [
    ["--canvas", color.canvas],
    ["--card", color.card],
    ["--border", color.border],
    ["--text", color.text],
    ["--muted", color.textMuted],
    ["--accent", color.accent],
    ["--on-accent", color.onAccent],
    ["--danger", color.danger],
    ["--warning", color.warning],
    ["--focus", color.focus],
  ];
  for (const [name, value] of pairs) if (typeof value === "string" && /^#[0-9a-fA-F]{3,8}$/u.test(value)) style.setProperty(name, value);
  if (snapshot.scheme === "light" || snapshot.scheme === "dark") {
    document.documentElement.dataset.scheme = snapshot.scheme;
    style.colorScheme = snapshot.scheme;
  }
}

function start() {
  const runtime = window.clarkcantWidget;
  if (runtime === undefined || runtime.status() !== "ready") {
    setTimeout(start, 20);
    return;
  }
  if (root.dataset.drawn === "true") return;
  root.dataset.drawn = "true";
  mount(runtime.api());
}

function mount(api) {
  let props = api.props.read();
  // The app's language as it is now; on a host that does not say it, the one the sheet was placed with, or the browser's.
  const locale = () => (String(api.locale?.current() || props.locale || navigator.language).toLowerCase().startsWith("vi") ? "vi" : "en");
  const t = () => TEXT[locale()];
  // Default sheet names stay in the language the sheet was placed in: formulas name them.
  const firstLocale = props.locale === "en" || (props.locale === undefined && locale() === "en") ? "en" : "vi";
  const filesAvailable = api.artifacts.available();

  applyAppearance(api.appearance.current());
  api.appearance.subscribe(applyAppearance);

  /* ------------------------------------------------------------ the model */

  const names = readSheetNames(api.state.get().sheetNames, (index) => TEXT[firstLocale].sheetName(index + 1));
  /** Every sheet, in tab order; `sheet` is the one on screen. */
  let book = names.map((name) => ({ name, sheet: createSheet() }));
  let current = 0;
  let sheet = book[0].sheet;
  let parsedFormulas = new Map();
  let evaluation = evaluateWorkbook(book);
  const status = element("p", { role: "status", "data-sheet-status": "idle", class: "status" }, filesAvailable ? t().empty : t().noFiles);
  const say = (state, text) => {
    status.setAttribute("data-sheet-status", state);
    status.textContent = text;
  };
  const store = createStore({
    state: api.state,
    artifacts: filesAvailable ? api.artifacts : undefined,
    snapshot: () => (book.length === 1 ? book[0].sheet.rawRows() : { workbook: book }),
    onRefused: () => say("refused", t().stateRefused),
    onFailed: (error) => say("refused", t().checkpointFailed(messageOf(error))),
  });
  const initial = store.saved();
  let formats = Array.isArray(initial.formats) ? initial.formats.filter((entry) => entry && typeof entry.range === "string") : [];
  /** Earlier format lists, latest last, for Undo. */
  const formatHistory = [];
  let truncated = readTruncated(initial.truncated);
  let active = parseCellName(String(initial.active ?? "A1")) ?? { row: 0, column: 0 };
  let anchor = parseCellName(String(initial.anchor ?? "A1")) ?? active;
  let lastExport;
  let busy = false;
  /** Clark is answering for the selection: it does not move until the answer is in. */
  let asking = false;
  /** Taps extend the selection from the anchor, for touch, where there is no Shift. */
  let rangeMode = false;
  /**
   * The sheet is not the saved one yet (it is loading), or the saved one could not be read: cells take no edits, so
   * nothing typed into a sheet that is not the saved one can replace it.
   */
  let loading = true;
  let unreadable = false;
  const readOnly = () => loading || unreadable;

  /** Cells Clark filled that wait for Keep or Undo. */
  let pendingFill = readFillRecord(initial.fill);
  /** The chart on screen, `{ sheet, column }`, or `null`. */
  let chart = initial.chart && typeof initial.chart.column === "string" ? { sheet: Number(initial.chart.sheet ?? 0), column: initial.chart.column } : null;
  /** What Clark left beside the sheet, or `null`. */
  let noticed = readNoticed(initial.noticed, { rows: MAX_ROWS, columns: MAX_COLUMNS });
  /** The row filter, `{ column, text }`, and the rows it shows; view state, never saved. */
  let filter = null;
  let shownRows = null;
  let filteredRows = 0;
  const recompute = () => {
    evaluation = evaluateWorkbook(book, parsedFormulas);
    parsedFormulas = evaluation.parsed;
  };
  const valueAt = (row, column) => evaluation.get(current, row, column);
  /** The formats of one sheet; an entry that names none belongs to the first. */
  const formatsOf = (index) => formats.filter((entry) => (entry.sheet ?? 0) === index);
  const sheetNames = () => book.map((entry) => entry.name);
  const selection = () => normalizeRange(anchor, active);

  /* -------------------------------------------------------------- the DOM */

  const title = element("h2", { "data-sheet-title": "" }, String(props.title ?? ""));
  const importButton = element("button", { type: "button", "data-sheet-import": "" });
  const exportCsv = element("button", { type: "button", "data-sheet-export": "csv" });
  const exportTsv = element("button", { type: "button", "data-sheet-export": "tsv" });
  const askFormat = element("button", { type: "button", "data-sheet-ask-format": "" });
  const selectRange = element("button", { type: "button", "data-sheet-select-range": "", "aria-pressed": "false" });
  const undoFormat = element("button", { type: "button", "data-sheet-undo-format": "", hidden: "" });
  const chartToggle = element("button", { type: "button", "data-sheet-chart-toggle": "", "aria-pressed": "false" });
  const filterToggle = element("button", { type: "button", "data-sheet-filter-toggle": "", "aria-pressed": "false" });
  const actions = element("div", { class: "actions" });
  actions.append(filterToggle, chartToggle, importButton, exportCsv, exportTsv, askFormat, selectRange, undoFormat);
  const bar = element("header", { class: "bar" });
  bar.append(title, actions);

  const notice = element("p", { "data-sheet-notice": "", class: "notice", hidden: "" });
  const address = element("span", { class: "address", "data-sheet-address": "" }, "A1");
  const formula = element("output", { class: "formula-text", "data-sheet-formula": "" });
  const formulaBar = element("div", { class: "formula" });
  formulaBar.append(address, formula);

  // The grid is one stop in the tab order: arrows, Home/End and the page keys move inside it, Tab and Shift+Tab leave.
  const viewport = element("div", {
    class: "viewport",
    role: "grid",
    tabindex: "0",
    "aria-multiselectable": "true",
    "data-sheet-grid": "",
  });
  const canvas = element("div", { class: "canvas", role: "presentation" });
  const head = element("div", { class: "row head", role: "row", "aria-rowindex": "1" });
  const body = element("div", { class: "body", role: "rowgroup" });
  const editor = element("input", { class: "editor", type: "text", "data-sheet-editor": "", hidden: "" });
  canvas.append(head, body, editor);
  viewport.append(canvas);

  const fillText = element("span", { class: "fill-text", "data-sheet-fill-text": "" });
  const keepFill = element("button", { type: "button", "data-sheet-keep": "" });
  const undoFillButton = element("button", { type: "button", "data-sheet-undo-fill": "" });
  const fillBanner = element("div", { class: "fill", "data-sheet-fill": "", role: "group", hidden: "" });
  fillBanner.append(element("span", { class: "fill-dot", "aria-hidden": "true" }), fillText, keepFill, undoFillButton);

  const tabList = element("div", { class: "tabs", role: "tablist" });
  const addSheetButton = element("button", { type: "button", class: "add-sheet", "data-sheet-add": "" }, "+");
  const tabBar = element("div", { class: "tabbar" });
  tabBar.append(tabList, addSheetButton);

  const chartPanel = element("aside", { class: "chart", "data-sheet-chart": "", hidden: "" });
  const noticedText = element("p", { "data-sheet-noticed-text": "" });
  const noticedShow = element("button", { type: "button", "data-sheet-noticed-show": "" });
  const noticedDismiss = element("button", { type: "button", "data-sheet-noticed-dismiss": "" });
  const noticedActions = element("div", { class: "noticed-actions" });
  noticedActions.append(noticedShow, noticedDismiss);
  const noticedCard = element("section", { class: "noticed", "data-sheet-noticed": "", hidden: "" });
  const noticedHeading = element("h3", {});
  noticedCard.append(noticedHeading, noticedText, noticedActions);
  const side = element("div", { class: "side" });
  side.append(chartPanel, noticedCard);

  const filterColumn = element("select", { "data-sheet-filter-column": "" });
  const filterText = element("input", { type: "search", "data-sheet-filter-text": "", maxlength: "100" });
  const filterClear = element("button", { type: "button", "data-sheet-filter-clear": "" });
  const filterCount = element("p", { class: "filter-count", "data-sheet-filter-count": "", "aria-live": "polite" });
  const columnCaption = element("span", {});
  const columnLabel = element("label", {});
  columnLabel.append(columnCaption, filterColumn);
  const textCaption = element("span", {});
  const textLabel = element("label", {});
  textLabel.append(textCaption, filterText);
  const filterBar = element("div", { class: "filter", "data-sheet-filter": "", role: "group", hidden: "" });
  filterBar.append(columnLabel, textLabel, filterClear, filterCount);
  const gridColumn = element("div", { class: "grid-column" });
  gridColumn.append(formulaBar, viewport, tabBar);
  const work = element("div", { class: "work" });
  work.append(gridColumn, side);

  root.append(bar, status, notice, fillBanner, filterBar, work);

  /** The fixed labels, said again whenever the app's language changes. */
  const relabel = () => {
    document.documentElement.lang = locale();
    const text = t();
    for (const [button, label] of [[importButton, text.import], [exportCsv, text.exportCsv], [exportTsv, text.exportTsv], [askFormat, text.askFormat], [selectRange, text.selectRange], [undoFormat, text.undoFormat], [chartToggle, text.chart], [keepFill, text.keep], [undoFillButton, text.undoFill], [filterToggle, text.filter], [filterClear, text.filterClear], [noticedShow, text.noticedShow], [noticedDismiss, text.noticedDismiss], [noticedHeading, text.noticed], [columnCaption, text.filterColumn], [textCaption, text.filterText]]) {
      button.textContent = label;
    }
    for (const [node, label] of [[formula, text.formula], [viewport, text.grid], [editor, text.formula], [tabList, text.sheets], [addSheetButton, text.addSheet], [noticedCard, text.noticed], [filterBar, text.filter]]) {
      node.setAttribute("aria-label", label);
    }
    addSheetButton.title = text.addSheet;
  };

  /* --------------------------------------------------------- dimensions */

  const shown = () => {
    const size = sheet.used();
    const columns = Math.min(MAX_COLUMNS, Math.max(size.columns + 2, 8, active.column + 1));
    const rows = Math.min(MAX_ROWS, Math.max(size.rows + 20, 30, active.row + 1));
    return { rows, columns };
  };

  /* ------------------------------------------------------------ rendering */

  let rendered = { first: -1, last: -1, firstColumn: -1, lastColumn: -1 };
  let editing = false;

  const cellId = (row, column) => `cell-${String(row)}-${String(column)}`;

  const renderNotice = () => {
    const parts = [];
    const size = sheet.used();
    const cut = truncationNotice(truncated, size, locale());
    if (cut !== undefined) parts.push(cut);
    if (evaluation.cycles.length > 0) parts.push(t().circular(evaluation.cycles.slice(0, 12).join(", ")));
    if (evaluation.limited) parts.push(t().limited);
    notice.hidden = parts.length === 0;
    notice.textContent = parts.join(" ");
    notice.setAttribute("data-truncated", String(cut !== undefined));
    notice.setAttribute("data-circular", evaluation.cycles.join(","));
  };

  const renderGrid = (force = false) => {
    const dims = shown();
    const count = shownRows === null ? dims.rows : shownRows.length;
    viewport.setAttribute("aria-rowcount", String(dims.rows + 1));
    viewport.setAttribute("aria-colcount", String(dims.columns + 1));
    canvas.style.height = `${String((count + 1) * ROW_HEIGHT)}px`;
    canvas.style.width = `${String(HEADER_WIDTH + dims.columns * COLUMN_WIDTH)}px`;

    const top = viewport.scrollTop;
    const height = viewport.clientHeight || ROW_HEIGHT * 12;
    const first = Math.max(0, Math.floor(top / ROW_HEIGHT) - OVERSCAN);
    const last = Math.min(count - 1, Math.ceil((top + height) / ROW_HEIGHT) + OVERSCAN);
    const left = viewport.scrollLeft;
    const width = viewport.clientWidth || COLUMN_WIDTH * 6;
    const firstColumn = Math.max(0, Math.floor((left - HEADER_WIDTH) / COLUMN_WIDTH) - 1);
    const lastColumn = Math.min(dims.columns - 1, Math.ceil((left + width) / COLUMN_WIDTH) + 1);
    if (!force && first === rendered.first && last === rendered.last && firstColumn === rendered.firstColumn && lastColumn === rendered.lastColumn) {
      return;
    }
    rendered = { first, last, firstColumn, lastColumn };
    const range = selection();
    const sheetFormats = formatsOf(current);
    const filled = pendingFill !== undefined && pendingFill.sheet === current ? pendingFill.cells : {};

    const spacer = (columns) => element("div", { class: "spacer", role: "presentation", style: `width:${String(columns * COLUMN_WIDTH)}px` });

    head.replaceChildren();
    head.append(element("div", { class: "corner", role: "columnheader", "aria-colindex": "1" }, ""));
    if (firstColumn > 0) head.append(spacer(firstColumn));
    for (let column = firstColumn; column <= lastColumn; column += 1) {
      const selected = column >= range.left && column <= range.right;
      head.append(
        element("div", { class: selected ? "colhead selected" : "colhead", role: "columnheader", "aria-colindex": String(column + 2) }, columnName(column)),
      );
    }

    const rows = [];
    for (let at = first; at <= last; at += 1) {
      const row = shownRows === null ? at : shownRows[at];
      const line = element("div", { class: "row", role: "row", "aria-rowindex": String(row + 2), style: `top:${String((at + 1) * ROW_HEIGHT)}px` });
      const rowSelected = row >= range.top && row <= range.bottom;
      line.append(element("div", { class: rowSelected ? "rowhead selected" : "rowhead", role: "rowheader", "aria-colindex": "1" }, String(row + 1)));
      if (firstColumn > 0) line.append(spacer(firstColumn));
      for (let column = firstColumn; column <= lastColumn; column += 1) {
        const value = valueAt(row, column);
        const text = displayValue(value, formatAt(sheetFormats, row, column));
        const selected = rowSelected && column >= range.left && column <= range.right;
        const classes = ["cell"];
        if (typeof value === "number") classes.push("number");
        if (isError(value)) classes.push("error");
        if (selected) classes.push("selected");
        if (row === active.row && column === active.column) classes.push("active");
        if (Object.hasOwn(filled, cellName(row, column))) classes.push("filled");
        line.append(
          element(
            "div",
            {
              id: cellId(row, column),
              class: classes.join(" "),
              role: "gridcell",
              "aria-colindex": String(column + 2),
              "aria-selected": String(selected),
              "data-cell": cellName(row, column),
            },
            text,
          ),
        );
      }
      rows.push(line);
    }
    body.replaceChildren(...rows);
    canvas.setAttribute("data-rendered-rows", String(rows.length));
    const activeAt = shownRows === null ? active.row : shownRows.indexOf(active.row);
    const activeShown = activeAt >= first && activeAt <= last && active.column >= firstColumn && active.column <= lastColumn;
    if (activeShown) viewport.setAttribute("aria-activedescendant", cellId(active.row, active.column));
    else viewport.removeAttribute("aria-activedescendant");
  };

  const renderFormula = () => {
    address.textContent = rangeName(selection()) === cellName(active.row, active.column)
      ? cellName(active.row, active.column)
      : `${cellName(active.row, active.column)} · ${rangeName(selection())}`;
    formula.textContent = sheet.raw(active.row, active.column);
  };

  const publish = () => {
    const doc = semanticDocument({
      title: String(props.title ?? ""),
      locale: locale(),
      size: sheet.used(),
      selection: selection(),
      active,
      raw: sheet.raw,
      value: valueAt,
      formats: formatsOf(current),
      truncated: truncated.rows || truncated.columns || truncated.clipped,
      cycles: evaluation.cycles,
      sheetName: book[current].name,
      sheets: book.map((entry) => {
        const size = entry.sheet.used();
        return { name: entry.name, rows: size.rows, columns: size.columns, headers: headerRow(size.columns, (column) => entry.sheet.raw(0, column)) };
      }),
      ...(shownRows === null || filter === null
        ? {}
        : { filter: `only rows whose column ${columnName(filter.column)} contains “${filter.text}” are shown: ${String(shownRows.length - 1)} of them` }),
      ...(pendingFill === undefined
        ? {}
        : { pendingFill: `${String(Object.keys(pendingFill.cells).length)} cells on ${book[pendingFill.sheet]?.name ?? ""} wait for Keep or Undo` }),
    });
    api.semantic.publish(doc.summary, doc.selectedIds, doc.values);
  };

  const renderFill = () => {
    const record = pendingFill;
    fillBanner.hidden = record === undefined;
    if (record === undefined) return;
    const names = Object.keys(record.cells);
    const columns = [...new Set(names.map((name) => columnName(parseCellName(name).column)))].join(", ");
    const where = book.length > 1 ? `${columns} · ${book[record.sheet]?.name ?? ""}` : columns;
    fillText.textContent = t().filled(names.length, where);
  };

  const renderChart = () => {
    chartToggle.setAttribute("aria-pressed", String(chart !== null));
    chartPanel.hidden = chart === null;
    work.classList.toggle("with-side", chart !== null || noticed !== null);
    if (chart === null) return;
    const index = Math.min(chart.sheet, book.length - 1);
    const target = book[index].sheet;
    const column = columnIndex(chart.column);
    const value = (row, at) => evaluation.get(index, row, at);
    const data = chartData(target, value, column, (number, row) => displayValue(number, formatAt(formatsOf(index), row, column)));
    const heading = element("h3", {}, t().chartTitle(data.title));
    const select = element("select", { "data-sheet-chart-column": "", "aria-label": t().chartColumn });
    const size = target.used();
    for (let at = 0; at < Math.max(size.columns, column + 1); at += 1) {
      const header = target.raw(0, at);
      const option = element("option", { value: columnName(at) }, header === "" ? columnName(at) : `${columnName(at)} · ${header.slice(0, 30)}`);
      if (at === column) option.selected = true;
      select.append(option);
    }
    select.addEventListener("change", () => setChart({ sheet: index, column: select.value }));
    const list = element("ul", { class: "bars", "data-sheet-chart-bars": "" });
    for (const item of data.items) {
      const line = element("li");
      const bar = element("span", { class: item.value < 0 ? "bar-fill negative" : "bar-fill", "aria-hidden": "true" });
      bar.style.width = `${String(data.largest === 0 ? 0 : (Math.abs(item.value) / data.largest) * 100)}%`;
      const track = element("span", { class: "bar-track" });
      track.append(bar);
      line.append(element("span", { class: "bar-label" }, item.label), track, element("span", { class: "bar-value" }, item.text));
      list.append(line);
    }
    const note = [t().chartNote(data.column), data.totals > 0 ? t().chartTotals : "", data.omitted > 0 ? t().chartOmitted(data.omitted) : ""];
    chartPanel.replaceChildren(
      heading,
      select,
      data.items.length === 0 ? element("p", { class: "chart-note" }, t().chartEmpty) : list,
      element("p", { class: "chart-note" }, note.filter(Boolean).join(" ")),
    );
  };

  const setChart = (next) => {
    chart = next;
    renderChart();
    publish();
    return store.persist({ chart });
  };

  const render = (force = true) => {
    // Rows added or removed change what the filter covers; an edit to a shown cell does not hide its row under the cursor.
    if (filter !== null && sheet.used().rows !== filteredRows) refilter();
    renderGrid(force);
    renderFormula();
    renderNotice();
    renderFill();
    renderChart();
    renderNoticed();
  };

  const renderNoticed = () => {
    if (noticed !== null && noticed.sheet >= book.length) noticed = null;
    noticedCard.hidden = noticed === null;
    noticedText.textContent = noticed?.text ?? "";
    noticedShow.hidden = noticed?.range === undefined;
    work.classList.toggle("with-side", chart !== null || noticed !== null);
  };

  /* ---------------------------------------------------------------- filter */

  const refilter = () => {
    const column = filter === null ? 0 : filter.column;
    filteredRows = sheet.used().rows;
    const textAt = (row) => displayValue(valueAt(row, column), formatAt(formatsOf(current), row, column));
    shownRows = filter === null ? null : matchingRows(filteredRows, textAt, filter.text);
    filterCount.textContent = shownRows === null ? "" : t().filterCount(shownRows.length - 1, Math.max(0, filteredRows - 1));
    // The cursor never rests on a row the filter hides: typing there would change a cell nobody can see.
    if (shownRows !== null && !shownRows.includes(active.row)) {
      active = { row: shownRows[positionOf(shownRows, active.row)], column: active.column };
      anchor = active;
    }
  };

  const applyFilter = () => {
    filter = { column: Number(filterColumn.value), text: filterText.value };
    refilter();
    viewport.scrollTop = 0;
    renderGrid(true);
    renderFormula();
    publish();
  };

  const fillFilterColumns = () => {
    const columns = Math.max(sheet.used().columns, 1);
    const options = [];
    for (let at = 0; at < columns; at += 1) {
      const header = sheet.raw(0, at);
      options.push(element("option", { value: String(at) }, header === "" ? columnName(at) : `${columnName(at)} · ${header.slice(0, 30)}`));
    }
    filterColumn.replaceChildren(...options);
    filterColumn.value = String(Math.min(columns - 1, active.column));
  };

  const closeFilter = () => {
    const open = filter !== null;
    filter = null;
    shownRows = null;
    filterBar.hidden = true;
    filterText.value = "";
    filterCount.textContent = "";
    filterToggle.setAttribute("aria-pressed", "false");
    return open;
  };

  filterToggle.addEventListener("click", () => {
    if (closeFilter()) {
      render();
      publish();
      return;
    }
    if (editing) closeEditor(true, false);
    fillFilterColumns();
    filter = { column: Number(filterColumn.value), text: "" };
    filteredRows = sheet.used().rows;
    filterBar.hidden = false;
    filterToggle.setAttribute("aria-pressed", "true");
    filterText.focus();
  });
  filterColumn.addEventListener("change", applyFilter);
  filterText.addEventListener("input", applyFilter);
  const leaveFilter = () => {
    closeFilter();
    render();
    scrollIntoView();
    renderGrid(true);
    publish();
    filterToggle.focus();
  };
  filterClear.addEventListener("click", leaveFilter);
  filterBar.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    leaveFilter();
  });

  const scrollIntoView = () => {
    const top = (positionOf(shownRows, active.row) + 1) * ROW_HEIGHT;
    const bottom = top + ROW_HEIGHT;
    if (top - ROW_HEIGHT < viewport.scrollTop) viewport.scrollTop = Math.max(0, top - ROW_HEIGHT);
    else if (bottom > viewport.scrollTop + viewport.clientHeight) viewport.scrollTop = bottom - viewport.clientHeight;
    const left = HEADER_WIDTH + active.column * COLUMN_WIDTH;
    const right = left + COLUMN_WIDTH;
    if (left - HEADER_WIDTH < viewport.scrollLeft) viewport.scrollLeft = Math.max(0, left - HEADER_WIDTH);
    else if (right > viewport.scrollLeft + viewport.clientWidth) viewport.scrollLeft = right - viewport.clientWidth;
  };

  let frameRequested = false;
  viewport.addEventListener("scroll", () => {
    if (frameRequested) return;
    frameRequested = true;
    window.requestAnimationFrame(() => {
      frameRequested = false;
      renderGrid(false);
    });
  });

  /* -------------------------------------------------------- durable state */

  // The cursor is view state (`ephemeralStateKeys`): the host keeps it for the frame and never writes it to the node.
  // Moves are still coalesced, so holding an arrow key sends one message, not thirty a second.
  let cursorTimer;
  const saveCursor = () => {
    window.clearTimeout(cursorTimer);
    cursorTimer = window.setTimeout(() => {
      void store.persist({ active: cellName(active.row, active.column), anchor: cellName(anchor.row, anchor.column) });
    }, CURSOR_SAVE_MS);
  };

  const showReadOnly = () => {
    viewport.setAttribute("aria-readonly", String(readOnly()));
    viewport.toggleAttribute("data-sheet-loading", loading);
  };

  const restore = async () => {
    say("loading", t().loading);
    showReadOnly();
    let loaded;
    try {
      loaded = await store.load();
    } catch (error) {
      loaded = { sheet: createSheet(), others: [], truncated, gone: true, error, superseded: false };
    }
    loading = false;
    // A file picked while the sheet loaded is the sheet now; what loaded is not shown over it.
    if (!loaded.superseded) {
      book = book.map((entry, index) => ({ name: entry.name, sheet: index === 0 ? loaded.sheet : (loaded.others[index - 1] ?? createSheet()) }));
      current = 0;
      sheet = book[0].sheet;
      truncated = loaded.truncated;
      unreadable = loaded.gone;
      if (loaded.gone) say("refused", t().restoreFailed(messageOf(loaded.error)));
      else if (!filesAvailable) say("idle", t().noFiles);
      else say("idle", sheet.used().rows === 0 ? t().empty : "");
      recompute();
      render();
      publish();
      setBusy(false);
    }
    showReadOnly();
  };

  /* --------------------------------------------------------------- moving */

  const moveTo = (row, column, extend) => {
    const dims = shown();
    active = {
      row: Math.max(0, Math.min(MAX_ROWS - 1, Math.min(row, dims.rows))),
      column: Math.max(0, Math.min(MAX_COLUMNS - 1, Math.min(column, dims.columns))),
    };
    // The cursor never rests on a row the filter hides.
    if (shownRows !== null && !shownRows.includes(active.row)) active = { ...active, row: shownRows[positionOf(shownRows, active.row)] };
    if (!extend) anchor = active;
    scrollIntoView();
    renderGrid(true);
    renderFormula();
    publish();
    saveCursor();
  };

  const pageRows = () => Math.max(1, Math.floor(viewport.clientHeight / ROW_HEIGHT) - 1);

  /* -------------------------------------------------------------- editing */

  const write = (row, column, value) => {
    if (!sheet.set(row, column, value)) {
      say("refused", t().full);
      return false;
    }
    store.record([[editKey(current, cellName(row, column)), sheet.raw(row, column)]]);
    return true;
  };

  const openEditor = (initialText) => {
    if (readOnly()) return;
    editing = true;
    editor.hidden = false;
    editor.style.top = `${String((positionOf(shownRows, active.row) + 1) * ROW_HEIGHT)}px`;
    editor.style.left = `${String(HEADER_WIDTH + active.column * COLUMN_WIDTH)}px`;
    editor.value = initialText ?? sheet.raw(active.row, active.column);
    editor.setAttribute("data-cell", cellName(active.row, active.column));
    editor.focus();
    editor.setSelectionRange(editor.value.length, editor.value.length);
  };

  const closeEditor = (commit, refocus = true) => {
    if (!editing) return;
    editing = false;
    const value = editor.value;
    editor.hidden = true;
    if (commit && value !== sheet.raw(active.row, active.column)) {
      if (write(active.row, active.column, value)) {
        recompute();
        store.save();
      }
    }
    render();
    publish();
    if (refocus) viewport.focus();
  };

  editor.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      closeEditor(true);
      moveTo(rowAfter(shownRows, active.row, event.shiftKey ? -1 : 1), active.column, false);
    } else if (event.key === "Tab") {
      // Tab commits and moves along the row while editing; outside the editor Tab leaves the grid.
      event.preventDefault();
      closeEditor(true);
      moveTo(active.row, active.column + (event.shiftKey ? -1 : 1), false);
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeEditor(false);
    }
    event.stopPropagation();
  });
  editor.addEventListener("blur", () => closeEditor(true, false));

  const clearSelection = () => {
    if (readOnly()) return;
    // Only what is on screen is cleared: a hidden row in the range keeps what it holds.
    const range = selection();
    const cleared =
      shownRows === null
        ? clearRange(sheet, range)
        : shownRows.filter((row) => row >= range.top && row <= range.bottom).flatMap((row) => clearRange(sheet, { ...range, top: row, bottom: row }));
    if (cleared.length === 0) return;
    store.record(cleared.map((name) => [editKey(current, name), ""]));
    recompute();
    store.save();
    render();
    publish();
  };

  /* --------------------------------------------------------------- formats */

  const renderUndo = () => {
    undoFormat.hidden = formatHistory.length === 0;
  };

  const setFormats = (next) => {
    formats = next;
    render();
    publish();
    renderUndo();
    return store.persist({ formats });
  };

  const undoLastFormat = () => {
    if (busy || formatHistory.length === 0) return;
    const previous = formatHistory.pop() ?? [];
    void setFormats(previous);
    say("formatted", t().undone);
  };

  /* -------------------------------------------------------------- keyboard */

  viewport.addEventListener("keydown", (event) => {
    if (editing) return;
    // Tab and Shift+Tab always leave the grid, so a keyboard user can reach the buttons and the rest of the page.
    if (event.key === "Tab") return;
    if (asking) {
      event.preventDefault();
      return;
    }
    const ctrl = event.ctrlKey || event.metaKey;
    const extend = event.shiftKey;
    const size = sheet.used();
    if (ctrl && !extend && (event.key === "z" || event.key === "Z")) {
      event.preventDefault();
      if (pendingFill !== undefined) takeBackFill();
      else undoLastFormat();
      return;
    }
    let handled = true;
    switch (event.key) {
      case "ArrowUp":
        moveTo(rowAfter(shownRows, active.row, -1), active.column, extend);
        break;
      case "ArrowDown":
        moveTo(rowAfter(shownRows, active.row, 1), active.column, extend);
        break;
      case "ArrowLeft":
        moveTo(active.row, active.column - 1, extend);
        break;
      case "ArrowRight":
        moveTo(active.row, active.column + 1, extend);
        break;
      case "Home":
        if (ctrl) moveTo(0, 0, extend);
        else moveTo(active.row, 0, extend);
        break;
      case "End":
        if (ctrl) moveTo(Math.max(0, size.rows - 1), Math.max(0, size.columns - 1), extend);
        else moveTo(active.row, Math.max(0, size.columns - 1), extend);
        break;
      case "PageDown":
        moveTo(rowAfter(shownRows, active.row, pageRows()), active.column, extend);
        break;
      case "PageUp":
        moveTo(rowAfter(shownRows, active.row, -pageRows()), active.column, extend);
        break;
      case "Escape":
        // A range collapses to its active cell; a single cell lets Escape go on to the host.
        if (anchor.row !== active.row || anchor.column !== active.column) moveTo(active.row, active.column, false);
        else handled = false;
        break;
      case "Enter":
      case "F2":
        openEditor();
        break;
      case "Delete":
      case "Backspace":
        clearSelection();
        break;
      default:
        if (event.key.length === 1 && !ctrl && !event.altKey) openEditor(event.key);
        else handled = false;
    }
    if (handled) event.preventDefault();
  });

  /* --------------------------------------------------------------- pointer */

  const cellAt = (target) => {
    const node = target instanceof window.Element ? target.closest(".cell[data-cell]") : null;
    return node === null ? undefined : parseCellName(node.getAttribute("data-cell") ?? "");
  };

  /*
   * A mouse selects on press and extends while dragged. A finger or pen selects on tap (a click), so a swipe still
   * scrolls the grid; "Select range" makes the next taps extend the selection, which is how touch selects a range.
   */
  let pointerKind = "mouse";
  let dragging = false;
  viewport.addEventListener("pointerdown", (event) => {
    pointerKind = event.pointerType === "" ? "mouse" : event.pointerType;
    if (pointerKind !== "mouse" || event.button !== 0) return;
    const cell = cellAt(event.target);
    if (cell === undefined) return;
    if (editing) closeEditor(true);
    event.preventDefault();
    viewport.focus();
    if (asking) return;
    moveTo(cell.row, cell.column, event.shiftKey || rangeMode);
    dragging = true;
  });
  viewport.addEventListener("pointermove", (event) => {
    if (!dragging || asking) return;
    const cell = cellAt(document.elementFromPoint(event.clientX, event.clientY));
    if (cell !== undefined && (cell.row !== active.row || cell.column !== active.column)) moveTo(cell.row, cell.column, true);
  });
  const endDrag = () => {
    dragging = false;
  };
  window.addEventListener("pointerup", endDrag);
  window.addEventListener("pointercancel", endDrag);
  viewport.addEventListener("click", (event) => {
    if (pointerKind === "mouse") return;
    const cell = cellAt(event.target);
    if (cell === undefined) return;
    if (editing) closeEditor(true);
    viewport.focus({ preventScroll: true });
    if (asking) return;
    moveTo(cell.row, cell.column, event.shiftKey || rangeMode);
  });
  viewport.addEventListener("dblclick", (event) => {
    if (!asking && cellAt(event.target) !== undefined) openEditor();
  });

  selectRange.addEventListener("click", () => {
    rangeMode = !rangeMode;
    selectRange.setAttribute("aria-pressed", String(rangeMode));
    if (rangeMode) say("idle", t().rangeMode(cellName(anchor.row, anchor.column)));
  });

  undoFormat.addEventListener("click", undoLastFormat);

  /* ------------------------------------------------------- files: import */

  const setBusy = (next) => {
    busy = next;
    for (const button of [importButton, exportCsv, exportTsv]) button.disabled = next || !filesAvailable;
    for (const button of [addSheetButton, keepFill, undoFillButton, filterToggle, noticedDismiss]) button.disabled = next;
    askFormat.disabled = next || typeof props.formatBinding !== "string" || props.formatBinding === "";
    undoFormat.disabled = next;
  };

  importButton.addEventListener("click", () => {
    if (busy) return;
    setBusy(true);
    say("working", t().picking);
    void (async () => {
      const ref = await api.artifacts.pick({ accept: ["text/csv", "text/tab-separated-values"] });
      if (ref === undefined) {
        say("cancelled", t().cancelled);
        return;
      }
      say("working", t().reading);
      const delimiter = delimiterFor(ref.mimeType, ref.name);
      const result = await readSheetFile(api.artifacts, ref, delimiter);
      if (book.length > 1) {
        // Several sheets: the file becomes a sheet of its own, so nothing the person has is replaced.
        const base = String(ref.name ?? "").replace(/\.[A-Za-z0-9]{1,8}$/u, "").replace(/[^\p{L}\p{N}_ -]+/gu, " ").trim().slice(0, 24);
        if (book.length >= MAX_SHEETS) {
          say("refused", t().tooManySheets);
          return;
        }
        const name = freshSheetName(base === "" ? t().sheetName(book.length + 1) : base, sheetNames());
        book.push({ name, sheet: createSheet(result.rows) });
        switchSheet(book.length - 1);
        recompute();
        render();
        await store.persist({ sheetNames: sheetNames() });
        store.checkpointNow();
        say("loaded", t().imported(String(ref.name ?? ""), name));
        return;
      }
      sheet = createSheet(result.rows);
      book = [{ name: book[0].name, sheet }];
      current = 0;
      pendingFill = undefined;
      chart = null;
      noticed = null;
      closeFilter();
      // The picked file is the sheet now, whatever happened to the saved one.
      loading = false;
      unreadable = false;
      showReadOnly();
      formats = [];
      formatHistory.length = 0;
      renderUndo();
      truncated = result.truncated;
      active = { row: 0, column: 0 };
      anchor = active;
      viewport.scrollTop = 0;
      viewport.scrollLeft = 0;
      recompute();
      render();
      publish();
      await store.replaceSource({
        source: ref,
        delimiter,
        name: String(ref.name ?? "").slice(0, 200),
        formats: [],
        truncated,
        active: "A1",
        anchor: "A1",
        sheetNames: sheetNames(),
        fill: null,
        chart: null,
        noticed: null,
      });
      const size = sheet.used();
      say("loaded", t().loaded(String(ref.name ?? ""), size.rows, size.columns));
    })()
      .catch((error) => say("refused", t().failed(messageOf(error))))
      .finally(() => setBusy(false));
  });

  /* ------------------------------------------------------- files: export */

  const exportAs = (kind) => {
    if (busy) return;
    setBusy(true);
    say("working", t().exporting);
    const delimiter = kind === "tsv" ? "\t" : ",";
    const mimeType = kind === "tsv" ? "text/tab-separated-values" : "text/csv";
    const own = String(store.saved().name ?? "").replace(/\.[A-Za-z0-9]{1,8}$/u, "") || t().exportName;
    const base = book.length > 1 ? `${own}-${book[current].name}` : own;
    void (async () => {
      const size = sheet.used();
      const rows = [];
      for (let row = 0; row < size.rows; row += 1) {
        const cells = [];
        for (let column = 0; column < size.columns; column += 1) {
          const value = valueAt(row, column);
          cells.push(isError(value) ? value.error : value);
        }
        rows.push(cells);
      }
      // A byte-order mark, as the host's own table export writes, so a spreadsheet opens the file as UTF-8.
      const ref = await writeTextFile(api.artifacts, `\uFEFF${writeDelimited(rows, delimiter)}`, mimeType, `${base}.${kind}`);
      if (lastExport !== undefined) await api.artifacts.discard(lastExport).catch(() => undefined);
      lastExport = ref;
      const done = await api.artifacts.export(ref, { suggestedName: `${base}.${kind}` });
      say(done ? "saved" : "cancelled", done ? t().saved : t().notSaved);
    })()
      .catch((error) => say("refused", t().failed(messageOf(error))))
      .finally(() => setBusy(false));
  };
  exportCsv.addEventListener("click", () => exportAs("csv"));
  exportTsv.addEventListener("click", () => exportAs("tsv"));

  /* --------------------------------------------------------------- sheets */

  /** The format list with this range on the shown sheet set to this format, keeping at most `MAX_FORMATS` in all. */
  const formatSheet = (range, format) => {
    const others = formats.filter((entry) => (entry.sheet ?? 0) !== current);
    const own = applyFormat(formatsOf(current), range, format);
    const tagged = current === 0 ? own.formats : own.formats.map((entry) => ({ ...entry, sheet: current }));
    const all = [...others, ...tagged];
    const over = Math.max(0, all.length - MAX_FORMATS);
    return { formats: all.slice(over), dropped: [...own.dropped, ...all.slice(0, over)] };
  };

  const renderTabs = () => {
    tabList.replaceChildren(
      ...book.map((entry, index) => {
        const tab = element(
          "button",
          { type: "button", role: "tab", "data-sheet-tab": String(index), "aria-selected": String(index === current), tabindex: index === current ? "0" : "-1", title: t().renameHint },
          entry.name,
        );
        tab.addEventListener("click", () => {
          if (index !== current) switchSheet(index);
        });
        tab.addEventListener("dblclick", () => startRename(index));
        tab.addEventListener("keydown", (event) => {
          const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
          if (step !== 0) {
            event.preventDefault();
            switchSheet((index + step + book.length) % book.length);
            tabList.querySelector("[aria-selected='true']")?.focus();
          } else if (event.key === "F2") {
            event.preventDefault();
            startRename(index);
          }
        });
        return tab;
      }),
    );
    addSheetButton.hidden = book.length >= MAX_SHEETS;
  };

  function switchSheet(index) {
    if (asking || index < 0 || index >= book.length) return;
    if (editing) closeEditor(true, false);
    current = index;
    sheet = book[index].sheet;
    closeFilter();
    active = { row: 0, column: 0 };
    anchor = active;
    viewport.scrollTop = 0;
    viewport.scrollLeft = 0;
    renderTabs();
    render();
    publish();
  }

  const startRename = (index) => {
    if (busy || readOnly()) return;
    const tab = tabList.querySelector(`[data-sheet-tab='${String(index)}']`);
    if (tab === null) return;
    const field = element("input", { class: "rename", type: "text", maxlength: "30", "aria-label": t().renameSheet, "data-sheet-rename": "" });
    field.value = book[index].name;
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      const next = field.value.trim();
      if (commit && next !== book[index].name) renameSheet(index, next);
      renderTabs();
      tabList.querySelector("[aria-selected='true']")?.focus();
    };
    field.addEventListener("keydown", (event) => {
      if (event.key === "Enter") finish(true);
      else if (event.key === "Escape") finish(false);
      else return;
      event.preventDefault();
      event.stopPropagation();
    });
    field.addEventListener("blur", () => finish(true));
    tab.replaceWith(field);
    field.focus();
    field.select();
  };

  const renameSheet = (index, name) => {
    const others = sheetNames().filter((_, at) => at !== index);
    if (sheetNameProblem(name, others) !== undefined) {
      say("refused", t().badName);
      return;
    }
    const from = book[index].name;
    book[index].name = name;
    // Formulas that name the sheet follow its new name, so nothing turns into #REF!.
    book.forEach((entry, at) => {
      const changes = [];
      entry.sheet.forEach((row, column, raw) => {
        if (classifyInput(raw).kind !== "formula") return;
        const next = renameSheetReferences(raw, from, name);
        if (next !== raw) changes.push({ row, column, value: next });
      });
      for (const change of changes) {
        entry.sheet.set(change.row, change.column, change.value);
        store.record([[editKey(at, cellName(change.row, change.column)), change.value]]);
      }
    });
    recompute();
    render();
    publish();
    void store.persist({ sheetNames: sheetNames() });
    store.save();
    say("idle", t().renamed(from, name));
  };

  addSheetButton.addEventListener("click", () => {
    if (busy || readOnly() || book.length >= MAX_SHEETS) return;
    const name = freshSheetName(t().sheetName(book.length + 1), sheetNames());
    book.push({ name, sheet: createSheet() });
    void store.persist({ sheetNames: sheetNames() });
    switchSheet(book.length - 1);
    say("idle", t().added(name));
  });

  chartToggle.addEventListener("click", () => {
    if (chart !== null) {
      void setChart(null);
      return;
    }
    const column = defaultChartColumn(sheet, valueAt) ?? active.column;
    void setChart({ sheet: current, column: columnName(column) });
  });

  /* ---------------------------------------------------------- Clark's fill */

  const refuseFill = (code, message) => api.actions.refuse(code, message);

  const fillRefusal = (plan, input) => {
    switch (plan.reason) {
      case "no-rows":
        return t().fillNoRows;
      case "range":
        return t().fillRange(String(input.range ?? ""));
      case "one-of":
        return t().fillOneOf;
      case "too-many":
        return t().fillTooMany;
      case "formula":
        return t().fillFormula;
      case "count":
        return t().fillCount(plan.count);
      default:
        return t().fillTooLong;
    }
  };

  /** Keep: the cells are the person's sheet now, unmarked. */
  const keepFilled = () => {
    if (busy || pendingFill === undefined) return;
    pendingFill = undefined;
    render();
    publish();
    void store.persist({ fill: null });
    say("formatted", t().kept);
    viewport.focus();
  };

  /** Undo: each cell still holding Clark's value gets back what it held before. */
  function takeBackFill() {
    if (busy || pendingFill === undefined || readOnly()) return;
    const record = pendingFill;
    const entry = book[record.sheet];
    pendingFill = undefined;
    let changed = 0;
    if (entry !== undefined) {
      const undo = undoFill(record, entry.sheet.raw);
      changed = undo.changed;
      for (const change of undo.changes) entry.sheet.set(change.row, change.column, change.value);
      store.record(undo.changes.map((change) => [editKey(record.sheet, cellName(change.row, change.column)), change.value]));
    }
    // A sheet the fill made, still the last and now empty, goes with it.
    const removed = record.created && record.sheet === book.length - 1 && book.length > 1 && book[record.sheet].sheet.used().rows === 0;
    if (removed) {
      book.pop();
      store.forget(Object.keys(store.edits()).filter((key) => parseEditKey(key).sheet === record.sheet));
      formats = formats.filter((format) => (format.sheet ?? 0) !== record.sheet);
      if (current === record.sheet) switchSheet(0);
    }
    recompute();
    renderTabs();
    render();
    publish();
    void store.persist({ fill: null, sheetNames: sheetNames(), formats });
    if (removed) store.checkpointNow();
    else store.save();
    say("formatted", changed === 0 ? t().fillUndone : t().fillUndoneKept(changed));
    viewport.focus();
  }

  keepFill.addEventListener("click", keepFilled);
  undoFillButton.addEventListener("click", takeBackFill);

  /*
   * Fill, as Clark asks it (`offeredActions`). The host checked the input against the schema and the person's policy;
   * the widget checks what only it knows, refuses with a reason before changing anything, and leaves the result marked
   * for the person to keep or undo.
   */
  const fill = async (input) => {
    if (busy || readOnly()) throw refuseFill("SHEET_BUSY", t().performBusy);
    if (pendingFill !== undefined) throw refuseFill("FILL_PENDING", t().fillPending);
    const named = typeof input.sheet === "string" ? input.sheet.trim() : "";
    let index = named === "" ? current : book.findIndex((entry) => entry.name.toLocaleLowerCase("vi") === named.toLocaleLowerCase("vi"));
    const created = index === -1;
    if (created) {
      if (book.length >= MAX_SHEETS || sheetNameProblem(named, sheetNames()) !== undefined) throw refuseFill("SHEET_INVALID", t().fillSheet(named));
      index = book.length;
    }
    const target = created ? createSheet() : book[index].sheet;
    const plan = planFill(input, target.used());
    if (!plan.ok) throw refuseFill("FILL_INVALID", fillRefusal(plan, input));
    const used = target.used();
    const rows = Math.max(used.rows, ...plan.cells.map((cell) => cell.row + 1));
    const columns = Math.max(used.columns, ...plan.cells.map((cell) => cell.column + 1));
    if (rows > MAX_ROWS || columns > MAX_COLUMNS || rows * columns > MAX_CELLS) throw refuseFill("FILL_BOUNDS", t().fillBounds);
    const record = fillRecord(index, created, plan.cells, target.raw);
    if (new window.TextEncoder().encode(JSON.stringify(record)).byteLength > MAX_FILL_RECORD_BYTES) {
      throw refuseFill("FILL_UNDO_TOO_LARGE", t().fillUndoTooBig);
    }
    if (editing) closeEditor(true, false);
    if (created) book.push({ name: named, sheet: target });
    for (const cell of plan.cells) target.set(cell.row, cell.column, cell.value);
    store.record(plan.cells.map((cell) => [editKey(index, cellName(cell.row, cell.column)), target.raw(cell.row, cell.column)]));
    pendingFill = record;
    recompute();
    if (index !== current) switchSheet(index);
    const first = plan.cells[0];
    const last = plan.cells[plan.cells.length - 1];
    // Filled cells wait for Keep or Undo, so every one of them has to be on screen.
    closeFilter();
    anchor = { row: first.row, column: first.column };
    active = { row: last.row, column: last.column };
    scrollIntoView();
    renderTabs();
    render();
    publish();
    const saved = await store.persist({ fill: record, sheetNames: sheetNames() });
    store.save();
    if (!saved) throw new Error("the cells are filled on the sheet but the change could not be saved");
    const errors = plan.cells.filter((cell) => isError(evaluation.get(index, cell.row, cell.column))).length;
    const said = `${t().filled(plan.cells.length, `${plan.range} (${book[index].name})`)}.`;
    say("formatted", said);
    const shown = plan.cells.slice(0, 8).map((cell) => `${cellName(cell.row, cell.column)}=${displayValue(evaluation.get(index, cell.row, cell.column), "plain")}`);
    return `${said} ${shown.join(", ")}${errors === 0 ? "" : ` (${String(errors)} errors)`}. The person keeps or undoes it on the sheet.`;
  };

  const showChart = async (input) => {
    if (busy || readOnly()) throw api.actions.refuse("SHEET_BUSY", t().performBusy);
    if (input.hide === true) {
      await setChart(null);
      say("formatted", t().chartHidden);
      return t().chartHidden;
    }
    const named = typeof input.column === "string" ? input.column.trim().toUpperCase() : "";
    const column = named === "" ? (defaultChartColumn(sheet, valueAt) ?? active.column) : columnIndex(named);
    if (column < 0 || column >= MAX_COLUMNS) throw api.actions.refuse("COLUMN_INVALID", t().chartColumnBad(named));
    await setChart({ sheet: current, column: columnName(column) });
    say("formatted", t().chartShown(columnName(column)));
    return t().chartShown(columnName(column));
  };

  /* ----------------------------------------------------- what Clark noticed */

  const setNoticed = (next) => {
    noticed = next;
    renderNoticed();
    return store.persist({ noticed });
  };

  const leaveNote = async (input) => {
    if (busy || readOnly()) throw api.actions.refuse("SHEET_BUSY", t().performBusy);
    const made = noticeFrom(input, current, { rows: MAX_ROWS, columns: MAX_COLUMNS });
    if (made.problem === "empty") throw api.actions.refuse("NOTE_EMPTY", t().noticedEmpty);
    if (made.problem === "range") throw api.actions.refuse("RANGE_INVALID", t().performRange(String(input.range ?? "")));
    await setNoticed(made.note);
    say("formatted", t().noticedSaid);
    return t().noticedSaid;
  };

  noticedDismiss.addEventListener("click", () => {
    if (busy || readOnly()) return;
    void setNoticed(null);
    viewport.focus();
  });

  noticedShow.addEventListener("click", () => {
    const range = noticed?.range === undefined ? undefined : parseRangeName(noticed.range);
    if (range === undefined || asking) return;
    if (editing) closeEditor(true, false);
    if (noticed.sheet !== current) switchSheet(noticed.sheet);
    else closeFilter();
    anchor = { row: range.top, column: range.left };
    active = { row: range.bottom, column: range.right };
    scrollIntoView();
    render();
    publish();
    saveCursor();
    viewport.focus();
  });

  /* ---------------------------------------------------- Clark formatting */

  const lockSelection = (locked) => {
    asking = locked;
    viewport.setAttribute("aria-busy", String(locked));
    viewport.toggleAttribute("data-selection-locked", locked);
  };

  askFormat.addEventListener("click", () => {
    const binding = props.formatBinding;
    if (busy || typeof binding !== "string" || binding === "") return;
    if (editing) closeEditor(true, false);
    setBusy(true);
    // The host reads the selection from what this widget published; it stays put until the answer is in, and the
    // answer is applied only to this range.
    lockSelection(true);
    const asked = selection();
    say("working", t().asking);
    askFormat.setAttribute("data-format-result", "pending");
    void (async () => {
      const reply = await api.actions.invoke(binding, {}, randomId());
      const directive = readFormatDirective(reply, asked);
      if (!directive.ok) {
        askFormat.setAttribute("data-format-result", "refused");
        say("refused", directive.reason === "other-range" ? t().refusedRange(directive.range) : t().refusedReply);
        return;
      }
      const next = formatSheet(directive.range, directive.format);
      formatHistory.push(formats);
      if (formatHistory.length > MAX_UNDO) formatHistory.shift();
      await setFormats(next.formats);
      askFormat.setAttribute("data-format-result", "applied");
      const name = rangeName(directive.range);
      const done = directive.format === "percent" ? t().applied(name) : t().appliedOther(name, directive.format);
      const lost = next.dropped.map((entry) => entry.range).join(", ");
      say("formatted", lost === "" ? done : `${done} ${t().dropped(lost)}`);
    })()
      .catch((error) => {
        askFormat.setAttribute("data-format-result", "failed");
        say("refused", t().failed(messageOf(error)));
      })
      .finally(() => {
        lockSelection(false);
        setBusy(false);
      });
  });

  /*
   * The action this widget offers Clark (`offeredActions` in widget.json). The host has already checked the input
   * against the declared schema and the person's policy; the widget still checks what only it knows — that the range is
   * a range of this sheet and that the sheet is not busy — and refuses with a reason rather than guessing. The result is
   * the same as a format the person asked for: kept in the state, shown in the status line, and undone by Undo.
   */
  if (typeof api.actions.offer === "function") {
    api.actions.offer("fill", fill);
    api.actions.offer("chart", showChart);
    api.actions.offer("notice", leaveNote);
    api.actions.offer("format", async (input) => {
      // A refusal is made with actions.refuse, and only before anything changed: that is what tells Clark nothing did.
      if (busy || readOnly()) throw api.actions.refuse("SHEET_BUSY", t().performBusy);
      const format = String(input.format ?? "");
      if (!FORMAT_KINDS.includes(format)) throw api.actions.refuse("FORMAT_UNKNOWN", t().performFormat(format));
      const named = typeof input.range === "string" ? input.range.trim().toUpperCase() : "";
      const range = named === "" ? selection() : parseRangeName(named);
      if (range === undefined || range.bottom >= MAX_ROWS || range.right >= MAX_COLUMNS) {
        throw api.actions.refuse("RANGE_INVALID", t().performRange(named));
      }
      if (editing) closeEditor(true, false);
      const next = formatSheet(range, format);
      formatHistory.push(formats);
      if (formatHistory.length > MAX_UNDO) formatHistory.shift();
      try {
        await setFormats(next.formats);
      } catch (error) {
        // The sheet already shows the format, so this is not a refusal: whether it was kept is unknown. Any throw that
        // is not actions.refuse is reported as a failure, which Clark treats as an uncertain outcome.
        const why = error instanceof Error ? error.message : String(error);
        throw new Error(`the format is shown on the sheet but could not be saved: ${why}`, { cause: error });
      }
      const name = rangeName(range);
      const done = format === "percent" ? t().applied(name) : t().appliedOther(name, format);
      const lost = next.dropped.map((entry) => entry.range).join(", ");
      const said = lost === "" ? done : `${done} ${t().dropped(lost)}`;
      say("formatted", said);
      return said;
    });
  }

  /* ------------------------------------------------------------ the rest */

  api.props.subscribe((next) => {
    props = next;
    title.textContent = String(props.title ?? "");
    setBusy(busy);
  });

  api.locale?.subscribe(() => {
    relabel();
    if (status.getAttribute("data-sheet-status") === "idle") {
      status.textContent = !filesAvailable ? t().noFiles : sheet.used().rows === 0 ? t().empty : "";
    }
    renderTabs();
    render();
    if (!loading) publish();
  });

  const fit = () => api.host.resize({ height: Math.ceil(document.documentElement.scrollHeight) });
  new window.ResizeObserver(() => {
    renderGrid(false);
    fit();
  }).observe(document.body);

  // Until the saved sheet is back, the buttons wait too: an import or a format must not land on a sheet still loading.
  relabel();
  setBusy(true);
  renderTabs();
  render();
  fit();
  void restore().then(() => {
    renderTabs();
    root.setAttribute("data-widget-ready", "true");
    fit();
  });
}

start();
