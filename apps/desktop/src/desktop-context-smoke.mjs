/**
 * The desktop context, checked against a real X server and real pictures. Part of `--smoke-test`, on X11 only.
 *
 * Another process plays the app the person is in: its windows show a known colour at every pixel, so "exactly the
 * requested rectangle" is a comparison and not an impression. The operating system dialogs are the one thing replaced,
 * because nobody is there to click them; what would have been asked is recorded and checked.
 */

import { BrowserWindow, nativeImage, screen } from "electron";
import { fork } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { pictureOf } from "./desktop-context-host.mjs";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../test/fixtures");
const CONTROL = 0xffe3;
const SHIFT = 0xffe1;
const SPACE = 0x20;

async function startStandIn() {
  const child = fork(join(fixtures, "x11-stand-in-app.mjs"), { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
  const waiting = new Map();
  let next = 0;
  await new Promise((resolve, reject) => {
    child.once("exit", (code) => reject(new Error(`the stand-in app ended with ${code}`)));
    child.on("message", (message) => {
      if (message.ready === true) return resolve(undefined);
      const { settle, fail } = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error === undefined) settle(message.result);
      else fail(new Error(message.error));
    });
  });
  const app = (call, ...args) =>
    new Promise((settle, fail) => {
      next += 1;
      waiting.set(next, { settle, fail });
      child.send({ id: next, call, args });
    });
  return { app, stop: () => child.kill() };
}

/** The dialogs the check answers itself, and a chance to change the desktop while one is open or a picture is taken. */
export function smokeAnswers() {
  /** @type {{ grant: boolean, capture: boolean, asked: any[], onAsk?: (() => Promise<unknown>) | undefined, onLook?: (() => Promise<unknown>) | undefined }} */
  const answers = { grant: false, capture: false, asked: [] };
  return {
    answers,
    overrides: {
      askGrant: async () => answers.grant,
      screen: {
        async confirm(details) {
          answers.asked.push(details);
          await answers.onAsk?.();
          return answers.capture;
        },
        async picture(display) {
          const picture = await pictureOf(display);
          await answers.onLook?.();
          return picture;
        },
      },
    },
  };
}

/**
 * @param {{
 *   window: import("electron").BrowserWindow,
 *   context: ReturnType<typeof import("./desktop-context.mjs").createDesktopContext>,
 *   answers: ReturnType<typeof smokeAnswers>["answers"],
 * }} input `answers` is what the replaced dialogs say, and what they were asked
 * @returns {Promise<[string, boolean, unknown?][]>}
 */
export async function runDesktopContextSmoke({ window, context, answers }) {
  const { patternPixel } = await import(pathToFileURL(join(fixtures, "x11-stand-in-pattern.mjs")).href);
  const checks = [];
  const check = (name, passed, seen) => checks.push(passed ? [name, true] : [name, false, seen]);
  const { app, stop } = await startStandIn();
  /** Everything goes through the page's own bridge, as the client's calls do. */
  const page = (code) => window.webContents.executeJavaScript(`(async () => { const context = window.clarkcant.desktopContext; ${code} })()`);
  const call = (name, ...args) => page(`return await context[${JSON.stringify(name)}](...${JSON.stringify(args)});`);

  /** Count the pixels of a captured rectangle that are not the ones its window shows there. */
  const wrongPixels = async (handle, region, origin, seed) => {
    const answer = await call("preview", handle);
    const picture = nativeImage.createFromBuffer(Buffer.from(answer.preview.contentBase64, "base64"));
    const size = picture.getSize();
    if (size.width !== region.width || size.height !== region.height) return `the picture is ${size.width}x${size.height}`;
    const bytes = picture.toBitmap();
    let wrong = 0;
    for (let y = 0; y < size.height; y += 1) {
      for (let x = 0; x < size.width; x += 1) {
        const at = (y * size.width + x) * 4;
        const [red, green, blue] = patternPixel(region.rect.x - origin.x + x, region.rect.y - origin.y + y, seed);
        if (bytes[at] !== blue || bytes[at + 1] !== green || bytes[at + 2] !== red) wrong += 1;
      }
    }
    return wrong;
  };
  const windowNamed = async (title) => (await call("targets")).windows?.find((entry) => entry.title === title);
  const windowRequest = (target, rect) => ({
    space: { kind: "window", windowId: target.windowId }, unit: "dip", origin: "top-left", scale: target.scaleFactor, rect,
    geometryRevision: target.geometryRevision,
  });

  try {
    const editor = { x: 100, y: 60, width: 640, height: 480 };
    const editorId = await app("open", { ...editor, title: "notes.txt", app: "Editor", seed: 1 });
    await app("activate", editorId);
    await app("select", editorId, "a line the person selected");

    const before = await call("collectSelection");
    check("a selection is refused while reading is not allowed", before.refused === "GRANT_MISSING" && before.grant === "read", before);
    answers.grant = true;
    await call("setGrant", "read", true);
    const status = (await call("status")).status;
    check("allowing reading allows nothing else", JSON.stringify(status.grants) === JSON.stringify({ read: true, capture: false, input: false, storage: false, export: false }), status);
    check("the summon key is registered with the system once reading is allowed", status.shortcut.registered === true, status.shortcut);

    // The real key, through the X server, while the other app has the keyboard.
    window.show();
    const windowId = window.getMediaSourceId().split(":")[1];
    await app("activate", editorId);
    await page("window.__collected = []; context.onCollected((payload) => window.__collected.push(payload)); return true;");
    await app("press", CONTROL, SHIFT, SPACE);
    const collected = await until(() => page("return window.__collected[0];"));
    const [text] = collected?.collection?.items ?? [];
    const preview = text === undefined ? undefined : await call("preview", text.handle);
    check("the summon key brings in the text selected in the app the person was in", preview?.preview?.text === "a line the person selected" && text.source.app === "Editor", { collected, preview });
    check("the page is told where the text is from and not what it says", !JSON.stringify(collected ?? "a line").includes("a line"), collected);

    const noCapture = await call("targets");
    check("a window list is refused while pictures are not allowed", noCapture.refused === "GRANT_MISSING" && noCapture.grant === "capture", noCapture);
    await call("setGrant", "capture", true);

    // Clark's own window lies over the area, so leaving it out of the picture is part of the check.
    window.setBounds({ x: 40, y: 20, width: 500, height: 400 });
    window.moveTop();
    const target = await windowNamed("notes.txt");
    const targets = await call("targets");
    check("Clark's own window is not offered as a target", targets.windows.every((entry) => entry.windowId !== windowId), targets);
    const { scaleFactor } = screen.getPrimaryDisplay();
    const wanted = { x: 11, y: 7, width: 200, height: 121 };
    answers.capture = true;
    const taken = await call("captureRegion", windowRequest(target, wanted));
    const [region] = taken.collection?.items ?? [];
    check("the person is told the size in pixels, the app and how many displays are read", (() => {
      const asked = answers.asked.at(-1);
      return asked?.app === "Editor" && asked.displaysRead === screen.getAllDisplays().length && asked.width === region?.region.width && asked.height === region?.region.height;
    })(), answers.asked.at(-1));
    const expected = { x: Math.ceil(editor.x + wanted.x * scaleFactor - 1e-6), y: Math.ceil(editor.y + wanted.y * scaleFactor - 1e-6) };
    check(`the picture starts at the requested pixel at scale ${scaleFactor}`, region?.region.rect.x === expected.x && region.region.rect.y === expected.y, { taken, expected });
    const wrong = region === undefined ? "no picture" : await wrongPixels(region.handle, region.region, editor, 1);
    check(`every pixel of a rectangle in another app's window is that window's, at scale ${scaleFactor}`, wrong === 0, wrong);
    check("Clark's window is back after the picture", window.isVisible(), undefined);

    const offPixel = { ...windowRequest(target, { x: 0.3, y: 0.3, width: 50.5, height: 33.4 }) };
    const fractional = await call("captureRegion", offPixel);
    const [small] = fractional.collection?.items ?? [];
    const fraction = small === undefined ? fractional : await wrongPixels(small.handle, small.region, editor, 1);
    check("a rectangle between pixels is cut inwards and still matches", fraction === 0 && small.region.width <= 50.5 * scaleFactor, fraction);

    answers.onAsk = () => app("move", editorId, 130, 60);
    const moved = await call("captureRegion", windowRequest(target, wanted));
    answers.onAsk = undefined;
    check("a window that moves while the person decides is refused", moved.refused === "GEOMETRY_CHANGED", moved);
    const stale = await call("captureRegion", windowRequest(target, wanted));
    check("a request planned before the window moved is refused", stale.refused === "GEOMETRY_CHANGED", stale);

    const moving = await windowNamed("notes.txt");
    answers.onLook = () => app("move", editorId, 100, 60);
    const during = await call("captureRegion", windowRequest(moving, wanted));
    answers.onLook = undefined;
    check("a window that moves while the picture is taken is refused", during.refused === "GEOMETRY_CHANGED", during);

    const again = await windowNamed("notes.txt");
    // What the lists of windows and displays ask for: all of one, in the size it was reported with.
    const wholeWindow = await call("captureRegion", windowRequest(again, { x: 0, y: 0, ...again.size }));
    const [all] = wholeWindow.collection?.items ?? [];
    const allWrong = all === undefined ? wholeWindow : await wrongPixels(all.handle, all.region, editor, 1);
    check("a whole window is that window, to its last pixel", allWrong === 0 && all.region.width === editor.width && all.region.height === editor.height, allWrong);
    const [one] = (await call("targets")).displays;
    const wholeDisplay = await call("captureRegion", {
      space: { kind: "display", displayId: one.displayId }, unit: "dip", origin: "top-left", scale: one.scaleFactor,
      rect: { x: 0, y: 0, width: one.bounds.width, height: one.bounds.height }, geometryRevision: one.geometryRevision,
    });
    const screenshot = wholeDisplay.collection?.items[0]?.region;
    check("a whole display is captured when it is asked for", screenshot?.rect.x === 0 && screenshot.width >= one.bounds.width * one.scaleFactor - one.scaleFactor, wholeDisplay);

    const coverId = await app("open", { x: 150, y: 90, width: 120, height: 90, title: "chat", app: "Chat", seed: 2 });
    const covered = await call("captureRegion", windowRequest(again, wanted));
    check("a window partly under another app is refused", covered.refused === "OCCLUDED", covered);
    await app("close", coverId);

    const vaultId = await app("open", { x: 150, y: 90, width: 120, height: 90, title: "Vault", app: "KeePassXC", seed: 3 });
    const [shown] = (await call("targets")).displays;
    const overVault = await call("captureRegion", {
      space: { kind: "display", displayId: shown.displayId }, unit: "px", origin: "top-left", scale: 1,
      rect: { x: 0, y: 0, width: 400, height: 300 }, geometryRevision: shown.geometryRevision,
    });
    check("an area with a password manager in it is refused", overVault.refused === "SENSITIVE_SURFACE", overVault);
    await app("close", vaultId);

    answers.capture = false;
    const declined = await call("captureRegion", windowRequest(again, wanted));
    check("a picture the person declines is not taken", declined.refused === "DECLINED", declined);
    answers.capture = true;

    const plain = await call("pickRegion");
    check("drawing an area is refused where see-through windows cannot be shown", plain.refused === "OVERLAY_UNAVAILABLE", plain);
    await app("claimCompositor", editorId);
    const pickerOpen = () => BrowserWindow.getAllWindows().find((entry) => entry.webContents.getURL().endsWith("region-picker.html") && entry.isVisible());
    const press = (picker, keyCode, modifiers = []) => {
      for (const type of ["keyDown", "keyUp"]) picker.webContents.sendInputEvent({ type, keyCode, modifiers });
    };
    const drawing = call("pickRegion");
    const picker = await until(pickerOpen);
    // A key meant for the app the person was in: the overlay has only just come up.
    press(picker, "Return");
    await new Promise((resolve) => setTimeout(resolve, 200));
    check("Enter pressed as the overlay opens takes no picture", pickerOpen() === picker, undefined);
    check("Clark's window is out of the way while an area is drawn", picker !== undefined && !window.isVisible(), undefined);
    // A key and a question to the page travel separately, and the question can overtake: it is asked where the rectangle
    // is once the page has dealt with every key. This listener comes after the page's own.
    await picker.webContents.executeJavaScript("window.handledKeys = 0; window.addEventListener('keydown', () => (window.handledKeys += 1)); undefined");
    const keys = [["Left"], ["Up"], ["Left", ["shift"]], ["Up", ["shift", "alt"]]];
    for (const [key, modifiers] of keys) press(picker, key, modifiers);
    const handled = await until(async () => (await picker.webContents.executeJavaScript("window.handledKeys")) === keys.length || undefined);
    check("every key pressed on the overlay reaches it", handled === true, undefined);
    const drawn = await picker.webContents.executeJavaScript("(() => { const { left, top, width, height } = document.getElementById('area').getBoundingClientRect(); return { x: left, y: top, width, height }; })()");
    press(picker, "Return");
    const picked = await drawing;
    const [area] = picked.collection?.items ?? [];
    const inwards = (low, size) => Math.floor((low + size) * scaleFactor + 1e-6) - Math.ceil(low * scaleFactor - 1e-6);
    check("an area drawn with the keyboard is captured where it was drawn", area?.region.width === inwards(drawn.x, drawn.width) && area.region.height === inwards(drawn.y, drawn.height) && area.region.rect.x === Math.ceil(drawn.x * scaleFactor - 1e-6), { drawn, picked });

    const stopping = call("pickRegion");
    const open = await until(pickerOpen);
    press(open, "Escape");
    const stopped = await stopping;
    check("Escape stops an area being drawn and nothing is kept", stopped.refused === "STOPPED" && window.isVisible(), stopped);

    const held = (await call("items")).collection.items.filter((entry) => entry.kind === "region");
    const attach = await call("attach", held[0].handle);
    check("a picture is not handed to a message without permission to keep and send it", attach.refused === "GRANT_MISSING", attach);
    await call("setGrant", "capture", false);
    const gone = await call("preview", held[0].handle);
    const left = (await call("items")).collection.items;
    check("turning pictures off forgets the pictures and keeps the text", gone.refused === "HANDLE_UNKNOWN" && left.some((entry) => entry.kind === "text"), { gone, left });
    await call("setGrant", "read", false);
    const off = (await call("status")).status;
    check("turning reading off frees the summon key and forgets the rest", off.shortcut.registered === false && (await call("items")).collection.items.length === 0, off);
  } finally {
    stop();
    context.stop();
  }
  return checks;
}

/** Wait for something that happens in another process or window, for at most five seconds. */
async function until(look) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const found = await look();
    if (found !== undefined && found !== null) return found;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return undefined;
}
