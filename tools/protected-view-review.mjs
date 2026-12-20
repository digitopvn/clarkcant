import { createHash } from "node:crypto";

// Only static markup goes into the document. The private image never becomes a link or an HTML attribute.
const panel = `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  * { box-sizing: border-box }
  body { margin: 0; color-scheme: dark; background: #111317; color: #e7e7ea; font: 14px/1.5 system-ui, sans-serif }
  main:not([hidden]) { display: grid; grid-template-rows: auto minmax(128px, 1fr) auto auto;
    height: 100dvh; padding: 20px 24px; gap: 16px; max-width: 1600px; margin: auto }
  header, form, footer { display: flex; flex-wrap: wrap; gap: 12px; align-items: center }
  h1 { font-size: 20px; margin: 0 0 8px; width: fit-content }
  p, label, #size { color: #a0a2ab; margin: 0 }
  #size { margin-left: auto; font-variant-numeric: tabular-nums }
  figure { min-width: 0; margin: 0; display: flex; align-items: center; justify-content: center;
    border: 1px solid #27292d; background: #101318; padding: 8px; border-radius: 12px }
  canvas { max-width: 100%; max-height: 100%; cursor: crosshair; touch-action: none; user-select: none }
  #selection { position: fixed; pointer-events: none; outline: 2px dashed white; background: #000b }
  #selection.crop { background: transparent; box-shadow: 0 0 0 2px #111317 }
  form { align-items: end }
  label { flex: 1 1 5rem; min-width: 0; font-size: 13px }
  input, button { border-radius: 8px; border: 1px solid #858994; height: 44px; font: inherit; color: inherit }
  input { display: block; width: 100%; padding: 0 12px; margin-top: 4px; color: #e7e7ea;
    font-size: 16px; background: #17191d; font-variant-numeric: tabular-nums }
  button { padding: 0 16px; background: #1b1d22; font-weight: 600; cursor: pointer }
  button:disabled { opacity: .55; cursor: default }
  button:enabled:hover { border-color: #e7e7ea }
  button:enabled:active { opacity: .8 }
  :focus-visible { outline: 3px solid #d8d2f0; outline-offset: 3px }
  footer { border-top: 1px solid #27292d; padding-top: 16px }
  #hint { flex: 1 1 12rem }
  #release { flex-basis: 100%; overflow-wrap: anywhere; white-space: pre-wrap }
  #save, #share, #apply:enabled { background: #b8aedc; border-color: #b8aedc; color: #111317 }
  #share { height: auto; min-height: 44px }
  @media print { main { visibility: hidden } }
</style>
<main hidden>
  <header><div><h1 id="title" tabindex="-1"></h1><p id="instructions"></p></div><span id="size"></span></header>
  <figure>
    <canvas id="preview" role="img" aria-labelledby="title size" aria-describedby="instructions"></canvas>
    <div id="selection" hidden></div>
  </figure>
  <form autocomplete="off" aria-describedby="instructions">
    <button id="crop" type="button" aria-pressed="false"></button>
    <button id="sidebar" type="button"></button>
    <label><span id="left"></span><input id="x" type="number" required min="0"></label>
    <label><span id="top"></span><input id="y" type="number" required min="0"></label>
    <label><span id="wide"></span><input id="width" type="number" required min="1"></label>
    <label><span id="tall"></span><input id="height" type="number" required min="1"></label>
    <button id="clear" type="button" disabled></button>
    <button id="apply" disabled></button>
  </form>
  <footer>
    <div id="release" hidden><div id="destination"></div><p id="warning"></p></div>
    <button id="undo" disabled></button>
    <p id="hint" role="status"></p>
    <button id="cancel"></button>
    <button id="confirm" disabled></button>
  </footer>
</main>`;

/** @typedef {{ x: number, y: number, width: number, height: number }} ReviewArea */

/**
 * One decision on one verified revision, in a dedicated offline page owned by the probe.
 * @param {import("playwright").Page} page
 * @param {{ dataUrl: string, digest: string, width: number, height: number, maskCount: number,
 *   action?: "share" | "save", destination?: string, language: "vi" | "en",
 *   crop?: ReviewArea, rejected?: boolean, withoutSidebar?: ReviewArea, preferWithoutSidebar?: boolean }} frame
 */
export async function reviewFrame(page, {
  dataUrl, digest, width, height, maskCount, action, destination, language, crop = undefined, rejected = false,
  withoutSidebar = undefined, preferWithoutSidebar = false,
}) {
  const prefix = /^data:image\/(?:png|webp);base64,/.exec(dataUrl);
  if (page.url() !== "about:blank" || !prefix) return { type: "cancel" };
  const hash = createHash("sha256").update(dataUrl.slice(prefix[0].length), "base64").digest("hex");
  if (digest !== hash && digest !== "sha256:" + hash) return { type: "cancel" };
  try {
    await page.setContent(panel);
    return await page.evaluate(showPreview, {
      dataUrl, digest, width, height, maskCount, action, destination, language, crop, rejected, withoutSidebar, preferWithoutSidebar,
    });
  } catch {
    if (page.isClosed()) return { type: "cancel" };
    // Playwright diagnostics can contain private data.
    throw new Error("Could not open the private preview.");
  }
}

async function showPreview({
  dataUrl, digest, width, height, maskCount, action, destination, language, crop, rejected, withoutSidebar, preferWithoutSidebar,
}) {
  const { document } = globalThis;
  const byId = (id) => document.getElementById(id);
  const preview = byId("preview");
  const image = new globalThis.Image();
  image.src = dataUrl;
  try {
    await image.decode();
  } catch {
    return { type: "cancel" };
  }
  if (image.naturalWidth !== width || image.naturalHeight !== height) return { type: "cancel" };
  preview.width = width;
  preview.height = height;
  preview.getContext("2d").drawImage(image, 0, 0);
  image.removeAttribute("src");

  const vi = language === "vi";
  const sharing = action === "share";
  const allowed = maskCount > 0 && (action === "save" || (sharing && !!destination));
  document.documentElement.lang = vi ? "vi" : "en";
  document.title = vi ? "Xem trước ảnh riêng tư" : "Private screenshot preview";
  const labels = {
    title: document.title,
    instructions: (vi ? "Clark đã che nhãn tài khoản. " : "The account label is covered. ") +
      (crop ? (vi ? "Kéo hoặc nhập tọa độ từ góc trên bên trái của ảnh đã cắt để che thêm."
        : "Drag or enter mask coordinates from the top left of the crop.")
        : (vi ? "Kéo hoặc nhập tọa độ từ góc trên bên trái để che thêm."
          : "Drag or enter mask coordinates from the top left.")),
    size: width + " × " + height + " px" + (crop ? (vi ? " từ " : " from ") + "x " + crop.x + ", y " + crop.y : "") +
      "  ·  " + maskCount + (vi ? " vùng bạn đã che" : maskCount === 1 ? " mask added by you" : " masks added by you"),
    left: vi ? "Trái (x)" : "Left (x)", top: vi ? "Trên (y)" : "Top (y)",
    wide: vi ? "Chiều rộng" : "Width", tall: vi ? "Chiều cao" : "Height",
    crop: vi ? "Cắt ảnh" : "Crop", clear: vi ? "Xóa tọa độ" : "Clear", apply: vi ? "Che vùng" : "Add mask",
    sidebar: vi ? "Bỏ thanh bên" : "Without sidebar",
    undo: !maskCount && crop ? (vi ? "Hoàn tác cắt ảnh" : "Undo crop") : (vi ? "Bỏ che vùng cuối" : "Undo last mask"),
    confirm: sharing ? (vi ? "Chia sẻ bản xem trước với cuộc trò chuyện này" : "Share preview with this conversation")
      : (vi ? "Lưu ảnh" : "Save image"),
    cancel: allowed ? (vi ? "Hủy" : "Cancel") : (vi ? "Đóng và bỏ ảnh" : "Done and discard"),
  };
  for (const [id, label] of Object.entries(labels)) byId(id).textContent = label;
  const hint = byId("hint");
  const idleHint = sharing
    ? (vi ? "Che thông tin riêng tư và kiểm tra toàn bộ ảnh trước khi chia sẻ."
      : "Mask private details and check the whole image before sharing.")
    : allowed ? (vi ? "Kiểm tra kỹ trước khi lưu vào máy." : "Check the image before saving it locally.")
    : action === "save" ? (vi ? "Che thông tin riêng tư trước khi lưu." : "Mask private details before saving.")
    : (vi ? "Chỉ xem trước. Không được phép lưu." : "Preview only. Saving is not permitted.");
  const confirm = byId("confirm");
  const visibilityHint = sharing
    ? (vi ? "Hiển thị toàn bộ ảnh trước khi chia sẻ." : "Show the whole image before sharing.")
    : (vi ? "Hiển thị toàn bộ ảnh trước khi lưu." : "Show the whole image before saving.");
  if (sharing) {
    byId("release").hidden = false;
    byId("destination").textContent = destination;
    byId("warning").textContent = vi
      ? "Ứng dụng có quyền truy cập cuộc trò chuyện này có thể xem ảnh PNG đã che. Khi bạn đính kèm, ảnh sẽ được lưu. Khi bạn gửi, mô hình AI có thể nhận ảnh."
      : "Apps with access to this conversation can view the masked PNG. Attaching it later stores the image. Sending it may share it with a model.";
    confirm.setAttribute("aria-describedby", "destination warning");
  }
  if (allowed) confirm.id = action;
  else confirm.remove();
  const selection = byId("selection");
  const cropButton = byId("crop");
  if (crop || maskCount) cropButton.remove();
  const sidebarButton = byId("sidebar");
  if (!withoutSidebar || crop || maskCount) sidebarButton.remove();
  const form = document.querySelector("form");
  const fields = [...form.querySelectorAll("input")];
  const [x, y, w, h] = fields;
  x.max = width - 1;
  y.max = height - 1;

  return new Promise((resolve) => {
    let drag, armed = false, pressed = false, cropping = false;
    const pending = () => !!drag || fields.some((field) => field.value || field.validity.badInput);
    const valid = () => fields.every((field) => field.validity.valid && Number.isSafeInteger(field.valueAsNumber)) &&
      (!cropping || w.valueAsNumber < width || h.valueAsNumber < height);
    const screen = globalThis.visualViewport;
    const fullyVisible = () => {
      const box = preview.getBoundingClientRect();
      return !document.hidden && box.width > 0 && box.height > 0 && box.left >= screen.offsetLeft && box.top >= screen.offsetTop &&
        box.right <= screen.offsetLeft + screen.width && box.bottom <= screen.offsetTop + screen.height;
    };
    const canKeep = () => rejected && !cropping && !pending();
    const ready = () => allowed && !rejected && armed && !pending() && fullyVisible();
    function update() {
      w.max = width - Number(x.value);
      h.max = height - Number(y.value);
      w.min = h.min = cropping ? 2 : 1;
      selection.hidden = !valid();
      if (!selection.hidden) {
        const box = preview.getBoundingClientRect();
        Object.assign(selection.style, {
          left: box.left + x.value * box.width / width + "px", top: box.top + y.value * box.height / height + "px",
          width: w.value * box.width / width + "px", height: h.value * box.height / height + "px",
        });
      }
      byId("clear").disabled = (!pending() && !canKeep()) || !!drag;
      byId("clear").textContent = canKeep() ? (vi ? "Giữ ảnh trước" : "Keep previous image") : labels.clear;
      cropButton.disabled = !!drag || (!cropping && pending());
      sidebarButton.disabled = cropping || pending();
      byId("apply").disabled = selection.hidden || !!drag;
      byId("undo").disabled = (!maskCount && !crop) || pending();
      confirm.disabled = !ready();
      if (confirm.disabled) pressed = false;
      const message = cropping
        ? (vi ? "Chọn vùng nhỏ hơn ảnh gốc, ít nhất 2 × 2 px. Sau khi cắt, bạn vẫn cần che thêm."
          : "Keep a smaller region of at least 2 × 2 px. You’ll still need to add a mask.")
        : pending()
        ? (vi ? "Dùng số nguyên trong phạm vi ảnh hoặc xóa tọa độ." : "Use whole pixels within the image or clear the coordinates.")
        : rejected ? (vi ? "Không áp dụng được thay đổi. Hãy chọn vùng khác có chi tiết hoặc giữ ảnh trước."
          : "The edit left no detail or made no change. Choose another area or keep the previous image.")
        : allowed && !fullyVisible() ? visibilityHint
        : idleHint;
      if (message !== hint.textContent) hint.textContent = message;
    }
    function finish(decision) {
      clearTimeout(timer);
      screen.onresize = screen.onscroll = globalThis.onresize = globalThis.onscroll = document.onkeydown = document.onvisibilitychange = null;
      preview.width = 0;
      document.body.replaceChildren();
      resolve(decision);
    }
    function clear() {
      drag = undefined;
      form.reset();
      if (cropping) byId("instructions").textContent = vi
        ? "Kéo hoặc nhập tọa độ từ góc trên bên trái của ảnh gốc để chọn vùng cần giữ."
        : "Drag or enter coordinates from the top left of the source image to select what to keep.";
      update();
    }
    function apply() {
      if (!drag && valid()) {
        finish({ type: cropping ? "crop" : "mask", digest, rectangle: { x: x.valueAsNumber, y: y.valueAsNumber,
          width: w.valueAsNumber, height: h.valueAsNumber } });
      }
    }
    function draw(event) {
      const box = preview.getBoundingClientRect();
      const px = (clientX) => Math.max(0, Math.min(width, (clientX - box.left) * width / box.width));
      const py = (clientY) => Math.max(0, Math.min(height, (clientY - box.top) * height / box.height));
      const [left, right] = [px(drag.clientX), px(event.clientX)].sort((a, b) => a - b);
      const [top, bottom] = [py(drag.clientY), py(event.clientY)].sort((a, b) => a - b);
      x.value = Math.floor(left);
      y.value = Math.floor(top);
      w.value = right > left ? Math.ceil(right) - Number(x.value) : 0;
      h.value = bottom > top ? Math.ceil(bottom) - Number(y.value) : 0;
      update();
    }
    preview.onpointerdown = (event) => {
      if (!event.isTrusted || event.button !== 0 || !event.isPrimary || pending() || !fullyVisible()) return;
      preview.setPointerCapture(event.pointerId);
      drag = event;
      draw(event);
    };
    preview.onpointermove = (event) => { if (event.isTrusted && drag?.pointerId === event.pointerId) draw(event); };
    preview.onpointerup = (event) => {
      if (!event.isTrusted || drag?.pointerId !== event.pointerId) return;
      draw(event);
      drag = undefined;
      if (!w.valueAsNumber || !h.valueAsNumber) clear();
      else if (cropping) update();
      else apply();
    };
    preview.onlostpointercapture = (event) => { if (drag?.pointerId === event.pointerId) clear(); };
    preview.ondragstart = preview.oncontextmenu = (event) => event.preventDefault();
    form.oninput = update;
    function toggleCrop() {
      cropping = !cropping;
      cropButton.setAttribute("aria-pressed", String(cropping));
      cropButton.textContent = cropping ? (vi ? "Hủy cắt" : "Cancel crop") : labels.crop;
      byId("apply").textContent = cropping ? (vi ? "Áp dụng cắt ảnh" : "Apply crop") : labels.apply;
      if (!cropping) byId("instructions").textContent = labels.instructions;
      selection.classList.toggle("crop", cropping);
      clear();
    }
    cropButton.onclick = (event) => {
      if (event.isTrusted && !crop && !maskCount && !drag) toggleCrop();
    };
    function suggestCrop() {
      toggleCrop();
      for (const field of fields) field.value = withoutSidebar[field.id];
      update();
    }
    sidebarButton.onclick = (event) => {
      if (!event.isTrusted || !withoutSidebar || crop || maskCount || cropping || pending()) return;
      suggestCrop();
      x.focus();
    };
    form.onsubmit = (event) => event.preventDefault();
    byId("apply").onclick = (event) => { event.preventDefault(); if (event.isTrusted) apply(); };
    byId("clear").onclick = (event) => {
      if (!event.isTrusted) return;
      if (canKeep()) finish({ type: "keep", digest });
      else clear();
    };
    byId("undo").onclick = (event) => {
      if (event.isTrusted && (maskCount > 0 || crop) && !pending()) finish({ type: "undo", digest });
    };
    byId("cancel").onclick = () => finish({ type: "cancel" });
    document.onkeydown = (event) => {
      if (event.key === "Escape") finish({ type: "cancel" });
    };
    // Chromium can send a click if a press starts on a disabled button and ends after it enables.
    confirm.onpointerdown = (event) => { pressed = event.isTrusted && ready(); };
    confirm.onclick = (event) => {
      const explicit = event.detail === 0 || (event.detail === 1 && pressed);
      pressed = false;
      if (event.isTrusted && explicit && !confirm.disabled && ready()) {
        finish({ type: action, digest });
      }
    };
    screen.onresize = screen.onscroll = globalThis.onresize = globalThis.onscroll = document.onvisibilitychange =
      () => drag ? clear() : update();
    document.querySelector("main").hidden = false;
    if (preferWithoutSidebar && sharing && !crop && !maskCount && !rejected) {
      if (withoutSidebar) {
        suggestCrop();
        byId("instructions").textContent = vi
          ? "Kiểm tra khung gợi ý bỏ thanh bên. Bạn có thể sửa tọa độ trước khi áp dụng cắt ảnh."
          : "Check the suggested crop without the sidebar. You can edit the coordinates before applying it.";
      } else {
        byId("instructions").textContent = vi
          ? "Clark đã che nhãn tài khoản. Chưa xác định được thanh bên. Chọn Cắt ảnh để tự chọn vùng cần giữ."
          : "The account label is covered. The sidebar couldn’t be located. Choose Crop to select the area to keep.";
      }
    }
    byId("title").focus();
    update();
    // A second press meant for the previous revision must not release a freshly replaced image.
    const timer = setTimeout(() => { armed = true; update(); }, 600);
  });
}
