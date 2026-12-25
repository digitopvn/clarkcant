/* DOM helpers shared by the studio editors. Text is always set as text, never parsed as markup. */

export function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === undefined || value === false) continue;
    node.setAttribute(name, value === true ? "" : String(value));
  }
  node.append(...children.filter((child) => child !== undefined && child !== null && child !== false));
  return node;
}

/** A button that says what it does to a screen reader even when it shows only a glyph. */
export function button(label, onClick, attributes = {}, shown) {
  const node = element("button", { type: "button", "aria-label": shown === undefined ? undefined : label, title: label, ...attributes }, shown ?? label);
  if (onClick !== undefined) node.addEventListener("click", onClick);
  return node;
}

const COLOR_TOKENS = {
  canvas: "--st-canvas",
  card: "--st-surface",
  code: "--st-field",
  text: "--st-text",
  textMuted: "--st-muted",
  border: "--st-line",
  accent: "--st-accent",
  onAccent: "--st-on-accent",
  focus: "--st-focus",
  warning: "--st-warning",
};

/** Draw with the host's colour tokens; the values passed the host's schema, only their names are chosen here. */
export function applyAppearance(snapshot) {
  if (snapshot === undefined || snapshot === null) return;
  const style = document.documentElement.style;
  const colors = snapshot.tokens?.color ?? {};
  for (const [token, variable] of Object.entries(COLOR_TOKENS)) {
    const value = colors[token];
    if (typeof value === "string" && value.length <= 64) style.setProperty(variable, value);
  }
  const scheme = snapshot.scheme === "dark" ? "dark" : "light";
  style.setProperty("color-scheme", scheme);
  document.documentElement.setAttribute("data-scheme", scheme);
}

/** Start once the injected runtime is ready. */
export function whenReady(root, start) {
  const attempt = () => {
    const runtime = window.clarkcantWidget;
    if (runtime === undefined || runtime.status() !== "ready") return void setTimeout(attempt, 20);
    if (root.dataset.drawn === "true") return;
    root.dataset.drawn = "true";
    const api = runtime.api();
    applyAppearance(api.appearance.current());
    api.appearance.subscribe(applyAppearance);
    start(api);
  };
  attempt();
}

/** How long a release waits for its click before the press is taken to have had none, as after a drag. */
const CLICK_WAIT_MS = 400;

/**
 * Drawing replaces the controls, and a control replaced between a press and its release gets no click. A field is
 * committed as the pointer goes down somewhere else, so what that commit changes is drawn once the press is over.
 *
 * `now` draws at once. `afterPress` draws once the event in hand is over, which is after a Tab has moved the focus on,
 * or once a held pointer's press is over.
 */
export function pressAwareDrawing(draw) {
  let pressed = false;
  let owed = false;
  let waiting;
  const now = () => {
    owed = false;
    draw();
  };
  const soon = () => {
    clearTimeout(waiting);
    waiting = setTimeout(() => {
      if (owed && !pressed) now();
    }, 0);
  };
  /** The press is over. A timer draws what it held back, after the control has had its click. */
  const over = () => {
    pressed = false;
    soon();
  };
  window.addEventListener("pointerdown", () => {
    clearTimeout(waiting);
    pressed = true;
  }, true);
  // A touch moves the focus, and so commits a field, after the pointer is up: only the click ends the press.
  window.addEventListener("pointerup", () => {
    clearTimeout(waiting);
    waiting = setTimeout(over, CLICK_WAIT_MS);
  }, true);
  window.addEventListener("click", over, true);
  window.addEventListener("pointercancel", over, true);
  window.addEventListener("blur", over);
  return {
    now,
    afterPress: () => {
      owed = true;
      if (!pressed) soon();
    },
  };
}

/**
 * Draw again without losing the keyboard: the control that had focus is found again by its own data attribute and gets
 * focus back.
 */
export function keepingFocus(root, draw) {
  const active = document.activeElement;
  const attribute = root.contains(active)
    ? [...active.attributes].find((entry) => entry.name.startsWith("data-") && entry.name !== "data-drawing")
    : undefined;
  draw();
  if (attribute === undefined || (root.contains(document.activeElement) && document.activeElement !== document.body)) return;
  root.querySelector(`[${attribute.name}="${window.CSS.escape(attribute.value)}"]`)?.focus({ preventScroll: true });
}
