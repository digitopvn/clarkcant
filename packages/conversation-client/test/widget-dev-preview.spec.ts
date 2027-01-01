import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PREVIEW_THEMES, PREVIEW_VIEWPORTS } from "@clarkcant/widget-catalog";

import { readStoredLocale } from "../src/i18n/locale.ts";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";
import {
  AS_PLACED,
  INITIAL_DEV_PREVIEW,
  OWN_DATA,
  WidgetDevPreviewView,
  type WidgetDevPreviewChoice,
  applyDevPreviewAction,
} from "../src/widget-dev-preview.tsx";

/**
 * The preview controls beside a dev session's widget: what each choice draws around the frame, and that a fixture is
 * shown on a second frame while the widget with its own data stays mounted.
 */

const FIXTURES = [
  { id: "default", props: { title: "Timer" } },
  { id: "empty", props: { title: "" } },
];
// Rendered outside a locale provider, so in the stored (default) locale.
const said = (key: MessageKey): string => CATALOGS[readStoredLocale()][key];

function draw(choice: Partial<WidgetDevPreviewChoice>): { html: string; drawn: string[] } {
  const drawn: string[] = [];
  const html = renderToStaticMarkup(
    createElement(WidgetDevPreviewView, {
      choice: { ...INITIAL_DEV_PREVIEW, ...choice },
      fixtures: FIXTURES,
      build: 1,
      onChange: () => undefined,
      renderFixture: (fixture) => {
        drawn.push(fixture.id);
        return createElement("p", { "data-copy": fixture.id });
      },
      children: createElement("p", { "data-own": "true" }),
    }),
  );
  return { html, drawn };
}

describe("the dev session's preview controls", () => {
  it("starts with the widget as it is placed: its own data, the app's theme and no width of its own", () => {
    const { html, drawn } = draw({});
    expect(drawn).toEqual([]);
    expect(html).toContain('<div><p data-own="true"></p></div>');
    expect(html).not.toContain("data-cc-theme");
    expect(html).toContain('data-cc-reduced-motion="false"');
    expect(html).toContain('style="max-width:100%"');
    for (const fixture of FIXTURES) expect(html).toContain(`value="${fixture.id}"`);
    expect(html).toContain(said("shell.dev.previewLive"));
  });

  it("applies a width, a theme and reduced motion around the frame, which is how the frame is told", () => {
    const { html } = draw({ viewport: "320", theme: "light", reducedMotion: true });
    expect(html).toContain('data-cc-theme="light"');
    expect(html).toContain('data-cc-reduced-motion="true"');
    expect(html).toContain("max-width:100%;width:320px");
    expect(html).toContain("color-scheme:light");
  });

  it("shows a fixture on a copy and keeps the widget with its own data mounted out of view", () => {
    const { html, drawn } = draw({ fixture: "empty" });
    expect(drawn).toEqual(["empty"]);
    expect(html).toContain('<div hidden=""><p data-own="true"></p></div>');
    expect(html).toContain('data-copy="empty"');
    expect(html).toContain(said("shell.dev.previewing").replace("{name}", "empty"));
  });

  it("goes back to the widget's own data when the build no longer declares the chosen fixture", () => {
    const { html, drawn } = draw({ fixture: "gone" });
    expect(drawn).toEqual([]);
    expect(html).toContain('<div><p data-own="true"></p></div>');
  });

  it("changes one setting at a time and ignores a fixture that does not exist", () => {
    const ids = [OWN_DATA, ...FIXTURES.map((fixture) => fixture.id)];
    let choice = applyDevPreviewAction(INITIAL_DEV_PREVIEW, { kind: "theme", value: "dark" }, ids);
    choice = applyDevPreviewAction(choice, { kind: "fixture", value: "empty" }, ids);
    expect(choice).toEqual({ fixture: "empty", viewport: AS_PLACED, theme: "dark", reducedMotion: false });
    expect(applyDevPreviewAction(choice, { kind: "fixture", value: "gone" }, ids)).toEqual(choice);
    choice = applyDevPreviewAction(choice, { kind: "viewport", value: "expanded" }, ids);
    expect(applyDevPreviewAction(choice, { kind: "viewport", value: AS_PLACED }, ids).viewport).toBe(AS_PLACED);
    expect(applyDevPreviewAction(choice, { kind: "fixture", value: OWN_DATA }, ids).fixture).toBe(OWN_DATA);
  });

  it("names every option in both languages", () => {
    const keys = [
      ...[AS_PLACED, ...PREVIEW_VIEWPORTS].map((value) => `shell.dev.viewport.${value}`),
      ...PREVIEW_THEMES.map((value) => `shell.dev.theme.${value}`),
    ] as MessageKey[];
    for (const key of keys) {
      expect(CATALOGS.en[key], key).toBeTruthy();
      expect(CATALOGS.vi[key], key).toBeTruthy();
    }
  });
});
