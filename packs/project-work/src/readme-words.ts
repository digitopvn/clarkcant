import { looksLikePathOrUrl, readmeGalleryLines } from "@clarkcant/contracts";

/** The languages Clark writes a title and a description in. A README in any other one gets English. */
export type ReadmeLanguage = "vi" | "en";

/** Letters Vietnamese has and its neighbours in a README, such as French, do not. */
const vietnameseLetter = /[ăđơưĩũ\u1ea0-\u1ef9]/iu;

/**
 * The language of the README's own prose: not of the app, of the request or of the file's name, unless there is no prose.
 *
 * Each line counts with its number of words. A line is Vietnamese when at least one word in five has a letter only
 * Vietnamese uses. Names are left out of that, since a person's name says nothing about the sentence it stands in. When a
 * README says everything twice, the language it begins with wins.
 */
export function readmeLanguage(readme: string, file = "README.md"): ReadmeLanguage {
  const { lines, kinds } = readmeGalleryLines(readme);
  const words = { vi: 0, en: 0 };
  let first: ReadmeLanguage | undefined;
  const text = lines.map((line, index) => kinds[index] === "code" || /^(?: {4}|\t)/.test(line) ? "\n" : line).join("").normalize("NFC")
    .replace(/<!--[\s\S]*?-->|`[^`\n]*`|<[^<>]*>/g, " ").replace(/!?\[([^\][]*)\]\([^()\s]*\)/g, (all, label: string) => all.startsWith("!") ? " " : ` ${label} `)
    .replace(/\b(?:https?:\/\/|www\.)\S+|\S+@\S+|\S+\.(?:md|png|jpe?g|svg|ya?ml|json)\b/gi, " ");
  for (const line of text.split("\n")) {
    const all = line.match(/\p{L}[\p{L}\p{M}'’]*/gu) ?? [];
    const plain = all.filter((word) => word[0] === word[0]?.toLowerCase());
    const counted = plain.length ? plain : all.length > 1 ? all : [];
    if (!counted.length) continue;
    const language = counted.filter((word) => vietnameseLetter.test(word)).length * 5 >= counted.length ? "vi" : "en";
    words[language] += all.length;
    if (all.length > 3) first ??= language;
  }
  const total = words.vi + words.en;
  if (!total) return /[._-]vi(?:[._-][a-z]+)?\.md$/i.test(file) || /(?:^|\/)vi\/[^/]+$/i.test(file) ? "vi" : "en";
  if (first && Math.min(words.vi, words.en) * 10 >= total * 3) return first;
  return words.vi > words.en ? "vi" : "en";
}

export const GALLERY_TITLE: Record<ReadmeLanguage, string> = { en: "Screenshots", vi: "Ảnh chụp màn hình" };
const UNKNOWN_PICTURE: Record<ReadmeLanguage, string> = { en: "Screenshot", vi: "Ảnh chụp màn hình" };

/**
 * What the pages Clark takes pictures of are called, and the few words people give such files, in both languages. A
 * README in the other language gets the same word in its own. Every other name stays as the person wrote it.
 */
const PAGES: readonly { en: readonly string[]; vi: readonly string[]; stem: string }[] = [
  { en: ["Homepage", "home", "home page", "landing page", "main page"], vi: ["Trang chủ", "trang chính"], stem: "homepage" },
  { en: ["Guide", "docs", "documentation", "user guide"], vi: ["Trang hướng dẫn", "hướng dẫn", "tài liệu"], stem: "guide" },
  { en: ["Pricing", "pricing page", "prices"], vi: ["Trang giá", "bảng giá", "giá"], stem: "pricing" },
  { en: ["Website", "website screenshot"], vi: ["Trang web", "ảnh chụp trang web", "website"], stem: "website" },
  { en: ["Dashboard"], vi: ["Bảng điều khiển", "bảng tổng quan"], stem: "dashboard" },
  { en: ["Overview"], vi: ["Tổng quan"], stem: "overview" },
  { en: ["Settings", "settings page", "preferences"], vi: ["Cài đặt", "trang cài đặt"], stem: "settings" },
  { en: ["Sign in", "login", "log in", "login page", "signin"], vi: ["Đăng nhập", "trang đăng nhập"], stem: "sign-in" },
  { en: ["Sign up", "register", "signup"], vi: ["Đăng ký", "trang đăng ký"], stem: "sign-up" },
  { en: ["Search", "search results"], vi: ["Tìm kiếm", "kết quả tìm kiếm"], stem: "search" },
  { en: ["Map"], vi: ["Bản đồ"], stem: "map" },
  { en: ["Reports", "report"], vi: ["Báo cáo"], stem: "reports" },
  { en: ["Cart", "shopping cart"], vi: ["Giỏ hàng"], stem: "cart" },
  { en: ["Dark mode", "dark theme"], vi: ["Giao diện tối", "chế độ tối"], stem: "dark-mode" },
  { en: ["Light mode", "light theme"], vi: ["Giao diện sáng", "chế độ sáng"], stem: "light-mode" },
];

/** The same page as a phone shows it. */
const onPhone = / (?:on )?(?:a |the )?(?:mobile|phone)(?: view)?$| (?:tren )?(?:dien thoai|di dong)$/;
const ON_PHONE: Record<ReadmeLanguage, string> = { en: " on a phone", vi: " trên điện thoại" };

const folded = (text: string) => text.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replaceAll("đ", "d");

// What a phone, a computer or a chat app calls a picture nobody named. It says when it was taken and never what it shows.
const machineWord = "(?:clean ?shot|screen ?shots?|screen ?capture|screen(?: recording)?|captures?|images?|img|pictures?|photos?|pics?|snapshots?|snip|" +
  "pasted(?: image)?|untitled|unnamed|download|clipboard|dsc|scr|shots?|frame|fb img|wp|pxl|telegram cloud photo size|(?:anh|hinh)(?: anh| chup)?(?: man hinh)?|man hinh|tep|file)";
const machineName = new RegExp(`^${machineWord}(?: (?:\\d+[a-z]?|at|am|pm|sa|ch|luc|from|copy|ban sao|final|new|moi|[a-z]|(?=[a-z]*\\d)[0-9a-z]{6,}))*$`);
const machineDate = new RegExp(`^${machineWord} (?:\\w+ )?\\d{4,}\\b`);
/** Chat apps put their own name or a letter before the time. The name alone may well say what a picture shows. */
const chatName = /^(?:(?:zalo|signal|message ?image) \d{4,}\b|z\d{10,}(?: [0-9a-f]+)*$)/;

/** The page a picture Clark took itself shows: one of a project's website, or its dashboard. Read from the file name it gave it. */
export function takenPage(filename: string): string | undefined {
  const found = /^(?:website-(homepage|guide|pricing)|(dashboard))\.png$/.exec(filename);
  return found?.[1] ?? found?.[2];
}

/** What a picture's file name says it shows. Nothing when the name was given by a machine. */
function named(filename: string): { words: string; page?: (typeof PAGES)[number]; phone?: true } | undefined {
  if (looksLikePathOrUrl(filename)) return;
  const words = filename.replace(/\.png$/i, "").normalize("NFC").match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu)?.join(" ") ?? "";
  // The pictures Clark takes of a website carry the page in their name.
  const taken = /^website (?=\p{L})/u.test(words) ? words.replace(/^website /u, "") : undefined;
  const plain = folded(taken ?? words).replace(/(?<=\p{L}) \d{1,2}$/u, "");
  if (taken !== undefined && plain === "screenshot") return { words, page: PAGES.find(({ stem }) => stem === "website")! };
  const page = PAGES.find(({ en, vi }) => [...en, ...vi].some((name) => folded(name) === plain));
  if (page) return { words, page };
  const wide = onPhone.test(plain) ? plain.replace(onPhone, "") : undefined;
  const same = wide !== undefined && PAGES.find(({ en, vi }) => [...en, ...vi].some((name) => folded(name) === wide));
  if (same) return { words, page: same, phone: true };
  if (!/\p{L}[\p{L}\p{M}]/u.test(words) || machineName.test(plain) || machineDate.test(plain) || chatName.test(plain) || /^(?=.*\d)[0-9a-f ]+$/.test(plain)) return;
  return { words };
}

/** Cut at a word, so a description or a file name never ends in half of one. */
function short(words: string, length: number, gap: string) {
  if (words.length <= length) return words;
  const cut = words.slice(0, length + 1);
  return cut.includes(gap) ? cut.slice(0, cut.lastIndexOf(gap)) : words.slice(0, length);
}

/** Two pictures with one name are told apart by a number. */
function numbered(names: readonly string[]) {
  const taken = new Set(names.map((name) => name.toLowerCase()));
  return names.map((name) => {
    if (names.filter((other) => other.toLowerCase() === name.toLowerCase()).length === 1) return name;
    let next = 1;
    while (taken.has(`${name} ${next}`.toLowerCase())) next++;
    taken.add(`${name} ${next}`.toLowerCase());
    return `${name} ${next}`;
  });
}

/**
 * A description of each picture, from what its name says and from nothing else. A picture without such a name is only
 * called a screenshot, because what is in it is not known.
 */
export function describePictures(filenames: readonly string[], language: ReadmeLanguage): string[] {
  const names = filenames.map((filename) => {
    const name = named(filename);
    if (!name) return UNKNOWN_PICTURE[language];
    const { words, page, phone } = name;
    if (page && phone) return page[language][0]! + ON_PHONE[language];
    const own = page && page[language].some((word) => word.toLowerCase() === words.toLowerCase());
    if (page && !own) return page[language][0]!;
    const text = short(words, 100, " ");
    // "settings page" begins a description as "Settings page". A name such as "iPhone" keeps its own letters.
    return /^\p{Ll}[\p{Ll}\p{M}\p{N}]*(?: |$)/u.test(text) ? text[0]!.toUpperCase() + text.slice(1) : text;
  });
  return numbered(names);
}

/** File names after what the pictures show, in letters every system and address can hold. */
export function pictureStems(filenames: readonly string[]): string[] {
  return filenames.map((filename) => {
    const name = named(filename);
    if (name?.page) return name.page.stem + (name.phone ? "-mobile" : "");
    const stem = short(folded(name?.words ?? "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""), 48, "-");
    return /[a-z]{2}/.test(stem) && !/^(?:con|prn|aux|nul|com\d|lpt\d)$/.test(stem) ? stem : "screenshot";
  });
}
