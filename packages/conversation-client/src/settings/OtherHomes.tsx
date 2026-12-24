import { type ReactElement, useEffect, useId, useMemo, useState } from "react";

import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import { type OtherHome, type OtherHomesAnswer, type OtherHomesBridge, homeName, otherHomesBridge, refusalKey } from "../other-homes.ts";
import { SettingsRow } from "./controls/primitives.tsx";

/**
 * Opening the Clark of another computer from the desktop app, and forgetting it again. Not drawn anywhere else: a browser
 * opens another address by itself.
 */
export function OtherHomes({ scope = globalThis }: { scope?: unknown }): ReactElement | null {
  const bridge = useMemo(() => otherHomesBridge(scope), [scope]);
  return bridge === undefined ? null : <OtherHomesSection bridge={bridge} />;
}

type Said = { tone: "done" | "failed"; text: string };

function OtherHomesSection({ bridge }: { bridge: OtherHomesBridge }): ReactElement {
  const t = useT();
  const locale = useLocale();
  const field = useId();
  const [homes, setHomes] = useState<OtherHome[]>([]);
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Said | undefined>(undefined);

  useEffect(() => {
    let live = true;
    const read = (): void => {
      void bridge.list().then((answer) => {
        if (live && answer.ok) setHomes(answer.homes);
      });
    };
    read();
    // Coming back from the other window, which may have been closed meanwhile.
    window.addEventListener("focus", read);
    return () => {
      live = false;
      window.removeEventListener("focus", read);
    };
  }, [bridge]);

  const act = async (ask: () => Promise<OtherHomesAnswer>, done: (homes: readonly OtherHome[]) => string): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setSaid(undefined);
    const answer = await ask();
    if (answer.ok) setHomes(answer.homes);
    setSaid(answer.ok ? { tone: "done", text: done(answer.homes) } : { tone: "failed", text: t(refusalKey(answer.why)) });
    setBusy(false);
    return answer.ok;
  };
  const open = (where: string): Promise<boolean> =>
    act(
      () => bridge.open(where, locale === "vi" ? "vi" : "en"),
      // The one just opened comes first in the list.
      ([first]) => fillMessage(t("homes.opened"), { home: homeName(first?.origin ?? where) }),
    );

  return (
    <section className="cc-panel-section" data-other-homes="true">
      <h3>{t("homes.heading")}</h3>
      <p className="cc-panel-note">{t("homes.description")}</p>
      {homes.length > 0 && (
        <ul className="cc-browser-list">
          {homes.map((home) => (
            <li key={home.origin} data-other-home={home.origin}>
              <SettingsRow label={homeName(home.origin)} {...(home.open ? { description: t("homes.isOpen") } : {})}>
                <button
                  type="button"
                  className="cc-action"
                  data-other-home-open="true"
                  aria-label={fillMessage(t("homes.openNamed"), { home: homeName(home.origin) })}
                  aria-disabled={busy}
                  onClick={() => void open(home.origin)}
                >
                  {t("homes.open")}
                </button>
                <button
                  type="button"
                  className="cc-action"
                  data-other-home-forget="true"
                  aria-label={fillMessage(t("homes.forgetNamed"), { home: homeName(home.origin) })}
                  aria-disabled={busy}
                  onClick={() => void act(() => bridge.forget(home.origin), () => fillMessage(t("homes.forgotten"), { home: homeName(home.origin) }))}
                >
                  {t("homes.forget")}
                </button>
              </SettingsRow>
            </li>
          ))}
        </ul>
      )}
      <form
        className="cc-machine-field"
        onSubmit={(event) => {
          event.preventDefault();
          void open(address).then((opened) => {
            // What was typed may be a sign-in link, which is not left on the screen once it was used.
            if (opened) setAddress("");
          });
        }}
      >
        <label htmlFor={field}>{t("homes.address")}</label>
        <input
          id={field}
          className="cc-field-input"
          data-other-home-address="true"
          type="text"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="https://…"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
        />
        <div className="cc-panel-row">
          <button type="submit" className="cc-action" data-other-home-submit="true" aria-disabled={busy}>
            {t(busy ? "homes.opening" : "homes.open")}
          </button>
        </div>
      </form>
      <p className="cc-panel-note" role="status" data-other-homes-said={said?.tone} data-tone={said?.tone === "failed" ? "error" : undefined}>
        {said?.text ?? ""}
      </p>
    </section>
  );
}
