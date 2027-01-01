import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * In Vietnamese, Clark has one word for itself: "tui" (DESIGN.md).
 *
 * Every text the product can show or say is read for the other two. What Clark listens for is left alone, because people
 * use all three, and so are words that are the person's own or mean "your own". Each of those is named below, so a new
 * "tôi" or "mình" in a sentence of Clark's fails here.
 */

const ROOT = join(import.meta.dirname, "..", "..", "..");
const OTHER_WORDS = /(?<![\p{L}\p{M}])(?:tôi|mình)(?![\p{L}\p{M}])/giu;

/** Word lists and patterns that read what a person said. Nothing in them is said by Clark. */
const LISTENING = new Set([
  "apps/runtime/src/application/feedback-compose.ts",
  "apps/runtime/src/coding-agents/corrections.ts",
  "apps/runtime/src/coding-agents/heard-names.ts",
  "apps/runtime/src/coding-agents/named-branch.ts",
  "apps/runtime/src/learned-names.ts",
  "apps/runtime/src/memory-words.ts",
  "apps/runtime/src/put-right.ts",
  "apps/runtime/src/scene-grounding/remarks.ts",
  "apps/runtime/src/work-stop-target.ts",
  "packages/contracts/src/capture-about.ts",
  "packages/contracts/src/name-words.ts",
  "packages/contracts/src/scene-recall.ts",
  "packages/contracts/src/turn-phrases.ts",
  "packages/contracts/src/website-review.ts",
]);

/** The person speaking (a button or message of theirs), or "mình" meaning "your own" or "its own". */
const NOT_CLARK: Record<string, readonly string[]> = {
  "apps/cli/src/backup-texts.ts": ["giữ riêng cho mình"],
  "apps/runtime/src/app-intents.ts": ["canvas của mình"],
  "apps/runtime/src/desktop-shot.ts": ["màn hình của mình"],
  // VI_ME, which reads who a question about a line of a diff is asked for.
  "apps/runtime/src/diff-anchor/words.ts": ["(?:mình|tôi|tui|em|anh|chị)"],
  "apps/runtime/src/host-text.ts": ["widget của mình", "mà tôi đã ghim"],
  "apps/runtime/src/interactions.ts": ["Mình đã chọn thư mục."],
  "apps/runtime/src/local-project-turn.ts": ["Mình đã chọn thư mục."],
  "apps/runtime/src/notice-text.ts": ["chỉ mình bạn"],
  // PLEASE, which reads what a person says at the end of a request.
  "apps/runtime/src/readme-target.ts": ["(?:mình|tôi|tui|em|minh|toi)"],
  "apps/runtime/src/saved-tools/text.ts": ["Công cụ của tôi"],
  "apps/runtime/src/website-capture-task.ts": ["trình duyệt của mình"],
  "packages/conversation-client/src/i18n/messages-agent-view.ts": ["dự án của tôi"],
  "packages/conversation-client/src/i18n/messages-backup.ts": ["giữ riêng cho mình"],
  "packages/conversation-client/src/i18n/messages-composition.ts": ["Bỏ phần tôi sửa"],
  "packages/conversation-client/src/i18n/messages-decision-provider.ts": ["có sẵn của mình"],
  "packages/conversation-client/src/i18n/messages-desktop-context.ts": ["thứ tôi chỉ vào", "gõ thay tôi"],
  "packages/conversation-client/src/i18n/messages-memory.ts": ["điều đáng nhớ mình nói"],
  "packages/conversation-client/src/i18n/messages-saved-tools.ts": ["tỉ giá tôi nhập"],
  "packages/conversation-client/src/i18n/messages-settings.ts": ["Như tôi", "Hỏi tôi", "giới hạn của mình"],
  "packages/conversation-client/src/i18n/messages-shell.ts": ["Báo cho tôi khi xong"],
  "packages/conversation-client/src/i18n/messages-timeline.ts": [
    "Tôi tự điều khiển",
    "Lưu bản của tôi",
    "Tôi đã kiểm tra",
    "Đoạn tôi chọn",
  ],
  // The instruction that names the two words a model must not call itself.
  "packages/pi-adapter/src/self-word.ts": ['Do not call yourself "tôi" or "mình"'],
  "packages/widget-cli/src/theme-cli.ts": ["Chủ đề của tôi"],
};

/** Every text in a file, comments and patterns aside. */
function texts(file: string): { text: string; line: number }[] {
  const source = ts.createSourceFile(file, readFileSync(join(ROOT, file), "utf8"), ts.ScriptTarget.Latest, true);
  const found: { text: string; line: number }[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) || ts.isJsxText(node)) {
      found.push({ text: node.text.normalize("NFC"), line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("Clark's word for itself in Vietnamese", () => {
  const files = execFileSync("git", ["ls-files", "apps/*/src/**", "packages/*/src/**", "packs/*/src/**"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter((file) => /\.(?:ts|tsx|mjs|cjs)$/u.test(file) && !file.includes("/test-support/") && !LISTENING.has(file));

  it("is the only one in anything the product says", { timeout: 60_000 }, () => {
    const used = new Set<string>();
    const wrong = files.flatMap((file) =>
      texts(file).flatMap(({ text, line }) =>
        [...text.matchAll(OTHER_WORDS)].flatMap((match) => {
          const phrase = NOT_CLARK[file]?.find((allowed) => {
            for (let at = text.indexOf(allowed); at >= 0; at = text.indexOf(allowed, at + 1)) {
              if (at <= match.index && match.index < at + allowed.length) return true;
            }
            return false;
          });
          if (phrase === undefined) return [`${file}:${String(line)}: ${text.slice(Math.max(0, match.index - 40), match.index + 40)}`];
          used.add(`${file}: ${phrase}`);
          return [];
        }),
      ),
    );

    expect(wrong, "Clark calls itself \"tui\". If this text is the person's own words or means \"your own\", name it above").toEqual([]);
    expect(Object.entries(NOT_CLARK).flatMap(([file, phrases]) => phrases.map((phrase) => `${file}: ${phrase}`)).filter((entry) => !used.has(entry))).toEqual([]);
  });
});
