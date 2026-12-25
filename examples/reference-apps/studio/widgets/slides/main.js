/*
 * Slides: a deck a person and Clark write, present and export.
 *
 * The deck is saved as versioned JSON files on the node (`../shared/store.js`). Clark acts only through the offered
 * actions. The preview, presenting and every export draw with `paint.js`, and slide text is only ever drawn as text.
 */

import { createHeldFields } from "../shared/held-fields.js";
import { createDocumentStore, exportFile, fileName } from "../shared/store.js";
import { button, element, keepingFocus, pressAwareDrawing, whenReady } from "../shared/ui.js";
import { canvasBytes, slideCanvas } from "./paint.js";
import { pdfOfJpegs } from "./pdf.js";
import {
  LAYOUTS,
  addSlide,
  deckFromOutline,
  deckMarkdown,
  emptyDeck,
  findSlide,
  moveSlide,
  parseDeck,
  removeSlide,
  semanticDeck,
  serializeDeck,
  writeSlide,
} from "./slides-core.js";
import { TEXT } from "./text.js";

const root = document.getElementById("root");
const reasonOf = (error) => String(error?.message ?? error).slice(0, 300);

whenReady(root, (api) => {
  const props = () => api.props.read();
  // The app's language as it is now; on a host that does not say it, the one the widget was placed with, or the browser's.
  const locale = () => (String(api.locale?.current() || props().locale || navigator.language).toLowerCase().startsWith("vi") ? "vi" : "en");
  const t = () => TEXT[locale()];
  const title = () => String(props().title ?? "").trim() || t().untitled;
  document.documentElement.lang = locale();

  let deck = emptyDeck();
  let index = 0;
  let presenting = false;
  let loading = true;
  let unreadable = false;
  let exporting = false;
  let lastPublished = "";
  const filesAvailable = api.artifacts.available();
  const readOnly = () => loading || unreadable || !filesAvailable;

  const held = createHeldFields();

  const store = createDocumentStore({
    api,
    parse: parseDeck,
    serialize: serializeDeck,
    nameOf: title,
    onElsewhere: () => {
      deck = store.document() ?? emptyDeck();
      say("conflict", t().changedElsewhere);
      render();
    },
  });

  const heading = element("h1", { "data-deck-title": true });
  const meta = element("p", { class: "meta", "data-deck-meta": true });
  const actions = element("div", { class: "toolbar", role: "toolbar" });
  const header = element("header", { class: "bar" }, element("div", { class: "title" }, heading, meta), actions);
  const status = element("p", { role: "status", "aria-live": "polite", class: "status", "data-deck-status": "idle" });
  const rail = element("ol", { class: "rail" });
  const stage = element("div", { class: "stage" });
  const side = element("aside", { class: "panel" });
  const work = element("div", { class: "work" }, rail, stage, side);
  const show = element("div", { class: "present", role: "dialog", "aria-modal": "true", tabindex: "-1", hidden: true });
  root.append(header, status, work, show);

  const say = (kind, message) => {
    status.setAttribute("data-deck-status", kind);
    status.textContent = message;
  };

  /** Keep a change, drawn at once. Returns false, with the reason said, when nothing was kept. */
  async function keep(changed, by = "you") {
    if (changed === undefined || readOnly()) return false;
    deck = changed.deck;
    index = changed.at;
    drawing.afterPress();
    const written = await store.commit(changed.deck, by);
    if (!written.ok) {
      deck = store.document() ?? deck;
      say(written.elsewhere ? "conflict" : "refused", written.elsewhere ? t().changedElsewhere : written.tooLarge ? t().tooLarge : t().refused(written.reason));
    } else if (by === "you") say("saved", t().saved);
    drawing.afterPress();
    return written.ok;
  }

  async function travel(direction) {
    const done = await store[direction]();
    if (!done.ok) return;
    held.clear();
    deck = store.document() ?? deck;
    render();
    say("saved", t().saved);
  }

  /* ------------------------------------------------------------ exports */

  async function exportAs(extension, mimeType, make) {
    if (exporting) return;
    exporting = true;
    say("working", t().exporting);
    render();
    try {
      const saved = await exportFile(api, await make(), mimeType, fileName(title(), extension));
      say(saved ? "exported" : "cancelled", saved ? t().exported : t().exportCancelled);
    } catch (error) {
      say("refused", t().refused(reasonOf(error)));
    } finally {
      exporting = false;
      render();
    }
  }

  const exportPdf = () =>
    exportAs("pdf", "application/pdf", async () => {
      const pages = [];
      for (const [at, slide] of deck.slides.entries()) {
        const canvas = slideCanvas(slide, deck.theme, at + 1);
        pages.push({ width: canvas.width, height: canvas.height, jpeg: await canvasBytes(canvas, "image/jpeg", 0.92) });
      }
      return pdfOfJpegs(pages);
    });

  /* ------------------------------------------------------------ view */

  const add = (slide) => keep(addSlide(deck, slide, index));

  function renderHeader() {
    heading.textContent = title();
    meta.textContent = t().meta(deck.slides.length, store.version());
    const slide = deck.slides[index];
    const none = readOnly() || slide === undefined || exporting;
    const png = () => canvasBytes(slideCanvas(deck.slides[index], deck.theme, index + 1), "image/png");
    actions.replaceChildren(
      button(t().undo, () => void travel("undo"), { "data-deck-undo": true, disabled: readOnly() || !store.canUndo() }),
      button(t().redo, () => void travel("redo"), { "data-deck-redo": true, disabled: readOnly() || !store.canRedo() }),
      button(t().present, startPresenting, { "data-deck-present": true, disabled: slide === undefined }),
      button(t().exportPdf, () => void exportPdf(), { "data-deck-export-pdf": true, disabled: none }),
      button(t().exportPng, () => void exportAs("png", "image/png", png), { "data-deck-export-png": true, disabled: none }),
      button(t().exportMd, () => void exportAs("md", "text/markdown", () => new window.TextEncoder().encode(deckMarkdown(deck))), { "data-deck-export-md": true, disabled: none }),
    );
  }

  const picture = (slide, at, scale) => slideCanvas(slide, deck.theme, at + 1, scale);

  function renderRail() {
    rail.setAttribute("aria-label", t().slides);
    rail.replaceChildren(
      ...deck.slides.map((slide, at) => {
        const thumbnail = picture(slide, at, 0.2);
        thumbnail.setAttribute("aria-hidden", "true");
        const pick = button(t().thumbnail(at + 1, slide.title), () => {
          index = at;
          render();
        }, { "data-slide": slide.id, "aria-pressed": String(at === index) }, thumbnail);
        return element("li", {}, pick);
      }),
      element("li", {}, button(t().add, () => void add({ layout: "bullets", title: t().newTitle }), { "data-add-slide": true, disabled: readOnly() })),
    );
  }

  /** A drawn slide, named for a screen reader by the words on it. */
  function shown(slide, attributes) {
    const drawn = picture(slide, index, 1);
    drawn.setAttribute("role", "img");
    drawn.setAttribute("aria-label", t().preview(index + 1, slide.title, slide.body.replace(/\n/gu, ", ")));
    for (const [name, value] of Object.entries(attributes)) drawn.setAttribute(name, value);
    return drawn;
  }

  function renderStage() {
    const slide = deck.slides[index];
    if (slide === undefined) return stage.replaceChildren(element("p", { class: "hint", "data-deck-empty": true }, t().empty));
    stage.replaceChildren(shown(slide, { "data-preview": slide.id }));
  }

  function field(label, name, value, options = {}) {
    const input = element(options.multiline ? "textarea" : "input", { "data-field": name, rows: options.rows, maxlength: options.max, disabled: readOnly() });
    const id = deck.slides[index]?.id;
    const key = `${id}:${name}`;
    input.value = held.value(key, value);
    input.addEventListener("change", () => {
      const refused = held.typed(key, input.value);
      const changed = writeSlide(deck, index, { [name]: input.value });
      if (changed === undefined) return;
      void keep(changed).then((saved) => {
        if (saved) return;
        refused(deck.slides.find((slide) => slide.id === id)?.[name]);
        drawing.afterPress();
      });
    });
    return element("label", { class: "field" }, element("span", {}, label), input);
  }

  function choice(label, name, values, names, value, onPick) {
    const select = element("select", { "data-field": name, disabled: readOnly() }, ...values.map((entry) => element("option", { value: entry }, names[entry])));
    select.value = value;
    select.addEventListener("change", () => onPick(select.value));
    return element("label", { class: "field" }, element("span", {}, label), select);
  }

  function renderPanel() {
    const slide = deck.slides[index];
    if (slide === undefined) return side.replaceChildren();
    side.replaceChildren(
      choice(t().layout, "layout", LAYOUTS, t().layouts, slide.layout, (layout) => void keep(writeSlide(deck, index, { layout }))),
      field(t().title, "title", slide.title, { max: 120 }),
      field(t().body, "body", slide.body, { multiline: true, rows: 6, max: 800 }),
      field(t().notes, "notes", slide.notes, { multiline: true, rows: 3, max: 800 }),
      choice(t().theme, "theme", ["dark", "light"], t().themes, deck.theme, (theme) => void keep({ deck: { ...deck, theme }, at: index })),
      element(
        "div",
        { class: "row" },
        button(t().up, () => void keep(moveSlide(deck, index, -1)), { "data-move-up": true, disabled: readOnly() || index === 0 }),
        button(t().down, () => void keep(moveSlide(deck, index, 1)), { "data-move-down": true, disabled: readOnly() || index === deck.slides.length - 1 }),
        button(t().duplicate, () => void add(deck.slides[index]), { "data-duplicate": true, disabled: readOnly() }),
        button(t().remove, () => void keep(removeSlide(deck, index)), { class: "danger", "data-remove": true, disabled: readOnly() }),
      ),
    );
  }

  /* ------------------------------------------------------------ presenting */

  function startPresenting() {
    presenting = true;
    render();
    show.focus();
  }

  function stopPresenting() {
    presenting = false;
    render();
    actions.querySelector("[data-deck-present]")?.focus();
  }

  const step = (by) => {
    index = Math.min(deck.slides.length - 1, Math.max(0, index + by));
    render();
    show.focus();
  };

  function renderPresent() {
    const slide = presenting ? deck.slides[index] : undefined;
    show.hidden = slide === undefined;
    root.toggleAttribute("data-presenting", slide !== undefined);
    if (slide === undefined) return show.replaceChildren();
    show.setAttribute("aria-label", `${t().present}: ${slide.title}`);
    show.replaceChildren(
      shown(slide, {}),
      element(
        "div",
        { class: "present-bar" },
        button(t().previous, () => step(-1), { "data-present-previous": true, disabled: index === 0 }, "‹"),
        element("output", { "data-present-count": true }, `${String(index + 1)} / ${String(deck.slides.length)}`),
        button(t().next, () => step(1), { "data-present-next": true, disabled: index === deck.slides.length - 1 }, "›"),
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

  rail.addEventListener("keydown", (event) => {
    const by = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[event.key];
    if (by === undefined || !event.target.hasAttribute("data-slide")) return;
    event.preventDefault();
    index = Math.min(deck.slides.length - 1, Math.max(0, index + by));
    render();
    rail.querySelector("[data-slide][aria-pressed='true']")?.focus();
  });

  function announce() {
    const next = semanticDeck({ title: title(), deck, index });
    const key = JSON.stringify(next);
    if (loading || key === lastPublished) return;
    lastPublished = key;
    api.semantic.publish(next.summary, next.selectedIds, next.values);
  }

  const drawing = pressAwareDrawing(() => {
    index = Math.max(0, Math.min(index, deck.slides.length - 1));
    keepingFocus(root, () => {
      renderHeader();
      renderRail();
      renderStage();
      renderPanel();
      renderPresent();
    });
    announce();
  });
  const render = drawing.now;

  /* ------------------------------------------------------------ what Clark asks */

  const refusal = (code, message) => api.actions.refuse(code, message);
  const ready = () => {
    const active = document.activeElement;
    const typing = side.contains(active) && active.matches("input, textarea") && active.value !== (deck.slides[index]?.[active.dataset.field] ?? "");
    if (readOnly() || typing) throw refusal("DECK_BUSY", t().busy);
  };
  const slideAt = (reference) => {
    const at = findSlide(deck, reference);
    if (at === -1) throw refusal("NOT_FOUND", t().notFound);
    return at;
  };
  const clarks = async (changed, said) => {
    if (changed === undefined) throw refusal("NOTHING_CHANGED", t().nothingToDo);
    if (!(await keep(changed, "clark"))) throw new Error("the deck could not be saved");
    say("applied", said);
    return said;
  };

  if (typeof api.actions.offer === "function") {
    api.actions.offer("add-slide", async (input) => {
      ready();
      const after = input.after === undefined ? deck.slides.length - 1 : slideAt(input.after);
      return clarks(addSlide(deck, input, after), t().did.add(input.title));
    });
    api.actions.offer("write-slide", async (input) => {
      ready();
      const at = slideAt(input.slide);
      return clarks(writeSlide(deck, at, input), t().did.write(input.title ?? deck.slides[at].title));
    });
    api.actions.offer("remove-slide", async (input) => {
      ready();
      const at = slideAt(input.slide);
      return clarks(removeSlide(deck, at), t().did.remove(deck.slides[at].title));
    });
    api.actions.offer("set-theme", async (input) => {
      ready();
      return clarks({ deck: { ...deck, theme: input.theme }, at: index }, t().did.theme(t().themes[input.theme]));
    });
  }

  /* ------------------------------------------------------------ start */

  const fit = () => api.host.resize({ height: Math.ceil(document.documentElement.scrollHeight) });
  new window.ResizeObserver(fit).observe(document.body);
  // Everything is drawn again in the new language; the last message was said in the old one.
  api.locale?.subscribe(() => {
    document.documentElement.lang = locale();
    if (!filesAvailable) say("refused", t().noFiles);
    else if (!unreadable) say("idle", "");
    render();
  });
  api.props.subscribe(() => render());
  store.watch();

  render();
  void (async () => {
    if (!filesAvailable) {
      say("refused", t().noFiles);
    } else {
      try {
        const saved = await store.load();
        if (saved !== undefined) deck = saved;
        else if (typeof props().outline === "string") {
          // A deck placed with an outline keeps it as its first version, written by whoever placed it.
          const initial = deckFromOutline(props().outline);
          if (initial.slides.length > 0) {
            deck = initial;
            await store.commit(deck, "clark");
          }
        }
      } catch (error) {
        unreadable = true;
        say("refused", t().loadFailed(reasonOf(error)));
      }
    }
    // A slide is drawn with its font; drawn before it arrives, the first picture would keep the fallback.
    await document.fonts?.ready;
    loading = false;
    render();
    fit();
    root.setAttribute("data-deck-ready", "true");
  })();
});
