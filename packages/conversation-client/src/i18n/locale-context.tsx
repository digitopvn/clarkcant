import { createContext, useContext, type ReactElement, type ReactNode } from "react";

import type { LocaleState } from "./use-locale.ts";
import { type LocaleChoice, readStoredLocale } from "./locale.ts";
import { CATALOGS, type MessageKey } from "./messages.ts";

/**
 * Threads `useLocale`'s state to every consumer without each component re-deriving it.
 *
 * Default is `undefined` rather than a synthesized `vi` state: `useT` falls back to
 * the stored choice, and `useLocaleState` (the setter) still requires the provider.
 */
const LocaleContext = createContext<LocaleState | undefined>(undefined);

export function LocaleProvider({
  value,
  children,
}: {
  value: LocaleState;
  children: ReactNode;
}): ReactElement {
  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

const UNPROVIDED: Record<LocaleChoice, (key: MessageKey) => string> = {
  vi: (key) => CATALOGS.vi[key],
  en: (key) => CATALOGS.en[key],
};

/**
 * The translator for the current UI language.
 *
 * Outside `LocaleProvider` (a detached widget window, or a hook that runs in `Conversation`'s own
 * body before its provider mounts) this reads the stored choice instead of throwing: a missing
 * provider must never blank the whole window, and the stored choice is what the user picked.
 */
export function useT(): (key: MessageKey) => string {
  const state = useContext(LocaleContext);
  // The same function for every render: a caller may hold it in a callback's or an effect's dependencies, and a new
  // one each time would run that effect again after each thing it draws.
  return state === undefined ? UNPROVIDED[readStoredLocale()] : state.t;
}

/**
 * The current UI language, for locale-aware number and date formatting.
 *
 * Falls back to the stored choice outside `LocaleProvider`, for the same reason `useT` does.
 */
export function useLocale(): LocaleChoice {
  return useContext(LocaleContext)?.locale ?? readStoredLocale();
}

/** The current locale choice and setter, for the settings picker. */
export function useLocaleState(): LocaleState {
  const state = useContext(LocaleContext);
  if (state === undefined) {
    throw new Error("useLocaleState() called outside <LocaleProvider>");
  }
  return state;
}
