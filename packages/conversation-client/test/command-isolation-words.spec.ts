import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { CommandIsolation } from "@clarkcant/contracts";

import { LocaleProvider } from "../src/i18n/locale-context.tsx";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";
import { CommandIsolationSection } from "../src/settings/CommandIsolationSettings.tsx";
import type { PreferencesHandle } from "../src/settings/controls/use-preferences.ts";

/**
 * How far commands can see, as the person reads it in Settings. The page may only claim what the node reported: a machine
 * that keeps commands in says so and offers nothing to decide, and one that cannot says why and offers the choice.
 */
function section(locale: "vi" | "en", isolation: CommandIsolation, stored?: unknown): string {
  const t = (key: MessageKey) => CATALOGS[locale][key];
  const prefs = {
    pending: undefined,
    status: undefined,
    preference: (key: string) => (key === "execution.unisolatedCommands" && stored !== undefined ? { key, value: stored } : undefined),
    write: () => undefined,
  } as unknown as PreferencesHandle;
  return renderToStaticMarkup(
    createElement(LocaleProvider, {
      value: { locale, setLocale: () => undefined, t },
      children: createElement(CommandIsolationSection, { isolation, prefs }),
    }),
  );
}

describe("what commands can see", () => {
  it("says that commands stay in their project where they do, with nothing to choose", () => {
    const en = section("en", { available: true, mechanism: "namespaces" });
    expect(en).toContain('data-command-isolation="held"');
    expect(en).toContain("see only the project they work in");
    expect(en).not.toContain("data-segment");
    expect(section("vi", { available: true, mechanism: "sandbox-exec" })).toContain("chỉ thấy dự án đang làm");
  });

  it("says why nothing holds them where nothing does, and asks by default", () => {
    const words = {
      platform: /gives Clark no way/u,
      "not-installed": /Install bubblewrap/u,
      refused: /The system refused/u,
      "turned-off": /was turned off/u,
    } as const;
    for (const [gap, expected] of Object.entries(words) as [keyof typeof words, RegExp][]) {
      const en = section("en", { available: false, gap });
      expect(en, gap).toMatch(expected);
      expect(en, gap).toContain("it can see everything you can");
      expect(en, gap).toMatch(/aria-pressed="true"[^>]*data-segment="ask"/u);
      expect(section("vi", { available: false, gap }), gap).toContain("thấy được mọi thứ bạn thấy");
    }
    expect(section("en", { available: false, gap: "platform" }, "run")).toMatch(/aria-pressed="true"[^>]*data-segment="run"/u);
    // A stored value this page does not know is not shown as permission.
    expect(section("en", { available: false, gap: "platform" }, "always")).toMatch(/aria-pressed="true"[^>]*data-segment="ask"/u);
  });
});
