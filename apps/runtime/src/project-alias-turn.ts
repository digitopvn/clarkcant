import { isDeepStrictEqual } from "node:util";

import { composerReferencesSchema, redactSecrets, referenceToken, type ComposerReference } from "@clarkcant/contracts";
import type { UserMessageInput } from "@clarkcant/core";

import { preferredAppIntentLocale } from "./app-intents.ts";
import { projectAliases } from "./project-aliases.ts";
import { ownerProjectRequest } from "./scheduled-project-scope.ts";
import type { NodeServices } from "./services.ts";
import { selectedProject } from "./voice-project.ts";

type Host = Pick<NodeServices, "runtime" | "conductor" | "projects">;
type Project = Extract<ComposerReference, { kind: "project" }>;

function command(text: string, project: Project): Parameters<typeof projectAliases>[2] | undefined {
  const prefix = referenceToken(project) + " ";
  if (!text.startsWith(prefix)) return;
  const words = text.slice(prefix.length);
  if (/^(?:list project aliases|xem tên gọi)$/iu.test(words)) return { kind: "list" };
  const add = /^(?:add project alias|thêm tên gọi) (.+)$/iu.exec(words);
  if (add) return { kind: "add", alias: add[1]! };
  const remove = /^(?:remove project alias|bỏ tên gọi) (.+)$/iu.exec(words);
  if (remove) return { kind: "remove", alias: remove[1]! };
  return;
}

function checkout(services: Host, project: Project) {
  try {
    return selectedProject(services, project);
  } catch {
    // An unreadable or disappearing Git directory cannot identify the checkout.
    return;
  }
}

/** Reserve even an incomplete alias command for a local reply. Only the accepted owner's exact selection can act. */
export function projectAliasTurn(
  services: Host, principalId: string, text: string, references: unknown, composerOnly: boolean,
): UserMessageInput["resolveAccepted"] {
  // Recognize a leading command only. A project chip can also introduce an ordinary question.
  const items = composerReferencesSchema.safeParse(references).data?.items;
  let words = text.normalize().trimStart();
  const tokens = (items ?? []).map((item) => referenceToken(item).normalize()).sort((a, b) => b.length - a.length);
  while (words.startsWith("@")) {
    const token = tokens.find((name) => words.toLowerCase().startsWith(name.toLowerCase() + " "));
    words = words.slice(token?.length ?? /^\S+/u.exec(words)![0].length).trimStart();
  }
  if (!/^(?:(?:add|remove|list)\s+project\s+alias(?:es)?|(?:thêm|bỏ|xem)\s+tên\s+gọi)(?![\p{L}\p{M}\p{N}_])/iu.test(words)) return;
  // Composer resolution normally folds duplicate chips. A command must have exactly one as submitted.
  const project = items?.length === 1 && items[0]?.kind === "project" ? items[0] : undefined;
  const action = project && command(text, project);
  const pinned = composerOnly && principalId === services.runtime.identity.ownerPrincipalId && project && action
    ? checkout(services, project) : undefined;

  return (message) => {
    const { projects, conductor, runtime } = services;
    const en = preferredAppIntentLocale(conductor, principalId) === "en";
    const retry = { text: en
      ? "No aliases changed. Select one approved Git project with @, then type “list project aliases” without attachments."
      : "Chưa đổi tên gọi. Hãy chọn một dự án Git được phép bằng @ rồi gõ “xem tên gọi”, không đính kèm tệp." };
    const [first, second] = message.blocks;
    if (!pinned || !project || !action || principalId !== runtime.identity.ownerPrincipalId ||
        message.origin !== "person" || message.surface !== "composer" || message.authorNodeId !== runtime.identity.nodeId ||
        message.blocks.length !== 2 || first?.type !== "text" || first.content !== text ||
        second?.type !== "reference" || !isDeepStrictEqual(second.reference, project) ||
        !ownerProjectRequest(projects, message.conversationId, principalId, message.messageId) ||
        !isDeepStrictEqual(pinned, checkout(services, project))) return retry;
    const result = projectAliases(projects, pinned, action);
    const suspended = en
      ? "The checkout changed. Old aliases are suspended. Remove them before adding names to this checkout."
      : "Kho Git đã thay đổi nên các tên gọi cũ đang tạm ngưng. Hãy bỏ hết tên cũ trước khi thêm tên cho kho này.";
    if (!result.ok) {
      switch (result.reason) {
        case "stale": return retry;
        case "replaced": return { text: suspended };
        case "conflict": return { text: en
          ? "That name is already in use. Nothing changed. Choose a different alias."
          : "Tên này đã được dùng. Chưa thay đổi gì. Hãy chọn tên gọi khác." };
        case "invalid": return { text: en
          ? "Nothing changed. Use a name with 3–80 characters and up to four words. Leave out private information and paths."
          : "Chưa thay đổi gì. Hãy dùng tên dài 3–80 ký tự, tối đa bốn từ. Bỏ thông tin riêng tư và đường dẫn." };
        case "limit": return { text: en
          ? "This project already has eight aliases. Remove one before adding another."
          : "Dự án đã có tám tên gọi. Hãy bỏ một tên trước khi thêm tên khác." };
        case "missing": return { text: en
          ? "Nothing removed. Type “list project aliases” after the project and use the exact spelling shown."
          : "Chưa bỏ tên nào. Gõ “xem tên gọi” sau dự án rồi dùng đúng cách viết trong danh sách." };
      }
    }
    const scope = en
      ? "On this device, aliases can identify this project in searches, new voice sessions and future actions, including timers."
      : "Trên máy này, tên gọi giúp xác định dự án khi tìm kiếm, trong phiên thoại mới và trong các yêu cầu sau này, kể cả hẹn giờ.";
    const name = redactSecrets(project.label);
    if (action.kind === "list") {
      const names = result.aliases.map((alias) => `“${redactSecrets(alias)}”`).join(", ");
      const summary = en ? (names ? `Aliases for ${name} are ${names}.` : `${name} has no aliases.`)
        : (names ? `Tên gọi của ${name} gồm ${names}.` : `${name} chưa có tên gọi khác.`);
      return { text: `${summary} ${result.suspended ? suspended : scope}` };
    }
    const added = action.kind === "add";
    const alias = redactSecrets(added ? result.aliases.at(-1)! : action.alias);
    if (result.suspended) {
      const removed = en ? `Removed “${alias}” for ${name}.` : `Đã bỏ tên gọi “${alias}” cho ${name}.`;
      return { text: result.aliases.length ? `${removed} ${suspended}` : removed };
    }
    return { text: en
      ? `${added ? "Added" : "Removed"} “${alias}” for ${name}. ${scope} To undo, select @${name} and type “${added ? "remove" : "add"} project alias ${alias}”.`
      : `Đã ${added ? "thêm" : "bỏ"} tên gọi “${alias}” cho ${name}. ${scope} Để hoàn tác, chọn @${name} rồi gõ “${added ? "bỏ" : "thêm"} tên gọi ${alias}”.` };
  };
}
