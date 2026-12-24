/**
 * A QR code for a short piece of text, drawn on this device.
 *
 * The one thing shown this way is a sign-in link, which is a secret: it must not go to a service that draws pictures, and
 * no package that draws them is among the ones this project already trusts. So this is the small part of ISO/IEC 18004 that
 * a link needs: bytes, error correction level M (a seventh of the picture can be unreadable), and sizes up to version 15,
 * which holds 412 bytes.
 */

/** Per version from 1: error-correction codewords in each block, and how many blocks there are, at level M. */
const EC_PER_BLOCK = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24];
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10];

/** Black where `true`, by row and column. Undefined when the text does not fit. */
export function qrModules(text: string): boolean[][] | undefined {
  const bytes = new TextEncoder().encode(text);
  for (let version = 1; version <= BLOCKS.length; version += 1) {
    const capacity = dataCodewords(version);
    if (4 + lengthBits(version) + bytes.length * 8 <= capacity * 8) return draw(version, codewords(version, capacity, bytes));
  }
  return undefined;
}

const lengthBits = (version: number): number => (version < 10 ? 8 : 16);
const dataCodewords = (version: number): number => Math.floor(rawModules(version) / 8) - (EC_PER_BLOCK[version - 1] ?? 0) * (BLOCKS[version - 1] ?? 0);

/** Modules left for data and error correction once everything a reader finds its way by is drawn. */
function rawModules(version: number): number {
  let modules = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const align = Math.floor(version / 7) + 2;
    modules -= (25 * align - 10) * align - 55;
    if (version >= 7) modules -= 36;
  }
  return modules;
}

/* ------------------------------------------------------------------ *
 * The bytes, and what lets a reader repair them
 * ------------------------------------------------------------------ */

function codewords(version: number, capacity: number, bytes: Uint8Array): number[] {
  const bits: number[] = [];
  const push = (value: number, length: number): void => {
    for (let bit = length - 1; bit >= 0; bit -= 1) bits.push((value >>> bit) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, lengthBits(version));
  for (const byte of bytes) push(byte, 8);
  push(0, Math.min(4, capacity * 8 - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  const data: number[] = [];
  for (let at = 0; at < bits.length; at += 8) data.push(bits.slice(at, at + 8).reduce((byte, bit) => (byte << 1) | bit, 0));
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);

  // Split into blocks of nearly one size, the shorter ones first, and sent one codeword of each in turn.
  const count = BLOCKS[version - 1] ?? 1;
  const correction = EC_PER_BLOCK[version - 1] ?? 0;
  const short = Math.floor(capacity / count);
  const divisor = generator(correction);
  const blocks: number[][] = [];
  for (let block = 0, at = 0; block < count; block += 1) {
    const length = short + (block < count - (capacity % count) ? 0 : 1);
    blocks.push(data.slice(at, at + length));
    at += length;
  }
  const repairs = blocks.map((block) => remainder(block, divisor));
  const across = (rows: number[][], length: number): number[] =>
    Array.from({ length }, (_, at) => rows.flatMap((row) => (at < row.length ? [row[at] ?? 0] : []))).flat();
  return [...across(blocks, short + 1), ...across(repairs, correction)];
}

/** Multiplication in the field the error correction works in, GF(2^8) over 0x11D. */
function times(left: number, right: number): number {
  let product = 0;
  for (let bit = 7; bit >= 0; bit -= 1) {
    product = (product << 1) ^ ((product >>> 7) * 0x11d);
    product ^= ((right >>> bit) & 1) * left;
  }
  return product;
}

function generator(degree: number): number[] {
  const result = [...Array.from({ length: degree - 1 }, () => 0), 1];
  let root = 1;
  for (let round = 0; round < degree; round += 1) {
    for (let at = 0; at < degree; at += 1) result[at] = times(result[at] ?? 0, root) ^ (result[at + 1] ?? 0);
    root = times(root, 2);
  }
  return result;
}

function remainder(data: readonly number[], divisor: readonly number[]): number[] {
  const result = divisor.map(() => 0);
  for (const byte of data) {
    const factor = byte ^ (result.shift() ?? 0);
    result.push(0);
    divisor.forEach((coefficient, at) => {
      result[at] = (result[at] ?? 0) ^ times(coefficient, factor);
    });
  }
  return result;
}

/* ------------------------------------------------------------------ *
 * The picture
 * ------------------------------------------------------------------ */

const MASKS: readonly ((row: number, column: number) => boolean)[] = [
  (row, column) => (row + column) % 2 === 0,
  (row) => row % 2 === 0,
  (_row, column) => column % 3 === 0,
  (row, column) => (row + column) % 3 === 0,
  (row, column) => (Math.floor(row / 2) + Math.floor(column / 3)) % 2 === 0,
  (row, column) => ((row * column) % 2) + ((row * column) % 3) === 0,
  (row, column) => (((row * column) % 2) + ((row * column) % 3)) % 2 === 0,
  (row, column) => (((row + column) % 2) + ((row * column) % 3)) % 2 === 0,
];

function draw(version: number, words: readonly number[]): boolean[][] {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => Array.from({ length: size }, () => false));
  const fixed = Array.from({ length: size }, () => Array.from({ length: size }, () => false));
  const set = (row: number, column: number, dark: boolean): void => {
    if (row < 0 || column < 0 || row >= size || column >= size) return;
    (modules[row] ?? [])[column] = dark;
    (fixed[row] ?? [])[column] = true;
  };

  for (let at = 0; at < size; at += 1) {
    set(6, at, at % 2 === 0);
    set(at, 6, at % 2 === 0);
  }
  for (const [row, column] of [[3, 3], [3, size - 4], [size - 4, 3]] as const) {
    for (let down = -4; down <= 4; down += 1) {
      for (let right = -4; right <= 4; right += 1) {
        const ring = Math.max(Math.abs(down), Math.abs(right));
        set(row + down, column + right, ring !== 2 && ring !== 4);
      }
    }
  }
  const centres = alignment(version, size);
  const last = centres.length - 1;
  centres.forEach((row, i) => {
    centres.forEach((column, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
      for (let down = -2; down <= 2; down += 1) {
        for (let right = -2; right <= 2; right += 1) set(row + down, column + right, Math.max(Math.abs(down), Math.abs(right)) !== 1);
      }
    });
  });
  if (version >= 7) {
    let rest = version;
    for (let round = 0; round < 12; round += 1) rest = (rest << 1) ^ ((rest >>> 11) * 0x1f25);
    const bits = (version << 12) | rest;
    for (let bit = 0; bit < 18; bit += 1) {
      const dark = ((bits >>> bit) & 1) === 1;
      set(Math.floor(bit / 3), size - 11 + (bit % 3), dark);
      set(size - 11 + (bit % 3), Math.floor(bit / 3), dark);
    }
  }
  const format = (mask: number): void => {
    // Level M is written as 00, so the five bits are the mask's number alone.
    let rest = mask;
    for (let round = 0; round < 10; round += 1) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
    const bits = ((mask << 10) | rest) ^ 0x5412;
    const dark = (bit: number): boolean => ((bits >>> bit) & 1) === 1;
    for (let bit = 0; bit <= 5; bit += 1) set(bit, 8, dark(bit));
    set(7, 8, dark(6));
    set(8, 8, dark(7));
    set(8, 7, dark(8));
    for (let bit = 9; bit < 15; bit += 1) set(8, 14 - bit, dark(bit));
    for (let bit = 0; bit < 8; bit += 1) set(8, size - 1 - bit, dark(bit));
    for (let bit = 8; bit < 15; bit += 1) set(size - 15 + bit, 8, dark(bit));
    set(size - 8, 8, true);
  };
  format(0);

  // The words go in from the bottom right, two columns at a time, up and down in turn, around everything fixed.
  let at = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const row = ((right + 1) & 2) === 0 ? size - 1 - step : step;
      for (const column of [right, right - 1]) {
        if (fixed[row]?.[column] === true) continue;
        (modules[row] ?? [])[column] = (((words[at >>> 3] ?? 0) >>> (7 - (at & 7))) & 1) === 1;
        at += 1;
      }
    }
  }

  const masked = (mask: number): boolean[][] => {
    format(mask);
    return modules.map((line, row) => line.map((dark, column) => dark !== (fixed[row]?.[column] !== true && MASKS[mask]?.(row, column) === true)));
  };
  return MASKS.map((_, mask) => masked(mask)).reduce((best, next) => (penalty(next) < penalty(best) ? next : best));
}

function alignment(version: number, size: number): number[] {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const step = Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
  return [6, ...Array.from({ length: count - 1 }, (_, at) => size - 7 - at * step).reverse()];
}

/** How hard a picture is to read, by the standard's four rules: the mask that scores lowest is the one drawn. */
export function penalty(modules: readonly (readonly boolean[])[]): number {
  const size = modules.length;
  const columns = modules.map((_, column) => modules.map((line) => line[column] === true));
  let score = 0;
  for (const line of [...modules, ...columns]) {
    let run = 1;
    for (let at = 1; at <= size; at += 1) {
      if (at < size && line[at] === line[at - 1]) {
        run += 1;
        continue;
      }
      if (run >= 5) score += run - 2;
      run = 1;
    }
    const drawn = line.map((dark) => (dark ? "1" : "0")).join("");
    for (let from = 0; from + 11 <= size; from += 1) {
      const part = drawn.slice(from, from + 11);
      if (part === "10111010000" || part === "00001011101") score += 40;
    }
  }
  let dark = 0;
  modules.forEach((line, row) => {
    line.forEach((module, column) => {
      if (module) dark += 1;
      const below = modules[row + 1];
      if (below !== undefined && column + 1 < size && module === line[column + 1] && module === below[column] && module === below[column + 1]) score += 3;
    });
  });
  return score + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
}

/** One SVG path that fills every dark module, for a picture `size` modules wide. */
export function qrPath(modules: readonly (readonly boolean[])[]): string {
  return modules
    .flatMap((line, row) => {
      const parts: string[] = [];
      for (let column = 0; column < line.length; column += 1) {
        if (line[column] !== true) continue;
        let width = 1;
        while (line[column + width] === true) width += 1;
        parts.push(`M${String(column)} ${String(row)}h${String(width)}v1h-${String(width)}z`);
        column += width;
      }
      return parts;
    })
    .join("");
}
