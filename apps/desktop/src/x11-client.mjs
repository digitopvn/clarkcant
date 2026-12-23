/**
 * A read-only X11 client, just large enough to say which windows are where.
 *
 * Electron tells an app about its own windows and nothing about anybody else's, and the programs that would answer
 * (`xprop`, `xwininfo`, `xdotool`) are optional packages many desktops do not have. The questions asked here — the
 * window tree, a window's place, a few properties, who owns the selection, where the monitors are — are a handful of
 * fixed-size messages of the core protocol, so they are written out rather than taken as a dependency.
 *
 * Nothing here changes the server: no request in this file creates, moves, grabs, selects events or reads pixels or
 * selection content. Only a display on this machine is spoken to, over its local socket. A connection lives for one
 * look and is closed.
 */

import { readFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { homedir, hostname } from "node:os";
import { join } from "node:path";

/** How long one look at the server may take, connection included. */
const LOOK_TIMEOUT_MS = 1_500;

/** The largest reply accepted, in bytes. A window tree or a title is far below it. */
const MAX_REPLY_BYTES = 1024 * 1024;

const FAMILY_LOCAL = 256;
const FAMILY_WILD = 65535;

const pad4 = (length) => (length + 3) & ~3;

/** `:1`, `:1.0` or `unix:1` as its display and screen numbers. A display on another machine is not one. */
export function parseLocalDisplay(value) {
  const match = /^(?:unix)?:(\d{1,5})(?:\.(\d{1,3}))?$/.exec(typeof value === "string" ? value : "");
  return match === null ? undefined : { display: Number(match[1]), screen: Number(match[2] ?? 0) };
}

/**
 * The cookie an `.Xauthority` file holds for a display on this machine.
 *
 * @param {Buffer} bytes
 * @param {number} display
 * @param {string} host
 */
export function cookieFor(bytes, display, host) {
  let at = 0;
  let fallback;
  const field = () => {
    if (at + 2 > bytes.length) return undefined;
    const length = bytes.readUInt16BE(at);
    const value = bytes.subarray(at + 2, at + 2 + length);
    at += 2 + length;
    return value.length === length ? value : undefined;
  };
  while (at + 2 <= bytes.length) {
    const family = bytes.readUInt16BE(at);
    at += 2;
    const [address, number, name, data] = [field(), field(), field(), field()];
    if (address === undefined || number === undefined || name === undefined || data === undefined) break;
    if (name.toString("latin1") !== "MIT-MAGIC-COOKIE-1") continue;
    // An entry with no number is for every display.
    if (number.length > 0 && number.toString("latin1") !== String(display)) continue;
    if (family === FAMILY_WILD || (family === FAMILY_LOCAL && address.toString("latin1") === host)) return data;
    if (family === FAMILY_LOCAL) fallback ??= data;
  }
  return fallback;
}

/**
 * Connect to the display in `env.DISPLAY` and hand `look` the questions it may ask. Rejects when there is no local
 * display, the server refuses, or the whole look takes too long; the socket is closed either way.
 *
 * @template T
 * @param {{ DISPLAY?: string | undefined, XAUTHORITY?: string | undefined }} env
 * @param {(x: X11Look) => Promise<T>} look
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<T>}
 */
export async function withX11(env, look, options = {}) {
  const target = parseLocalDisplay(env.DISPLAY);
  if (target === undefined) throw new Error("DISPLAY does not name a display on this machine");
  const authority = env.XAUTHORITY ?? join(homedir(), ".Xauthority");
  const cookie = await readFile(authority).then((bytes) => cookieFor(bytes, target.display, hostname()), () => undefined);

  const socket = createConnection({ path: `/tmp/.X11-unix/X${target.display}` });
  let timer;
  try {
    return await Promise.race([
      openLook(socket, cookie, target.screen).then(look),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("the X server did not answer in time")), options.timeoutMs ?? LOOK_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}

/** @typedef {Awaited<ReturnType<typeof openLook>>} X11Look */

/** @param {import("node:net").Socket} socket @param {Buffer | undefined} cookie @param {number} screenIndex */
async function openLook(socket, cookie, screenIndex) {
  /** Replies by sequence number. The server answers in order, so this only ever holds what is in flight. */
  const waiting = new Map();
  let received = Buffer.alloc(0);
  let failure;
  let sequence = 0;
  let setup;
  const fail = (cause) => {
    failure ??= cause instanceof Error ? cause : new Error(String(cause));
    setup?.reject(failure);
    for (const { reject } of waiting.values()) reject(failure);
    waiting.clear();
  };

  socket.on("error", fail);
  socket.on("close", () => fail(new Error("the X server closed the connection")));
  socket.on("data", (chunk) => {
    received = Buffer.concat([received, chunk]);
    if (setup !== undefined) {
      if (received.length < 8) return;
      const size = 8 + received.readUInt16LE(6) * 4;
      if (received.length < size) return;
      const { resolve, reject } = setup;
      setup = undefined;
      const reply = received.subarray(0, size);
      received = received.subarray(size);
      if (reply[0] === 1) resolve(reply);
      else reject(new Error("the X server refused the connection"));
    }
    while (received.length >= 32) {
      const kind = received[0];
      const extra = kind === 1 ? received.readUInt32LE(4) * 4 : 0;
      if (extra > MAX_REPLY_BYTES) return fail(new Error("the X server sent more than expected"));
      if (received.length < 32 + extra) return;
      const message = received.subarray(0, 32 + extra);
      received = received.subarray(32 + extra);
      if (kind !== 0 && kind !== 1) continue;
      const number = message.readUInt16LE(2);
      const request = waiting.get(number);
      waiting.delete(number);
      // An error is an answer: the window closed between two questions, or the extension is older than the question.
      request?.resolve(kind === 1 ? message : undefined);
    }
  });

  const hello = new Promise((resolve, reject) => {
    setup = { resolve, reject };
  });
  const name = cookie === undefined ? Buffer.alloc(0) : Buffer.from("MIT-MAGIC-COOKIE-1", "latin1");
  const data = cookie ?? Buffer.alloc(0);
  const greeting = Buffer.alloc(12 + pad4(name.length) + pad4(data.length));
  greeting.write("l", 0, "latin1");
  greeting.writeUInt16LE(11, 2);
  greeting.writeUInt16LE(name.length, 6);
  greeting.writeUInt16LE(data.length, 8);
  name.copy(greeting, 12);
  data.copy(greeting, 12 + pad4(name.length));
  socket.write(greeting);
  const { root, idMask } = readSetup(/** @type {Buffer} */ (await hello), screenIndex);

  /**
   * One request. `body` is what follows its four-byte header; the answer is the reply, or nothing for an error.
   *
   * @param {number} opcode @param {number} detail @param {Buffer} body @returns {Promise<Buffer | undefined>}
   */
  const ask = (opcode, detail, body) => {
    if (failure !== undefined) return Promise.reject(failure);
    const message = Buffer.alloc(4 + pad4(body.length));
    message[0] = opcode;
    message[1] = detail;
    message.writeUInt16LE(message.length / 4, 2);
    body.copy(message, 4);
    sequence = (sequence + 1) & 0xffff;
    const answer = new Promise((resolve, reject) => waiting.set(sequence, { resolve, reject }));
    socket.write(message);
    return /** @type {Promise<Buffer | undefined>} */ (answer);
  };
  const words = (...values) => {
    const body = Buffer.alloc(values.length * 4);
    values.forEach((value, index) => body.writeUInt32LE(value >>> 0, index * 4));
    return body;
  };
  const named = (text) => {
    const bytes = Buffer.from(text, "latin1");
    const body = Buffer.alloc(4 + pad4(bytes.length));
    body.writeUInt16LE(bytes.length, 0);
    bytes.copy(body, 4);
    return body;
  };

  const atoms = new Map();
  /** An atom's number, or 0 when no client on this server ever named it. */
  const atom = (text) => {
    let known = atoms.get(text);
    if (known === undefined) {
      known = ask(16, 1, named(text)).then((reply) => reply?.readUInt32LE(8) ?? 0);
      atoms.set(text, known);
    }
    return known;
  };

  /** A property's bytes, at most 4 KiB, or nothing when the window has none by that name. */
  const property = async (window, text) => {
    const number = await atom(text);
    if (number === 0) return undefined;
    const reply = await ask(20, 0, words(window, number, 0, 0, 1024));
    if (reply === undefined) return undefined;
    const format = reply[1];
    const size = (reply.readUInt32LE(16) * format) / 8;
    return format === 0 ? undefined : { format, value: reply.subarray(32, 32 + size) };
  };

  return {
    root,
    /** The connection that made a resource: ids from one client share everything outside the mask. */
    clientOf: (id) => (id & ~idMask) >>> 0,
    /** The server's own resources carry no client number, or the server bit. */
    serverOwned: (id) => (id & ~idMask) >>> 0 === 0 || (id & 0x40000000) !== 0,
    property,
    /** The first window or number a property holds. */
    number: async (window, text) => {
      const found = await property(window, text);
      return found !== undefined && found.format === 32 && found.value.length >= 4 ? found.value.readUInt32LE(0) : undefined;
    },
    /** A window's children, bottom to top. */
    children: async (window) => {
      const reply = await ask(15, 0, words(window));
      if (reply === undefined) return [];
      return Array.from({ length: reply.readUInt16LE(16) }, (_, index) => reply.readUInt32LE(32 + index * 4));
    },
    /** Whether a window draws something and is on screen. */
    visible: async (window) => {
      const reply = await ask(3, 0, words(window));
      return reply !== undefined && reply.readUInt16LE(12) === 1 && reply[26] === 2;
    },
    /** A window's drawn area on the screen, and the border around it. */
    place: async (window) => {
      const [geometry, origin] = await Promise.all([ask(14, 0, words(window)), ask(40, 0, words(window, root, 0))]);
      if (geometry === undefined || origin === undefined) return undefined;
      return {
        x: origin.readInt16LE(12),
        y: origin.readInt16LE(14),
        width: geometry.readUInt16LE(16),
        height: geometry.readUInt16LE(18),
        border: geometry.readUInt16LE(20),
      };
    },
    /** The window that owns a selection, or 0. Who, never what. */
    selectionOwner: async (text) => {
      const number = await atom(text);
      if (number === 0) return 0;
      return (await ask(23, 0, words(number)))?.readUInt32LE(8) ?? 0;
    },
    /** The monitors in screen pixels. A server without RandR 1.5 has one: its whole screen. */
    monitors: async () => {
      const whole = await ask(14, 0, words(root));
      const screen = whole === undefined
        ? []
        : [{ x: 0, y: 0, width: whole.readUInt16LE(16), height: whole.readUInt16LE(18) }];
      const extension = await ask(98, 0, named("RANDR"));
      if (extension === undefined || extension[8] !== 1) return screen;
      const major = extension[9];
      await ask(major, 0, words(1, 5));
      const reply = await ask(major, 42, words(root, 1));
      if (reply === undefined) return screen;
      const found = [];
      let at = 32;
      for (let index = 0; index < reply.readUInt32LE(12) && at + 24 <= reply.length; index += 1) {
        found.push({ x: reply.readInt16LE(at + 8), y: reply.readInt16LE(at + 10), width: reply.readUInt16LE(at + 12), height: reply.readUInt16LE(at + 14) });
        at += 24 + reply.readUInt16LE(at + 6) * 4;
      }
      return found.length === 0 ? screen : found;
    },
  };
}

/** The chosen screen's root window, and the bits of an id that a client numbers itself. @param {Buffer} reply @param {number} index */
function readSetup(reply, index) {
  const idMask = reply.readUInt32LE(16);
  let at = 40 + pad4(reply.readUInt16LE(24)) + reply[29] * 8;
  for (let screen = 0; screen < reply[28]; screen += 1) {
    const root = reply.readUInt32LE(at);
    if (screen === index) return { root, idMask };
    const depths = reply[at + 39];
    at += 40;
    for (let depth = 0; depth < depths; depth += 1) at += 8 + reply.readUInt16LE(at + 2) * 24;
  }
  throw new Error("the X server has no such screen");
}
