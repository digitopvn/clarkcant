import { change, totals } from "./ledger.js";

const copy = {
  en: {
    title: "Seat Ledger", undo: "Undo", name: "Class name", capacity: "Capacity", booked: "Booked", add: "Add class",
    open: "open seats", empty: "Add your first class to see how many places are left.",
    usage: (n, total) => n + " of " + total + " booked",
    remaining: (n) => n === 0 ? "Full" : n + (n === 1 ? " seat left" : " seats left"),
    minus: "Cancel one booking", plus: "Book one seat", remove: "Remove class",
    saving: "Saving…", saved: "Saved.", undone: "Last change undone.", removed: "Class removed. Use Undo to restore it.",
    busy: "The previous change is still saving. Try again when it finishes.",
    failed: "Couldn’t save. Check the saved counts below and try again.",
    readOnly: "This view is read-only. Open the live widget to make changes.",
    stale: "Another view saved a change. Check the latest counts and try again.",
    unavailable: "This entry changed. Check the current list and try again.",
    invalidName: "Enter a class name of up to 56 characters.", duplicate: "That class already exists. Add a time or choose a different name.",
    invalidCapacity: "Enter a whole number from 1 to 9,999 for capacity.",
    invalidBooked: "Bookings must be a whole number from zero to capacity.",
    limit: "This ledger holds 30 classes. Remove a finished class to make room.",
    bridge: "Can’t open the ledger. Reopen this widget in ClarkCant.",
  },
  vi: {
    title: "Sổ chỗ", undo: "Hoàn tác", name: "Tên lớp", capacity: "Sức chứa", booked: "Đã đặt", add: "Thêm lớp",
    open: "chỗ trống", empty: "Thêm lớp đầu tiên để xem số chỗ còn lại.",
    usage: (n, total) => "Đã đặt " + n + " trên " + total + " chỗ",
    remaining: (n) => n === 0 ? "Đã đầy" : "Còn " + n + " chỗ",
    minus: "Hủy một chỗ", plus: "Đặt một chỗ", remove: "Xóa lớp",
    saving: "Đang lưu…", saved: "Đã lưu.", undone: "Đã hoàn tác thay đổi vừa rồi.", removed: "Đã xóa lớp. Bấm Hoàn tác để khôi phục.",
    busy: "Sổ đang lưu thay đổi trước. Vui lòng thử lại khi đã lưu xong.",
    failed: "Chưa lưu được. Hãy kiểm tra số chỗ đã lưu bên dưới rồi thử lại.",
    readOnly: "Chế độ này chỉ cho xem. Hãy mở tiện ích trực tiếp để chỉnh sửa.",
    stale: "Số chỗ vừa được cập nhật ở nơi khác. Hãy kiểm tra rồi thử lại.",
    unavailable: "Mục này đã thay đổi. Hãy xem lại danh sách rồi thử lại.",
    invalidName: "Nhập tên lớp dài tối đa 56 ký tự.", duplicate: "Tên lớp đã có. Hãy thêm giờ học hoặc chọn tên khác.",
    invalidCapacity: "Sức chứa phải là số nguyên từ 1 đến 9.999.",
    invalidBooked: "Số chỗ đã đặt phải là số nguyên từ 0 đến sức chứa của lớp.",
    limit: "Sổ chứa tối đa 30 lớp. Hãy xóa một lớp đã kết thúc để thêm lớp mới.",
    bridge: "Không mở được sổ. Hãy mở lại tiện ích trong ClarkCant.",
  },
};
const pick = (selector) => document.querySelector(selector);
const language = (tag) => String(tag || navigator.language).toLowerCase().startsWith("vi") ? "vi" : "en";

function appearance(snapshot) {
  if (!snapshot) return;
  const colors = snapshot.tokens.color;
  for (const key of ["card", "text", "textMuted", "border", "accent", "onAccent", "focus", "danger"]) {
    if (colors[key]) document.documentElement.style.setProperty("--" + key, colors[key]);
  }
  document.documentElement.style.colorScheme = snapshot.scheme;
}

function mount(runtime) {
  const api = runtime.api();
  const list = pick("ul");
  const form = pick("form");
  const name = pick("#class-name");
  const capacity = pick("#capacity");
  const booked = pick("#booked");
  const undo = pick("[data-seat-undo]");
  const status = pick("[data-seat-status]");
  const announcement = status.querySelector('[role="status"]');
  const failure = status.querySelector('[role="alert"]');
  const add = pick("[data-seat-add]");
  let locale = language(api.locale?.current());
  let text = copy[locale];
  let writing = false;
  let notice = "";
  let lastSummary;

  function message(code, error = false) {
    notice = code;
    status.dataset.error = String(error);
    const active = error ? failure : announcement;
    const inactive = error ? announcement : failure;
    if (inactive.textContent) inactive.textContent = "";
    const content = text[code] ?? "";
    if (active.textContent !== content) active.textContent = content;
  }

  function setWriting(active) {
    writing = active;
    const ledger = pick("#ledger");
    ledger.setAttribute("aria-busy", String(active));
    // Keep keyboard focus on the stepper until the host confirms the change.
    for (const button of ledger.querySelectorAll("button:enabled")) {
      if (active) button.setAttribute("aria-disabled", "true");
      else button.removeAttribute("aria-disabled");
    }
  }

  function draw() {
    const state = api.state.get();
    const revision = api.state.revision();
    const classes = state.classes ?? [];
    const total = totals(classes);
    const number = new Intl.NumberFormat(locale).format;
    const { title } = api.props.read();
    const customTitle = typeof title === "string" ? title.trim() : "";
    const heading = customTitle && customTitle !== copy.en.title ? customTitle : text.title;
    document.documentElement.lang = locale;
    document.title = heading;
    pick("h1").textContent = heading;
    document.querySelectorAll("[data-label]").forEach((node) => { node.textContent = text[node.dataset.label]; });
    message(notice, status.dataset.error === "true");
    undo.disabled = !Array.isArray(state.previous);
    undo.onclick = () => commit({ kind: "undo" }, revision, undo);
    pick("#empty").hidden = classes.length > 0;
    pick(".summary").hidden = classes.length === 0;
    pick("[data-seat-total]").textContent = number(total.remaining);
    const used = text.usage(number(total.booked), number(total.capacity));
    pick("#occupancy").textContent = used;
    const progress = pick("#usage");
    progress.max = total.capacity || 1;
    progress.value = total.booked;
    progress.setAttribute("aria-label", used);

    const active = document.activeElement;
    const focusName = active?.closest("[data-seat-row]")?.dataset.seatRow;
    const focusAction = active?.dataset.action;
    let restore;
    const fragment = document.createDocumentFragment();
    for (const item of classes) {
      const row = pick("#row").content.firstElementChild.cloneNode(true);
      row.dataset.seatRow = item.name;
      row.querySelector("[data-seat-name]").textContent = item.name;
      row.querySelector("[data-seat-remaining]").textContent = text.remaining(item.capacity - item.booked);
      row.querySelector("[data-seat-booked]").textContent = number(item.booked);
      row.querySelector(".limit").textContent = " / " + number(item.capacity);
      row.querySelector(".count").setAttribute("aria-label", text.usage(item.booked, item.capacity));
      for (const kind of ["minus", "plus", "remove"]) {
        const control = row.querySelector("[data-seat-" + kind + "]");
        control.dataset.action = kind;
        const label = text[kind] + " · " + item.name;
        control.title = label;
        control.setAttribute("aria-label", label);
        control.disabled = (kind === "minus" && item.booked === 0) || (kind === "plus" && item.booked === item.capacity);
        control.onclick = () => commit({ kind, name: item.name }, revision, control);
        if (focusName === item.name && kind === focusAction) {
          restore = control.disabled ? row.querySelector(kind === "minus" ? "[data-seat-plus]" : "[data-seat-minus]") : control;
        }
      }
      fragment.append(row);
    }
    list.replaceChildren(fragment);
    if (focusName !== undefined) (restore ?? (undo.disabled ? name : undo)).focus({ preventScroll: true });
    const summary = text.title + " · " + (classes.length ? used + " · " + text.remaining(total.remaining) : text.empty);
    if (summary !== lastSummary) {
      lastSummary = summary;
      api.semantic.publish(summary, []);
    }
  }

  async function commit(action, revision, trigger) {
    const offered = trigger === undefined;
    if (writing) {
      if (offered) throw api.actions.refuse("LEDGER_BUSY", text.busy);
      return;
    }
    if (revision !== api.state.revision()) {
      message("stale", true);
      draw();
      if (offered) throw api.actions.refuse("LEDGER_STALE", text.stale);
      return;
    }
    const result = change(api.state.get(), action);
    if (result.problem) {
      message(result.problem, true);
      if (offered) throw api.actions.refuse("LEDGER_" + result.problem.replace(/[A-Z]/g, "_$&").toUpperCase(), text[result.problem]);
      const field = { invalidCapacity: capacity, invalidBooked: booked, duplicate: name, invalidName: name }[result.problem];
      if (trigger === add && field) {
        field.setAttribute("aria-invalid", "true");
        field.focus();
      }
      return;
    }
    setWriting(true);
    message("saving");
    const draft = [name.value, capacity.value, booked.value];
    let saved = false;
    try {
      await api.state.update(revision, result.patch);
      saved = true;
      message(action.kind === "undo" ? "undone" : action.kind === "remove" ? "removed" : "saved");
    } catch (error) {
      const code = String(error?.message ?? error);
      message(code.includes("STATE_READ_ONLY") ? "readOnly" : code.includes("STALE") ? "stale" : "failed", true);
    } finally {
      setWriting(false);
    }
    if (saved && trigger === add && [name.value, capacity.value, booked.value].every((value, i) => value === draft[i])) {
      form.reset();
      if (document.activeElement === trigger || form.contains(document.activeElement)) name.focus();
    }
    const focusAfterUndo = saved && trigger === undo && document.activeElement === undo;
    draw();
    if (focusAfterUndo) name.focus();
    // Once sent, a lost acknowledgement cannot be reported as a pre-write refusal.
    if (offered && !saved) throw new Error(text[notice]);
    return text[notice];
  }

  if (typeof api.actions.offer === "function") {
    for (const kind of ["add", "plus", "minus", "remove", "undo"]) {
      api.actions.offer(kind, (input) => commit({ ...input, kind }, api.state.revision()));
    }
  }

  form.addEventListener("input", (event) => {
    event.target.removeAttribute("aria-invalid");
    if (!writing) message("");
  });
  function addClass() {
    if (writing) return;
    form.querySelectorAll("[aria-invalid]").forEach((input) => input.removeAttribute("aria-invalid"));
    commit({ kind: "add", name: name.value, capacity: capacity.valueAsNumber, booked: booked.valueAsNumber }, api.state.revision(), add);
  }
  // Sandboxed widgets cannot submit a form. Buttons already handle Enter and Space.
  add.addEventListener("click", addClass);
  form.addEventListener("keydown", (event) => {
    if (!(event.target instanceof window.HTMLInputElement) || event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat) addClass();
  });
  api.locale?.subscribe((tag) => {
    locale = language(tag);
    text = copy[locale];
    if (!writing) draw();
  });
  api.props.subscribe(() => { if (!writing) draw(); });
  api.state.subscribe(() => {
    if (!writing) {
      message("");
      draw();
    }
  });
  appearance(api.appearance.current());
  api.appearance.subscribe(appearance);
  pick("#loading").hidden = true;
  pick("#ledger").hidden = false;
  draw();
  let height;
  new ResizeObserver(() => {
    const next = Math.ceil(document.body.getBoundingClientRect().height);
    if (height !== next && runtime.status() === "ready") {
      height = next;
      api.host.resize({ height });
    }
  }).observe(document.body);
}

const started = Date.now();
function start() {
  const runtime = window.clarkcantWidget;
  if (runtime?.status() === "ready") mount(runtime);
  else if (window.__clarkcantBridgeError || Date.now() - started > 15000) pick("#loading").textContent = copy[language()].bridge;
  else setTimeout(start, 30);
}
start();
