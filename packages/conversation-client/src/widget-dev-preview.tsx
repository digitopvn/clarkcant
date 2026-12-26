import { Fragment, type ReactElement, type ReactNode, useEffect, useState } from "react";

import type { WidgetDevFixtures } from "@clarkcant/contracts";
import { PREVIEW_VIEWPORTS, type PreviewAction, type PreviewState, applyPreviewAction, viewportWidth } from "@clarkcant/widget-catalog";

import { useT } from "./i18n/locale-context.tsx";
import type { MessageKey } from "./i18n/messages.ts";
import { WidgetFixtureControls } from "./widget-library/WidgetFixtureControls.tsx";
import { themeAttributeFor } from "./widget-library/widget-lab.ts";

/**
 * The preview controls beside a widget a dev session runs: its fixtures, a width, a theme and reduced motion.
 *
 * Drawn by the host, outside the frame. The theme, width and motion apply to the area around the frame, which is how the
 * frame is told its appearance, so the person's own settings are not changed. A fixture is shown on a second frame of the
 * same build that writes nothing and runs nothing; the widget with its own data stays mounted meanwhile.
 */

/** The fixture option that means the widget with its own data. No fixture file can be named so. */
export const OWN_DATA = "";
/** The viewport option that leaves the widget the width its place gives it. */
export const AS_PLACED = "placed";

export type WidgetDevPreviewChoice = Omit<PreviewState, "viewport"> & { viewport: PreviewState["viewport"] | typeof AS_PLACED };

export const INITIAL_DEV_PREVIEW: WidgetDevPreviewChoice = { fixture: OWN_DATA, viewport: AS_PLACED, theme: "system", reducedMotion: false };

/** One control change, by the same rules the Widget Lab and the dev host follow, plus the width of its own place. */
export function applyDevPreviewAction(choice: WidgetDevPreviewChoice, action: PreviewAction, fixtures: readonly string[]): WidgetDevPreviewChoice {
  if (action.kind === "viewport" && action.value === AS_PLACED) return { ...choice, viewport: AS_PLACED };
  // The rules only overwrite the field the action names, so a viewport of its own place passes through them unchanged.
  return applyPreviewAction(choice as PreviewState, action, { fixtures }) as WidgetDevPreviewChoice;
}

type Fixture = WidgetDevFixtures["fixtures"][number];

export interface WidgetDevPreviewProps {
  client: { widgetDevFixtures: (sessionId: string) => Promise<WidgetDevFixtures> };
  sessionId: string;
  /** Changes when the session runs another build, whose fixtures are then read again. */
  build: number;
  /** Draws the running build with a fixture's props. */
  renderFixture: (fixture: Fixture) => ReactElement;
  /** The widget with its own data. */
  children: ReactNode;
}

export function WidgetDevPreview({ client, sessionId, build, renderFixture, children }: WidgetDevPreviewProps): ReactElement {
  const [fixtures, setFixtures] = useState<readonly Fixture[]>([]);
  const [choice, setChoice] = useState(INITIAL_DEV_PREVIEW);

  useEffect(() => {
    let cancelled = false;
    client.widgetDevFixtures(sessionId).then(
      (read) => {
        if (!cancelled) setFixtures(read.fixtures);
      },
      // A node that does not serve them, or a session it no longer has: the other controls still work.
      () => {
        if (!cancelled) setFixtures([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, sessionId, build]);

  return (
    <WidgetDevPreviewView
      choice={choice}
      fixtures={fixtures}
      build={build}
      onChange={(action) =>
        setChoice((current) => applyDevPreviewAction(current, action, [OWN_DATA, ...fixtures.map((fixture) => fixture.id)]))
      }
      renderFixture={renderFixture}
    >
      {children}
    </WidgetDevPreviewView>
  );
}

/** What one choice draws: from its values alone, so it can be checked without a node. */
export function WidgetDevPreviewView({
  choice,
  fixtures,
  build,
  onChange,
  renderFixture,
  children,
}: {
  choice: WidgetDevPreviewChoice;
  fixtures: readonly Fixture[];
  build: number;
  onChange: (action: PreviewAction) => void;
  renderFixture: (fixture: Fixture) => ReactElement;
  children: ReactNode;
}): ReactElement {
  const t = useT();
  // A fixture a newer build no longer declares shows the widget's own data again.
  const shown = fixtures.find((fixture) => fixture.id === choice.fixture);
  const theme = themeAttributeFor(choice.theme);
  return (
    <>
      <details data-widget-dev-preview="true">
        <summary>{t("shell.dev.preview")}</summary>
        <WidgetFixtureControls
          preview={{ ...choice, fixture: shown?.id ?? OWN_DATA }}
          fixtures={[OWN_DATA, ...fixtures.map((fixture) => fixture.id)]}
          viewports={[AS_PLACED, ...PREVIEW_VIEWPORTS]}
          label={(control, value) => {
            if (control === "fixture") return value === OWN_DATA ? t("shell.dev.previewLive") : value;
            return t(`shell.dev.${control}.${value}` as MessageKey);
          }}
          onChange={onChange}
        />
      </details>
      {shown !== undefined && (
        <p className="cc-freshness" role="status" data-widget-dev-fixture={shown.id} style={{ margin: 0 }}>
          {t("shell.dev.previewing").replace("{name}", shown.id)}
        </p>
      )}
      <div
        data-widget-dev-scope="true"
        {...(theme === undefined ? {} : { "data-cc-theme": theme })}
        data-cc-reduced-motion={choice.reducedMotion ? "true" : "false"}
        style={{
          maxWidth: "100%",
          ...(choice.viewport === AS_PLACED ? {} : { width: `${String(viewportWidth(choice.viewport))}px` }),
          // A theme other than the app's brings its own ground, so the widget's text is read against it.
          ...(theme === undefined ? {} : { colorScheme: theme, background: "var(--cc-canvas)", color: "var(--cc-text)" }),
        }}
      >
        <div hidden={shown !== undefined}>{children}</div>
        {shown !== undefined && <Fragment key={`${shown.id}:${String(build)}`}>{renderFixture(shown)}</Fragment>}
      </div>
    </>
  );
}
