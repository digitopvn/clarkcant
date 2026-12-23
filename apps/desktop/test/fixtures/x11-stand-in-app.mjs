/**
 * Another app on an X11 display, for checks that need one: windows whose every pixel is known, that can be moved, covered
 * and closed, selected text, and real key presses through the server's own test extension.
 *
 * A separate process on purpose. It has its own connection to the server, as any other app has, and it answers a request
 * for its selected text while Electron's main process is blocked waiting for that very answer.
 *
 * Runs as a child with an IPC channel. Each message is `{ id, call, args }` and is answered with `{ id, result }`.
 */

import { readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir, hostname } from "node:os";
import { join } from "node:path";

import { cookieFor, parseLocalDisplay } from "../../src/x11-client.mjs";
import { patternPixel } from "./x11-stand-in-pattern.mjs";

const pad4 = (length) => (length + 3) & ~3;
const EXPOSURE = 0x8000;
const { display } = parseLocalDisplay(process.env.DISPLAY);

function cookie() {
  try {
    return cookieFor(readFileSync(process.env.XAUTHORITY ?? join(homedir(), ".Xauthority")), display, hostname()) ?? Buffer.alloc(0);
  } catch {
    return Buffer.alloc(0);
  }
}

const socket = createConnection({ path: `/tmp/.X11-unix/X${display}` });
socket.on("error", (cause) => {
  process.stderr.write(`stand-in app: ${cause.message}\n`);
  process.exit(1);
});

let received = Buffer.alloc(0);
let onSetup;
let sequence = 0;
const waiting = new Map();
const windows = new Map();
const atoms = new Map();
let selectedText = "";

socket.on("data", (chunk) => {
  received = Buffer.concat([received, chunk]);
  if (onSetup !== undefined) {
    if (received.length < 8 || received.length < 8 + received.readUInt16LE(6) * 4) return;
    const size = 8 + received.readUInt16LE(6) * 4;
    const setup = received.subarray(0, size);
    received = received.subarray(size);
    const done = onSetup;
    onSetup = undefined;
    done(setup);
  }
  while (received.length >= 32) {
    const extra = received[0] === 1 ? received.readUInt32LE(4) * 4 : 0;
    if (received.length < 32 + extra) return;
    const message = received.subarray(0, 32 + extra);
    received = received.subarray(32 + extra);
    if (message[0] === 1) {
      waiting.get(message.readUInt16LE(2))?.(message);
      waiting.delete(message.readUInt16LE(2));
    } else if (message[0] === 0) process.stderr.write(`stand-in app: X error ${message[1]} for request ${message[10]}\n`);
    else if ((message[0] & 0x7f) === 12) paint(message.readUInt32LE(4));
    else if ((message[0] & 0x7f) === 30) void answerSelection(message);
  }
});

function send(opcode, detail, body) {
  const message = Buffer.alloc(4 + pad4(body.length));
  message[0] = opcode;
  message[1] = detail;
  message.writeUInt16LE(message.length / 4, 2);
  body.copy(message, 4);
  sequence = (sequence + 1) & 0xffff;
  socket.write(message);
  return sequence;
}
const ask = (opcode, detail, body) => new Promise((resolve) => waiting.set(send(opcode, detail, body), resolve));
const words = (...values) => {
  const body = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => body.writeUInt32LE(value >>> 0, index * 4));
  return body;
};
const pair = (low, high) => ((low & 0xffff) | ((high & 0xffff) << 16)) >>> 0;
const named = (text) => {
  const body = Buffer.alloc(4 + pad4(text.length));
  body.writeUInt16LE(text.length, 0);
  body.write(text, 4, "latin1");
  return body;
};
const atom = async (text) => {
  if (!atoms.has(text)) atoms.set(text, (await ask(16, 0, named(text))).readUInt32LE(8));
  return atoms.get(text);
};
/** Wait until the server has done everything sent so far. */
const settled = () => ask(43, 0, Buffer.alloc(0));

async function setProperty(window, name, type, format, value) {
  const [property, kind] = [await atom(name), await atom(type)];
  send(18, 0, Buffer.concat([words(window, property, kind, format, (value.length * 8) / format), value]));
}

const greeting = (() => {
  const name = Buffer.from("MIT-MAGIC-COOKIE-1", "latin1");
  const data = cookie();
  const body = Buffer.alloc(12 + pad4(name.length) + pad4(data.length));
  body.write("l", 0, "latin1");
  body.writeUInt16LE(11, 2);
  body.writeUInt16LE(data.length === 0 ? 0 : name.length, 6);
  body.writeUInt16LE(data.length, 8);
  if (data.length > 0) {
    name.copy(body, 12);
    data.copy(body, 12 + pad4(name.length));
  }
  return data.length === 0 ? body.subarray(0, 12) : body;
})();
const setup = await new Promise((resolve) => {
  onSetup = resolve;
  socket.write(greeting);
});
if (setup[0] !== 1) throw new Error("the X server refused the stand-in app");
let nextId = setup.readUInt32LE(12);
const screenAt = 40 + pad4(setup.readUInt16LE(24)) + setup[29] * 8;
const root = setup.readUInt32LE(screenAt);
const depth = setup[screenAt + 38];
const newId = () => nextId++;
const gc = newId();
send(55, 0, words(gc, root, 0));

/** Draw the whole window again. The server keeps no copy of what another window covered. */
function paint(id) {
  const window = windows.get(id);
  if (window === undefined) return;
  const { width, height, seed } = window;
  const rows = Math.max(1, Math.floor(200_000 / (width * 4)));
  for (let top = 0; top < height; top += rows) {
    const count = Math.min(rows, height - top);
    const pixels = Buffer.alloc(width * count * 4);
    for (let y = 0; y < count; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const [red, green, blue] = patternPixel(x, top + y, seed);
        pixels.writeUInt32LE(((red << 16) | (green << 8) | blue) >>> 0, (y * width + x) * 4);
      }
    }
    send(72, 2, Buffer.concat([words(id, gc, pair(width, count), pair(0, top), depth << 8), pixels]));
  }
}

/** Hand over the selected text to whoever asked, as any app that has text selected does. */
async function answerSelection(event) {
  const [time, , requestor, selection, target, asked] = [4, 8, 12, 16, 20, 24].map((at) => event.readUInt32LE(at));
  const property = asked === 0 ? target : asked;
  const targets = await atom("TARGETS");
  const text = await atom("UTF8_STRING");
  let answered = property;
  if (target === targets) send(18, 0, Buffer.concat([words(requestor, property, 4, 32, 2), words(targets, text)]));
  else if (target === text) {
    const bytes = Buffer.from(selectedText, "utf8");
    send(18, 0, Buffer.concat([words(requestor, property, text, 8, bytes.length), bytes]));
  } else answered = 0;
  const notify = Buffer.alloc(32);
  notify[0] = 31;
  [time, requestor, selection, target, answered].forEach((value, index) => notify.writeUInt32LE(value, 4 + index * 4));
  send(25, 0, Buffer.concat([words(requestor, 0), notify]));
}

const calls = {
  async open({ x, y, width, height, title, app, seed = 0 }) {
    const id = newId();
    windows.set(id, { width, height, seed });
    send(1, depth, words(id, root, pair(x, y), pair(width, height), pair(0, 1), 0, 0x800, EXPOSURE));
    await setProperty(id, "WM_CLASS", "STRING", 8, Buffer.from(`${app.toLowerCase()}\0${app}\0`, "utf8"));
    await setProperty(id, "_NET_WM_NAME", "UTF8_STRING", 8, Buffer.from(title, "utf8"));
    // What a window manager writes on a window it manages. There is none here.
    await setProperty(id, "WM_STATE", "WM_STATE", 32, words(1, 0));
    send(8, 0, words(id));
    paint(id);
    await settled();
    return String(id);
  },
  /** Says which window is in front, as a window manager would. */
  async activate(id) {
    send(12, 0, words(Number(id), 0x40, 0));
    await setProperty(root, "_NET_ACTIVE_WINDOW", "WINDOW", 32, words(Number(id)));
    await settled();
  },
  async move(id, x, y) {
    send(12, 0, words(Number(id), 0x3, x, y));
    await settled();
  },
  async close(id) {
    windows.delete(Number(id));
    send(4, 0, words(Number(id)));
    await settled();
  },
  async select(id, text) {
    selectedText = text;
    send(22, 0, words(Number(id), 1, 0));
    await settled();
  },
  /**
   * Say that something on this display blends see-through windows. Nothing does: the picker's overlay is then opaque, but
   * it opens, takes input and goes away as it would on a composited desktop.
   */
  async claimCompositor(id) {
    send(22, 0, words(Number(id), await atom("_NET_WM_CM_S0"), 0));
    await settled();
  },
  /** Press keys together and let go, given their names as X11 key symbols. */
  async press(...symbols) {
    const extension = await ask(98, 0, named("XTEST"));
    if (extension[8] !== 1) throw new Error("this server has no XTEST");
    const [low, high] = [setup[34], setup[35]];
    const map = await ask(101, 0, Buffer.from([low, high - low + 1, 0, 0]));
    const perCode = map[1];
    const codeFor = (symbol) => {
      for (let index = 0; index < high - low + 1; index += 1) if (map.readUInt32LE(32 + index * perCode * 4) === symbol) return low + index;
      throw new Error(`no key for ${symbol}`);
    };
    const codes = symbols.map(codeFor);
    const fake = (type, code) => send(extension[9], 2, Buffer.concat([Buffer.from([type, code, 0, 0]), words(0, root, 0, 0, 0, 0, 0)]));
    codes.forEach((code) => fake(2, code));
    codes.reverse().forEach((code) => fake(3, code));
    await settled();
  },
};

process.on("message", async ({ id, call, args }) => {
  try {
    process.send({ id, result: await calls[call](...args) });
  } catch (cause) {
    process.send({ id, error: String(cause) });
  }
});
process.on("disconnect", () => process.exit(0));
process.send({ ready: true });
