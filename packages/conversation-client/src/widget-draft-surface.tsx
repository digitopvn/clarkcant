/**
 * A note or form drawn with the draft the node keeps for it: it waits for the kept words before it can be typed in,
 * says when they could not be kept and why, asks which to keep when another window wrote different ones, and says when
 * another window already sent a form's words.
 */

import { Fragment, type ReactElement, useCallback, useEffect, useRef, useSyncExternalStore } from "react";

import { useT } from "./i18n/locale-context.tsx";
import type { DraftStore, HeldDraft } from "./widget-drafts.ts";

/** What is said when the words on screen are not kept, by why. */
const UNKEPT = { failed: "widgets.draft.failed", refused: "widgets.draft.refused", gone: "widgets.draft.gone" } as const;

export function DraftedWidget({
  store,
  conversationId,
  instanceId,
  onReturn,
  savedRevision,
  children,
}: {
  store: DraftStore;
  conversationId: string;
  instanceId: string;
  /** Called when what another window may have changed is to be read again: the page is returned to, or a note was saved. */
  onReturn?: (() => void) | undefined;
  /** The saved version a note is drawn over. The node can say it changed while the person never leaves the page. */
  savedRevision?: unknown;
  children: (held: HeldDraft) => ReactElement;
}): ReactElement {
  const t = useT();
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const read = (): HeldDraft => store.snapshot(conversationId, instanceId);
  const held = useSyncExternalStore(subscribe, read, read);
  useEffect(() => store.load(conversationId, instanceId), [store, conversationId, instanceId]);
  const returned = useRef(onReturn);
  returned.current = onReturn;
  useEffect(() => {
    const back = (): void => {
      if (document.visibilityState === "visible") returned.current?.();
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, []);
  // A save made elsewhere drops the node's one draft, so words still held here have to be kept there again.
  useEffect(() => {
    if (savedRevision !== undefined) returned.current?.();
  }, [savedRevision]);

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
      {held.sentElsewhere !== undefined && (
        <p className="cc-freshness" data-draft-sent-elsewhere={held.sentElsewhere} role="status">
          {t(held.sentElsewhere === "done" ? "widgets.draft.sentElsewhere" : "widgets.draft.sentElsewhereWaiting")}
        </p>
      )}
      {(held.save === "failed" || held.save === "refused" || held.save === "gone") && (
        <p className="cc-freshness" data-draft-unkept={held.save} role="status">
          {t(UNKEPT[held.save])}
        </p>
      )}
      <Fragment key={held.generation}>{children(held)}</Fragment>
    </>
  );
}
