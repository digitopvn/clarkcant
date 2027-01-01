import type { AppIntentLocale, DirectoryEntry } from "@clarkcant/contracts";
import { readableBytes, type InstalledSourceIdentity, type PackageLimit, type WidgetClaimConflict } from "@clarkcant/core";

/**
 * The sentences a refused package change is answered with, in the person's language. Each says what happened, what was
 * left as it was, and what to do next. The client shows them after its own "could not install" line, so they are
 * sentences rather than codes.
 */

export interface PackageRefusalText {
  /** A change refused because another installed package holds one of this package's widget ids. */
  widgetIdTaken(change: "install" | "restore" | "rollback", subject: string, holder: string, conflict: WidgetClaimConflict): string;
  /** An install refused because the listing takes the package from another npm name or git repository. */
  sourceChanged(subject: string, installed: InstalledSourceIdentity, listed: InstalledSourceIdentity): string;
  /** The package's registry or repository could not be read. The transport's own words go to the node's log. */
  sourceUnreachable(subject: string): string;
  /** A folder on this machine past one of the bounds the node copies or digests within. */
  folderTooLarge(subject: string, limit: PackageLimit): string;
  /** A new package whose id is not a plain name. The id is not repeated, since it may read as words of its own. */
  packageIdNotPlain(subject: string): string;
  /**
   * A version no directory source lists. `problems` says which sources could not be read and why, in their own words,
   * since the package may be listed in one of them.
   */
  notInDirectory(subject: string, problems: string | undefined): string;
}

const VI: PackageRefusalText = {
  widgetIdTaken(change, subject, holder, conflict) {
    const [refused, again] = {
      install: [`Chưa cài ${subject}`, "cài lại"],
      restore: [`Chưa khôi phục ${subject}`, "khôi phục lại"],
      rollback: [`Chưa quay lại phiên bản trước của ${subject}`, "quay lại lần nữa"],
    }[change];
    return `${refused}: mã widget ${conflict.widgetId} đang thuộc về gói đã cài ${holder}. Mỗi mã widget chỉ thuộc một gói đã cài, nên chưa có gì thay đổi. Hãy gỡ ${holder} trong Cài đặt → Tiện ích rồi ${again}, hoặc nhờ tác giả đổi sang mã theo tên gói của họ.`;
  },
  sourceChanged(subject, installed, listed) {
    return `Chưa cài ${subject}: gói đang cài lấy từ ${viSource(installed)}, còn danh sách này lấy từ ${viSource(listed)}, nên đó là một gói khác trùng tên. Chưa có gì thay đổi. Muốn chuyển sang nguồn mới, hãy gỡ ${subject} trong Cài đặt → Tiện ích trước, rồi cài lại từ nguồn đó. Widget của gói đang cài và dữ liệu chúng đã lưu vẫn thuộc về nó: gói từ nguồn mới không nhận được, còn cài lại từ nguồn cũ thì chúng trở lại.`;
  },
  sourceUnreachable(subject) {
    return `Chưa cài ${subject}: máy này không tải được gói từ nguồn của nó. Chưa có gì thay đổi. Hãy kiểm tra kết nối mạng rồi thử cài lại; nếu vẫn lỗi, có thể nguồn đang gặp sự cố hoặc phiên bản này không còn ở đó.`;
  },
  folderTooLarge(subject, limit) {
    const reason = {
      bytes: `tổng dung lượng vượt ${readableBytes(limit.max)}`,
      files: `có hơn ${String(limit.max)} tệp`,
      folders: `có hơn ${String(limit.max)} thư mục`,
      depth: `thư mục lồng nhau quá ${String(limit.max)} cấp`,
    }[limit.kind];
    return `Chưa cài ${subject}: tệp trên máy này quá lớn để kiểm tra, vì ${reason}. Không tính .git, các tệp do lệnh pack ghi vào dist/, và node_modules của gói không chạy dịch vụ trên máy này. Hãy xoá hoặc chuyển đi những gì gói không cần, rồi cài lại.`;
  },
  packageIdNotPlain(subject) {
    return `Chưa cài ${subject}: mã gói của nó không phải tên dạng com.example.notes (chữ, số, dấu - hoặc _, ngăn bằng dấu chấm), nên chưa có gì thay đổi. Hãy nhờ tác giả phát hành lại với mã gói hợp lệ.`;
  },
  notInDirectory(subject, problems) {
    const sources = problems === undefined ? "" : ` Có nguồn chưa đọc được đầy đủ, nên gói có thể nằm ở đó. Chi tiết: ${problems}`;
    return `Chưa cài ${subject}: gói này không có trong danh mục của máy này, nên chưa có gì thay đổi. Hãy tìm lại gói rồi cài từ kết quả mới.${sources}`;
  },
};

const EN: PackageRefusalText = {
  widgetIdTaken(change, subject, holder, conflict) {
    const [refused, again] = {
      install: [`${subject} was not installed`, "install this one again"],
      restore: [`${subject} was not restored`, "restore it again"],
      rollback: [`${subject} was not rolled back`, "roll it back again"],
    }[change];
    return `${refused}: its widget id ${conflict.widgetId} belongs to the installed package ${holder}. Only one installed package can hold a widget id, so nothing was changed. Uninstall ${holder} in Settings → Extensions, then ${again}, or ask its author to use an id under their own package name.`;
  },
  sourceChanged(subject, installed, listed) {
    return `${subject} was not installed: the installed package comes from ${enSource(installed)}, and this listing takes it from ${enSource(listed)}, so it is a different package under the same name. Nothing was changed. To switch, uninstall ${subject} in Settings → Extensions first, then install it from the new source. The installed package's widgets and what they saved stay with it: the new source does not get them, and installing from the old source again brings them back.`;
  },
  sourceUnreachable(subject) {
    return `${subject} was not installed: this machine could not download it from its source. Nothing was changed. Check the network connection and try again; if it still fails, the source may be down or no longer hold this version.`;
  },
  folderTooLarge(subject, limit) {
    const reason = {
      bytes: `they hold more than ${readableBytes(limit.max)} in total`,
      files: `there are more than ${String(limit.max)} files`,
      folders: `there are more than ${String(limit.max)} folders`,
      depth: `folders are nested more than ${String(limit.max)} deep`,
    }[limit.kind];
    return `${subject} was not installed: its files on this machine are too large to verify, because ${reason}. .git, what pack writes into dist/, and the node_modules of a package that runs no service here are not counted. Remove or move what the package does not need, then install it again.`;
  },
  packageIdNotPlain(subject) {
    return `${subject} was not installed: its package id is not a name like com.example.notes (letters, digits, - or _, joined by dots), so nothing was changed. Ask its author to publish it under a valid id.`;
  },
  notInDirectory(subject, problems) {
    const sources = problems === undefined ? "" : ` Some sources could not be fully read, so it may be listed there. Details: ${problems}`;
    return `${subject} was not installed: this machine's directory does not list it, so nothing was changed. Search for the package again and install from the new result.${sources}`;
  },
};

function viSource(source: InstalledSourceIdentity): string {
  switch (source.kind) {
    case "npm":
      return `gói npm ${source.name}`;
    case "git":
      return `kho git ${source.url}`;
    case "fetched-copy":
      return source.registry === "npm" ? "một gói npm tải về trước đó" : "một kho git tải về trước đó";
    case "local":
      return "một thư mục trên máy này";
    case "unknown":
      return "một nguồn máy này không còn ghi lại";
  }
}

function enSource(source: InstalledSourceIdentity): string {
  switch (source.kind) {
    case "npm":
      return `the npm package ${source.name}`;
    case "git":
      return `the git repository ${source.url}`;
    case "fetched-copy":
      return source.registry === "npm" ? "an npm package fetched earlier" : "a git repository fetched earlier";
    case "local":
      return "a folder on this machine";
    case "unknown":
      return "a source this node no longer has a record of";
  }
}

export function packageRefusalText(locale: AppIntentLocale): PackageRefusalText {
  return locale === "en" ? EN : VI;
}

/** A package as the person knows it: the name its listing shows, or its id when no listing names it. */
export function packageName(entries: readonly DirectoryEntry[], packageId: string): string {
  return entries.find((entry) => entry.packageId === packageId)?.displayName ?? packageId;
}
