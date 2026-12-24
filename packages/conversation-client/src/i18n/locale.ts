/**
 * The UI language choice.
 *
 * Mirrors `theme.ts` on purpose: a language is the same kind of preference as a theme — it
 * describes this screen, it must work before the node has answered, and a reload must not lose
 * it. `vi` is the default because Vietnamese is the product's own language (AGENTS.md); `system`
 * is not offered because there is no reliable cross-platform signal for "the user's UI language"
 * that would not sometimes silently switch a Vietnamese speaker's product language away from
 * Vietnamese.
 */

export type LocaleChoice = "vi" | "en";

export const LOCALE_CHOICES: readonly LocaleChoice[] = ["vi", "en"] as const;

export const DEFAULT_LOCALE: LocaleChoice = "vi";

/** Where the choice is cached locally, so the page can render correctly before the node answers. */
export const LOCALE_STORAGE_KEY = "cc.locale";

/** The language the person set on the node from another screen, kept so the next load opens in it at once. */
export const NODE_LOCALE_STORAGE_KEY = "cc.locale.node";

/** A language picked on this screen before the node could be told. */
const UNTOLD_LOCALE_STORAGE_KEY = "cc.locale.untold";

export function isLocaleChoice(value: unknown): value is LocaleChoice {
  return value === "vi" || value === "en";
}

function safeStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function readChoice(key: string, storage?: Pick<Storage, "getItem">): LocaleChoice | undefined {
  try {
    const raw = (storage ?? safeStorage())?.getItem(key);
    return isLocaleChoice(raw) ? raw : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a language was picked on this screen, rather than taken from the node or assumed. */
export function hasStoredLocale(storage?: Pick<Storage, "getItem">): boolean {
  return readChoice(LOCALE_STORAGE_KEY, storage) !== undefined;
}

/**
 * Read the choice made here, else the one last known from the node, else the default. Never throws: an unreadable
 * preference is not worth a broken page.
 */
export function readStoredLocale(storage?: Pick<Storage, "getItem">): LocaleChoice {
  return readChoice(LOCALE_STORAGE_KEY, storage) ?? readChoice(NODE_LOCALE_STORAGE_KEY, storage) ?? DEFAULT_LOCALE;
}

/** Cache the choice. Failure is silent for the same reason `storeTheme` is silent. */
export function storeLocale(choice: LocaleChoice, storage?: Pick<Storage, "setItem">): void {
  const store = storage ?? safeStorage();
  if (store === undefined) return;
  try {
    store.setItem(LOCALE_STORAGE_KEY, choice);
  } catch {
    // A choice that cannot be cached still applies for this session; it just will not survive reload.
  }
}

function writeChoice(key: string, choice: LocaleChoice): void {
  try {
    safeStorage()?.setItem(key, choice);
  } catch {
    // Nothing is lost that this visit needs; the next load asks the node again.
  }
}

/** Keep the language the node answered with. It never replaces one picked on this screen. */
export function storeNodeLocale(choice: LocaleChoice): void {
  writeChoice(NODE_LOCALE_STORAGE_KEY, choice);
}

export function storeUntoldLocale(choice: LocaleChoice): void {
  writeChoice(UNTOLD_LOCALE_STORAGE_KEY, choice);
}

/** Take the language the node has yet to be told, so it is told once. */
export function takeUntoldLocale(): LocaleChoice | undefined {
  const untold = readChoice(UNTOLD_LOCALE_STORAGE_KEY);
  try {
    if (untold !== undefined) safeStorage()?.removeItem(UNTOLD_LOCALE_STORAGE_KEY);
  } catch {
    return undefined;
  }
  return untold;
}

/** The `lang` attribute value for each choice, so the document always states its real language. */
const HTML_LANG: Record<LocaleChoice, string> = {
  vi: "vi",
  en: "en",
};

/** Write the chosen language onto `<html lang>`. */
export function applyDocumentLocale(choice: LocaleChoice): void {
  if (typeof document === "undefined") return;
  document.documentElement.lang = HTML_LANG[choice];
}

type LocaleListener = (choice: LocaleChoice) => void;

/**
 * Every live `useLocale()` instance in this document, so a write from one reaches the others.
 *
 * `App.tsx` and `Conversation.tsx` each call `useLocale()` independently rather than sharing one
 * provider, so each holds its own React state seeded from the same cached choice at mount. Without
 * this, a change made through one (for example `ExperienceSettings`, which writes through
 * `Conversation`'s instance) would cache and re-paint `<html lang>` correctly but leave the other
 * instance's `t()` frozen on the language that was active when it mounted — a `storage` event does
 * not fire in the tab that made the write, so it cannot close this gap on its own.
 */
const listeners = new Set<LocaleListener>();

/** Subscribe to a locale change made by any `useLocale()` instance. Returns the unsubscribe function. */
export function subscribeLocaleChange(listener: LocaleListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tell every other subscribed instance that the language changed. */
export function notifyLocaleChange(choice: LocaleChoice): void {
  for (const listener of listeners) listener(choice);
}
