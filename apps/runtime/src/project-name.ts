import type { ProjectRecord } from "@clarkcant/storage";

/** File and project names sharing a prefix remain distinct, including across languages. */
function exactProjectName(name: string): RegExp {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_.-])${escaped}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])`, "gu");
}

/** Normalize a potentially long message just once when checking it against the project index. */
export function projectNameMatcher(text: string): (name: string) => boolean {
  const normalized = text.normalize().toLowerCase();
  return (name) => {
    const word = name.normalize().toLowerCase();
    return word !== "" && normalized.includes(word) && exactProjectName(word).test(normalized);
  };
}

export function mentionsProject(text: string, name: string): boolean {
  return projectNameMatcher(text)(name);
}

const marker = /(?:^|\s)(?:project|repository|repo|kho git|dự án|du an)(?=\s|[.,;:!?]|$)/u;
const prefix = /(?:^|\s)(?:project|repository|repo|kho git|dự án|du an)\s+(?:(?:called|named|tên|ten)\s+)?$/u;
const postfix = /^\s+(?:project|repo|repository)(?=\s|[.,;:!?]|$)/u;
const continuation = /^(?:(?:and|và|va|then|rồi|roi)\s+)?(?:check|verify|read|edit|replace|fix|update|change|keep|do|only|use|save|write|run|look|kiểm tra|kiem tra|đọc|doc|sửa|sua|thay|giữ|ghi|chỉ|chi|không|khong|cập nhật|cap nhat)(?:\s|$)/u;

function targetPosition(before: string, after: string): boolean {
  const leading = prefix.exec(before);
  const trailing = leading ? null : postfix.exec(after);
  if (!leading && !trailing && !/(?:^|\s)(?:in|trong)\s+$/u.test(before)) return false;
  const left = leading ? before.slice(0, leading.index) : before;
  const right = after.slice(trailing?.[0].length ?? 0).trim();
  // Check both sides of the complete name, so punctuation or an unindexed second
  // target cannot turn a choice into a single authorized project.
  if (marker.test(left) || marker.test(right)) return false;
  if (/(?:^|\s)(?:or|either|and|và|va|hoặc|hoac|hay)\s+(?:(?:the|in|git|kho)\s+)*$/u.test(left.trimEnd() + " ") ||
      /(?:^|\s)(?:not|never|dont|đừng|không|khong|ngoại trừ|except)\s+[^,.;!?\n]*$/u.test(left)) return false;
  return projectContinuation(right, trailing !== null);
}

export function projectContinuation(right: string, followsMarker = true): boolean {
  if (followsMarker && /^(?:please|nhé|nha)[.!]?$/u.test(right)) return true;
  if (!right || /^[.!?](?:\s|$)/u.test(right) || /^(?:nằm |nam )?(?:ở đâu|o dau)[.?!]?$/u.test(right)) return true;
  if (/^(?:on|in|at|for|to|with|locally|trên|tren|vào|vao|để|de|sau|lúc|luc)(?:\s|$)/u.test(right)) return true;
  return continuation.test(right.replace(/^[,;:]\s*/u, ""));
}

/** A longer name consumes a marker inside it. Never shorten that name to agree with a tool argument. */
export function projectTarget(text: string, projects: readonly ProjectRecord[]) {
  const matches: { project: ProjectRecord; name: string; start: number; end: number }[] = [];
  const ungroup = (s: string) => s.replace(/["'“”‘’`()[\]{}]/gu, "");
  for (const project of projects) {
    for (const name of [project.name, ...project.aliases]) {
      const word = name.normalize().toLowerCase();
      if (!word || word.length > 128 || !text.includes(word)) continue;
      for (const { index: start } of text.matchAll(exactProjectName(word))) {
        const end = start + word.length;
        // Only consume delimiters closing this name. A quoted second target can begin with a verb.
        const after = text.slice(end).replace(/^["”’'`)\]}]+/u, "");
        if (targetPosition(ungroup(text.slice(0, start)), after)) {
          matches.push({ project, name, start, end });
        }
      }
    }
  }
  const [whole] = matches.sort((a, b) => (b.end - b.start) - (a.end - a.start));
  if (!whole || matches.some((other) => other.start < whole.start || other.end > whole.end ||
      (other.start === whole.start && other.end === whole.end && other.project.projectId !== whole.project.projectId))) return;
  return whole;
}
