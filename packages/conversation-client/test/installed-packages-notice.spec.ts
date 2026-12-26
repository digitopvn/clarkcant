import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LocaleProvider } from "../src/i18n/locale-context.tsx";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";
import { InstalledPackagesNotice } from "../src/settings/ExtensionsSettings.tsx";

describe("the installed packages list in Settings", () => {
  for (const locale of ["vi", "en"] as const) {
    it(`only claims the list is empty after a successful read in ${locale}`, () => {
      const t = (key: MessageKey) => CATALOGS[locale][key];
      const notice = (read: Parameters<typeof InstalledPackagesNotice>[0]["read"]) =>
        renderToStaticMarkup(createElement(LocaleProvider, {
          value: { locale, t, setLocale: () => undefined },
          children: createElement(InstalledPackagesNotice, { read, retry: () => undefined }),
        }));

      expect(notice("loading")).toContain(t("settings.common.loading"));
      const failed = notice("unread");
      expect(failed).toContain(t("widgets.provenance.unread"));
      expect(failed).not.toContain(t("settings.extensions.installed.none"));
      expect(failed).toContain(`>${t("widgets.provenance.retry")}</button>`);

      const empty = notice({ packages: [] });
      expect(empty).toContain(t("settings.extensions.installed.none"));
      expect(empty).not.toContain("<button");
    });
  }
});
