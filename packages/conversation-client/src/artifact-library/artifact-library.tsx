import type { ArtifactLibraryItem, ArtifactLibraryResponse, ArtifactLibrarySort, ArtifactTarget } from "@clarkcant/contracts";
import { type ReactElement, useCallback, useEffect, useRef, useState } from "react";

import type { GatewayClient } from "../api.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import { returnFocusTarget } from "../Modal.tsx";
import { keepTabIn } from "../tab-loop.ts";
import type { Creation } from "./creation-progress.ts";
import { type ArtifactCreateRequest, itemMeta, kindById, LibraryBrowse } from "./library-browse.tsx";
import { LibraryFileView, type FileViewClient } from "./library-file-view.tsx";
import { LibraryIcon } from "./library-icons.tsx";

export type { ArtifactCreateRequest } from "./library-browse.tsx";

/**
 * The library: what the person and Clark made, in one summoned place.
 *
 * It reads the node's list and asks the host to open or create through two typed requests; it has no route of its own
 * to either. A create tile is drawn only for a kind the node says can be made here now, and a card offers only what
 * can be carried out from where the person is.
 */

export type ArtifactLibraryClient = FileViewClient & Pick<GatewayClient, "library">;

/** What the library asks its host to open. A file's preview is the library's own and needs no host. */
export type ArtifactOpenRequest =
  | { type: "saved-tool"; toolId: string }
  | { type: "widget"; conversationId: string; instanceId: string }
  | { type: "conversation"; conversationId: string }
  | { type: "prompt"; prompt: string };

/** Why a host could not carry out a request, in the person's language, which the library shows as it is. */
export class ArtifactOpenRefused extends Error {}

export interface ArtifactLibraryProps {
  client: ArtifactLibraryClient;
  onClose: () => void;
  /** Rejects to keep the library open and say why. */
  onOpen: (request: ArtifactOpenRequest) => void | Promise<void>;
  onCreate: (request: ArtifactCreateRequest) => void;
  /** Whether the person can be taken to this conversation now. */
  canShowConversation: (conversationId: string) => boolean;
  /** What a create tile started and is still being made. */
  creating?: Creation | undefined;
  onCancelCreating?: () => void;
  now?: () => Date;
}

const SEARCH_DELAY_MS = 200;

type Read = { status: "loading" | "failed"; data?: ArtifactLibraryResponse } | { status: "ready"; data: ArtifactLibraryResponse };

export function ArtifactLibrary({
  client,
  onClose,
  onOpen,
  onCreate,
  canShowConversation,
  creating,
  onCancelCreating,
  now = () => new Date(),
}: ArtifactLibraryProps): ReactElement {
  const t = useT();
  const locale = useLocale();
  const dialog = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [asked, setAsked] = useState("");
  const [kindId, setKindId] = useState<string | undefined>(undefined);
  const [sort, setSort] = useState<ArtifactLibrarySort>("recent");
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<Read>({ status: "loading" });
  const [viewing, setViewing] = useState<ArtifactLibraryItem | undefined>(undefined);
  const [opening, setOpening] = useState<string | undefined>(undefined);
  const [openError, setOpenError] = useState<string | undefined>(undefined);
  /** The card a file view was opened from, which takes the focus back. */
  const returnTo = useRef<string | undefined>(undefined);

  useEffect(() => {
    const timer = window.setTimeout(() => setAsked(query.trim()), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const controller = new AbortController();
    setRead((current) => ({ status: "loading", ...(current.data === undefined ? {} : { data: current.data }) }));
    void client
      .library(
        { ...(asked === "" ? {} : { q: asked }), ...(kindId === undefined ? {} : { kind: kindId }), ...(sort === "recent" ? {} : { sort }) },
        controller.signal,
      )
      .then((data) => {
        if (!controller.signal.aborted) setRead({ status: "ready", data });
      })
      .catch(() => {
        // What was read before is not shown as the answer to this request.
        if (!controller.signal.aborted) setRead({ status: "failed" });
      });
    return () => controller.abort();
  }, [client, asked, kindId, sort, attempt]);

  useEffect(() => {
    const opener = document.activeElement;
    search.current?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = overflow;
      returnFocusTarget(opener)?.focus();
    };
  }, []);

  // Once the reply that was making something ends, the list is read again, so what it made is in it.
  const making = creating !== undefined;
  const wasMaking = useRef(making);
  useEffect(() => {
    if (wasMaking.current && !making) setAttempt((current) => current + 1);
    wasMaking.current = making;
  }, [making]);

  const closeView = useCallback(() => setViewing(undefined), []);

  useEffect(() => {
    if (viewing !== undefined || returnTo.current === undefined) return;
    dialog.current?.querySelector<HTMLElement>(`[data-library-item="${CSS.escape(returnTo.current)}"]`)?.focus();
    returnTo.current = undefined;
  }, [viewing]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const dialogs = document.querySelectorAll('[data-modal="true"]');
      if (dialogs.item(dialogs.length - 1) !== dialog.current) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        // Escape unwinds one step: the file view, then the search words, then the library.
        if (viewing !== undefined) closeView();
        else if (event.target === search.current && search.current?.value !== "") setQuery("");
        else onClose();
      } else if (event.key === "Tab" && dialog.current !== null) {
        event.stopImmediatePropagation();
        keepTabIn(event, dialog.current);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [viewing, closeView, onClose]);

  const request = async (key: string, open: ArtifactOpenRequest): Promise<void> => {
    setOpening(key);
    setOpenError(undefined);
    try {
      await onOpen(open);
      onClose();
    } catch (cause) {
      setOpenError(cause instanceof ArtifactOpenRefused ? cause.message : t("artifacts.openFailed"));
      setOpening(undefined);
    }
  };

  const data = read.data;
  const kinds = data?.kinds ?? [];

  /** The sentence a kind that opens by asking puts in the composer for this item, when it is one of those. */
  const askingFor = (item: ArtifactLibraryItem): { kind: string; prompt: string } | undefined => {
    const kind = kindById(kinds, item.kindId);
    if (kind?.open.type !== "prompt") return undefined;
    const title = item.title.replace(/\s+/g, " ");
    return { kind: kind.names[locale], prompt: kind.open.prompt[locale].replaceAll("{title}", () => title) };
  };

  /*
   * A file is always shown here first, with its preview and Download: a package's kind decides how it is listed and what
   * else can be asked about it, never that the file itself can no longer be reached.
   */
  const openItem = (item: ArtifactLibraryItem): void => {
    const target: ArtifactTarget = item.target;
    if (target.source === "artifact" || target.source === "attachment") {
      setOpenError(undefined);
      returnTo.current = item.itemId;
      setViewing(item);
      return;
    }
    const asking = askingFor(item);
    if (asking !== undefined) {
      void request(item.itemId, { type: "prompt", prompt: asking.prompt });
      return;
    }
    if (target.source === "saved-tool") void request(item.itemId, { type: "saved-tool", toolId: target.toolId });
    else void request(item.itemId, { type: "widget", conversationId: target.conversationId, instanceId: target.instanceId });
  };

  const viewedTarget =
    viewing !== undefined && (viewing.target.source === "artifact" || viewing.target.source === "attachment") ? viewing.target : undefined;
  const viewedAsking = viewing === undefined ? undefined : askingFor(viewing);

  return (
    <>
      <div className="cc-library-scrim" aria-hidden="true" onClick={onClose} />
      <div
        className="cc-library"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cc-library-title"
        ref={dialog}
        tabIndex={-1}
        data-modal="true"
        data-artifact-library="true"
      >
        <header className="cc-library-head">
          <span className="cc-library-mark" aria-hidden="true">
            <LibraryIcon name="canvas" />
          </span>
          <span className="cc-library-product" aria-hidden="true">
            {t("artifacts.product")}
          </span>
          <span className="cc-library-sep" aria-hidden="true">
            /
          </span>
          <div className="cc-library-name">
            <h2 id="cc-library-title">{t("artifacts.title")}</h2>
            <p>{t("artifacts.subtitle")}</p>
          </div>
          {viewing === undefined && (
            <label className="cc-library-search">
              <LibraryIcon name="search" size={16} />
              <input
                type="search"
                ref={search}
                value={query}
                maxLength={120}
                placeholder={t("artifacts.search")}
                aria-label={t("artifacts.searchAria")}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
          )}
          <button type="button" className="cc-icon-btn cc-library-close" onClick={onClose} aria-label={t("artifacts.close")}>
            <LibraryIcon name="close" />
          </button>
        </header>

        <div className="cc-library-body">
          {openError !== undefined && (
            <p className="cc-library-note" role="alert">
              {openError}
            </p>
          )}
          {viewing !== undefined && viewedTarget !== undefined ? (
            <LibraryFileView
              client={client}
              item={viewing}
              target={viewedTarget}
              meta={itemMeta(viewing, kinds, now(), locale, t)}
              onBack={closeView}
              asking={
                viewedAsking === undefined
                  ? undefined
                  : { kind: viewedAsking.kind, onAsk: () => void request(viewing.itemId, { type: "prompt", prompt: viewedAsking.prompt }) }
              }
              onShowConversation={
                viewedTarget.conversationId !== undefined && canShowConversation(viewedTarget.conversationId)
                  ? () => void request(viewing.itemId, { type: "conversation", conversationId: viewedTarget.conversationId! })
                  : undefined
              }
            />
          ) : (
            <LibraryBrowse
              client={client}
              data={data}
              status={read.status}
              kindId={kindId}
              asked={asked}
              sort={sort}
              onSort={setSort}
              opening={opening}
              now={now()}
              canShowConversation={canShowConversation}
              onKind={setKindId}
              onRetry={() => setAttempt((current) => current + 1)}
              onCreate={(created) => {
                onCreate(created);
                onClose();
              }}
              onOpenItem={openItem}
              creating={creating}
              onCancelCreating={onCancelCreating}
            />
          )}
        </div>
      </div>
    </>
  );
}
