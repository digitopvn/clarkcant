import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LocaleProvider } from "../src/i18n/locale-context.tsx";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";
import { homeName, otherHomesBridge, refusalKey } from "../src/other-homes.ts";
import { OtherHomes } from "../src/settings/OtherHomes.tsx";

/** Opening Clark on another computer, as far as the page has a part in it: asking the desktop app, and reading what it says. */

const appOffering = (otherHomes: unknown): unknown => ({ clarkcant: { otherHomes } });
const draw = (scope: unknown): string => {
  const t = (key: MessageKey) => CATALOGS.en[key];
  return renderToStaticMarkup(
    createElement(LocaleProvider, { value: { locale: "en", setLocale: () => undefined, t }, children: createElement(OtherHomes, { scope }) }),
  );
};

describe("Clark on another computer", () => {
  it("is offered in the desktop app that can open it, and nowhere else", () => {
    expect(draw({})).toBe("");
    // An app from before it could, whose bridge is there without this.
    expect(draw({ clarkcant: { getSession: async () => undefined } })).toBe("");
    const html = draw(appOffering({ list: async () => ({ ok: true, homes: [] }) }));
    expect(html).toContain(CATALOGS.en["homes.heading"]);
    expect(html).toContain("data-other-home-address");
  });

  it("hands over the address with the person's language, and takes back the list", async () => {
    const heard: unknown[] = [];
    const bridge = otherHomesBridge(
      appOffering({
        open: async (input: unknown) => {
          heard.push(input);
          return { ok: true, homes: [{ origin: "https://clark.example.com", open: true }, { origin: 7 }, "x", { origin: "http://100.64.0.9:8765" }] };
        },
      }),
    );
    expect(await bridge?.open("clark.example.com", "vi")).toEqual({
      ok: true,
      homes: [{ origin: "https://clark.example.com", open: true }, { origin: "http://100.64.0.9:8765", open: false }],
    });
    expect(heard).toEqual([{ address: "clark.example.com", locale: "vi" }]);
  });

  it("has a sentence for every reason it was not opened, and one for anything else", async () => {
    for (const refused of ["address", "encryption", "certificate", "unreachable", "notClark"] as const) {
      const bridge = otherHomesBridge(appOffering({ open: async () => ({ ok: false, refused }) }));
      expect(await bridge?.open("x", "en")).toEqual({ ok: false, why: refused });
      expect(CATALOGS.vi[refusalKey(refused)]).not.toBe("");
    }
    const strange: unknown[] = [
      { open: async () => ({ ok: false, refused: "channel is not on the allowlist" }) },
      { open: async () => undefined },
      { open: async () => ({ ok: true, homes: "x" }) },
      { open: () => Promise.reject(new Error("gone")) },
      {},
    ];
    for (const methods of strange) expect(await otherHomesBridge(appOffering(methods))?.open("x", "en")).toEqual({ ok: false, why: "failed" });
  });

  it("names a computer without what every address starts with", () => {
    expect(homeName("https://clark.example.com")).toBe("clark.example.com");
    expect(homeName("http://100.64.0.9:8765")).toBe("100.64.0.9:8765");
  });
});
