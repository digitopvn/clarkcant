import { describe, expect, it } from "vitest";

import { writtenText } from "../src/written-values.ts";

/** Whether a value stands in what somebody wrote, in the way either language writes it. */

const holds = (text: string, value: string | number, type: "number" | "text" | "date" = typeof value === "number" ? "number" : "text", locale: "vi" | "en" = "vi") =>
  writtenText(text, locale, "2026-02-01T09:00:00.000Z").holds(value, type);

describe("finding a value in somebody's own words", () => {
  it.each([
    ["ngân sách 1.200.000 đồng", 1_200_000],
    ["a budget of 1,200,000 dong", 1_200_000],
    ["khoảng 1 200 000", 1_200_000],
    ["thuê nhà 12 triệu", 12_000_000],
    ["thuê nhà 12tr/tháng", 12_000_000],
    ["thuê nhà 12 triệu", 12],
    ["vé 1tr2 một người", 1_200_000],
    ["vé 1 triệu 250 một người", 1_250_000],
    ["vé 1 triệu 250.", 1_250_000],
    ["vé 1tr2, ăn 500k", 1_200_000],
    ["phòng 500k 2 đêm", 500_000],
    ["phòng 500k 2 đêm", 2],
    ["mua 5 triệu 3 cái", 5_000_000],
    ["$5k 3 times", 5_000],
    ["2 triệu 50 nghìn", 2_050_000],
    ["1 tỷ 50 triệu", 1_050_000_000],
    ["cỡ 2 triệu rưỡi", 2_500_000],
    ["2 triệu 500 nghìn", 2_500_000],
    ["about 1.5 million", 1_500_000],
    ["chừng 1,5 tỷ", 1_500_000_000],
    ["ăn tối 850k", 850_000],
    ["it costs $1,234.50", 1234.5],
    ["giá 1.234,50 euro", 1234.5],
    ["dài 1,5 m", 1.5],
    ["tăng 8%", 0.08],
    ["tăng 8%", 8],
    ["trừ 500k tiền cọc", -500_000],
    ["hai triệu tiền điện", 2_000_000],
    ["đi ba ngày", 3],
    ["đi năm người", 5],
    ["seats for eight", 8],
    ["Bến Xuân,950000,2026", 950_000],
  ])("reads “%s” as holding %d", (text, value) => {
    expect(holds(text, value)).toBe(true);
  });

  it.each([
    ["ngân sách 1.200.000 đồng", 1_250_000],
    ["thuê nhà 12 triệu", 1_200_000],
    ["đi trong năm nay", 5],
    ["5 năm nữa, mỗi năm một lần", 1],
    ["mã A12B", 12],
    ["ngày 3 tháng 4", 7],
    ["không có số nào", 0],
    ["vé 1tr2, ăn 500k", 1_000_000],
    ["2 triệu 50 nghìn", 2_500_000],
    ["1 tỷ 50 triệu", 1_500_000_000],
    ["tổng 1.500.000.000 đồng", 1_500_000_001],
    // Read as a number, both of these would be another one.
    ["mã đơn 9007199254740993", 9_007_199_254_740_992],
    ["mã đơn 12345678901234567890", 12_345_678_901_234_567_000],
  ])("does not read “%s” as holding %d", (text, value) => {
    expect(holds(text, value)).toBe(false);
  });

  it("does not take a small count of one thing for a count of another in the same table", () => {
    const nights = { own: new Set(["so", "dem"]), others: new Set(["so", "phong"]) };
    const holdsFor = (text: string, value: number, about = nights) => writtenText(text, "vi").holds(value, "number", about);
    for (const text of ["đặt 2 phòng", "dat 2 phong nhe", "hai phòng ở Huế", "2 phòng 3 đêm", "3 đêm 2 phòng"]) expect(holdsFor(text, 2), text).toBe(false);
    for (const text of ["số phòng: 2", "phòng 2, đêm chưa biết", "so phong 2"]) expect(holdsFor(text, 2), text).toBe(false);
    expect(holdsFor("2 phòng 3 đêm", 3)).toBe(true);
    for (const text of ["phòng 2 đêm", "đặt phòng 2 ngày"]) expect(holdsFor(text, 2), text).toBe(true);
    // Said of nights as well, of nothing the table counts, or in a list, where the next word starts the next thing.
    for (const text of ["2 phòng, 2 đêm", "đi 2 ngày", "Huế 3 đêm, Đà Nẵng 2", "số đêm: 2 phòng: 1", "số đêm 2\nphòng 1"]) expect(holdsFor(text, 2), text).toBe(true);
    // An amount is not a count of what follows it.
    expect(holdsFor("500k phòng đôi", 500_000)).toBe(true);
    expect(holdsFor("120 phòng", 120)).toBe(true);
    expect(holds("đặt 2 phòng", 2)).toBe(true);
  });

  it("finds a number too long to be held exactly by the digits it was written with", () => {
    expect(holds("mã đơn 12345678901234567890", "12345678901234567890")).toBe(true);
    expect(holds("mã đơn 12345678901234567890", "12345678901234567000")).toBe(false);
  });

  it("takes a name when it was said as a name, with or without tone marks", () => {
    expect(holds("So sánh khách sạn Sông Hương và Mường Thanh giúp tôi", "Khách sạn Mường Thanh")).toBe(true);
    expect(holds("so sanh khach san song huong", "Khách sạn Sông Hương")).toBe(true);
    expect(holds("So sánh khách sạn Sông Hương", "Khách sạn Hoà Bình")).toBe(false);
    // Every word was said, but nobody said this name.
    expect(holds("so sánh báo giá của Hoà Phát và Việt Đức", "Việt Đức")).toBe(true);
    expect(holds("so sánh báo giá của Hoà Phát và Việt Đức", "Hoà Đức")).toBe(false);
    expect(holds("so sánh báo giá của Hoà Phát và Việt Đức", "Việt Phát")).toBe(false);
    expect(holds(`Giao tại kho trong ngày. ${"Điều khoản chung của hợp đồng này. ".repeat(20)} Khách hàng chịu phí, không miễn trừ.`, "Giao hàng miễn phí")).toBe(false);
  });

  it("finds a day however it was written, and not one the words leave open", () => {
    expect(holds("bay ngày 3 tháng 4 năm 2026", "2026-04-03", "date")).toBe(true);
    expect(holds("bay 3/4", "2026-04-03", "date")).toBe(true);
    expect(holds("bay 3/4", "2026-03-04", "date")).toBe(false);
    // A year nobody said is only ever one close by.
    expect(holds("bay 3/4", "2027-04-03", "date")).toBe(true);
    expect(holds("bay 3/4", "1987-04-03", "date")).toBe(false);
    expect(holds("sinh 3/4/1987", "1987-04-03", "date")).toBe(true);
    expect(holds("bảo hành đến 3/4/31", "2031-04-03", "date")).toBe(true);
    expect(holds("bay 03-04-26 nhé", "2026-04-03", "date")).toBe(true);
    expect(holds("flying April 3rd", "2026-04-03", "date", "en")).toBe(true);
    expect(holds("flying on 25/4, back 3 May 2026", "2026-05-03", "date", "en")).toBe(true);
    // Two days to somebody who writes in English, so neither is what they said.
    expect(holds("flying 3/4/2026", "2026-04-03", "date", "en")).toBe(false);
    // Unless the rest of the same text shows how they write one.
    expect(holds("from 3/4/2026 to 25/4/2026", "2026-04-03", "date", "en")).toBe(true);
    expect(holds("bay sáng thứ sáu", "2026-04-03", "date")).toBe(false);
  });
});
