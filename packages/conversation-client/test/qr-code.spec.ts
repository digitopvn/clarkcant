import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { penalty, qrModules, qrPath } from "../src/qr-code.ts";

/**
 * A QR code either reads or it does not, and nothing in this project reads one. So the pictures here were drawn by another
 * implementation (python-qrcode, same size, level and mask) and must be the same module for module; a phone's reader
 * was tried on them once as well.
 */
const drawn = (text: string): string[] => (qrModules(text) ?? []).map((line) => line.map((dark) => (dark ? "1" : "0")).join(""));
const digest = (rows: readonly string[]): string => createHash("sha256").update(rows.join("\n")).digest("hex").slice(0, 24);
const LINK = `https://clark.example.test/#${"Clark-0123456789-".repeat(30)}`;

describe("a QR code", () => {
  it("is the picture another encoder draws for the same text", () => {
    expect(drawn("Clark")).toEqual([
      "111111100000101111111",
      "100000100100101000001",
      "101110101100001011101",
      "101110101100001011101",
      "101110101010101011101",
      "100000101011001000001",
      "111111101010101111111",
      "000000001010000000000",
      "101111100011001111100",
      "000101011101111001001",
      "000010100100101100110",
      "111101001101111001111",
      "001010101100100100000",
      "000000001000100100100",
      "111111100001010011110",
      "100000101110000111110",
      "101110101001010011010",
      "101110101001111100100",
      "101110101010101100000",
      "100000100001111011100",
      "111111101100100110010",
    ]);
  });

  it.each([
    // Characters, version, digest. The versions cross every change in the layout: alignment marks, the version's own bits from
    // 7 on, a longer length field from 10 on, and blocks of two sizes.
    [26, 2, "54e7a359ab0d787f24627066"],
    [70, 5, "971d4db16e66bc8f50a4f394"],
    [84, 5, "51e7094b7148a977cb26749d"],
    [120, 7, "c2e27bba1785d9c40e315d73"],
    [200, 10, "e8f312bd88d283a3c81d9ae2"],
    [300, 13, "7ac1aaef7ae9d4aac4980362"],
    [412, 15, "83b926f75c22eba4bda05e26"],
  ])("is the same picture for a link of %i characters", (length, version, expected) => {
    const rows = drawn(LINK.slice(0, length));
    expect(rows).toHaveLength(version * 4 + 17);
    expect(digest(rows)).toBe(expected);
  });

  it("counts bytes, not letters", () => {
    const rows = drawn("Xin chào, tôi là Clark");
    expect(rows).toHaveLength(25);
    expect(digest(rows)).toBe("12a23a7cbe5a864faacb353f");
  });

  it("is not drawn for a text too long to fit, instead of being drawn cut short", () => {
    expect(qrModules(LINK.slice(0, 412))).toBeDefined();
    expect(qrModules(LINK.slice(0, 413))).toBeUndefined();
  });

  it("scores a picture by the standard's four rules", () => {
    const flat = Array.from({ length: 6 }, () => Array.from({ length: 6 }, () => false));
    // Twelve runs of six (4 each), twenty-five plain squares (3 each), and as far from half dark as a picture gets.
    expect(penalty(flat)).toBe(12 * 4 + 25 * 3 + 100);
    expect(penalty([[true, false], [false, true]])).toBe(0);
  });

  it("fills exactly the dark modules", () => {
    const modules = [
      [true, true, false],
      [false, false, true],
      [true, false, true],
    ];
    expect(qrPath(modules)).toBe("M0 0h2v1h-2zM2 1h1v1h-1zM0 2h1v1h-1zM2 2h1v1h-1z");
  });
});
