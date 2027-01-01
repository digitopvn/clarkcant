import { type ReactElement, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { WidgetCatalogEntry } from "@clarkcant/widget-catalog";
import { catalogName, fixtureIn, libraryEntries } from "@clarkcant/widget-catalog";
import {
  applyPreviewAction,
  initialPreviewState,
  type PreviewAction,
  type PreviewState,
  viewportWidth,
} from "@clarkcant/widget-catalog";

import type { GatewayClient } from "../api.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import type { MessageKey } from "../i18n/messages.ts";
import { builtInLabel } from "../package-provenance.ts";
import { keepTabIn } from "../tab-loop.ts";
import { familyLabel } from "./family-labels.ts";
import { resolveRenderer } from "../renderers.tsx";
import { SavedToolsPanel } from "../saved-tools/SavedToolsPanel.tsx";
import type { OpenSavedTool } from "../saved-tools/use-open-saved-tool.ts";
import { HOST_CARD_ENTRIES, visibleHostCards } from "./host-card-entries.ts";
import { HostCardShowcase } from "./HostCardShowcase.tsx";
import { InstalledProvenance } from "./InstalledProvenance.tsx";
import {
  EMPTY_INSTALLED,
  installedCatalogEntries,
  type InstalledEntriesRead,
  type InstalledNote,
} from "./installed-entries.ts";
import { FrameWidgetPanel } from "./FrameWidgetPanel.tsx";
import type { PlaceWidget } from "./use-place-widget.ts";
import { WidgetFixtureControls } from "./WidgetFixtureControls.tsx";
import { WidgetGallery } from "./WidgetGallery.tsx";
import { WidgetInspector } from "./WidgetInspector.tsx";
import { WidgetPreview } from "./WidgetPreview.tsx";
import { WidgetPropsForm } from "./WidgetPropsForm.tsx";
import { fixtureById, fixtureIds, inspectorPanels, themeAttributeFor } from "./widget-lab.ts";
import {
  familyFacets,
  hasStepBack,
  selectedEntry,
  visibleEntries,
  type WidgetLibraryAction,
  type WidgetLibraryState,
} from "./widget-library-state.ts";

// libraryEntries() filters the static catalog. Keep its identity across renders so the installed
// widgets read does not trigger another read each time it updates the gallery.
const BUILT_IN_ENTRIES = libraryEntries();

/**
 * The Widget Library, as a full-screen utility surface over the conversation.
 *
 * Four things about it are deliberate:
 *
 * **It is a sibling of the conversation, never a replacement.** The transcript stays mounted
 * underneath, which is what keeps pins, live-effect ownership, media and voice untouched while
 * somebody browses the catalogue.
 *
 * **It is the only dialog that is open.** Its main entry is Settings → Extensions, and `Modal`
 * registers a document-level Escape handler with no notion of nesting, so opening this on top of
 * Settings would make one Escape close both and would leave Tab trapped in the dialog behind. The
 * settings panel therefore closes itself before this opens.
 *
 * **Escape closes the nearest thing.** With a widget open, Escape goes back to the grid; only from
 * the grid does it close the surface.
 *
 * **The preview controls are real.** The fixture and props select what the production renderer
 * receives, the viewport sets the preview frame's width, and theme and reduced motion set scoped
 * attributes on the preview subtree - so the control changes what is drawn rather than only its own
 * label.
 */

export interface WidgetLibrarySurfaceProps {
  state: WidgetLibraryState;
  /** Defaults to the shipping catalog; injectable so a test can drive a smaller one. */
  entries?: readonly WidgetCatalogEntry[];
  /**
   * Omitted by tests that only exercise the built-in catalog. When present, the browse view also
   * reports what this node has installed - as provenance, not as catalog entries.
   */
  client?: GatewayClient;
  /** The person's saved tools, for a host that can put one back into a conversation. */
  savedTools?: { hasConversation: boolean; onOpen: OpenSavedTool };
  /** Putting an installed frame widget into the conversation: the node's own placement, or a request to Clark. */
  placing?: { onPlace: PlaceWidget; onAskClark: (text: string) => void };
  onAction: (action: WidgetLibraryAction) => void;
}

export function WidgetLibrarySurface({
  state,
  entries = BUILT_IN_ENTRIES,
  client,
  savedTools,
  placing,
  onAction,
}: WidgetLibrarySurfaceProps): ReactElement | null {
  const t = useT();
  const locale = useLocale();
  const dialog = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const open = state.open;
  const tools = client === undefined || savedTools === undefined ? undefined : state.tools;
  const stepBack = hasStepBack(state);

  const [preview, setPreview] = useState<PreviewState>(() => initialPreviewState([]));
  const [propsOverride, setPropsOverride] = useState<Record<string, unknown> | undefined>(undefined);
  const [showInspector, setShowInspector] = useState(false);

  /*
   * What this node has installed, read when the surface opens rather than when it mounts: a library nobody has
   * opened should not be asking the node questions, and the answer only matters while the surface is up.
   */
  const [installed, setInstalled] = useState<InstalledEntriesRead>(EMPTY_INSTALLED);

  useEffect(() => {
    if (!open || client === undefined) {
      // A package can disappear while the library is closed. Never offer its old placement on reopening.
      setInstalled(EMPTY_INSTALLED);
      return;
    }
    let cancelled = false;
    void client
      .packageWidgets()
      .then((answer) => {
        if (cancelled) return;
        setInstalled(
          installedCatalogEntries({
            packages: answer.packages,
            known: entries,
            canRender: (definitionId) => resolveRenderer(definitionId) !== undefined,
          }),
        );
      })
      .catch(() => {
        if (cancelled) return;
        // Named as unread rather than shown as an empty list, which would say "no package declares a widget here".
        setInstalled({ ...EMPTY_INSTALLED, notes: [{ packageId: "", code: "NODE_UNREADABLE", message: "" }] });
      });
    return () => {
      cancelled = true;
    };
  }, [open, client, entries]);

  // The catalog's own entries come first, then what packages declare under their own namespaced card ids.
  const allEntries = [...entries, ...installed.entries];
  const selected = selectedEntry(allEntries, state);
  const selectedId = selected?.cardId;

  // A new widget starts from its own first fixture rather than inheriting the previous widget's
  // fixture id, which would silently select nothing.
  useEffect(() => {
    if (selected === undefined) return;
    setPreview(initialPreviewState(fixtureIds(selected)));
    setPropsOverride(undefined);
    setShowInspector(false);
  }, [selectedId, selected]);

  // Before the effects of what is inside, so a step that puts the focus on its own heading keeps it, and what is
  // remembered as the opener is the control that was pressed rather than that heading.
  useLayoutEffect(() => {
    if (!open || typeof document === "undefined") return;
    opener.current = document.activeElement;
    dialog.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
      // The control that opened this may have been the Browse button inside Settings, which closed
      // itself to let this surface be the only dialog. When that element is gone, focus goes to a
      // stable anchor rather than being dropped on the body.
      const previous = opener.current;
      if (previous instanceof HTMLElement && document.contains(previous)) previous.focus();
      else document.querySelector<HTMLElement>("[data-widget-library-anchor]")?.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const onKeyDown = (event: KeyboardEvent): void => {
      // A dialog opened over this one, or a control that already took the press, has the keyboard.
      if (event.defaultPrevented || document.querySelector('[data-modal="true"]') !== null) return;
      if (event.key === "Tab" && dialog.current !== null) keepTabIn(event, dialog.current);
      if (event.key !== "Escape") return;
      event.preventDefault();
      // Escape unwinds one step: detail back to grid, grid closes the surface.
      onAction({ kind: stepBack ? "back" : "close" });
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, stepBack, onAction]);

  if (!open) return null;

  const visible = visibleEntries(allEntries, state);
  // What installed packages declare leads, in its own group: it is what the person added, and it is not built in.
  const installedIds = new Set(installed.entries.map((entry) => entry.cardId));
  const visibleInstalled = visible.filter((entry) => installedIds.has(entry.cardId));
  const visibleBuiltIn = visible.filter((entry) => !installedIds.has(entry.cardId));
  const hostCards = visibleHostCards(HOST_CARD_ENTRIES, state, t);
  const framed = selected?.definition.renderer === "isolated-app";
  const facets = familyFacets(allEntries);
  const sample = selected === undefined ? undefined : fixtureById(selected, preview.fixture) ?? selected.fixtures[0];
  const fixture = sample === undefined ? undefined : fixtureIn(sample, locale);
  const effectiveFixture =
    fixture === undefined
      ? undefined
      : propsOverride === undefined
        ? fixture
        : { ...fixture, props: propsOverride };
  const develop = state.mode === "develop";
  const themeAttribute = themeAttributeFor(preview.theme);

  return (
    <>
      <div className="cc-widget-library-scrim" aria-hidden="true" />
      <div
        className="cc-widget-library"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cc-widget-library-title"
        ref={dialog}
        tabIndex={-1}
        data-widget-library="true"
        data-widget-library-mode={state.mode}
      >
        <header className="cc-widget-library-head">
          {tools !== undefined ? (
            <div className="cc-widget-library-head-left">
              {stepBack && (
                <button
                  type="button"
                  className="cc-icon-btn"
                  onClick={() => onAction({ kind: "back" })}
                  aria-label={t(tools.view === "tool" && tools.task !== undefined ? "savedTools.backToTool" : "savedTools.backToList")}
                  data-widget-library-back="true"
                >
                  ←
                </button>
              )}
              <h2 id="cc-widget-library-title">{t("savedTools.title")}</h2>
            </div>
          ) : selected === undefined ? (
            <h2 id="cc-widget-library-title">
              {develop ? t("widgets.library.titleLab") : t("widgets.library.titleBrowse")}
            </h2>
          ) : (
            <div className="cc-widget-library-head-left">
              <button
                type="button"
                className="cc-icon-btn"
                onClick={() => onAction({ kind: "back" })}
                aria-label={t("widgets.library.back")}
                data-widget-library-back="true"
              >
                ←
              </button>
              <h2 id="cc-widget-library-title">{catalogName(selected, locale)}</h2>
            </div>
          )}

          {selected === undefined && (tools === undefined || tools.view === "list") && (
            <input
              type="search"
              className="cc-widget-library-search"
              placeholder={t(tools === undefined ? "widgets.library.searchPlaceholder" : "savedTools.search")}
              aria-label={t(tools === undefined ? "widgets.library.searchAria" : "savedTools.search")}
              value={state.query}
              onChange={(event) => onAction({ kind: "query", value: event.target.value })}
              data-widget-library-search="true"
            />
          )}

          {selected !== undefined && develop && (
            <button
              type="button"
              className="cc-action cc-widget-lab-pane-toggle"
              aria-pressed={showInspector}
              onClick={() => setShowInspector((current) => !current)}
              data-widget-lab-pane-toggle="true"
            >
              {showInspector ? t("widgets.library.showPreview") : t("widgets.library.showInspector")}
            </button>
          )}

          <button
            type="button"
            className="cc-icon-btn"
            onClick={() => onAction({ kind: "close" })}
            aria-label={t("widgets.library.close")}
            data-widget-library-close="true"
          >
            ✕
          </button>
        </header>

        {selected === undefined && (tools === undefined || tools.view === "list") && (
          <nav className="cc-widget-library-facets" aria-label={t("widgets.library.familiesAria")}>
            {client !== undefined && savedTools !== undefined && !develop && (
              <button
                type="button"
                className="cc-widget-library-facet"
                data-selected={tools !== undefined}
                aria-pressed={tools !== undefined}
                onClick={() => onAction({ kind: "tools", view: { view: "list" } })}
                data-saved-tools-facet="true"
              >
                {t("savedTools.title")}
              </button>
            )}
            {facets.map((family) => (
              <button
                key={family}
                type="button"
                className="cc-widget-library-facet"
                data-selected={tools === undefined && state.family === family}
                aria-pressed={tools === undefined && state.family === family}
                onClick={() => onAction({ kind: "family", value: family })}
                data-widget-library-facet={family}
              >
                {family === "all" ? t("widgets.library.allFamilies") : familyLabel(family, t)}
              </button>
            ))}
          </nav>
        )}

        <div className="cc-widget-library-body">
          {client !== undefined && savedTools !== undefined && tools !== undefined ? (
            <SavedToolsPanel
              api={client.savedTools}
              view={tools}
              query={state.query}
              hasConversation={savedTools.hasConversation}
              onView={(view) => onAction({ kind: "tools", view })}
              onOpen={savedTools.onOpen}
              onClose={() => onAction({ kind: "close" })}
            />
          ) : selected === undefined ? (
            <>
              {visibleInstalled.length > 0 && (
                <section className="cc-library-installed" data-widget-provenance="packages">
                  <h3>{t("widgets.library.installedTitle")}</h3>
                  <WidgetGallery
                    grid="installed"
                    entries={visibleInstalled}
                    showDescription={develop}
                    onSelect={(cardId) => onAction({ kind: "select", cardId })}
                  />
                </section>
              )}
              {/*
                The gallery is the built-in catalog and says so. A widget a package declares is a card too, but under
                its own namespaced identity, so the two are never the same card and the source line on each says
                which is which.
              */}
              {(visibleBuiltIn.length > 0 || (visibleInstalled.length === 0 && hostCards.length === 0)) && (
                <section className="cc-library-builtin" data-widget-provenance="built-in">
                  <h3>{builtInLabel(t)}</h3>
                  <WidgetGallery
                    entries={visibleBuiltIn}
                    showDescription={develop}
                    onSelect={(cardId) => onAction({ kind: "select", cardId })}
                  />
                </section>
              )}
              {/*
                Host-owned cards are described here, never previewed: they are bound to live host state, and they
                are created from the conversation rather than from this surface.
              */}
              <HostCardShowcase entries={hostCards} />
              {/*
                What could not be shown, and why. A shorter list would say "this package declares no widgets" when
                the truth is that this node cannot read it, or that nothing here can draw it.
              */}
              {installed.notes.length > 0 && (
                <section className="cc-library-notes" data-widget-installed-notes="true">
                  <h3>{t("widgets.library.installedUnseenTitle")}</h3>
                  <ul>
                    {installed.notes.map((note) => (
                      <InstalledNoteRow key={`${note.packageId}:${note.code}:${note.message}`} note={note} />
                    ))}
                  </ul>
                </section>
              )}
              {client !== undefined && <InstalledProvenance client={client} />}
            </>
          ) : (
            <div
              className="cc-widget-detail"
              data-widget-detail={selected.cardId}
              data-widget-lab-pane={showInspector ? "inspector" : "preview"}
            >
              {develop && !framed && (
                <WidgetFixtureControls
                  preview={preview}
                  fixtures={fixtureIds(selected)}
                  onChange={(action: PreviewAction) =>
                    setPreview((current) => applyPreviewAction(current, action, { fixtures: fixtureIds(selected) }))
                  }
                />
              )}

              <div className="cc-widget-detail-preview" data-widget-lab-pane-preview="true">
                {selected.definition.appearanceMode === "fixed" && <p className="cc-card-note" data-widget-appearance="fixed">{t("widgets.appearance.fixed")}</p>}
                {framed ? (
                  <FrameWidgetPanel
                    key={selected.cardId}
                    entry={selected}
                    placement={installed.placements.get(selected.cardId)}
                    placing={placing}
                    onClose={() => onAction({ kind: "close" })}
                  />
                ) : effectiveFixture === undefined ? (
                  <p className="cc-widget-preview-missing" data-widget-preview-missing={selected.cardId}>
                    {t("widgets.library.noFixture")}
                  </p>
                ) : (
                  <div
                    className="cc-widget-preview-frame"
                    data-widget-preview-frame="true"
                    style={{ width: `${viewportWidth(preview.viewport)}px`, maxWidth: "100%" }}
                    {...(themeAttribute === undefined ? {} : { "data-cc-theme": themeAttribute })}
                    data-cc-reduced-motion={preview.reducedMotion ? "true" : "false"}
                  >
                    <WidgetPreview entry={selected} fixture={effectiveFixture} />
                  </div>
                )}

                {!develop && (
                  <dl className="cc-widget-detail-meta">
                    <dt>{t("widgets.library.family")}</dt>
                    <dd>{familyLabel(selected.family, t)}</dd>
                    <dt>{t("widgets.library.semanticDescription")}</dt>
                    <dd>{selected.description}</dd>
                    <dt>{t("widgets.library.source")}</dt>
                    <dd>
                      {selected.source === "builtin"
                        ? t("widgets.gallery.sourceBuiltin")
                        : selected.source === "installed"
                          ? t("widgets.gallery.sourceInstalled")
                          : t("widgets.gallery.sourceLocal")}
                    </dd>
                    <dt>{t("widgets.library.status")}</dt>
                    <dd>{selected.status === "experimental" ? t("widgets.library.statusExperimental") : t("widgets.library.statusStable")}</dd>
                    <dt>{t("widgets.library.textFallback")}</dt>
                    <dd>{selected.definition.textFallback}</dd>
                  </dl>
                )}
              </div>

              {develop && (
                <div className="cc-widget-detail-inspector" data-widget-lab-pane-inspector="true">
                  {effectiveFixture !== undefined && !framed && (
                    <WidgetPropsForm
                      definition={selected.definition}
                      props={effectiveFixture.props}
                      onChange={(props) => setPropsOverride(props)}
                    />
                  )}
                  <WidgetInspector panels={inspectorPanels(selected, effectiveFixture, t)} />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

const NOTE_TEXT: Readonly<Record<string, MessageKey>> = {
  NO_DIRECTORY: "widgets.note.noDirectory",
  NOT_IN_DIRECTORY: "widgets.note.notInDirectory",
  NOT_INSTALLED: "widgets.note.notInstalled",
  NO_RENDERER: "widgets.note.noRenderer",
  NODE_UNREADABLE: "widgets.library.installedUnreadable",
};

/** One thing a package's read left out, in the reader's words, with the node's own detail folded under it. */
function InstalledNoteRow({ note }: { note: InstalledNote }): ReactElement {
  const t = useT();
  const who = note.name ?? note.packageId;
  return (
    <li data-widget-installed-note={note.packageId === "" ? "node" : note.packageId} data-widget-note-code={note.code}>
      {who !== "" && (
        <>
          <strong>{who}</strong>:{" "}
        </>
      )}
      {t(NOTE_TEXT[note.code] ?? "widgets.note.unreadable")}
      {note.message !== "" && (
        <details>
          <summary>{t("widgets.note.detail")}</summary>
          {note.message}
        </details>
      )}
    </li>
  );
}
