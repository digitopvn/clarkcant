import type { ReactElement } from "react";

import { useLocaleState } from "./i18n/locale-context.tsx";
import { type LocaleChoice, storeUntoldLocale } from "./i18n/locale.ts";
import type { MessageKey } from "./i18n/messages.ts";

const OTHER: Record<LocaleChoice, LocaleChoice> = { vi: "en", en: "vi" };
const NAME: Record<LocaleChoice, MessageKey> = { vi: "settings.language.vi", en: "settings.language.en" };

/**
 * The other language, by its own name, on the screens that come before Settings can be opened.
 *
 * Somebody who cannot read the first screen cannot find the language setting behind it either. The node may not be
 * reachable from here yet, so the choice waits to be told to it (see `useNodeLanguage`).
 */
export function LanguageSwitch(): ReactElement {
  const { locale, setLocale, t } = useLocaleState();
  const next = OTHER[locale];
  return (
    <button type="button" className="cc-language-switch" lang={next} data-language-switch={next}
      onClick={() => {
        storeUntoldLocale(next);
        setLocale(next);
      }}>
      {t(NAME[next])}
    </button>
  );
}
