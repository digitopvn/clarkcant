import { expect, it } from "vitest";

import { describePictures, pictureStems, readmeLanguage } from "../src/readme-words.ts";

it("reads the language from the README's own sentences", () => {
  const vi = "# Atlas\n\nBản đồ nhỏ cho đội của bạn, chạy được khi mất mạng.\n";
  const en = "# Atlas\n\nA small map for your team that works offline.\n";
  expect(readmeLanguage(vi)).toBe("vi");
  expect(readmeLanguage(vi.normalize("NFD"))).toBe("vi");
  expect(readmeLanguage(en)).toBe("en");
  // Code, addresses, tags and link targets are not sentences.
  expect(readmeLanguage(en + "\n```sh\n# chạy thử ứng dụng trên máy của bạn\n```\n\n`mở ứng dụng ở đây` https://example.org/đường/dẫn\n")).toBe("en");
  expect(readmeLanguage("<p align=\"center\">\n  <b>Ghi chép thu chi hằng ngày ngay trên điện thoại</b>\n</p>\n")).toBe("vi");
  // A person's name does not change the language of the sentence, nor do accents other languages have too.
  expect(readmeLanguage("# Atlas\n\nMade by Nguyễn Văn Bình and Trần Thị Ánh.\n")).toBe("en");
  expect(readmeLanguage("# Carte\n\nUne carte légère à côté de vos équipes, même hors connexion.\n")).toBe("en");
  // Both languages one after the other: the one it begins with. One sentence of the other is not half of it.
  expect(readmeLanguage(en + "\n## Tiếng Việt\n\nBản đồ nhỏ cho đội của bạn, chạy khi mất mạng.\n")).toBe("en");
  expect(readmeLanguage(vi + "\n## English\n\nA small map for your team that works offline.\n")).toBe("vi");
  // Without a sentence the name of the file is all there is.
  expect(readmeLanguage("", "README.md")).toBe("en");
  expect(readmeLanguage("", "README.vi.md")).toBe("vi");
  expect(readmeLanguage(en, "README.vi.md")).toBe("en");
});

it("describes a picture with what its name says, in the README's language, and never more", () => {
  const clark = ["website-homepage.png", "website-guide.png", "website-pricing.png", "website-screenshot.png", "dashboard.png"];
  expect(describePictures(clark, "en")).toEqual(["Homepage", "Guide", "Pricing", "Website screenshot", "Dashboard"]);
  expect(describePictures(clark, "vi")).toEqual(["Trang chủ", "Trang hướng dẫn", "Trang giá", "Trang web", "Bảng điều khiển"]);
  // The person's own words stay, also in the other language when no word for them is known.
  expect(describePictures(["Màn hình bản đồ.png", "settings_page.png", "iPhone 15 Pro.png", "Báo cáo tháng.png"], "en"))
    .toEqual(["Màn hình bản đồ", "Settings page", "iPhone 15 Pro", "Báo cáo tháng"]);
  expect(describePictures(["Bản đồ.png", "trang-chu.png", "Login.png"], "en")).toEqual(["Map", "Homepage", "Login"]);
  expect(describePictures(["map.png", "trang-chu.png", "Login.png"], "vi")).toEqual(["Bản đồ", "Trang chủ", "Đăng nhập"]);
  // The same page on a phone. A name whose other words are not known stays as it is.
  const phone = ["website-pricing-mobile.png", "trang chủ trên điện thoại.png", "Checkout mobile.png"];
  expect(describePictures(phone, "vi")).toEqual(["Trang giá trên điện thoại", "Trang chủ trên điện thoại", "Checkout mobile"]);
  expect(describePictures(phone, "en")).toEqual(["Pricing on a phone", "Homepage on a phone", "Checkout mobile"]);
  expect(pictureStems(phone)).toEqual(["pricing-mobile", "homepage-mobile", "checkout-mobile"]);
  expect(describePictures(["a<b>*c*[d](e).png"], "en")[0]).toMatch(/^[\p{L}\p{N} ]+$/u);
});

it.each([
  "Screenshot 2026-12-01 at 10.20.30 AM.png", "Screenshot from 2026-12-01 10-20-30.png", "Screenshot_20261201_102030_Chrome.png", "IMG_1234.png",
  "image (1).png", "pasted-20261201102030.png", "Ảnh chụp màn hình 2026-12-01 lúc 10.20.30.png", "photo_2026-12-01_10-20-30.png", "ảnh 3.png",
  "3f2a9c1e-77aa-4b0c-9d1e-0a1b2c3d4e5f.png", "20261201.png", "CleanShot 2026-12-01.png", "Untitled.png", "x.png", "https://example.org/a.png", ".png",
])("does not say what is in %s", (filename) => {
  expect(describePictures([filename], "en")).toEqual(["Screenshot"]);
  expect(describePictures([filename], "vi")).toEqual(["Ảnh chụp màn hình"]);
  expect(pictureStems([filename])).toEqual(["screenshot"]);
});

it("tells pictures of one name apart", () => {
  expect(describePictures(["IMG_1.png", "map.png", "IMG_2.png", "Map.png"], "en")).toEqual(["Screenshot 1", "Map 1", "Screenshot 2", "Map 2"]);
  expect(describePictures(["map.png", "Map 1.png", "map.png"], "en")).toEqual(["Map 1", "Map 2", "Map 3"]);
});

it("names files after what they show, in letters every system can hold", () => {
  expect(pictureStems(["website-homepage.png", "Màn hình bản đồ.png", "Đăng nhập.png", "Báo cáo tháng 12.png", "灯塔.png", "con.png", "CON 1.png"]))
    .toEqual(["homepage", "man-hinh-ban-do", "sign-in", "bao-cao-thang-12", "screenshot", "screenshot", "con-1"]);
  const [long] = pictureStems([`${"map of the old town ".repeat(9)}.png`]);
  expect(long).toBe("map-of-the-old-town-map-of-the-old-town-map-of");
});

it("does not take the name a chat app gave a picture for a description", () => {
  const given = ["Zalo 2026-12-24 10.10.10.png", "z5123456789012_0f1e2d3c4b5a.png", "messageImage_1700000000000.png", "Signal-2026-12-24.png"];
  expect(describePictures(given, "en")).toEqual(["Screenshot 1", "Screenshot 2", "Screenshot 3", "Screenshot 4"]);
  expect(describePictures(["Zalo login.png"], "en")).toEqual(["Zalo login"]);
});
