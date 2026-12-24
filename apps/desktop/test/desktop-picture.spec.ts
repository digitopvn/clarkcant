import { describe, expect, it } from "vitest";

import { createRegionCapture } from "../src/desktop-capture.mjs";

/**
 * What ends up in a picture of the person's screen, pixel by pixel.
 *
 * The screen here is painted window over window, the way a real one is, with everything Clark draws on top: the Orb,
 * the frame a rectangle is picked with, and the numbers and outlines of its canvas. The fixture is the same screen as it
 * looks with Clark not running at all.
 */
interface Rect { x: number; y: number; width: number; height: number }
interface Shown { id: string; frame: Rect; own: boolean; paint: (x: number, y: number) => number | undefined }

const rect = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
const SCREEN = { width: 80, height: 60 };
const [WALLPAPER, ORB, FRAME, NUMBER, OUTLINE] = [7, 200, 210, 220, 230];
const holds = ({ x, y, width, height }: Rect, px: number, py: number) => px >= x && py >= y && px < x + width && py < y + height;

const editor: Shown = { id: "editor", frame: rect(10, 10, 60, 40), own: false, paint: (x, y) => 20 + ((x * 3 + y * 5) % 90) };
/** Front to back. Each lies over the editor, and two of them are see-through where they draw nothing. */
const clark: Shown[] = [
  { id: "frame", frame: rect(0, 0, 80, 60), own: true, paint: (x, y) => (x === 20 || y === 20 || x === 49 || y === 39 ? FRAME : undefined) },
  { id: "orb", frame: rect(40, 30, 16, 16), own: true, paint: () => ORB },
  { id: "canvas", frame: rect(12, 12, 30, 24), own: true, paint: (x, y) => (x < 26 && y < 26 ? NUMBER : x === 41 || y === 35 ? OUTLINE : undefined) },
];

const painted = (windows: readonly Shown[]): Buffer => {
  const pixels = Buffer.alloc(SCREEN.width * SCREEN.height);
  for (let y = 0; y < SCREEN.height; y++) {
    for (let x = 0; x < SCREEN.width; x++) {
      const top = windows.filter(({ frame }) => holds(frame, x, y)).map((window) => window.paint(x, y)).find((shade) => shade !== undefined);
      pixels[y * SCREEN.width + x] = top ?? WALLPAPER;
    }
  }
  return pixels;
};
const cut = (pixels: Buffer, { x, y, width, height }: Rect): Buffer =>
  Buffer.concat(Array.from({ length: height }, (_, row) => pixels.subarray((y + row) * SCREEN.width + x, (y + row) * SCREEN.width + x + width)));

const WANTED = rect(20, 20, 30, 20);

function screen(staysOn: readonly string[] = []) {
  // The frame is drawn once the picking starts, over windows that were hidden before it.
  let open: Shown[] = [...clark.slice(1), editor];
  const hidden = new Set<string>();
  const visible = () => open.filter(({ id }) => !hidden.has(id));
  const display = { id: 1, bounds: rect(0, 0, 80, 60), scaleFactor: 1, rotation: 0, nativeOrigin: { x: 0, y: 0 } };
  const capture = createRegionCapture({
    look: () => Promise.resolve({
      ok: true, plane: "px", monitors: [rect(0, 0, 80, 60)],
      windows: visible().map(({ id, frame, own }) => ({ id, app: id, title: id, bounds: frame, frame, minimized: false, own, sensitive: false })),
    }),
    displays: () => [display],
    picture: () => {
      const pixels = painted(visible());
      return Promise.resolve({
        ...SCREEN,
        crop: (wanted: Rect) => ({ width: wanted.width, height: wanted.height, crop: () => { throw new Error("cut twice"); }, png: () => cut(pixels, wanted) }),
        png: () => { throw new Error("the whole display was kept"); },
      });
    },
    conceal: (ids: readonly string[]) => {
      const now = ids.filter((id) => !staysOn.includes(id));
      for (const id of now) hidden.add(id);
      return () => { for (const id of now) hidden.delete(id); };
    },
    allowed: () => undefined,
    confirm: () => Promise.resolve(true),
    pick: () => {
      open = [clark[0]!, ...open];
      return Promise.resolve({ displayId: "1", rect: WANTED, scale: 1 });
    },
    settleMs: 1,
  } as unknown as Parameters<typeof createRegionCapture>[0]);
  return { capture, visible };
}

describe("a picture of the person's screen", () => {
  it("holds not one pixel of the Orb, the picking frame, a number or an outline Clark had drawn over it", async () => {
    const { capture, visible } = screen();
    const withClark = cut(painted([...clark, editor]), WANTED);
    for (const shade of [ORB, FRAME, NUMBER, OUTLINE]) expect(withClark.includes(shade), "each of them lies over the rectangle").toBe(true);

    const answer = await capture.pick();
    expect(answer).toMatchObject({ ok: true });
    if (!("png" in answer)) throw new Error("no picture");
    expect(Buffer.from(answer.png).equals(cut(painted([editor]), WANTED))).toBe(true);
    // Everything of Clark's is back where it was.
    expect(visible().map(({ id }) => id)).toEqual(["frame", "orb", "canvas", "editor"]);
  });

  it.each(["frame", "orb", "canvas"])("is not taken at all when the %s cannot be taken off the screen", async (id) => {
    const { capture } = screen([id]);
    expect(await capture.pick()).toEqual({ ok: false, refused: "ISOLATION_UNCERTAIN" });
  });
});
