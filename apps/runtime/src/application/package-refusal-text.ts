import type { AppIntentLocale } from "@clarkcant/contracts";
import { readableBytes, type PackageLimit } from "@clarkcant/core";

/**
 * The sentences a refused package change is answered with, in the person's language. Each says what happened, what was
 * left as it was, and what to do next. The client shows them after its own "could not install" line, so they are
 * sentences rather than codes.
 */

export interface PackageRefusalText {
  /** A folder on this machine past one of the bounds the node copies or digests within. */
  folderTooLarge(subject: string, limit: PackageLimit): string;
}

const VI: PackageRefusalText = {
  folderTooLarge(subject, limit) {
    const reason = {
      bytes: `tổng dung lượng vượt ${readableBytes(limit.max)}`,
      files: `có hơn ${String(limit.max)} tệp`,
      folders: `có hơn ${String(limit.max)} thư mục`,
      depth: `thư mục lồng nhau quá ${String(limit.max)} cấp`,
    }[limit.kind];
    return `Chưa cài ${subject}: tệp trên máy này quá lớn để kiểm tra, vì ${reason}. Không tính .git, node_modules và các tệp do lệnh pack ghi vào dist/. Hãy xoá hoặc chuyển đi những gì gói không cần, rồi cài lại.`;
  },
};

const EN: PackageRefusalText = {
  folderTooLarge(subject, limit) {
    const reason = {
      bytes: `they hold more than ${readableBytes(limit.max)} in total`,
      files: `there are more than ${String(limit.max)} files`,
      folders: `there are more than ${String(limit.max)} folders`,
      depth: `folders are nested more than ${String(limit.max)} deep`,
    }[limit.kind];
    return `${subject} was not installed: its files on this machine are too large to verify, because ${reason}. .git, node_modules and what pack writes into dist/ are not counted. Remove or move what the package does not need, then install it again.`;
  },
};

export function packageRefusalText(locale: AppIntentLocale): PackageRefusalText {
  return locale === "en" ? EN : VI;
}
