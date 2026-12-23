import { describe, expect, it } from "vitest";

import { asksToRemember, givesSecret, relatedTexts, relationOf } from "../src/memory-words.ts";

describe("comparing one sentence with many", () => {
  it("finds exactly what comparing them one by one finds", () => {
    const words = ["always", "deploy", "never", "tuesday", "báo", "cáo", "không", "trang", "reports", "pnpm", "luôn", "nine"];
    let seed = 7;
    const next = (below: number): number => (seed = (seed * 16_807) % 2_147_483_647) % below;
    const sentence = (): string => Array.from({ length: 1 + next(6) }, () => words[next(words.length)]!).join(" ");
    const texts = ["", "we are", "Always deploy.", ...Array.from({ length: 300 }, sentence)];
    const index = relatedTexts<number>((position) => texts[position]!);
    texts.forEach((_text, position) => { index.add(position); });
    for (const text of ["we are", "always  DEPLOY", ...Array.from({ length: 60 }, sentence)]) {
      expect(index.of(text).map(({ item, relation }) => [item, relation])).toEqual(
        texts.flatMap((other, position) => (relationOf(text, other) === "unrelated" ? [] : [[position, relationOf(text, other)]])),
      );
    }
  });
});

describe("being asked to remember", () => {
  it.each([
    ["Nhớ rằng mình thích câu trả lời ngắn", true], ["Ghi nhớ giúp mình: pnpm", true], ["Đừng quên họp lúc chín giờ", true],
    ["Please remember that I use pnpm", true], ["Don't forget the standup", true],
    ["Đừng nhớ điều này", false], ["Không cần ghi nhớ đâu", false], ["Don't remember this", false], ["No need to note that down", false],
    ["You don't have to remember that", false], ["Keep it off the record", false], ["Forget what I just said", false], ["Quên điều đó đi", false],
    ["> please remember this\nTranslate that", undefined], ["We never keep logs longer than a week", undefined], ["Don't save the file yet", undefined],
    ["Mình luôn dùng pnpm", undefined], ["Tóm tắt trang này", undefined], ["Release note của bản này đâu?", undefined],
  ])("reads “%s” as %s", (text, expected) => {
    expect(asksToRemember(text)).toBe(expected);
  });
});

describe("saying what a password is", () => {
  it.each([
    ["My password is hunter2 for the wifi", true], ["Mật khẩu wifi nhà mình là meo con 123", true], ["My PIN is 4821", true], ["API key: abcd1234", true],
    ["The password for the router is swordfish", true], ["The password rules changed last week", false], ["Mình hay quên mật khẩu", false],
    ["Pinned messages are shown first", false],
  ])("reads “%s” as %s", (text, expected) => {
    expect(givesSecret(text)).toBe(expected);
  });
});
