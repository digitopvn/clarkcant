import type { AppIntentLocale } from "@clarkcant/contracts";

/**
 * The line a worker writes about its deciding tool call, worded for the owner.
 *
 * The task records it as written (`apps/worker/src/index.ts`), with the worker's own tool names, which mean nothing to a
 * person. Only those fixed forms are read here; what the tool returned is quoted as it was, and any other text is left
 * alone.
 */

/** A worker tool is always `words_joined`, and `session` stands for the run itself. Prose does not start like that. */
const TOOL = "(?:[a-z]+(?:_[a-z0-9]+)+|session)";
const REPORTED = new RegExp(`^${TOOL} reported: (.*?)(?: \\(succeeded after (\\d+) earlier failed attempts?\\))?$`, "su");
const WITHHELD = new RegExp(`^${TOOL} reported (\\S+) data, withheld from the model(?: \\(succeeded after \\d+ earlier failed attempts?\\))?$`, "u");
const FAILED = new RegExp(`^${TOOL} failed: (.*)$`, "su");
const NOTHING_FOUND = new RegExp(`^${TOOL} found nothing, and nothing was verified afterwards: (.*)$`, "su");
const NO_TOOL_USED = /^the model answered without using any of its tools \([^)]*\), so nothing was done; /u;

/** The owner's wording of a worker's line, or `undefined` when the text is not one. */
export function runReportOwnerText(summary: string, locale: AppIntentLocale): string | undefined {
  const en = locale === "en";
  const quoted = (text: string): string => `“${text}”`;
  let found = REPORTED.exec(summary);
  if (found) {
    const [, output = "", attempts] = found;
    const said = en ? `the tool returned ${quoted(output)}` : `công cụ trả về ${quoted(output)}`;
    if (attempts === undefined) return said;
    return en
      ? `${said} (worked after ${attempts} failed ${attempts === "1" ? "attempt" : "attempts"})`
      : `${said} (làm được sau ${attempts} lần không thành công)`;
  }
  found = WITHHELD.exec(summary);
  if (found) {
    return en
      ? `the result carried ${found[1] ?? ""} data, so it was withheld from the model`
      : `kết quả mang dữ liệu ${found[1] ?? ""} nên không được đưa cho mô hình`;
  }
  found = FAILED.exec(summary);
  if (found) {
    const why = found[1] === "tool reported an error" ? (en ? "the tool reported an error" : "công cụ báo lỗi") : quoted(found[1] ?? "");
    return en ? `a step did not work: ${why}` : `một bước không làm được: ${why}`;
  }
  found = NOTHING_FOUND.exec(summary);
  if (found) {
    return en
      ? `it found nothing, and nothing was verified afterwards: ${quoted(found[1] ?? "")}`
      : `không tìm thấy gì và sau đó chưa xác minh được gì: ${quoted(found[1] ?? "")}`;
  }
  if (NO_TOOL_USED.test(summary)) {
    return en
      ? "the model answered without using any of its tools, so nothing was done; it may not be able to call tools"
      : "mô hình trả lời mà không dùng công cụ nào, nên chưa làm được gì; có thể mô hình này không gọi được công cụ";
  }
  return undefined;
}
