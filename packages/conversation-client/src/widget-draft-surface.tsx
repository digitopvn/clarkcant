/**
 * A note or form drawn with the draft the node keeps for it: it waits for the kept words before it can be typed in,
 * says when they could not be kept, and asks which to keep when another window wrote different ones.
 */

import { Fragment, type ReactElement, useCallback, useEffect, useSyncExternalStore } from "react";

import { useT } from "./i18n/locale-context.tsx";
import type { DraftStore, HeldDraft } from "./widget-drafts.ts";

export function DraftedWidget({
  store,
  conversationId,
  instanceId,
  children,
}: {
  store: DraftStore;
  conversationId: string;
  instanceId: string;
  children: (held: HeldDraft) => ReactElement;
}): ReactElement {
  const t = useT();
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const read = (): HeldDraft => store.snapshot(conversationId, instanceId);
  const held = useSyncExternalStore(subscribe, read, read);
  useEffect(() => store.load(conversationId, instanceId), [store, conversationId, instanceId]);

  if (held.status === "loading") {
    return (
      <p className="cc-freshness" data-draft-loading="true" role="status" style={{ padding: "var(--cc-space-md)" }}>
        {t("widgets.draft.loading")}
      </p>
    );
  }
  return (
    <>
      {held.conflict !== undefined && (
        <div className="cc-freshness" data-draft-conflict="true" role="alert">
          <p style={{ margin: 0 }}>{t("widgets.draft.conflict")}</p>
          <div className="cc-card-actions">
            <button type="button" className="cc-action" data-draft-keep="true" onClick={() => store.keepMine(conversationId, instanceId)}>
              {t("widgets.draft.keepMine")}
            </button>
            <button type="button" className="cc-action" data-draft-take="true" onClick={() => store.takeTheirs(conversationId, instanceId)}>
              {t("widgets.draft.takeTheirs")}
            </button>
          </div>
        </div>
      )}
      {held.save === "failed" && (
        <p className="cc-freshness" data-draft-unkept="true" role="status">
          {t("widgets.draft.failed")}
        </p>
      )}
      <Fragment key={held.generation}>{children(held)}</Fragment>
    </>
  );
}
