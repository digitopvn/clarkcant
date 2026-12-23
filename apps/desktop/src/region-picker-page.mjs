/** The picker page: draw a rectangle with the pointer or the keyboard, then take the picture or stop. */

import { draggedRect, keyedRect, startingRect } from "./region-picker-rect.mjs";

const find = (id) => document.getElementById(id);
const surface = find("surface");
const area = find("area");
const bar = find("bar");
const { words, scale, displays } = await window.clarkcantPicker.describe();

const limit = () => ({ width: window.innerWidth, height: window.innerHeight });
let rect = startingRect(limit());
let from;
let saying;
/*
 * Enter takes the picture, and the overlay can open under somebody who is typing, or still holding the key that opened
 * it. So Enter counts once the overlay has been in front for a moment, or the rectangle was changed.
 */
const ENTER_AFTER_MS = 600;
let enterFrom = performance.now() + ENTER_AFTER_MS;
window.addEventListener("focus", () => (enterFrom = Math.max(enterFrom, performance.now() + ENTER_AFTER_MS)));

document.documentElement.lang = words.language;
for (const id of ["title", "help", "disclosure", "stop", "next", "confirm"]) find(id).textContent = words[id];
find("next").hidden = displays < 2;

function draw() {
  for (const [side, value] of [["left", rect.x], ["top", rect.y], ["width", rect.width], ["height", rect.height]]) area.style[side] = `${value}px`;
  // In the screen's own pixels, which is what the picture will have.
  const [width, height] = [rect.width, rect.height].map((value) => Math.floor(value * scale + 1e-6));
  find("size").textContent = `${width} × ${height}`;
  bar.classList.toggle("above", rect.y + rect.height / 2 > window.innerHeight / 2);
  clearTimeout(saying);
  const spoken = words.area.replace("{width}", width).replace("{height}", height).replace("{x}", rect.x).replace("{y}", rect.y);
  saying = setTimeout(() => (find("said").textContent = spoken), 300);
}

surface.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  from = { x: event.clientX, y: event.clientY };
  surface.setPointerCapture(event.pointerId);
});
surface.addEventListener("pointermove", (event) => {
  if (from === undefined) return;
  rect = draggedRect(from, { x: event.clientX, y: event.clientY }, limit()) ?? rect;
  enterFrom = 0;
  draw();
});
for (const end of ["pointerup", "pointercancel"]) surface.addEventListener(end, () => (from = undefined));

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    void window.clarkcantPicker.stop();
    return;
  }
  if (event.target instanceof HTMLButtonElement) return;
  if (event.key === "Enter") {
    event.preventDefault();
    if (!event.repeat && performance.now() >= enterFrom) void window.clarkcantPicker.confirm(rect);
    return;
  }
  const moved = keyedRect(rect, event, limit());
  if (moved === undefined) return;
  event.preventDefault();
  rect = moved;
  enterFrom = 0;
  draw();
});
window.addEventListener("resize", () => {
  rect = startingRect(limit());
  draw();
});

find("confirm").addEventListener("click", () => void window.clarkcantPicker.confirm(rect));
find("next").addEventListener("click", () => void window.clarkcantPicker.next());
find("stop").addEventListener("click", () => void window.clarkcantPicker.stop());

draw();
surface.focus();
