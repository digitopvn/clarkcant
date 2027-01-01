import type { DataFolderBackup, DataFolderProblem, RestoredDataFolder } from "@clarkcant/storage";

/** The whole command to type, as this person runs it: with `pnpm` from a checkout, and with the data folder they named. */
export type CommandLine = (words: string) => string;

/** What `clarkcant backup` says, and `clarkcant status --private` with its last four. */
export interface BackupTexts {
  usage: string;
  made(backup: DataFolderBackup, own: boolean, command: CommandLine): string;
  unread(paths: readonly string[]): string;
  notLinked(paths: readonly string[]): string;
  whichFolder(folders: readonly string[]): string;
  noFolder(places: readonly string[]): string;
  setupKeys(file: string): string;
  list(backups: readonly DataFolderBackup[], command: CommandLine): string;
  sound(backup: DataFolderBackup): string;
  restored(restored: RestoredDataFolder, command: CommandLine): string;
  problem(problem: DataFolderProblem, command: CommandLine): string;
  closed(dataDir: string): string;
  notClosed(dataDir: string, detail: string): string;
  /** The disk took the change and did not keep it. */
  keptOpen(dataDir: string): string;
  /** On Windows this is set in another place. */
  closedElsewhere: string;
}

const size = (bytes: number, locale: string): string =>
  bytes < 1_000_000
    ? `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.max(1, bytes / 1_000))} KB`
    : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(bytes / 1_000_000)} MB`;

/** By this computer's clock, which is the one the person reads. */
const when = (instant: string, locale: string): string => {
  const at = new Date(instant);
  return Number.isNaN(at.getTime()) ? instant : new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(at);
};

/** A path on one line, with nothing in it that a terminal would act on. A package service chooses some of these names. */
const onOneLine = (path: string): string => {
  const plain = path.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "\uFFFD");
  return plain.length > 200 ? `${plain.slice(0, 80)}…${plain.slice(-100)}` : plain;
};

const some = (lines: readonly string[]): string =>
  [...lines.slice(0, 10).map((line) => `  ${line}`), ...(lines.length > 10 ? [`  … +${String(lines.length - 10)}`] : [])].join("\n");

const EN: BackupTexts = {
  usage: "backup has four commands: backup [--to <folder>], backup list, backup check <name|folder>, backup restore <name|folder>",
  made: (backup, own, command) =>
    [
      `Backed up to ${backup.folder} (${size(backup.bytes, "en")}).`,
      "It holds your conversations and keys in readable form, so keep it to yourself.",
      ...(own ? [`It is on the same disk as Clark's data. To keep one somewhere else: ${command("backup --to <folder>")}`] : []),
      "",
      `To go back to it, stop Clark and run: ${command(`backup restore ${own ? backup.name : backup.folder}`)}`,
    ].join("\n"),
  unread: (paths) => `These could not be copied, so they are not in the copy:\n${some(paths.map(onOneLine))}`,
  notLinked: (paths) =>
    `The copy lists these links, which lead out of Clark's data or stand where a package service's folder goes. They were not made, because a copy does not choose where those lead. ` +
    `If you made them yourself, make them again:\n${some(paths.map(onOneLine))}`,
  whichFolder: (folders) => `Clark keeps data in more than one folder here. Say which one you mean with --data-dir. Nothing was changed.\n${some(folders)}`,
  noFolder: (places) => `Clark has no data here yet. Say which folder to put the copy in with --data-dir: the one Clark starts with. These are the usual ones:\n${some(places)}`,
  setupKeys: (file) => `The keys you gave during setup are in ${file}, which is not in the backup. Copy that file yourself.`,
  list: (backups, command) =>
    backups.length === 0
      ? `No backup yet. Make one with: ${command("backup")}`
      : backups.map((backup) => `${backup.name}  ${when(backup.createdAt, "en")}  ${size(backup.bytes, "en")}  database version ${String(backup.schemaVersion)}`).join("\n"),
  sound: (backup) =>
    `${backup.folder} ${backup.unread.length === 0 ? "is complete and can be put back" : "can be put back, but does not hold everything"} ` +
    `(${size(backup.bytes, "en")}, made ${when(backup.createdAt, "en")}).`,
  restored: ({ backup, dataDir, before }, command) =>
    [
      `Clark's data in ${dataDir} is as it was at ${when(backup.createdAt, "en")}.`,
      ...(before === undefined ? [] : [`What was there before is kept in ${before}. Delete it when you no longer need it.`]),
      `Start Clark again. Browsers have to sign in again: ${command("web code")}`,
    ].join("\n"),
  problem: (problem, command) => {
    switch (problem.why) {
      case "no-data":
        return `there is no data of Clark in ${problem.dataDir}. Name the folder it uses with --data-dir.`;
      case "inside-data":
        return `${problem.folder} is inside Clark's own data, so the copy would copy itself. Choose a folder somewhere else.`;
      case "in-use":
        return `Clark is still running on ${problem.dataDir}. Stop it, then run this again. Nothing was changed.`;
      case "other-account":
        return `the data in ${problem.dataDir} belongs to another account of this computer, which could not open what this one puts back. Run this as that account. Nothing was changed.`;
      case "not-found":
        return `${problem.folder} is not a backup made with this command. See the ones there are with: ${command("backup list")}`;
      case "damaged":
        return `${problem.folder} is damaged or incomplete, so it was not used. Nothing was changed.\n${some(problem.problems)}`;
      case "newer":
        return (
          `this backup is from a newer version of Clark (database version ${String(problem.found)}, and this one knows up to ${String(problem.supported)}). ` +
          "Update Clark first, then put it back. Nothing was changed."
        );
      case "cannot-copy":
        return `the copy could not be finished, and nothing was changed: ${problem.detail}`;
      case "restore-unfinished":
        return problem.busy
          ? `a backup is being put back into ${problem.dataDir} right now. Wait for it to finish, then try again.`
          : `putting a backup back into ${problem.dataDir} was cut off before it finished${problem.detail === "" ? "" : `: ${problem.detail}`}. ` +
              "Start Clark once, which finishes it, then try again.";
      case "no-space":
        return (
          `there is not enough room in ${problem.folder}: the copy needs ${size(problem.needs, "en")} and ${size(problem.free, "en")} is free. ` +
          `Nothing was changed. Make room, or put it on another disk: ${command("backup --to <folder>")}`
        );
    }
  },
  closed: (dataDir) => `Only your account can open ${dataDir} now. The other accounts on this computer cannot.`,
  notClosed: (dataDir, detail) => `${dataDir} could not be closed to other accounts: ${detail}`,
  keptOpen: (dataDir) => `the disk that holds ${dataDir} does not keep who may open a folder, so other accounts can still open it. Clark's data is only yours on another disk.`,
  closedElsewhere: "this does nothing on Windows, where who may open a folder is set in its Properties, under Security. Nothing was changed.",
};

const VI: BackupTexts = {
  usage: "backup có bốn lệnh: backup [--to <thư mục>], backup list, backup check <tên|thư mục>, backup restore <tên|thư mục>",
  made: (backup, own, command) =>
    [
      `Đã sao lưu vào ${backup.folder} (${size(backup.bytes, "vi")}).`,
      "Bản sao chứa hội thoại và khoá của bạn ở dạng đọc được, nên hãy giữ riêng cho mình.",
      ...(own ? [`Bản sao nằm cùng ổ đĩa với dữ liệu của Clark. Để giữ một bản ở nơi khác: ${command("backup --to <thư mục>")}`] : []),
      "",
      `Để quay lại bản này, tắt Clark rồi chạy: ${command(`backup restore ${own ? backup.name : backup.folder}`)}`,
    ].join("\n"),
  unread: (paths) => `Những mục sau không sao chép được nên không có trong bản sao:\n${some(paths.map(onOneLine))}`,
  notLinked: (paths) =>
    `Bản sao liệt kê các liên kết sau, dẫn ra ngoài dữ liệu của Clark hoặc nằm ở chỗ thư mục của service của gói. Chúng không được tạo lại, vì bản sao không được chọn chúng dẫn tới đâu. ` +
    `Nếu chính bạn đã tạo chúng, hãy tạo lại:\n${some(paths.map(onOneLine))}`,
  whichFolder: (folders) => `Clark có dữ liệu ở nhiều thư mục trên máy này. Chỉ ra thư mục bạn muốn bằng --data-dir. Chưa có gì thay đổi.\n${some(folders)}`,
  noFolder: (places) => `Clark chưa có dữ liệu ở đây. Chỉ ra thư mục để đặt bản sao vào bằng --data-dir: thư mục Clark dùng khi khởi động. Thường là một trong các thư mục sau:\n${some(places)}`,
  setupKeys: (file) => `Khoá bạn nhập lúc cài đặt nằm trong ${file}, không có trong bản sao. Hãy tự chép tệp đó.`,
  list: (backups, command) =>
    backups.length === 0
      ? `Chưa có bản sao lưu nào. Tạo một bản bằng: ${command("backup")}`
      : backups.map((backup) => `${backup.name}  ${when(backup.createdAt, "vi")}  ${size(backup.bytes, "vi")}  cơ sở dữ liệu bản ${String(backup.schemaVersion)}`).join("\n"),
  sound: (backup) =>
    `${backup.folder} ${backup.unread.length === 0 ? "đầy đủ và khôi phục được" : "khôi phục được nhưng không có đủ mọi thứ"} ` +
    `(${size(backup.bytes, "vi")}, tạo lúc ${when(backup.createdAt, "vi")}).`,
  restored: ({ backup, dataDir, before }, command) =>
    [
      `Dữ liệu của Clark trong ${dataDir} đã trở lại như lúc ${when(backup.createdAt, "vi")}.`,
      ...(before === undefined ? [] : [`Những gì có ở đó trước khi khôi phục được giữ trong ${before}. Xoá thư mục này khi bạn không cần nữa.`]),
      `Mở lại Clark. Các trình duyệt phải đăng nhập lại: ${command("web code")}`,
    ].join("\n"),
  problem: (problem, command) => {
    switch (problem.why) {
      case "no-data":
        return `không có dữ liệu của Clark trong ${problem.dataDir}. Chỉ ra thư mục Clark đang dùng bằng --data-dir.`;
      case "inside-data":
        return `${problem.folder} nằm trong dữ liệu của Clark, nên bản sao sẽ chép cả chính nó. Hãy chọn thư mục ở nơi khác.`;
      case "in-use":
        return `Clark vẫn đang chạy trên ${problem.dataDir}. Tắt Clark rồi chạy lại lệnh này. Chưa có gì thay đổi.`;
      case "other-account":
        return `dữ liệu trong ${problem.dataDir} thuộc về một tài khoản khác trên máy này, và tài khoản đó sẽ không mở được những gì tài khoản này khôi phục. Hãy chạy lệnh này bằng tài khoản đó. Chưa có gì thay đổi.`;
      case "not-found":
        return `${problem.folder} không phải bản sao lưu do lệnh này tạo. Xem các bản hiện có bằng: ${command("backup list")}`;
      case "damaged":
        return `${problem.folder} bị hỏng hoặc thiếu nên không được dùng. Chưa có gì thay đổi.\n${some(problem.problems)}`;
      case "newer":
        return (
          `bản sao lưu này do phiên bản Clark mới hơn tạo (cơ sở dữ liệu bản ${String(problem.found)}, còn phiên bản này chỉ biết đến ${String(problem.supported)}). ` +
          "Cập nhật Clark trước rồi hãy khôi phục. Chưa có gì thay đổi."
        );
      case "cannot-copy":
        return `không chép xong được, và chưa có gì thay đổi: ${problem.detail}`;
      case "restore-unfinished":
        return problem.busy
          ? `một bản sao lưu đang được khôi phục vào ${problem.dataDir}. Hãy đợi xong rồi thử lại.`
          : `việc khôi phục bản sao lưu vào ${problem.dataDir} bị ngắt trước khi xong${problem.detail === "" ? "" : `: ${problem.detail}`}. ` +
              "Hãy mở Clark một lần để Clark làm nốt, rồi thử lại.";
      case "no-space":
        return (
          `không đủ chỗ trống ở ${problem.folder}: bản sao cần ${size(problem.needs, "vi")} mà chỉ còn ${size(problem.free, "vi")}. ` +
          `Chưa có gì thay đổi. Hãy dọn bớt chỗ, hoặc để bản sao ở ổ đĩa khác: ${command("backup --to <thư mục>")}`
        );
    }
  },
  closed: (dataDir) => `Giờ chỉ tài khoản của bạn mở được ${dataDir}. Các tài khoản khác trên máy này không mở được.`,
  notClosed: (dataDir, detail) => `không đóng được ${dataDir} với các tài khoản khác: ${detail}`,
  keptOpen: (dataDir) => `ổ đĩa chứa ${dataDir} không ghi lại được ai có quyền mở thư mục, nên tài khoản khác vẫn mở được. Muốn giữ riêng, hãy để dữ liệu của Clark ở ổ đĩa khác.`,
  closedElsewhere: "lệnh này không có tác dụng trên Windows. Ở đó, ai mở được thư mục được đặt trong mục Properties của thư mục, thẻ Security. Chưa có gì thay đổi.",
};

/** The language of the computer the command runs on: a variable the person set, else what the system is in. */
export function backupTexts(
  environment: Record<string, string | undefined>,
  system: string = Intl.DateTimeFormat().resolvedOptions().locale,
): BackupTexts {
  const chosen = [environment.LC_ALL, environment.LC_MESSAGES, environment.LANG].find((value) => value !== undefined && value !== "" && !/^(?:C|POSIX)\b/.test(value));
  return /^vi(?:[-_.]|$)/i.test(chosen ?? system) ? VI : EN;
}
