import { describeAppIntent, type AppIntentLocale, type AppIntentResolution } from "@clarkcant/contracts";
import type { SavedToolTarget } from "@clarkcant/core";
import { listSavedToolNames, type Database } from "@clarkcant/storage";

/**
 * The node's half of opening a saved tool by command: which tools a sentence may name, and whether the one a sentence, a
 * click or the agent named is there.
 *
 * Both answers come from the store the list itself is drawn from, so a command cannot name a tool the list does not
 * show: another person's, or one that was removed.
 */

export function savedToolTargetsOf(db: Database, principalId: string): SavedToolTarget[] {
  return listSavedToolNames(db, principalId);
}

/** The decision with the tool's own name filled in, or a refusal when the tool it names is not there. */
export function checkedSavedTool(
  db: Database,
  principalId: string,
  resolution: Exclude<AppIntentResolution, { kind: "none" | "refused" }>,
  locale: AppIntentLocale,
): Exclude<AppIntentResolution, { kind: "none" }> {
  if (resolution.kind !== "intent" || resolution.intent.kind !== "tools.open") return resolution;
  const asked = resolution.intent.savedToolId;
  if (asked === undefined) return resolution;
  const tool = listSavedToolNames(db, principalId).find((candidate) => candidate.toolId === asked);
  if (tool === undefined) {
    return {
      kind: "refused",
      say:
        locale === "en"
          ? "That saved tool is not here any more, so nothing was opened. Type /tools to see the ones you have."
          : "Công cụ đã lưu đó không còn ở đây, nên tôi chưa mở gì cả. Gõ /tools để xem các công cụ đang có.",
    };
  }
  const intent = { ...resolution.intent, savedToolName: tool.name };
  return { ...resolution, intent, readBack: describeAppIntent(intent, locale) };
}
