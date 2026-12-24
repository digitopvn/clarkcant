import { isDeepStrictEqual } from "node:util";

import { composerReferencesSchema, redactSecrets, referenceToken, type ComposerReference } from "@clarkcant/contracts";
import type { UserMessageInput } from "@clarkcant/core";
import { listProjects, transaction } from "@clarkcant/storage";

import { preferredAppIntentLocale } from "./app-intents.ts";
import { recordTypedName, recordTypedRemoval } from "./learned-names.ts";
import { missedProjectName } from "./local-project-turn.ts";
import { projectAliases } from "./project-aliases.ts";
import { ownerProjectRequest } from "./scheduled-project-scope.ts";
import type { NodeServices } from "./services.ts";
import { selectedProject } from "./voice-project.ts";

type Host = Pick<NodeServices, "runtime" | "conductor" | "projects">;
type Project = Extract<ComposerReference, { kind: "project" }>;
type Command = Parameters<typeof projectAliases>[2] | { kind: "remember"; alias: string };
type AliasReply = NonNullable<UserMessageInput["resolveAccepted"]>;

const remember = /^(?:remember\s+this\s+project\s+as|(?:ghi\s+)?nhớ\s+dự\s+án\s+này\s+là)(?![\p{L}\p{M}\p{N}_])/iu;

function command(text: string, project: Project): Command | undefined {
  const prefix = referenceToken(project) + " ";
  if (!text.startsWith(prefix)) return;
  const words = text.slice(prefix.length);
  if (/^(?:list project aliases|xem tên gọi)$/iu.test(words)) return { kind: "list" };
  const add = /^(?:add project alias|thêm tên gọi) (.+)$/iu.exec(words);
  if (add) return { kind: "add", alias: add[1]! };
  const remove = /^(?:remove project alias|bỏ tên gọi) (.+)$/iu.exec(words);
  if (remove) return { kind: "remove", alias: remove[1]! };
  const normalized = words.normalize();
  const cue = remember.exec(normalized);
  if (cue && normalized.length <= 512 && !/[\r\n]/u.test(normalized)) {
    const name = /^ (?:"([^"]+)"|“([^”]+)”|(.+?))[.!]?$/u.exec(normalized.slice(cue[0].length));
    if (name) return { kind: "remember", alias: name[1] ?? name[2] ?? name[3]! };
  }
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

/** Change the project's names and the record of where each came from together, so the settings list the same names. */
function changeAliases(
  { projects, runtime }: Host, target: Parameters<typeof projectAliases>[1], action: Parameters<typeof projectAliases>[2],
  { conversationId, messageId }: { conversationId: string; messageId: string },
): ReturnType<typeof projectAliases> {
  const deps = { projects, principalId: runtime.identity.ownerPrincipalId };
  const { projectId, name: projectName } = target;
  return transaction(projects.db, () => {
    const result = projectAliases(projects, target, action);
    if (result.ok && action.kind === "add") recordTypedName(deps, { projectId, heard: result.aliases.at(-1)!, conversationId, messageId, at: projects.now() });
    if (result.ok && action.kind === "remove") recordTypedRemoval(deps, { projectId, heard: action.alias, projectName });
    return result;
  });
}

/** An offline checkout cannot supply an @ chip. Only its exact saved name can be forgotten.
 * This grants no access to the folder and never returns the folder's identity to the conversation. */
function offlineName(services: Host, alias: string) {
  const { db, nodeId } = services.projects;
  const [one, two] = listProjects(db, nodeId, -1).filter((row) => row.aliases.includes(alias));
  if (two || !one?.aliasRepositoryId) return;
  const { name, projectId, path, aliasRepositoryId: repositoryId } = one;
  if (checkout(services, { kind: "project", projectId, label: name })) return;
  return { name, projectId, path, repositoryId };
}

/** Reserve even an incomplete alias command for a local reply. Only the accepted owner's exact selection can act. */
export function projectAliasTurn(
  services: Host, principalId: string, conversationId: string, text: string, references: unknown, composerOnly: boolean,
): { alias: AliasReply; checkCorrection?: () => string | undefined } | undefined {
  // Recognize a leading command only. A project chip can also introduce an ordinary question.
  const items = composerReferencesSchema.safeParse(references).data?.items;
  let words = text.normalize().trimStart();
  const tokens = (items ?? []).map((item) => referenceToken(item).normalize()).sort((a, b) => b.length - a.length);
  while (words.startsWith("@")) {
    const token = tokens.find((name) => words.toLowerCase().startsWith(name.toLowerCase() + " "));
    words = words.slice(token?.length ?? /^\S+/u.exec(words)![0].length).trimStart();
  }
  if (!remember.test(words) &&
      !/^(?:(?:add|remove|list|forget)\s+project\s+alias(?:es)?|(?:thêm|bỏ|xem)\s+tên\s+gọi|quên\s+tên\s+gọi\s+dự\s+án)(?![\p{L}\p{M}\p{N}_])/iu.test(words)) return;
  // Composer resolution normally folds duplicate chips. A command must have exactly one as submitted.
  const project = items?.length === 1 && items[0]?.kind === "project" ? items[0] : undefined;
  const action = project && command(text, project);
  const owner = composerOnly && principalId === services.runtime.identity.ownerPrincipalId;
  const forget = owner && !items?.length ? /^(?:forget project alias|quên tên gọi dự án) (.+)$/iu.exec(text)?.[1] : undefined;
  const offline = forget && offlineName(services, forget);
  const pinned = owner && project && action
    ? checkout(services, project) : undefined;
  const missed = () => pinned && action?.kind === "remember"
    ? missedProjectName(services.projects, principalId, conversationId, action.alias) : undefined;
  const original = missed();

  const resolve: AliasReply = (message) => {
    const { projects, conductor, runtime } = services;
    const en = preferredAppIntentLocale(conductor, principalId) === "en";
    const retry = { text: en
      ? "No aliases changed. Select one approved Git project with @, then type “list project aliases” without attachments."
      : "Chưa đổi tên gọi. Hãy chọn một dự án Git được phép bằng @ rồi gõ “xem tên gọi”, không đính kèm tệp." };
    const [first, second] = message.blocks;
    if (!owner || principalId !== runtime.identity.ownerPrincipalId || message.conversationId !== conversationId ||
        message.origin !== "person" || message.surface !== "composer" || message.authorNodeId !== runtime.identity.nodeId ||
        first?.type !== "text" || first.content !== text ||
        !ownerProjectRequest(projects, message.conversationId, principalId, message.messageId)) return retry;
    if (forget) {
      if (!offline || message.blocks.length !== 1 || !isDeepStrictEqual(offline, offlineName(services, forget)) ||
          !changeAliases(services, offline, { kind: "remove", alias: forget }, message).ok) {
        return { text: en
          ? "No change. Use the exact saved alias of one unavailable project, or select an available project with @."
          : "Chưa thay đổi gì. Hãy gõ đúng tên gọi đã lưu cho một dự án không còn truy cập được hoặc chọn dự án hiện có bằng @." };
      }
      return { text: en ? `Forgot the saved alias “${redactSecrets(forget)}” on this device.`
        : `Đã quên tên gọi “${redactSecrets(forget)}” trên máy này.` };
    }
    if (!pinned || !project || !action || message.blocks.length !== 2 ||
        second?.type !== "reference" || !isDeepStrictEqual(second.reference, project) ||
        !isDeepStrictEqual(pinned, checkout(services, project))) return retry;
    if (action.kind === "remember" && !original) return { text: en
      ? "No name saved. Right after a failed search, select the project with @, type “remember this project as” and repeat the exact name you searched for."
      : "Chưa lưu tên gọi. Ngay sau khi tìm dự án không thành công, hãy chọn dự án bằng @, gõ “nhớ dự án này là” rồi nhập đúng tên vừa tìm." };
    const result = changeAliases(services, pinned, action.kind === "remember" ? { kind: "add", alias: action.alias } : action, message);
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
      ? "On this device, aliases can identify this project in searches, new voice conversations and future actions, including timers."
      : "Trên máy này, tên gọi giúp xác định dự án khi tìm kiếm, trong những lần nói chuyện mới và trong các yêu cầu sau này, kể cả hẹn giờ.";
    const name = redactSecrets(project.label);
    if (action.kind === "list") {
      const names = result.aliases.map((alias) => `“${redactSecrets(alias)}”`).join(", ");
      const summary = en ? (names ? `Aliases for ${name} are ${names}.` : `${name} has no aliases.`)
        : (names ? `Tên gọi của ${name} gồm ${names}.` : `${name} chưa có tên gọi khác.`);
      return { text: `${summary} ${result.suspended ? suspended : scope}` };
    }
    const added = action.kind !== "remove";
    const alias = redactSecrets(added ? result.aliases.at(-1)! : action.alias);
    if (result.suspended) {
      const removed = en ? `Removed “${alias}” for ${name}.` : `Đã bỏ tên gọi “${alias}” cho ${name}.`;
      return { text: result.aliases.length ? `${removed} ${suspended}` : removed };
    }
    return { text: en
      ? `${added ? "Added" : "Removed"} “${alias}” for ${name}. ${scope} To undo, select @${name} and type “${added ? "remove" : "add"} project alias ${alias}”.`
      : `Đã ${added ? "thêm" : "bỏ"} tên gọi “${alias}” cho ${name}. ${scope} Để hoàn tác, chọn @${name} rồi gõ “${added ? "bỏ" : "thêm"} tên gọi ${alias}”.` };
  };
  if (!pinned || action?.kind !== "remember") return { alias: resolve };
  // Both message routes run this after validating references, before appending anything.
  // A delayed correction must leave a newer question available for its own answer.
  return {
    alias: resolve,
    checkCorrection() {
      if (isDeepStrictEqual(original, missed())) return;
      return preferredAppIntentLocale(services.conductor, principalId) === "en"
        ? "The conversation changed. No name saved. Search for the project again."
        : "Cuộc trò chuyện đã thay đổi. Chưa lưu tên gọi. Hãy tìm lại dự án.";
    },
  };
}
