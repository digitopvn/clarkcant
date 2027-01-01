/*
 * Design canvas: pages of frames a person and Clark both draw on.
 *
 * The canvas is saved as versioned JSON files on the node (`../shared/store.js`). Clark acts only through the offered
 * actions, which the host checks before this frame performs them; whatever they carry is normalized like any other input
 * and drawn as text and boxes, never as markup.
 */

import { createHeldFields } from "../shared/held-fields.js";
import { createDocumentStore, exportFile, fileName } from "../shared/store.js";
import { button, element, keepingFocus, pressAwareDrawing, whenReady } from "../shared/ui.js";
import {
  PALETTE,
  addComment,
  addFrame,
  addLayer,
  addPage,
  addVariant,
  boundsOf,
  drawLayers,
  emptyDoc,
  findFrame,
  findItem,
  finishDrawing,
  normalizeDoc,
  parseDoc,
  removeItem,
  resolveComment,
  semanticCanvas,
  serializeDoc,
  updateItem,
  variantsOf,
} from "./design-core.js";
import { framesToPng } from "./paint.js";
import { framesToSvg } from "./svg.js";
import { TEXT } from "./text.js";

const root = document.getElementById("root");
const reasonOf = (error) => String(error?.message ?? error).slice(0, 300);
const TOOLS = [
  ["select", "select", "⬚"],
  ["frame", "frame", "#"],
  ["rect", "rect", "▭"],
  ["ellipse", "ellipse", "◯"],
  ["text", "textTool", "T"],
  ["button", "buttonTool", "⏺"],
  ["comment", "comment", "✎"],
  ["hand", "hand", "✥"],
];

whenReady(root, (api) => {
  const props = () => api.props.read();
  // The app's language as it is now; on a host that does not say it, the one the widget was placed with, or the browser's.
  const locale = () => (String(api.locale?.current() || props().locale || navigator.language).toLowerCase().startsWith("vi") ? "vi" : "en");
  const t = () => TEXT[locale()];
  const title = () => String(props().title ?? "").trim() || t().untitled;
  document.documentElement.lang = locale();

  let doc = emptyDoc(t().page(1));
  let pageId = doc.pages[0].id;
  let selection;
  let tool = "select";
  let zoom;
  let panel = "properties";
  /** A comment being written: the frame and point it is pinned to, and its words. */
  let draft;
  let loading = true;
  let unreadable = false;
  let dragging;
  let nudge;
  let nudgeTimer;
  let presenting;
  let lastPublished = "";
  const filesAvailable = api.artifacts.available();
  const readOnly = () => loading || unreadable || !filesAvailable;

  const held = createHeldFields();

  const store = createDocumentStore({
    api,
    parse: parseDoc,
    serialize: serializeDoc,
    nameOf: title,
    onElsewhere: () => {
      doc = store.document() ?? emptyDoc(t().page(1));
      say("conflict", t().changedElsewhere);
      render();
    },
  });

  /* ------------------------------------------------------------ markup */

  const heading = element("h1", { "data-canvas-title": true });
  const meta = element("p", { class: "meta", "data-canvas-meta": true });
  const actions = element("div", { class: "toolbar", role: "toolbar" });
  const header = element("header", { class: "bar" }, element("div", { class: "title" }, heading, meta), actions);
  const status = element("p", { role: "status", "aria-live": "polite", class: "status", "data-canvas-status": "idle" });
  const tools = element("div", { class: "tools", role: "toolbar", "aria-orientation": "vertical" });
  const pages = element("div", { class: "pages" });
  const world = element("div", { class: "world" });
  const viewport = element("div", { class: "viewport", role: "region" }, world);
  const zoomBar = element("div", { class: "zoom" });
  const stage = element("div", { class: "stage" }, pages, viewport, zoomBar);
  const side = element("aside", { class: "panel" });
  const work = element("div", { class: "work" }, tools, stage, side);
  const show = element("div", { class: "present", role: "dialog", "aria-modal": "true", tabindex: "-1", hidden: true });
  root.append(header, status, work, show);

  const say = (kind, message) => {
    status.setAttribute("data-canvas-status", kind);
    status.textContent = message;
  };

  const page = () => doc.pages.find((candidate) => candidate.id === pageId) ?? doc.pages[0];
  const announce = () => {
    const next = semanticCanvas({ title: title(), doc, pageId: page().id, selection });
    const key = JSON.stringify(next);
    if (loading || key === lastPublished) return;
    lastPublished = key;
    api.semantic.publish(next.summary, next.selectedIds, next.values);
  };

  /** Keep a change. Returns false, with the reason said, when nothing was kept. */
  async function keep(changed, by = "you") {
    if (changed === undefined || readOnly()) return false;
    // Drawn at once, so the next gesture works on what the person sees; a refused write draws the saved one again.
    doc = changed.doc;
    drawing.afterPress();
    const written = await store.commit(changed.doc, by);
    if (!written.ok) {
      doc = store.document() ?? doc;
      say(written.elsewhere ? "conflict" : "refused", written.elsewhere ? t().changedElsewhere : written.tooLarge ? t().tooLarge : t().refused(written.reason));
    } else if (by === "you") say("saved", t().saved);
    drawing.afterPress();
    return written.ok;
  }

  const select = (id) => {
    selection = id;
    panel = "properties";
    render();
  };

  /* ------------------------------------------------------------ header */

  /* What the two export buttons make; kept while the editor is open. */
  let exportFormat = "png";

  async function exportDrawing(frames, name) {
    const format = exportFormat;
    try {
      const bounds = boundsOf(frames);
      const bytes =
        format === "svg"
          ? new window.TextEncoder().encode(framesToSvg(frames, bounds, document.createElement("canvas").getContext("2d")))
          : await framesToPng(frames, bounds);
      const saved = await exportFile(api, bytes, format === "svg" ? "image/svg+xml" : "image/png", fileName(name, format));
      say(saved ? "exported" : "cancelled", saved ? t().exported : t().exportCancelled);
    } catch (error) {
      say("refused", t().refused(reasonOf(error)));
    }
  }

  async function travel(direction) {
    const done = await store[direction]();
    if (!done.ok) return;
    held.clear();
    doc = store.document() ?? doc;
    render();
    say("saved", t().saved);
  }

  function renderHeader() {
    heading.textContent = title();
    meta.textContent = t().meta(page().frames.length, store.version());
    const open = doc.comments.filter((comment) => !comment.resolved).length;
    const selected = selection === undefined ? undefined : findItem(doc, selection)?.frame;
    const frame = selected ?? page().frames[0];
    const format = element("select", { "data-canvas-export-format": true, "aria-label": t().exportFormat, disabled: readOnly() || frame === undefined },
      element("option", { value: "png" }, "PNG"), element("option", { value: "svg" }, "SVG"));
    format.value = exportFormat;
    format.addEventListener("change", () => {
      exportFormat = format.value;
    });
    actions.replaceChildren(
      button(t().undo, () => void travel("undo"), { "data-canvas-undo": true, disabled: readOnly() || !store.canUndo() }),
      button(t().redo, () => void travel("redo"), { "data-canvas-redo": true, disabled: readOnly() || !store.canRedo() }),
      button(t().comments(open), () => {
        panel = panel === "comments" ? "properties" : "comments";
        render();
      }, { "data-canvas-comments": true, "aria-pressed": String(panel === "comments") }),
      button(t().present, () => startPresenting(frame), { "data-canvas-present": true, disabled: frame === undefined }),
      format,
      button(t().exportFrame, () => {
        // As the frame is when pressed, which may be newer than when this button was drawn.
        const current = findItem(doc, frame.id)?.frame ?? frame;
        void exportDrawing([current], `${title()} - ${current.name}`);
      }, { "data-canvas-export-frame": true, disabled: readOnly() || frame === undefined }),
      button(t().exportPage, () => void exportDrawing(page().frames, `${title()} - ${page().name}`), { "data-canvas-export-page": true, disabled: readOnly() || frame === undefined }),
    );
  }

  /* ------------------------------------------------------------ tools, pages, zoom */

  function renderTools() {
    tools.setAttribute("aria-label", t().tools);
    tools.replaceChildren(
      ...TOOLS.map(([id, label, glyph]) =>
        button(t()[label], () => {
          tool = id;
          render();
        }, { "data-tool": id, "aria-pressed": String(tool === id), disabled: readOnly() && id !== "select" && id !== "hand" }, glyph),
      ),
    );
    pages.setAttribute("role", "group");
    pages.setAttribute("aria-label", t().pages);
    pages.replaceChildren(
      ...doc.pages.map((entry) =>
        button(entry.name, () => {
          pageId = entry.id;
          selection = undefined;
          zoom = undefined;
          render();
        }, { "data-page": entry.id, "aria-pressed": String(entry.id === page().id) }),
      ),
      button(t().addPage, () => {
        const changed = addPage(doc, t().page(doc.pages.length + 1));
        if (changed === undefined) return;
        pageId = changed.id;
        selection = undefined;
        void keep(changed);
      }, { "data-add-page": true, disabled: readOnly() }, "+"),
    );
  }

  const PAD = 48;
  const fitZoom = () => {
    const bounds = boundsOf(page().frames);
    const width = Math.max(200, viewport.clientWidth - PAD * 2);
    const height = Math.max(200, viewport.clientHeight - PAD * 2 - 24);
    return Math.max(0.05, Math.min(1, width / bounds.w, height / bounds.h));
  };
  const scale = () => zoom ?? fitZoom();

  function renderZoom() {
    zoomBar.replaceChildren(
      button(t().zoomOut, () => {
        zoom = Math.max(0.05, scale() / 1.25);
        render();
      }, { "data-zoom-out": true }, "−"),
      element("output", { "data-zoom": true }, `${String(Math.round(scale() * 100))}%`),
      button(t().zoomIn, () => {
        zoom = Math.min(4, scale() * 1.25);
        render();
      }, { "data-zoom-in": true }, "+"),
      button(t().fit, () => {
        zoom = undefined;
        render();
      }, { "data-zoom-fit": true }),
    );
  }

  /* ------------------------------------------------------------ the drawing */

  /** A layer as DOM. `interactive` layers are buttons the keyboard can reach; presented ones are only drawn. */
  function drawLayer(layer, interactive) {
    const node = element("div", { class: `layer ${layer.type}`, "data-layer": layer.id });
    Object.assign(node.style, { left: `${layer.x}px`, top: `${layer.y}px`, width: `${layer.w}px`, height: `${layer.h}px`, borderRadius: layer.type === "ellipse" ? "50%" : `${layer.radius}px` });
    if (layer.type === "text") node.style.color = layer.fill;
    else node.style.background = layer.fill;
    if (layer.text !== undefined) {
      node.textContent = layer.text;
      node.style.fontSize = `${layer.size}px`;
      node.style.fontWeight = String(layer.weight);
      if (layer.type === "button") node.style.color = layer.color;
    }
    if (interactive) {
      node.tabIndex = 0;
      node.setAttribute("role", "button");
      node.setAttribute("aria-label", t().layerLabel(t()[layer.type === "text" ? "textTool" : layer.type === "button" ? "buttonTool" : layer.type], layer.text));
      node.setAttribute("aria-pressed", String(selection === layer.id));
      node.dataset.item = layer.id;
    }
    return node;
  }

  function drawFrameBody(frame, factor, interactive) {
    const inner = element("div", { class: "inner" });
    Object.assign(inner.style, { width: `${frame.w}px`, height: `${frame.h}px`, transform: `scale(${factor})`, background: frame.fill });
    inner.append(...frame.layers.map((layer) => drawLayer(layer, interactive)));
    const body = element("div", { class: "body" }, inner);
    Object.assign(body.style, { width: `${frame.w * factor}px`, height: `${frame.h * factor}px` });
    return body;
  }

  function renderWorld() {
    viewport.setAttribute("aria-label", t().canvas);
    const frames = page().frames;
    const factor = scale();
    const bounds = boundsOf(frames);
    const at = (x, y) => [(x - bounds.x) * factor + PAD, (y - bounds.y) * factor + PAD];
    world.replaceChildren();
    world.style.width = `${bounds.w * factor + PAD * 2}px`;
    world.style.height = `${bounds.h * factor + PAD * 2}px`;
    if (frames.length === 0) {
      world.style.width = world.style.height = "100%";
      world.append(element("p", { class: "empty", "data-canvas-empty": true }, t().empty));
      return;
    }
    for (const frame of frames) {
      const [left, top] = at(frame.x, frame.y);
      const name = element(
        "button",
        { type: "button", class: "frame-name", "data-item": frame.id, "aria-pressed": String(selection === frame.id), "aria-label": t().frameLabel(frame.name, frame.w, frame.h) },
        frame.variant === undefined ? frame.name : `${frame.name} · ${t().variant(frame.variant).replace(/^./u, (first) => first.toLocaleLowerCase())}`,
      );
      const body = drawFrameBody(frame, factor, true);
      body.setAttribute("role", "group");
      body.setAttribute("aria-label", frame.name);
      const box = element("div", { class: "frame", "data-frame": frame.id, "data-drawing": frame.drawing === undefined ? undefined : "true" }, name, body);
      Object.assign(box.style, { left: `${left}px`, top: `${top}px` });
      if (frame.drawing !== undefined) {
        body.append(
          element(
            "div",
            { class: "drawing", "data-drawing-progress": true },
            element("span", {}, t().drawing(frame.drawing.done, frame.drawing.total)),
            element("progress", { max: frame.drawing.total, value: frame.drawing.done, "aria-label": t().drawing(frame.drawing.done, frame.drawing.total) }),
          ),
        );
      }
      doc.comments
        .filter((comment) => comment.frame === frame.id && !comment.resolved)
        .forEach((comment) => {
          const number = doc.comments.indexOf(comment) + 1;
          const pin = button(`${t().pin(number)}: ${comment.text}`, () => {
            panel = "comments";
            render();
          }, { class: "pin", "data-pin-comment": comment.id }, String(number));
          Object.assign(pin.style, { left: `${comment.x * factor}px`, top: `${comment.y * factor}px` });
          body.append(pin);
        });
      world.append(box);
    }
    const found = selection === undefined ? undefined : findItem(doc, selection);
    if (found !== undefined && found.page.id === page().id && tool === "select") {
      const item = found.layer ?? found.frame;
      const [left, top] = at(found.frame.x + (found.layer?.x ?? 0), found.frame.y + (found.layer?.y ?? 0));
      const outline = element("div", { class: "selection", "data-selection": selection });
      Object.assign(outline.style, { left: `${left}px`, top: `${top}px`, width: `${item.w * factor}px`, height: `${item.h * factor}px` });
      const size = element("span", { class: "dimensions" }, `${item.w} × ${item.h}`);
      const handle = element("span", { class: "handle", "data-resize": selection, "aria-hidden": "true" });
      outline.append(handle, size);
      world.append(outline);
    }
  }

  /* ------------------------------------------------------------ the panel */

  function field(label, value, onChange, attributes = {}) {
    const input = element(attributes.multiline ? "textarea" : "input", {
      "data-field": attributes.name,
      type: attributes.multiline ? undefined : (attributes.type ?? "text"),
      rows: attributes.multiline ? 3 : undefined,
      maxlength: attributes.max,
      disabled: readOnly(),
    });
    const id = selection;
    const key = `${id}:${attributes.name}`;
    input.value = held.value(key, String(value));
    input.addEventListener("change", () => {
      const refused = held.typed(key, input.value);
      void onChange(attributes.type === "number" ? Number(input.value) : input.value).then((saved) => {
        if (saved) return;
        const found = findItem(doc, id);
        refused(String((found?.layer ?? found?.frame)?.[attributes.name]));
        drawing.afterPress();
      });
    });
    return element("label", { class: "field" }, element("span", {}, label), input);
  }

  function swatches(label, current, onPick, name) {
    return element(
      "div",
      { class: "swatches", role: "group", "aria-label": label },
      element("span", {}, label),
      ...PALETTE.map((hex) => {
        const swatch = button(`${label}: ${t().colour(hex)}`, () => onPick(hex), { "data-swatch": `${name}:${hex}`, "aria-pressed": String(current === hex), disabled: readOnly() }, " ");
        swatch.style.background = hex;
        return swatch;
      }),
    );
  }

  /** Resolves true when there is nothing left to save: it was kept, or it changed nothing. */
  const change = (id, changes) => {
    const changed = updateItem(doc, id, changes);
    return changed === undefined ? Promise.resolve(true) : keep(changed);
  };

  function properties() {
    const found = selection === undefined ? undefined : findItem(doc, selection);
    if (found === undefined) return [element("h2", {}, t().properties), element("p", { class: "hint" }, t().nothing)];
    const { frame, layer } = found;
    const item = layer ?? frame;
    const set = (key) => (value) => change(item.id, { [key]: value });
    const parts = [
      element("h2", {}, layer === undefined ? frame.name : t().layerLabel(t()[layer.type === "text" ? "textTool" : layer.type === "button" ? "buttonTool" : layer.type], layer.text)),
    ];
    if (layer === undefined) parts.push(field(t().name, frame.name, set("name"), { name: "name", max: 60 }));
    if (layer?.text !== undefined) {
      parts.push(
        field(t().content, layer.text, set("text"), { name: "text", multiline: true, max: 500 }),
        field(t().size, layer.size, set("size"), { name: "size", type: "number" }),
      );
      const weight = element("select", { "data-field": "weight", disabled: readOnly() }, element("option", { value: 400 }, t().regular), element("option", { value: 700 }, t().bold));
      weight.value = String(layer.weight === 400 ? 400 : 700);
      weight.addEventListener("change", () => change(item.id, { weight: Number(weight.value) }));
      parts.push(element("label", { class: "field" }, element("span", {}, t().weight), weight));
    }
    parts.push(
      element(
        "div",
        { class: "grid" },
        field(t().width, item.w, set("w"), { name: "w", type: "number" }),
        field(t().height, item.h, set("h"), { name: "h", type: "number" }),
        field("X", item.x, set("x"), { name: "x", type: "number" }),
        field("Y", item.y, set("y"), { name: "y", type: "number" }),
      ),
      swatches(t().fill, item.fill, set("fill"), "fill"),
    );
    if (layer?.type === "button") parts.push(swatches(t().textColor, layer.color, set("color"), "color"));
    if (layer?.type === "rect" || layer?.type === "button") parts.push(field(t().radius, layer.radius, set("radius"), { name: "radius", type: "number" }));
    if (layer === undefined) {
      if (frame.drawing !== undefined) {
        parts.push(
          element("p", { class: "hint" }, t().drawing(frame.drawing.done, frame.drawing.total)),
          button(t().keepDrawing, () => void keep(finishDrawing(doc, frame.id)), { "data-keep-drawing": true, disabled: readOnly() }),
        );
      }
      const variants = variantsOf(doc, frame);
      if (frame.group !== undefined) {
        parts.push(
          element(
            "div",
            { class: "variants", role: "group", "aria-label": t().variants },
            element("span", {}, t().variants),
            ...variants.map((other) => {
              const card = button(t().variant(other.variant), () => {
                pageId = found.page.id;
                select(other.id);
                world.querySelector(`[data-frame='${other.id}']`)?.scrollIntoView({ block: "nearest", inline: "center" });
              }, { "data-variant": other.variant, "aria-pressed": String(other.id === frame.id) }, other.variant);
              card.style.background = other.fill;
              return card;
            }),
          ),
        );
      }
      parts.push(
        button(t().makeVariant, () => {
          const changed = addVariant(doc, frame.id);
          if (changed === undefined) return;
          selection = changed.id;
          void keep(changed);
        }, { "data-make-variant": true, disabled: readOnly() }),
        button(t().addComment, () => startComment(frame.id, Math.round(frame.w / 2), 24), { "data-comment-frame": true, disabled: readOnly() }),
      );
    }
    parts.push(
      button(t().remove, () => {
        selection = layer === undefined ? undefined : frame.id;
        void keep(removeItem(doc, item.id));
      }, { class: "danger", "data-remove": true, disabled: readOnly() }),
    );
    return parts;
  }

  function startComment(frame, x, y) {
    draft = { frame, x, y, text: "" };
    panel = "comments";
    render();
    side.querySelector("[data-field='comment']")?.focus();
  }

  function comments() {
    const open = doc.comments.filter((comment) => !comment.resolved);
    const parts = [element("h2", {}, t().comments(open.length))];
    if (draft !== undefined) {
      const input = element("textarea", { "data-field": "comment", rows: 3, maxlength: 500, "aria-label": t().newComment });
      input.value = draft.text;
      input.addEventListener("input", () => {
        draft.text = input.value;
      });
      parts.push(
        input,
        button(t().addComment, () => {
          const typed = draft;
          const changed = addComment(doc, typed.frame, { x: typed.x, y: typed.y, text: typed.text, by: "you" });
          if (changed === undefined) return;
          draft = undefined;
          void keep(changed).then((saved) => {
            if (saved || draft !== undefined) return;
            draft = typed;
            render();
          });
        }, { "data-add-comment": true }),
        button(t().cancel, () => {
          draft = undefined;
          render();
        }),
      );
    }
    if (open.length === 0 && draft === undefined) parts.push(element("p", { class: "hint" }, t().noComments));
    for (const comment of open) {
      const frame = findItem(doc, comment.frame)?.frame;
      parts.push(
        element(
          "article",
          { class: "comment", "data-comment": comment.id },
          element("p", { class: "who" }, `${String(doc.comments.indexOf(comment) + 1)} · ${comment.by === "clark" ? t().clark : t().you} · ${frame?.name ?? ""}`),
          element("p", {}, comment.text),
          button(t().resolve, () => void keep(resolveComment(doc, comment.id)), { "data-resolve": true, disabled: readOnly() }),
        ),
      );
    }
    return parts;
  }

  function renderPanel() {
    side.setAttribute("aria-label", panel === "comments" ? t().comment : t().properties);
    side.replaceChildren(...(panel === "comments" ? comments() : properties()));
  }

  /* ------------------------------------------------------------ presenting */

  function startPresenting(frame) {
    presenting = Math.max(0, page().frames.findIndex((candidate) => candidate.id === frame.id));
    render();
    show.focus();
  }

  function stopPresenting() {
    presenting = undefined;
    render();
    actions.querySelector("[data-canvas-present]")?.focus();
  }

  const step = (by) => {
    presenting = Math.min(page().frames.length - 1, Math.max(0, presenting + by));
    renderPresent();
    show.focus();
  };

  function renderPresent() {
    const frame = presenting === undefined ? undefined : page().frames[presenting];
    show.hidden = frame === undefined;
    root.toggleAttribute("data-presenting", frame !== undefined);
    if (frame === undefined) return show.replaceChildren();
    const factor = Math.min(1, (root.clientWidth - 32) / frame.w, 420 / frame.h);
    show.setAttribute("aria-label", `${t().present}: ${frame.name}`);
    show.replaceChildren(
      drawFrameBody(frame, factor, false),
      element(
        "div",
        { class: "present-bar" },
        button(t().previous, () => step(-1), { "data-present-previous": true, disabled: presenting === 0 }, "‹"),
        element("output", { "data-present-count": true }, `${String(presenting + 1)} / ${String(page().frames.length)}`),
        button(t().next, () => step(1), { "data-present-next": true, disabled: presenting === page().frames.length - 1 }, "›"),
        button(t().exit, stopPresenting, { "data-present-exit": true }),
      ),
    );
  }

  show.addEventListener("keydown", (event) => {
    if (event.key === "Escape") stopPresenting();
    else if (event.key === "ArrowRight" || event.key === "PageDown" || (event.key === " " && event.target === show)) step(1);
    else if (event.key === "ArrowLeft" || event.key === "PageUp") step(-1);
    else return;
    event.preventDefault();
  });

  const drawing = pressAwareDrawing(() => {
    if (!doc.pages.some((entry) => entry.id === pageId)) pageId = doc.pages[0].id;
    if (selection !== undefined && findItem(doc, selection) === undefined) selection = undefined;
    keepingFocus(root, () => {
      renderHeader();
      renderTools();
      renderWorld();
      renderZoom();
      renderPanel();
      renderPresent();
    });
    announce();
  });
  const render = drawing.now;

  /* ------------------------------------------------------------ pointer and keys */

  function place(frame, x, y) {
    if (tool === "comment") return startComment(frame.id, x, y);
    const at = tool === "text" || tool === "button" ? { x: Math.max(0, x - 120), y: Math.max(0, y - 16) } : { x: Math.max(0, x - 60), y: Math.max(0, y - 60) };
    const changed = addLayer(doc, frame.id, { type: tool, ...at });
    if (changed === undefined) return;
    selection = changed.id;
    tool = "select";
    panel = "properties";
    void keep(changed);
  }

  function newFrame(point) {
    const changed = addFrame(doc, page().id, { name: t().frameName(page().frames.length + 1), ...point });
    if (changed === undefined) return;
    selection = changed.id;
    tool = "select";
    panel = "properties";
    void keep(changed);
  }

  world.addEventListener("click", (event) => {
    const target = event.target.closest("[data-item], [data-frame]");
    const frameBox = event.target.closest("[data-frame]");
    if (tool === "frame") {
      if (frameBox === null) newFrame(undefined);
      return;
    }
    if (tool !== "select" && tool !== "hand" && frameBox !== null && !readOnly()) {
      const frame = findItem(doc, frameBox.dataset.frame).frame;
      const rect = frameBox.querySelector(".body").getBoundingClientRect();
      // A keyboard press has no point, so the item goes in the middle of the frame.
      const keyboard = event.detail === 0;
      return place(frame, keyboard ? frame.w / 2 : Math.round((event.clientX - rect.left) / scale()), keyboard ? frame.h / 2 : Math.round((event.clientY - rect.top) / scale()));
    }
    // Keyboard presses arrive as clicks; pointer presses already selected on the way down.
    if (event.detail === 0 && target !== null) select(target.dataset.item ?? target.dataset.frame);
  });

  tools.addEventListener("click", (event) => {
    if (event.target.closest("[data-tool='frame']") !== null && event.detail === 0) newFrame(undefined);
  });

  world.addEventListener("pointerdown", (event) => {
    if (tool === "hand") {
      dragging = { kind: "pan", x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop };
      world.setPointerCapture(event.pointerId);
      return;
    }
    if (tool !== "select" || event.target.closest("[data-pin-comment]") !== null) return;
    const resize = event.target.closest("[data-resize]");
    const target = event.target.closest("[data-item], [data-frame]");
    const id = resize?.dataset.resize ?? target?.dataset.item ?? target?.dataset.frame;
    if (id === undefined) {
      selection = undefined;
      render();
      return;
    }
    select(id);
    const found = findItem(doc, id);
    if (readOnly() || found === undefined) return;
    const item = found.layer ?? found.frame;
    dragging = { kind: resize === null ? "move" : "resize", id, x: event.clientX, y: event.clientY, from: { x: item.x, y: item.y, w: item.w, h: item.h } };
    world.setPointerCapture(event.pointerId);
  });

  const dragged = (event) => {
    const dx = Math.round((event.clientX - dragging.x) / scale());
    const dy = Math.round((event.clientY - dragging.y) / scale());
    const { from } = dragging;
    return dragging.kind === "move" ? { x: from.x + dx, y: from.y + dy } : { w: Math.max(8, from.w + dx), h: Math.max(8, from.h + dy) };
  };

  world.addEventListener("pointermove", (event) => {
    if (dragging === undefined) return;
    if (dragging.kind === "pan") {
      viewport.scrollLeft = dragging.left - (event.clientX - dragging.x);
      viewport.scrollTop = dragging.top - (event.clientY - dragging.y);
      return;
    }
    const outline = world.querySelector("[data-selection]");
    if (outline === null) return;
    const next = dragged(event);
    const factor = scale();
    if (dragging.kind === "move") outline.style.translate = `${(next.x - dragging.from.x) * factor}px ${(next.y - dragging.from.y) * factor}px`;
    else Object.assign(outline.style, { width: `${next.w * factor}px`, height: `${next.h * factor}px` });
  });

  world.addEventListener("pointerup", (event) => {
    const ended = dragging;
    if (ended === undefined) return;
    if (ended.kind !== "pan") {
      const next = dragged(event);
      dragging = undefined;
      const moved = Object.entries(next).some(([key, value]) => value !== ended.from[key]);
      if (moved) void change(ended.id, next);
      // A drag brings no click to wait for, so what it changed is drawn now.
      render();
    }
    dragging = undefined;
  });

  /** Arrow presses are collected and saved once the keys rest, so a held key does not write a version per step. */
  function flushNudge() {
    window.clearTimeout(nudgeTimer);
    const moved = nudge;
    nudge = undefined;
    if (moved !== undefined) change(moved.id, { x: moved.x, y: moved.y });
  }

  root.addEventListener("keydown", (event) => {
    if (presenting !== undefined || event.target.closest("input, textarea, select") !== null) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      void travel(event.shiftKey ? "redo" : "undo");
      return;
    }
    if (!world.contains(event.target)) return;
    const focused = event.target.dataset.item;
    // A layer is not a native button, so Enter and Space press it here.
    if (event.target.hasAttribute("data-layer") && (event.key === " " || (event.key === "Enter" && focused !== selection))) {
      event.preventDefault();
      event.target.click();
      return;
    }
    // Arrows and Delete act on what has the keyboard.
    if (focused !== undefined && focused !== selection && tool === "select" && event.key !== "Tab" && event.key !== "Shift" && event.key !== "Enter") select(focused);
    if (selection === undefined) return;
    const found = findItem(doc, selection);
    if (found === undefined) return;
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (arrows !== undefined) {
      event.preventDefault();
      if (readOnly()) return;
      if (nudge?.id !== selection) flushNudge();
      const item = found.layer ?? found.frame;
      const by = event.shiftKey ? 10 : 1;
      nudge ??= { id: selection, x: item.x, y: item.y };
      nudge.x += arrows[0] * by;
      nudge.y += arrows[1] * by;
      const outline = world.querySelector("[data-selection]");
      if (outline !== null) outline.style.translate = `${(nudge.x - item.x) * scale()}px ${(nudge.y - item.y) * scale()}px`;
      window.clearTimeout(nudgeTimer);
      nudgeTimer = setTimeout(flushNudge, 400);
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      if (readOnly()) return;
      selection = found.layer === undefined ? undefined : found.frame.id;
      void keep(removeItem(doc, found.layer?.id ?? found.frame.id));
    } else if (event.key === "Escape") {
      event.preventDefault();
      select(found.layer === undefined ? undefined : found.frame.id);
    } else if (event.key === "Enter" && found.layer?.text !== undefined) {
      event.preventDefault();
      side.querySelector("[data-field='text']")?.focus();
    }
  });

  /* ------------------------------------------------------------ what Clark asks */

  const refusal = (code, message) => api.actions.refuse(code, message);
  /** Nothing of Clark's lands while the person is mid-gesture or mid-typing, or while the saved canvas is unreadable. */
  const ready = () => {
    const typing = side.contains(document.activeElement) && document.activeElement.matches("input, textarea") && document.activeElement.value !== document.activeElement.defaultValue;
    if (readOnly() || dragging !== undefined || nudge !== undefined || typing) throw refusal("CANVAS_BUSY", t().busy);
  };
  const frameOf = (reference) => {
    const frame = findFrame(doc, reference);
    if (frame === undefined) throw refusal("NOT_FOUND", t().notFound);
    return frame;
  };
  const clarks = async (changed, said) => {
    if (changed === undefined) throw refusal("NOTHING_CHANGED", t().nothingToDo);
    if (!(await keep(changed, "clark"))) throw new Error("the canvas could not be saved");
    say("applied", said);
    return said;
  };

  if (typeof api.actions.offer === "function") {
    api.actions.offer("add-frame", async (input) => {
      ready();
      const changed = addFrame(doc, page().id, { name: input.name, fill: input.fill, w: input.w, h: input.h, layers: input.layers });
      if (changed !== undefined) selection = changed.id;
      return clarks(changed, t().did["add-frame"](input.name));
    });
    api.actions.offer("add-variant", async (input) => {
      ready();
      const frame = frameOf(input.frame);
      const changed = addVariant(doc, frame.id, { layers: input.layers, name: input.name, fill: input.fill, total: input.total });
      if (changed !== undefined) {
        pageId = findItem(changed.doc, changed.id).page.id;
        selection = changed.id;
      }
      return clarks(changed, t().did["add-variant"](frame.name));
    });
    api.actions.offer("draw-layers", async (input) => {
      ready();
      const frame = frameOf(input.frame);
      return clarks(drawLayers(doc, frame.id, input.layers), t().did["draw-layers"](frame.name));
    });
    api.actions.offer("update", async (input) => {
      ready();
      const found = findItem(doc, input.id);
      if (found === undefined) throw refusal("NOT_FOUND", t().notFound);
      return clarks(updateItem(doc, input.id, input), t().did.update(found.layer?.text ?? found.frame.name));
    });
    api.actions.offer("remove", async (input) => {
      ready();
      const found = findItem(doc, input.id);
      if (found === undefined) throw refusal("NOT_FOUND", t().notFound);
      return clarks(removeItem(doc, input.id), t().did.remove(found.layer?.text ?? found.frame.name));
    });
    api.actions.offer("comment", async (input) => {
      ready();
      const frame = frameOf(input.frame);
      const changed = addComment(doc, frame.id, { x: input.x ?? Math.round(frame.w / 2), y: input.y ?? 24, text: input.text, by: "clark" });
      return clarks(changed, t().did.comment(frame.name));
    });
    api.actions.offer("add-page", async (input) => {
      ready();
      const changed = addPage(doc, input.name);
      if (changed !== undefined) pageId = changed.id;
      return clarks(changed, t().did["add-page"](input.name));
    });
  }

  /* ------------------------------------------------------------ start */

  const fit = () => api.host.resize({ height: Math.ceil(document.documentElement.scrollHeight) });
  new window.ResizeObserver(fit).observe(document.body);
  let width = 0;
  new window.ResizeObserver(() => {
    if (viewport.clientWidth === width) return;
    width = viewport.clientWidth;
    if (!loading) render();
  }).observe(viewport);
  // Everything is drawn again in the new language; the last message was said in the old one.
  api.locale?.subscribe(() => {
    document.documentElement.lang = locale();
    if (!filesAvailable) say("refused", t().noFiles);
    else if (!unreadable) say("idle", "");
    render();
  });
  api.props.subscribe(() => render());
  api.lifecycle.onDispose(() => window.clearTimeout(nudgeTimer));
  store.watch();

  render();
  void (async () => {
    if (!filesAvailable) {
      say("refused", t().noFiles);
    } else {
      try {
        const saved = await store.load();
        if (saved !== undefined) doc = saved;
        else {
          // A canvas placed with its first frames keeps them as its first version, drawn by whoever placed it.
          const initial = props().frames;
          if (Array.isArray(initial) && initial.length > 0) {
            doc = normalizeDoc({ ...doc, pages: [{ ...doc.pages[0], frames: placed(initial) }] });
            await store.commit(doc, "clark");
          }
        }
      } catch (error) {
        unreadable = true;
        say("refused", t().loadFailed(reasonOf(error)));
      }
    }
    loading = false;
    pageId = doc.pages[0].id;
    render();
    fit();
    root.setAttribute("data-canvas-ready", "true");
  })();

  /** Frames given without places are laid out left to right. */
  function placed(frames) {
    let x = 0;
    return frames.map((frame) => {
      const laid = { ...frame, x: typeof frame.x === "number" ? frame.x : x, y: typeof frame.y === "number" ? frame.y : 0 };
      x = laid.x + (typeof frame.w === "number" ? frame.w : 390) + 80;
      return laid;
    });
  }
});
