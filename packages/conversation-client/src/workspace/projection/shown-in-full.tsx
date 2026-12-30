import type { ReactElement } from "react";

import type { LeftOut, ScreenShape, WaitingItem } from "@clarkcant/contracts";

import { useT } from "../../i18n/locale-context.tsx";
import { useScreenShape } from "./screen-shape.ts";

/** What a decision covers and this screen cannot show: what the item leaves out, or fields of a listing nobody here reads. */
export type NotShown = LeftOut | "fields";

/** The most of a command an inbox item carried on a node that did not say when it left some out. */
const COMMAND_KEPT = 2_000;

/**
 * What of a waiting decision the person could not read here, or `undefined` when all of it is on the item.
 *
 * The node says it. One from before it did is read by what it is known to have cut, so an old node is no way round.
 */
export function notShown(item: WaitingItem): NotShown | undefined {
  switch (item.kind) {
    case "command-approval":
      return item.leftOut ?? (item.command === undefined || item.command.length >= COMMAND_KEPT ? "command" : undefined);
    case "task-approval":
      return item.leftOut ?? (item.description.trimEnd().endsWith("…") ? "description" : undefined);
    case "install-approval":
      return item.unreadFields === undefined ? undefined : "fields";
    case "capability-approval":
    case "question":
    case "credential-request":
      return undefined;
  }
}

/**
 * Whether saying yes is held back on this kind of screen.
 *
 * A phone shows one thing at a time and is looked at in passing, so what it does not have it says, and it does not ask
 * for a yes without it. Saying no is always possible: it lets nothing happen that was not read. A larger screen goes on
 * as it did, where the conversation the question came from is open beside it.
 */
export const heldBack = (shape: ScreenShape, missing: NotShown | undefined): missing is NotShown => shape === "phone" && missing !== undefined;

/** Why there is no Approve here and where there is one. Draws nothing where nothing is missing. */
export function NotShownHere({ missing }: { missing: NotShown | undefined }): ReactElement | null {
  const t = useT();
  const shape = useScreenShape();
  if (missing === undefined) return null;
  const held = heldBack(shape, missing);
  // Off a phone only a command that was cut needs saying: the rest is said by the item's own words.
  if (!held && missing !== "command") return null;
  return (
    <p className="cc-not-shown" role="note" data-not-shown={missing} data-held-back={held ? "true" : undefined}>
      {t(`screens.notShown.${missing}`)}
      {held && ` ${t(missing === "command" ? "screens.notShown.inConversation" : "screens.notShown.elsewhere")}`}
    </p>
  );
}
