import {
  ARTIFACT_LIBRARY_SORTS,
  type ArtifactKindProblemCode,
  type ArtifactLibraryItem,
  type ArtifactLibraryKind,
  type ArtifactLibraryResponse,
  type ArtifactLibrarySort,
} from "@clarkcant/contracts";
import type { ReactElement } from "react";

import { useLocale, useT } from "../i18n/locale-context.tsx";
import type { LocaleChoice } from "../i18n/locale.ts";
import type { MessageKey } from "../i18n/messages.ts";
import type { Creation } from "./creation-progress.ts";
import { LibraryCreationCard } from "./library-creation-card.tsx";
import { relativeTime, sizeLabel } from "./library-format.ts";
import { LibraryIcon } from "./library-icons.tsx";
import { CardPreview, type PreviewClient } from "./library-preview.tsx";

const PROBLEM_MESSAGE: Record<ArtifactKindProblemCode, MessageKey> = {
  unreadable: "artifacts.problem.unreadable",
  "too-large": "artifacts.problem.tooLarge",
  "not-json": "artifacts.problem.notJson",
  invalid: "artifacts.problem.invalid",
  "id-mismatch": "artifacts.problem.idMismatch",
  "saved-tool": "artifacts.problem.savedTool",
  composed: "artifacts.problem.composed",
  "foreign-widget": "artifacts.problem.foreignWidget",
  "wildcard-type": "artifacts.problem.wildcardType",
  "create-without-widget": "artifacts.problem.createWithoutWidget",
  "create-foreign-widget": "artifacts.problem.createForeignWidget",
  duplicate: "artifacts.problem.duplicate",
};

const SORT_MESSAGE: Record<ArtifactLibrarySort, MessageKey> = {
  recent: "artifacts.sort.recent",
  oldest: "artifacts.sort.oldest",
  name: "artifacts.sort.name",
};

/**
 * The library's browse page, drawn from one answer of the node: what can be created, the filters with their counts and
 * the cards. It holds no state and reads nothing but a card's own preview.
 */

/** A create tile was pressed: the sentence for the composer, which the person finishes and sends. */
export interface ArtifactCreateRequest {
  kindId: string;
  prompt: string;
}

export const kindById = (kinds: readonly ArtifactLibraryKind[], id: string): ArtifactLibraryKind | undefined =>
  kinds.find((kind) => kind.id === id);

/** The line under a title: its kind, when it last changed, and its version and size where the node knows them. */
export function itemMeta(
  item: ArtifactLibraryItem,
  kinds: readonly ArtifactLibraryKind[],
  now: Date,
  locale: LocaleChoice,
  t: (key: MessageKey) => string,
): string {
  return [
    kindById(kinds, item.kindId)?.names[locale],
    relativeTime(item.updatedAt, now, locale),
    item.version !== undefined && item.version > 1 ? t("artifacts.version").replace("{version}", String(item.version)) : undefined,
    item.sizeBytes === undefined ? undefined : sizeLabel(item.sizeBytes, locale),
  ]
    .filter((part): part is string => part !== undefined && part !== "")
    .join(" · ");
}

export interface LibraryBrowseProps {
  client: PreviewClient;
  /** The last answer that was read. Absent before the first one and after a read that failed. */
  data: ArtifactLibraryResponse | undefined;
  status: "loading" | "failed" | "ready";
  kindId: string | undefined;
  /** The search words the answer was asked with. */
  asked: string;
  /** The card whose opening is under way. */
  opening: string | undefined;
  now: Date;
  canShowConversation: (conversationId: string) => boolean;
  onKind: (kindId: string | undefined) => void;
  sort?: ArtifactLibrarySort;
  onSort?: (sort: ArtifactLibrarySort) => void;
  onRetry: () => void;
  onCreate: (request: ArtifactCreateRequest) => void;
  onOpenItem: (item: ArtifactLibraryItem) => void;
  /** What a create tile started and is still being made. */
  creating?: Creation | undefined;
  onCancelCreating?: (() => void) | undefined;
}

export function LibraryBrowse({
  client,
  data,
  status,
  kindId,
  asked,
  opening,
  now,
  canShowConversation,
  onKind,
  sort = "recent",
  onSort,
  onRetry,
  onCreate,
  onOpenItem,
  creating,
  onCancelCreating,
}: LibraryBrowseProps): ReactElement {
  const t = useT();
  const locale = useLocale();
  const kinds = data?.kinds ?? [];
  const creatable = kinds.filter((kind) => kind.create !== undefined);
  const chips = kinds.filter((kind) => kind.count > 0 || kind.id === kindId);
  // Shown while the list it would appear in is on screen: every kind, or its own.
  const making = creating !== undefined && asked === "" && (kindId === undefined || kindId === creating.kindId) ? creating : undefined;
  const makingCard =
    making === undefined ? null : (
      <LibraryCreationCard creation={making} kind={kindById(kinds, making.kindId)} onCancel={() => onCancelCreating?.()} />
    );

  /** A card that could only be opened by leaving for another conversation, when the person cannot be taken there now. */
  const blocked = (item: ArtifactLibraryItem): boolean =>
    kindById(kinds, item.kindId)?.open.type !== "prompt" && item.target.source === "widget" && !canShowConversation(item.target.conversationId);

  return (
    <>
      {creatable.length > 0 && (
        <section aria-labelledby="cc-library-create">
          <h3 id="cc-library-create" className="cc-library-section">
            {t("artifacts.create")}
          </h3>
          <ul className="cc-library-tiles">
            {creatable.map((kind) => (
              <li key={kind.id}>
                <button
                  type="button"
                  className="cc-library-tile"
                  data-library-create={kind.id}
                  onClick={() => onCreate({ kindId: kind.id, prompt: kind.create!.prompt[locale] })}
                >
                  <span className="cc-library-kind-icon" data-icon={kind.icon}>
                    <LibraryIcon name={kind.icon} />
                  </span>
                  <span className="cc-library-tile-name">{kind.names[locale]}</span>
                  {kind.description !== undefined && <span className="cc-library-tile-note">{kind.description[locale]}</span>}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Nothing to filter or order yet: only a filter already chosen keeps the row, so it can be taken off. */}
      {data !== undefined && (data.total > 0 || kindId !== undefined) && (
        <div className="cc-library-bar">
          <div className="cc-library-chips" role="group" aria-label={t("artifacts.filterAria")}>
            <button type="button" className="cc-library-chip" aria-pressed={kindId === undefined} onClick={() => onKind(undefined)}>
              {t("artifacts.all")} <span>{data.total}</span>
            </button>
            {chips.map((kind) => (
              <button
                key={kind.id}
                type="button"
                className="cc-library-chip"
                data-library-filter={kind.id}
                aria-pressed={kindId === kind.id}
                onClick={() => onKind(kind.id)}
              >
                {kind.names[locale]} <span>{kind.count}</span>
              </button>
            ))}
          </div>
          <label className="cc-library-sorted">
            {t("artifacts.sort")}
            <select
              value={sort}
              data-library-sort="true"
              onChange={(event) => onSort?.(ARTIFACT_LIBRARY_SORTS.find((value) => value === event.target.value) ?? "recent")}
            >
              {ARTIFACT_LIBRARY_SORTS.map((value) => (
                <option key={value} value={value}>
                  {t(SORT_MESSAGE[value])}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {status === "failed" ? (
        <div className="cc-library-state" role="alert">
          <p>{t("artifacts.failed")}</p>
          <button type="button" className="cc-action" onClick={onRetry}>
            {t("artifacts.retry")}
          </button>
        </div>
      ) : data === undefined ? (
        <p className="cc-library-state" role="status">
          {t("artifacts.loading")}
        </p>
      ) : data.items.length === 0 && making === undefined ? (
        <p className="cc-library-state" role="status">
          {asked === "" ? t("artifacts.empty") : t("artifacts.noMatch").replace("{query}", () => asked)}
        </p>
      ) : (
        <ul className="cc-library-grid" aria-label={t("artifacts.itemsAria")} aria-busy={status === "loading"}>
          {makingCard}
          {data.items.map((item) => {
            const icon = kindById(kinds, item.kindId)?.icon ?? "file";
            const held = blocked(item);
            return (
              <li key={item.itemId}>
                <button
                  type="button"
                  className="cc-library-card"
                  data-library-item={item.itemId}
                  data-library-kind={item.kindId}
                  disabled={held || opening !== undefined}
                  onClick={() => onOpenItem(item)}
                >
                  <CardPreview client={client} target={item.target} sizeBytes={item.sizeBytes} icon={icon} />
                  <span className="cc-library-card-body">
                    <span className="cc-library-kind-icon cc-library-kind-icon-small" data-icon={icon}>
                      <LibraryIcon name={icon} size={13} />
                    </span>
                    <span className="cc-library-card-title">{item.title}</span>
                    <span className="cc-library-card-meta">{itemMeta(item, kinds, now, locale, t)}</span>
                    {item.matched === "content" && <span className="cc-library-card-meta">{t("artifacts.foundInside")}</span>}
                    {held && <span className="cc-library-card-meta">{t("artifacts.blocked")}</span>}
                    {opening === item.itemId && (
                      <span className="cc-library-card-meta" role="status">
                        {t("artifacts.opening")}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {status === "ready" && data?.truncated === true && <p className="cc-library-note">{t("artifacts.truncated")}</p>}
      {status === "ready" && data?.contentPartial === true && <p className="cc-library-note">{t("artifacts.contentPartial")}</p>}
      {data !== undefined && data.problems.length > 0 && (
        <div className="cc-library-note">
          <p>{t("artifacts.problems")}</p>
          <ul>
            {data.problems.map((problem) => (
              <li key={`${problem.packageId}:${problem.kindId}:${problem.code}`} data-library-problem={problem.code}>
                {t(PROBLEM_MESSAGE[problem.code]).replace("{package}", () => problem.packageId).replace("{kind}", () => problem.kindId)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
