import { describeAppIntent, type AppIntentLocale, type AppIntentResolution } from "@clarkcant/contracts";
import type { SavedToolTarget } from "@clarkcant/core";
import { findCompositionByInstance, getWidgetInstance, listSavedToolNames, type Database } from "@clarkcant/storage";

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

/**
 * "Save this as a tool" with the mini-app it is about, so a sentence, a command and a press all name the same one.
 *
 * A press names it. Words do not, so they mean the one the screen has open or selected; something else open is not a
 * mini-app, and then, as with nothing open, the screen takes the newest. One that is gone or another person's is refused
 * rather than swapped for the newest: the form would be about something the person is not looking at.
 */
export function checkedMiniApp(
  db: Database,
  principalId: string,
  resolution: Exclude<AppIntentResolution, { kind: "none" | "refused" }>,
  open: string | undefined,
  locale: AppIntentLocale,
): Exclude<AppIntentResolution, { kind: "none" }> {
  if (resolution.kind !== "intent" || resolution.intent.kind !== "tools.save") return resolution;
  const pressed = resolution.intent.savedToolSource;
  const instanceId = pressed ?? open;
  if (instanceId === undefined) return resolution;
  if (findCompositionByInstance(db, instanceId, principalId) === undefined) {
    if (pressed === undefined && getWidgetInstance(db, instanceId)?.ownerPrincipalId === principalId) return resolution;
    return {
      kind: "refused",
      say:
        locale === "en"
          ? "The mini-app you have open is not here any more, so there is nothing to save as a tool. Nothing was changed."
          : "Mini-app bạn đang mở không còn ở đây, nên chưa có gì để lưu thành công cụ. Chưa có gì thay đổi.",
    };
  }
  const intent = { ...resolution.intent, savedToolSource: instanceId };
  return { ...resolution, intent, readBack: describeAppIntent(intent, locale) };
}
