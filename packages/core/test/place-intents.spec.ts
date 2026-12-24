import { describe, expect, it } from "vitest";

import { matchAppIntent } from "../src/index.ts";

const intentOf = (text: string, trayItems?: number) => {
  const match = matchAppIntent(text, { trayItems });
  return match?.kind === "intent" ? match.intent : match?.kind;
};

describe("asking for a place in the app in one's own words", () => {
  it.each([
    ["open the settings", { kind: "settings.open" }],
    ["show me settings please", { kind: "settings.open" }],
    ["can you bring up my preferences?", { kind: "settings.open" }],
    ["take me to the settings page", { kind: "settings.open" }],
    ["cho tôi xem phần cài đặt", { kind: "settings.open" }],
    ["Clark ơi, vào cài đặt đi", { kind: "settings.open" }],
    ["vao cai dat giup minh voi", { kind: "settings.open" }],
    ["mở trang cài đặt lên nhé", { kind: "settings.open" }],
    ["mở cài đặt kiểm soát", { kind: "settings.tab", tab: "control" }],
    ["open memory settings", { kind: "settings.tab", tab: "memory" }],
    ["mở phần bộ nhớ", { kind: "settings.tab", tab: "memory" }],
    ["mo cai dat giong noi", { kind: "settings.tab", tab: "devices" }],
    ["go to the voice settings", { kind: "settings.tab", tab: "devices" }],
    ["mở chợ tiện ích", { kind: "widgets.open" }],
    ["mo cho tien ich", { kind: "widgets.open" }],
    ["cho mình xem thư viện tiện ích", { kind: "widgets.open" }],
    ["open the marketplace", { kind: "widgets.open" }],
    ["vào thông báo", { kind: "inbox.open" }],
    ["let me see my notifications", { kind: "inbox.open" }],
    ["về màn hình chính", { kind: "nav.home" }],
    ["quay lại màn hình đầu đi", { kind: "nav.home" }],
    ["go back to the start screen", { kind: "nav.home" }],
    ["mở khung chat", { kind: "nav.conversation" }],
    ["go back to the chat", { kind: "nav.conversation" }],
  ])("reads %j", (text, intent) => {
    expect(intentOf(text)).toEqual(intent);
  });

  it.each([
    "xem cài đặt của máy chủ này giúp tôi",
    "cho tôi xem cài đặt của máy chủ này",
    "take me to the settings page of my router",
    "vào chợ Bến Thành",
    "mở chợ",
    "cho tôi xem bộ nhớ của máy này",
    "mở hộp thư email của tôi",
    "go to the home page of my site",
    "bring up the voice memo",
    "cài đặt thông báo cho dự án demo",
    "chat với tôi về màn hình chính của iPhone",
    "vẽ màn hình chính",
    "Vẽ trang cài đặt giúp mình",
    "vẽ cuộc trò chuyện",
    "vẽ phần giọng nói",
  ])("leaves %j to Clark, because a word in it is about something else", (text) => {
    expect(intentOf(text)).toBeUndefined();
  });
});

describe("taking something out of the tray in one's own words", () => {
  it.each([
    ["lấy ảnh thứ hai ra", { kind: "tray.remove", trayPosition: 2, trayThing: "picture" }],
    ["lay tam cuoi ra di", { kind: "tray.remove", trayPosition: -1, trayThing: "picture" }],
    ["get rid of picture 3", { kind: "tray.remove", trayPosition: 3, trayThing: "picture", trayNumbered: true }],
    ["đừng dùng ảnh cuối", { kind: "tray.remove", trayPosition: -1, trayThing: "picture" }],
    ["don't use the last picture", { kind: "tray.remove", trayPosition: -1, trayThing: "picture" }],
    ["xóa tất cả các ảnh này", { kind: "tray.clear" }],
    ["get rid of all of them", { kind: "tray.clear" }],
  ])("reads %j while the tray holds four things", (text, intent) => {
    expect(intentOf(text, 4)).toEqual(intent);
    expect(intentOf(text, 0)).toBeUndefined();
  });

  it("leaves words about anything else to Clark", () => {
    for (const text of ["lấy ảnh thứ hai ra làm ảnh bìa", "get rid of the noise", "don't use the word last", "đừng dùng màu đỏ", "Đúng, dùng ảnh 2", "đúng, dùng tất cả"]) {
      expect(intentOf(text, 4), text).toBeUndefined();
    }
  });
});
