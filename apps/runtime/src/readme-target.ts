import type { ReadmeChoice, ReadmeWish } from "@clarkcant/project-work";
import { listProjects } from "@clarkcant/storage";
import type { TaskServiceDeps } from "@clarkcant/core";

/** Said at the end without changing what is asked. A project may be called such a word, so both readings are kept. */
export const PLEASE = "(?:,? (?:nhé|nha|nhen|nhe|đi|với|luôn|please|thanks|(?:giúp|giùm|gium|hộ)(?: (?:mình|tôi|tui|em|minh|toi))?))";

const VIETNAMESE = "(?:tiếng việt(?: nam)?|tieng viet|bản việt|vietnamese)";
const ENGLISH = "(?:tiếng anh|tieng anh|bản anh|english)";
const EDITION = "(?:(?:cả |ca )?(?:bản |phiên bản |ban |thứ |bằng |in |the )*)";
const AND = "(?:,? (?:và|va|and|cùng|lẫn|&|\\+) (?:cả |ca |the )?|, ?)";
const BOTH = /(?:^| )(?:both(?: of)?(?: the)?(?: languages?| versions?)?|(?:cả|ca) (?:hai|2)(?: (?:bản|ban|ngôn ngữ|thứ tiếng|phiên bản|tệp|file))?|song ngữ|hai thứ tiếng)(?= |$)/gu;

/**
 * Which language of README a destination names, and the same destination without those words. The rest is read by the
 * rules that find the project, so "README tiếng Việt của Atlas" and "README của Atlas" find the same one.
 */
export function readmeLanguageWish(destination: string): { rest: string; language?: NonNullable<ReadmeWish["language"]> } {
  const found = new Set<string>();
  let plain = false;
  let rest = destination.replace(/\breadme(?:[._-]([a-z]{2})(?:[-_][a-z]{2,4})?(?:\.md)?(?![\p{L}\p{N}]))?/gu, (_, code: string | undefined) => {
    if (code === undefined) plain = true;
    else found.add(code);
    return "readme";
  });
  const files = found.size > 0;
  rest = rest.replace(new RegExp(`readme(?:${AND}(?:(?:the|file|tệp) )?readme)+`, "gu"), "readme");
  let both = files && (plain || found.size > 1);
  for (const [code, words] of [["vi", VIETNAMESE], ["en", ENGLISH]] as const) {
    rest = rest.replace(new RegExp(`(?:${AND}| |^)${EDITION}${words}(?: (?:version|one|edition))?(?= |,|$)`, "gu"), () => {
      found.add(code);
      return "";
    });
  }
  rest = rest.replace(BOTH, () => {
    both = true;
    return "";
  }).trim().replace(/ {2,}/gu, " ");
  if (found.size > 1) both = true;
  const [code] = found;
  if (both) return { rest, language: "both" };
  return code === "vi" || code === "en" ? { rest, language: code } : { rest: code === undefined ? rest : destination };
}

/** What stands around the word README: the project, perhaps with a part of it. */
function ownersOf(destination: string): { before: boolean; names: Set<string> } | undefined {
  const before = new RegExp(`^(.+) readme${PLEASE}*$`, "u").exec(destination);
  const after = /^(?:(?:the|file|tệp) )?readme (?:for |of |của |cua |cho |in |trong |dự án |project )?(.+)$/u.exec(destination);
  const raw = before?.[1] ?? after?.[1];
  if (!raw) return;
  const names = new Set([raw]);
  const optional = (pattern: RegExp) => {
    for (const name of [...names]) names.add(name.replace(pattern, ""));
  };
  if (before) {
    optional(/^(?:the|file|tệp) /u);
    optional(/['’]s$/u);
  } else {
    optional(/^(?:the|dự án|project) /u);
    for (let more = 0; more < 3; more++) optional(new RegExp(PLEASE + "$", "u"));
  }
  return { before: before !== null, names };
}

/** Words such as "The" and "Project" can be part of a real name. Keep both readings until lookup. */
function wholeNames(destination: string): Set<string> {
  const names = new Set(ownersOf(destination)?.names);
  for (const name of [...names]) names.add(name.replace(/ project$/u, ""));
  for (const name of names) {
    if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._-]{0,99}$/u.test(name) || /\breadme\b/u.test(name) ||
      /^(?:the|file|tệp|project|dự án)$/u.test(name) || new RegExp(`^${PLEASE}+$`, "u").test(" " + name)) names.delete(name);
  }
  return names;
}

const PART = "(?:gói|goi|package|app|ứng dụng|ung dung|thư viện|library|module|mô-đun|thư mục|thu muc|folder|workspace|dịch vụ|service|phần|phan)";

/** Each way to read "gói web trong atlas", "packages/web of atlas" or "atlas's web package" as a project and its part. */
function partsIn(destination: string): { project: string; parts: string[] }[] {
  const owners = ownersOf(destination);
  if (!owners) return [];
  const readings: { project: string; parts: string[] }[] = [];
  const add = (project: string, part: string) => {
    const name = project.replace(/^(?:the |dự án |du an |project |monorepo |repo |kho )+/u, "").replace(/['’]s$/u, "").trim();
    const said = part.replace(/^(?:the |cái )/u, "").trim();
    const plain = said.replace(new RegExp(`^${PART} (?:the )?`, "u"), "").replace(new RegExp(` ${PART}$`, "u"), "").trim();
    const parts = [...new Set([said, plain])].filter((text) => /^[@\p{L}\p{N}][\p{L}\p{M}\p{N} @._/-]{0,99}$/u.test(text) && !new RegExp(`^${PART}$`, "u").test(text));
    if (!parts.length) return;
    for (const whole of new Set([name, name.replace(/ project$/u, "")])) if (whole) readings.push({ project: whole, parts });
  };
  for (const raw of owners.names) {
    for (const match of raw.matchAll(/ (?:trong|của|cua|thuộc|ở|in|of|from|inside|within) /gu)) {
      add(raw.slice(match.index + match[0].length), raw.slice(0, match.index));
    }
    const slash = raw.indexOf("/");
    if (slash > 0) add(raw.slice(0, slash), raw.slice(slash + 1));
    for (const match of raw.matchAll(/ /gu)) {
      const part = raw.slice(match.index + 1);
      if (part.includes("/") || new RegExp(`(?:^| )${PART}(?: |$)`, "u").test(part)) add(raw.slice(0, match.index), part);
    }
  }
  return readings;
}

export interface ReadmeTarget {
  projectId: string;
  /** The words of the request that name the project. */
  names: ReadonlySet<string>;
  wish: ReadmeWish;
}

/**
 * The one project a destination names and which of its READMEs. The whole words are read as a project's name first, so a
 * project called "Web in Atlas" or "Tiếng Việt" stays that project. A name that fits two projects is never guessed.
 */
export function readmeTarget(tasks: Pick<TaskServiceDeps, "db" | "nodeId">, destination: string | undefined): ReadmeTarget | undefined {
  if (!destination) return;
  const projects = listProjects(tasks.db, tasks.nodeId, -1).map(({ projectId, name, aliases }) =>
    ({ projectId, names: [name, ...aliases].map((word) => word.normalize().toLowerCase()) }));
  const named = (names: ReadonlySet<string>) => projects.filter((project) => project.names.some((name) => names.has(name)));
  const { rest, language } = readmeLanguageWish(destination);
  const wish = language ? { language } : {};
  const readings: { names: ReadonlySet<string>; wish: ReadmeWish }[] = [
    { names: wholeNames(destination), wish: {} }, { names: wholeNames(rest), wish },
    ...partsIn(rest).map(({ project, parts }) => ({ names: new Set([project]), wish: { ...wish, parts } })),
  ];
  for (const { names, wish: asked } of readings) {
    const matches = named(names);
    if (matches.length) return matches.length === 1 ? { projectId: matches[0]!.projectId, names, wish: asked } : undefined;
  }
  return;
}

/** What Clark says about which README it uses. All of it exists in both languages. */
export interface ReadmeTexts {
  /** "README.md và README.vi.md" */
  files: (files: readonly string[]) => string;
  ask: (options: readonly string[]) => string;
  tooMany: (project: string) => string;
  none: (project: string, choice: Extract<ReadmeChoice, { kind: "none" }>, wish: ReadmeWish) => string;
  other: (file: string) => string;
  alone: (file: string) => string;
  ignored: (project: string) => string;
  layout: (file: string, line: number | undefined) => string;
  invalid: string;
  closed: string;
  /** For a draft of anything but README.md alone, whose sentences are the host's usual ones. */
  title: string;
  undone: string;
  undoGoal: (project: string, count: number) => string;
  notMade: (why: string, next: string) => string;
}

const list = (files: readonly string[], and: string) => files.length < 2 ? files.join("") : `${files.slice(0, -1).join(", ")} ${and} ${files.at(-1) ?? ""}`;
const some = (names: readonly string[]) => names.slice(0, 6);

export function readmeTexts(language: "vi" | "en", files: readonly string[] = ["README.md"]): ReadmeTexts {
  if (language === "en") {
    const named = list(files, "and");
    return {
      files: (all) => list(all, "and"),
      ask: (options) => `Two or more READMEs fit what you said: ${list(options, "and")}. Which one should get the pictures?`,
      tooMany: (project) => `Several READMEs of ${project} fit what you said. Ask again with the folder, such as “the README of packages/web in ${project}”. Nothing was started.`,
      none: (project, { what, have }, wish) => what === "part"
        ? `I found no README for “${wish.parts?.at(-1) ?? ""}” in ${project}.${have.length ? ` These parts have one: ${list(some(have), "and")}.` : ""} Nothing was started.`
        : what === "language"
          ? `${project} has no ${wish.language === "vi" ? "Vietnamese" : "English"} README${wish.parts ? ` for “${wish.parts.at(-1) ?? ""}”` : ""}${have[0] ? `, and ${have[0]} is written in another language` : ""}. I added nothing. Ask for “the README of ${wish.parts ? `${wish.parts.at(-1) ?? ""} in ` : ""}${project}” if you want the pictures there.`
          : `Git tracks no README.md in ${project}, so I have nothing to add the pictures to. Create one, commit it and ask again.`,
      other: (file) => `${file} stays as it is. To have the pictures in it too, ask again with them for “both READMEs”.`,
      alone: (file) => `I found only ${file}, so the pictures go there.`,
      ignored: (project) => `Git ignores PNG pictures in every folder I could use in ${project}, so they would not become part of it. Allow one of the folders in .gitignore, commit that and ask again. Nothing was started.`,
      layout: (file, line) => `I cannot tell where a part of ${file} ends${line ? `. It starts at line ${String(line)}` : ""}, so I wrote nothing. Close that tag or code block, commit it and ask again.`,
      invalid: "Choose one of the READMEs yourself.",
      closed: "This question is closed. Ask again with the pictures.",
      title: `Draft of ${named}`,
      undone: `Restored ${named} and removed the added pictures in the separate checkout. Your original checkout is unchanged.`,
      undoGoal: (project, count) => `Restore ${named} and remove ${count === 1 ? "the added picture" : `the ${String(count)} added pictures`} in the separate checkout for ${project}.`,
      notMade: (why, next) => `${why} Your original ${named} ${files.length === 1 ? "is" : "are"} unchanged. ${next}`,
    };
  }
  const named = list(files, "và");
  return {
    files: (all) => list(all, "và"),
    ask: (options) => `Có nhiều README khớp với lời bạn: ${list(options, "và")}. Bạn muốn thêm ảnh vào README nào?`,
    tooMany: (project) => `Có nhiều README của ${project} khớp với lời bạn. Hãy nói lại kèm thư mục, ví dụ “README của packages/web trong ${project}”. Tui chưa làm gì cả.`,
    none: (project, { what, have }, wish) => what === "part"
      ? `Tui không thấy README nào của “${wish.parts?.at(-1) ?? ""}” trong ${project}.${have.length ? ` Những phần có README là ${list(some(have), "và")}.` : ""} Tui chưa làm gì cả.`
      : what === "language"
        ? `${project} chưa có README ${wish.language === "vi" ? "tiếng Việt" : "tiếng Anh"}${wish.parts ? ` cho “${wish.parts.at(-1) ?? ""}”` : ""}${have[0] ? `, còn ${have[0]} viết bằng ngôn ngữ khác` : ""}. Tui chưa thêm gì. Nếu bạn muốn thêm ảnh vào đó, hãy nói “README của ${wish.parts ? `${wish.parts.at(-1) ?? ""} trong ` : ""}${project}”.`
        : `Git không theo dõi README.md nào trong ${project} nên tui chưa có chỗ để thêm ảnh. Hãy tạo tệp này, commit rồi yêu cầu lại.`,
    other: (file) => `${file} vẫn giữ nguyên. Nếu muốn thêm ảnh vào cả tệp đó, hãy gửi lại ảnh và nói “cả hai README”.`,
    alone: (file) => `Tui chỉ thấy ${file} nên thêm ảnh vào đó.`,
    ignored: (project) => `Git bỏ qua ảnh PNG trong mọi thư mục tui có thể dùng ở ${project}, nên ảnh sẽ không nằm trong dự án. Hãy cho phép một thư mục trong .gitignore, commit rồi yêu cầu lại. Tui chưa làm gì cả.`,
    layout: (file, line) => `Tui không xác định được một phần của ${file} kết thúc ở đâu${line ? `. Phần đó bắt đầu từ dòng ${String(line)}` : ""}, nên tui chưa ghi gì. Hãy đóng thẻ hoặc khối mã đó, commit rồi yêu cầu lại.`,
    invalid: "Hãy tự chọn một trong các README.",
    closed: "Câu hỏi đã đóng. Hãy gửi lại ảnh và yêu cầu lại.",
    title: `Bản nháp ${named}`,
    undone: `Đã khôi phục ${named} và xóa các ảnh vừa thêm trong bản sao riêng. Thư mục gốc vẫn giữ nguyên.`,
    undoGoal: (project, count) => `Khôi phục ${named} và xóa ${String(count)} ảnh vừa thêm trong bản sao riêng của ${project}.`,
    notMade: (why, next) => `${why} ${named} gốc vẫn giữ nguyên. ${next}`,
  };
}
