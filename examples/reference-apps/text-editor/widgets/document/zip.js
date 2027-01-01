/*
 * A zip archive with every entry stored as it is, which is all a Word document needs and takes no compressor or library.
 * Names and contents are UTF-8. No entry is dated: the archive says what is in it, not when it was made.
 */

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export function concatBytes(parts) {
  const all = new Uint8Array(parts.reduce((length, part) => length + part.byteLength, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.byteLength;
  }
  return all;
}

/** A header of `[size in bytes, value]` fields, little end first. */
function record(fields) {
  const out = new Uint8Array(fields.reduce((length, [size]) => length + size, 0));
  const view = new DataView(out.buffer);
  let at = 0;
  for (const [size, value] of fields) {
    if (size === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value, true);
    at += size;
  }
  return out;
}

/** The first of January 1980, the earliest date the format holds. */
const DOS_DATE = 0x21;
/** Entry names are UTF-8. */
const UTF8_NAMES = 0x0800;

/** `entries` are `{ name, data }`, the data text or bytes. */
export function zipOf(entries) {
  const encoder = new globalThis.TextEncoder();
  const bytesOf = (data) => (typeof data === "string" ? encoder.encode(data) : data);
  const local = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const data = bytesOf(entry.data);
    const common = [[2, 20], [2, UTF8_NAMES], [2, 0], [2, 0], [2, DOS_DATE], [4, crc32(data)], [4, data.byteLength], [4, data.byteLength], [2, name.byteLength], [2, 0]];
    const header = record([[4, 0x04034b50], ...common]);
    local.push(header, name, data);
    central.push(record([[4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), name);
    offset += header.byteLength + name.byteLength + data.byteLength;
  }
  const directory = concatBytes(central);
  const end = record([[4, 0x06054b50], [2, 0], [2, 0], [2, entries.length], [2, entries.length], [4, directory.byteLength], [4, offset], [2, 0]]);
  return concatBytes([...local, directory, end]);
}
