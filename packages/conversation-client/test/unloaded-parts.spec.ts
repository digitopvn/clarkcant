import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MarketplaceResultsBlock } from "../src/blocks.tsx";
import { LocaleProvider } from "../src/i18n/locale-context.tsx";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";
import { UnloadedPartsNote } from "../src/unloaded-parts.tsx";

/** A package may declare parts that installing does nothing with, and every place that shows it says so. */

function inLocale(locale: "vi" | "en", element: ReactElement): string {
  const t = (key: MessageKey) => CATALOGS[locale][key];
  return renderToStaticMarkup(createElement(LocaleProvider, { value: { locale, setLocale: () => undefined, t }, children: element }));
}

describe("the note for parts of a package that are not loaded", () => {
  it("names them in plain words, in both languages", () => {
    const kinds = ["ui", "setup", "prompts", "skills", "themes"];
    const en = inLocale("en", createElement(UnloadedPartsNote, { kinds }));
    expect(en).toContain("ClarkCant does not load this package&#x27;s skills, prompts, setup steps yet.");
    const vi = inLocale("vi", createElement(UnloadedPartsNote, { kinds }));
    expect(vi).toContain("ClarkCant chưa nạp skill, câu lệnh mẫu, các bước thiết lập của gói này.");
  });

  it("says nothing for a package whose parts all load, or a value that is not a list", () => {
    expect(inLocale("en", createElement(UnloadedPartsNote, { kinds: ["ui", "themes", "tools", "instructions"] }))).toBe("");
    expect(inLocale("en", createElement(UnloadedPartsNote, { kinds: "skills" }))).toBe("");
  });

  it("is on the marketplace listing, before the Install press", () => {
    const html = inLocale(
      "en",
      createElement(MarketplaceResultsBlock, {
        block: { results: [{ packageId: "com.example.writer", version: "1.0.0", facets: ["skills"] }] },
        actions: { onInstallPackage: () => undefined },
      }),
    );
    const note = html.indexOf('data-unloaded-parts="skills"');
    expect(note).toBeGreaterThan(-1);
    expect(note).toBeLessThan(html.indexOf("data-install-package"));
  });
});
