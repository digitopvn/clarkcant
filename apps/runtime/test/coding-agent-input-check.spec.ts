import { ATTACHMENT_LIMITS, dataClassOfText } from "@clarkcant/contracts";
import { describe, expect, it } from "vitest";

import { contentRefusal } from "../src/coding-agents/inputs.ts";
import { startTexts } from "../src/coding-agents/start-texts.ts";
import { TEXT_PIECE, textPieces } from "../src/text-pieces.ts";

// Built here, so that no key-shaped text stands in the repository.
const KEY = "sk-ant-" + "api03-" + "A1b2C3d4".repeat(10);
const PEM = `-----BEGIN PRIVATE ${"KEY-----"}\n${`${"MIIEvQ1b".repeat(8)}\n`.repeat(50)}-----END PRIVATE ${"KEY-----"}`;
const mayBeSent = (text: string): boolean => dataClassOfText(text) !== "secret";
const never = new AbortController().signal;
const check = (bytes: Uint8Array, label = "notes.txt") => contentRefusal({ label, name: label, bytes }, mayBeSent, never);
const filler = (length: number, mark = " "): string => `plain${mark}words${mark}`.repeat(Math.ceil(length / 12)).slice(0, length);

describe("a text that is to be handed to a coding agent", () => {
  it("is looked through to its end", async () => {
    expect(await check(Buffer.from(filler(3 * TEXT_PIECE.bytes)))).toBeUndefined();
    expect(await check(Buffer.from(`${filler(3 * TEXT_PIECE.bytes)}\n${KEY}`))).toBe("SECRET");
  });

  it.each([["words", " "], ["one unbroken line", "."]])("shows a key wherever it lies across a cut, in %s", async (_, mark) => {
    for (const secret of [KEY, PEM]) {
      for (const before of [0, 1, 20, secret.length - 1, secret.length]) {
        const text = `${filler(TEXT_PIECE.bytes - before - 1, mark)} ${secret} ${filler(1_000, mark)}`;
        expect(await check(Buffer.from(text)), `${String(before)} characters before the cut`).toBe("SECRET");
      }
    }
  });

  it("is not taken for a key where a word was cut in two", async () => {
    // From “sk-” on, this is what a key looks like, and so is a call without its brackets. Neither whole is one.
    const word = `task-${"list0item1part2".repeat(2)}`;
    const call = "password = readTheStoredValueNow";
    expect([word, `${call}()`].map(mayBeSent)).toEqual([true, true]);
    expect([word.slice(2), call].map(mayBeSent)).toEqual([false, false]);
    const { bytes, overlap } = TEXT_PIECE;
    expect(await check(Buffer.from(`${filler(bytes - overlap - 3)}\n${`${word}\n`.repeat(10_000)}`))).toBeUndefined();
    expect(await check(Buffer.from(`${filler(bytes - call.length - 1)}\n${call}()\n${filler(bytes)}`))).toBeUndefined();
  });

  it("is read as it is written, with accents across a cut or in the two-byte form some Windows programs save", async () => {
    const vietnamese = "Khóa của người dùng ở đây. ".repeat(20_000);
    const pieces = [...textPieces(Buffer.from(vietnamese))];
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.join("")).not.toContain("\uFFFD");
    expect(await check(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`password = "${KEY}"`, "utf16le")]))).toBe("SECRET");
  });

  it("is a text also with empty bytes in it: a log that was cut short, or two-byte text without its mark", async () => {
    const line = `Khóa nằm ở đây, trong tệp cấu hình này: ${KEY}\n`;
    expect(await check(Buffer.concat([Buffer.alloc(4_096), Buffer.from(line)]))).toBe("SECRET");
    expect(await check(Buffer.concat([Buffer.from(filler(1_000)), Buffer.alloc(1), Buffer.from(line)]))).toBe("SECRET");
    expect(await check(Buffer.from(line, "utf16le"))).toBe("SECRET");
    expect(await check(Buffer.from(line, "utf16le").swap16())).toBe("SECRET");
    // A character cut in two where the first look ends does not make it something else.
    expect(await check(Buffer.concat([Buffer.alloc(1), Buffer.from("ở".repeat(TEXT_PIECE.bytes)), Buffer.from(line)]))).toBe("SECRET");
  });

  it("lets other work go on between the pieces, and stops when the run is stopped", async () => {
    const long = Buffer.from(filler(8 * TEXT_PIECE.bytes));
    let turns = 0;
    let reading = true;
    const other = (): void => { turns += 1; if (reading) setImmediate(other); };
    setImmediate(other);
    await check(long);
    reading = false;
    expect(turns).toBeGreaterThanOrEqual(7);

    const stopped = new AbortController();
    let read = 0;
    await contentRefusal({ label: "a", name: "a", bytes: long }, () => { read += 1; if (read === 3) stopped.abort(); return true; }, stopped.signal);
    expect(read).toBe(3);
  });

  it("is refused, and said to be too large, when it is longer than can be read", async () => {
    const tooLong = Buffer.alloc(ATTACHMENT_LIMITS.maxBytes + 1, "a ");
    let read = 0;
    expect(await contentRefusal({ label: "dump.sql", name: "dump.sql", bytes: tooLong }, () => { read += 1; return true; }, never)).toBe("TOO_LARGE");
    // Its name only.
    expect(read).toBe(1);
    expect(startTexts("en").input({ label: "dump.sql", why: "TOO_LARGE" }, "Codex")).toMatch(/“dump\.sql” is too large to be checked.*25 MB.*nothing was started/u);
    expect(startTexts("vi").input({ label: "dump.sql", why: "TOO_LARGE" }, "Codex")).toMatch(/“dump\.sql” quá lớn để kiểm tra.*25 MB.*chưa bắt đầu gì/u);
  });

  it("is told apart from a picture, which is judged by its name", async () => {
    const picture = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]), Buffer.from(KEY)]);
    expect(await check(picture, "shot.png")).toBeUndefined();
    expect(await check(picture, `${KEY}.png`)).toBe("SECRET");
  });
});
