import { describe, expect, it } from "vitest";

import { onlyRecalledItem, recallSceneItems, type RecallCandidate } from "../src/index.ts";

/** Finding something on a canvas from how a person speaks of it. */

const item = (itemId: string, about: Partial<RecallCandidate>): RecallCandidate => ({
  itemId, title: null, groupTitle: null, look: "card", name: null, summary: null, conversationTitle: null, usedAt: "2026-12-01T09:00:00.000Z", ...about,
});

const scene: RecallCandidate[] = [
  item("photo-a", { look: "image", name: "Mặt tiền quán", usedAt: "2026-12-01T10:00:00.000Z" }),
  item("photo-b", { look: "image", name: "Menu mùa thu", usedAt: "2026-12-01T11:00:00.000Z" }),
  item("budget", { look: "table", title: "Ngân sách quý 4", summary: "Tổng chi 120 triệu, còn lại 35 triệu", usedAt: "2026-12-01T12:00:00.000Z" }),
  item("plan", { look: "note", summary: "Đặt vé tàu đi Huế trước thứ sáu", groupTitle: "Chuyến đi" }),
  item("chart", { look: "chart", name: "Weekly revenue" }),
];
const ids = (query: string, current?: string) => recallSceneItems(query, scene, current).map((match) => match.itemId);

describe("finding something on a canvas", () => {
  it("goes back to the photo the person had last, from the words people use for it", () => {
    expect(ids("ảnh hồi nãy")).toEqual(["photo-b", "photo-a"]);
    expect(ids("tấm ảnh lúc nãy")[0]).toBe("photo-b");
    expect(ids("anh hoi nay")[0]).toBe("photo-b");
    expect(ids("the photo from earlier")[0]).toBe("photo-b");
  });

  it("never answers a photo from before with the one in front of the person", () => {
    expect(ids("ảnh hồi nãy", "photo-b")).toEqual(["photo-a"]);
    expect(ids("ảnh", "photo-b")).toContain("photo-b");
  });

  it("reads names, titles, groups and the first line of what an item says, with or without tone marks", () => {
    expect(ids("bảng ngân sách")[0]).toBe("budget");
    expect(ids("ngan sach")).toEqual(["budget"]);
    expect(ids("vé tàu")).toEqual(["plan"]);
    expect(ids("chuyến đi")).toEqual(["plan"]);
    expect(ids("the weekly revenue chart")[0]).toBe("chart");
    expect(ids("menu")).toEqual(["photo-b"]);
  });

  it("finds nothing for words that nothing answers, and for no words at all", () => {
    expect(ids("hoá đơn tiền điện")).toEqual([]);
    expect(ids("")).toEqual([]);
    expect(ids("cái đó")).toEqual([]);
  });

  it("names one item only when nothing else could be meant", () => {
    const only = (query: string) => onlyRecalledItem(query, recallSceneItems(query, scene));
    expect(only("bảng ngân sách")).toBe("budget");
    // Two photos: which was before is a matter of what the screen had open.
    expect(only("ảnh hồi nãy")).toBeUndefined();
    expect(only("ảnh")).toBeUndefined();
    expect(only("không có gì như vậy")).toBeUndefined();
  });
});
