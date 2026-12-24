import { useEffect } from "react";

import type { GatewayClient } from "../api.ts";
import { hasStoredLocale, isLocaleChoice, type LocaleChoice, notifyLocaleChange, readStoredLocale, storeNodeLocale, storeUntoldLocale, takeUntoldLocale } from "./locale.ts";

const PREFERENCE = "experience.language";

/**
 * One language across a person's screens.
 *
 * A screen where nobody has picked a language opens in the one the person set on the node from another screen. What was
 * picked here, before the node could be told, is told to it now, so the words Clark writes itself follow too. A language
 * picked on this screen always stands: Settings is where the two are brought together.
 */
export function useNodeLanguage(client: Pick<GatewayClient, "preferences" | "writePreference">, connected: boolean, locale: LocaleChoice): void {
  useEffect(() => {
    if (!connected) return;
    const untold = takeUntoldLocale();
    if (untold !== undefined) {
      // Kept for the next start when the node did not take it.
      void client.writePreference(PREFERENCE, untold).catch(() => storeUntoldLocale(untold));
      return;
    }
    if (hasStoredLocale()) return;
    void client.preferences().then(({ preferences }) => {
      const known = preferences.find((entry) => entry.key === PREFERENCE);
      // A default is the node's guess and not the person's word. A pick made while the node was answering is newer.
      if (known === undefined || known.isDefault || !isLocaleChoice(known.value) || hasStoredLocale()) return;
      const shown = readStoredLocale();
      storeNodeLocale(known.value);
      if (known.value !== shown) notifyLocaleChange(known.value);
    }).catch(() => undefined);
  }, [client, connected, locale]);
}
