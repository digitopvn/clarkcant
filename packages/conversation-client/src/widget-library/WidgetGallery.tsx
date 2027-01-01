import { type ReactElement } from "react";

import { type WidgetCatalogEntry, catalogName, fixtureIn } from "@clarkcant/widget-catalog";

import { useLocale, useT } from "../i18n/locale-context.tsx";
import { familyLabel } from "./family-labels.ts";
import { WidgetPreview } from "./WidgetPreview.tsx";

/**
 * The gallery.
 *
 * Two decisions are visible here.
 *
 * **Media and embeds are not mounted in the grid.** The production renderers for YouTube, video and
 * audio create an `<iframe>`, a `<video>` and an `<audio>`; a grid that mounted every card at once would issue requests to
 * a third party and load media merely because somebody opened a catalogue. Those cards show the
 * widget's own text alternative and say the live view is one step away.
 *
 * A widget that runs in its own frame is the same: its code belongs to the package, so a card shows the widget's own
 * text alternative and runs none of it.
 *
 * **The card is a button.** Pointer, keyboard and voice all reach the same `select` action, and hover
 * reveals nothing that is not also reachable by focus. Its preview is inert, so a click anywhere on the
 * card, including on a control the preview draws, selects the card.
 */

/** Definitions whose renderer reaches outside the document, so a grid is the wrong place to draw them. */
const EMBEDDED_DEFINITION_IDS: readonly string[] = [
  "canvas.youtube@1",
  "canvas.video@1",
  "canvas.audio@1",
  "canvas.image@1",
  "canvas.carousel@1",
  "canvas.gallery@1",
];

export function isEmbeddedPreview(definitionId: string): boolean {
  return EMBEDDED_DEFINITION_IDS.includes(definitionId);
}

export interface WidgetGalleryProps {
  entries: readonly WidgetCatalogEntry[];
  onSelect: (cardId: string) => void;
  /**
   * Whether each card prints its semantic description. That text is written for the model and for assistive
   * technology ("Line chart over a dataset reference"), so browsing shows the picture, the name and the family, and
   * the description stays in the card's accessible name, the detail view and the Lab.
   */
  showDescription?: boolean;
  /** Which part of the library this grid is: the built-in catalog, or what installed packages declare. */
  grid?: "builtin" | "installed";
}

export function WidgetGallery({ entries, onSelect, showDescription = false, grid = "builtin" }: WidgetGalleryProps): ReactElement {
  const t = useT();
  const locale = useLocale();
  if (entries.length === 0) {
    return (
      <p className="cc-widget-library-empty" data-widget-library-empty="true" role="status">
        {t("widgets.gallery.noMatches")}
      </p>
    );
  }

  return (
    <ul className="cc-widget-grid" {...(grid === "builtin" ? { "data-widget-grid": "true" } : { "data-widget-grid-installed": "true" })}>
      {entries.map((entry) => {
        const fixture = entry.fixtures[0];
        const framed = entry.definition.renderer === "isolated-app";
        return (
          <li key={entry.cardId} className="cc-widget-card">
            <button
              type="button"
              className="cc-widget-card-btn"
              onClick={() => onSelect(entry.cardId)}
              aria-label={t("widgets.gallery.cardAria")
                .replace("{name}", catalogName(entry, locale))
                .replace("{description}", entry.description)}
              data-widget-card={entry.cardId}
            >
              {/*
                The preview is a picture of the widget, not a second set of controls inside the button.
                Without `inert`, a click on a disabled field it draws is swallowed by the browser instead of
                reaching the card, and its enabled controls become Tab stops nested inside a button.
              */}
              <span className="cc-widget-card-preview" inert>
                {framed ? (
                  <span className="cc-widget-card-text" data-widget-preview-deferred={entry.cardId}>
                    {entry.definition.textFallback}
                  </span>
                ) : fixture === undefined ? (
                  <span className="cc-widget-preview-missing" data-widget-preview-missing={entry.cardId}>
                    {t("widgets.gallery.noFixture")}
                  </span>
                ) : isEmbeddedPreview(entry.definition.id) ? (
                  // The text alternative the renderer itself would show, without the embed.
                  <span className="cc-widget-card-text" data-widget-preview-deferred={entry.cardId}>
                    {entry.definition.textFallback}
                  </span>
                ) : (
                  <WidgetPreview entry={entry} fixture={fixtureIn(fixture, locale)} />
                )}
              </span>
              <span className="cc-widget-card-meta">
                <span className="cc-widget-card-name">{catalogName(entry, locale)}</span>
                <span className="cc-widget-card-family">{familyLabel(entry.family, t)}</span>
                {showDescription && <span className="cc-widget-card-desc">{entry.description}</span>}
                {entry.definition.appearanceMode === "fixed" && <span data-widget-appearance="fixed">{t("widgets.appearance.fixed")}</span>}
                <span className="cc-widget-card-source">
                  {entry.source === "builtin"
                    ? t("widgets.gallery.sourceBuiltin")
                    : entry.source === "installed"
                      ? t("widgets.gallery.sourceInstalled")
                      : t("widgets.gallery.sourceLocal")}
                  {entry.status === "experimental" ? t("widgets.gallery.experimentalSuffix") : ""}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
