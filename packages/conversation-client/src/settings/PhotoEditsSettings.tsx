import { useEffect, useId, useState, type FormEvent, type ReactElement } from "react";

import { IMAGE_EDIT_ALLOWANCE_PREFERENCE, type ImageEditSetup, listedImageEditPrice } from "@clarkcant/contracts";

import type { GatewayClient } from "../api.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import type { MessageKey } from "../i18n/messages.ts";
import { dayLabel, usdLabel } from "../PhotoServicePanel.tsx";
import { InlineStatus, SettingsRow, ToggleSwitch } from "./controls/primitives.tsx";
import type { PreferencesHandle } from "./controls/use-preferences.ts";

/**
 * The image service photos may be sent to, in host-owned Settings.
 *
 * The one place its key is entered, and where the choice made in the photo editor is seen and taken back. The key is
 * never read back: the field starts empty every time and says only whether one is saved. The allowance is the
 * registered preference `images.editProvider`, bound to the disclosure shown here.
 */
export function PhotoEditsSettings({ client, prefs }: { client: GatewayClient; prefs: PreferencesHandle }): ReactElement {
  const t = useT();
  const locale = useLocale();
  const id = useId();
  const [setup, setSetup] = useState<ImageEditSetup>();
  const [failed, setFailed] = useState(false);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: MessageKey; tone: "status" | "alert" }>();
  const [asked, setAsked] = useState(0);
  const stored = JSON.stringify(prefs.preference(IMAGE_EDIT_ALLOWANCE_PREFERENCE)?.value ?? null);

  useEffect(() => {
    let live = true;
    client.imageEditSetup().then(
      (answer) => { if (live) { setSetup(answer); setFailed(false); } },
      () => { if (live) setFailed(true); },
    );
    return () => { live = false; };
  }, [client, asked, stored]);

  const change = (work: Promise<ImageEditSetup>, done: MessageKey) => {
    setBusy(true);
    setSaid(undefined);
    work.then(
      (answer) => { setSetup(answer); setKey(""); setSaid({ text: done, tone: "status" }); },
      () => setSaid({ text: "settings.photoEdits.keyFailed", tone: "alert" }),
    ).finally(() => setBusy(false));
  };
  if (!setup) {
    return (
      <section className="cc-panel-section" data-photo-edits-settings={failed ? "unread" : "reading"}>
        <h3>{t("settings.photoEdits.heading")}</h3>
        <p className="cc-panel-note" role={failed ? "alert" : "status"}>{t(failed ? "settings.photoEdits.readFailed" : "settings.photoEdits.reading")}</p>
        {failed && <button type="button" className="cc-action" onClick={() => setAsked((count) => count + 1)}>{t("photo.service.again")}</button>}
      </section>
    );
  }
  const { offer, keySaved, allowed, refused } = setup;
  const { id: provider, name, company, host, boundary, price } = offer;
  const listed = listedImageEditPrice(price, 1, 1);
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!busy && key.trim() !== "") change(client.putImageEditKey({ provider, value: key }), "settings.photoEdits.keySavedNow");
  };
  return (
    <section className="cc-panel-section" data-photo-edits-settings="true" aria-busy={busy}>
      <h3>{t("settings.photoEdits.heading")}</h3>
      <p className="cc-panel-note">{fillMessage(t("settings.photoEdits.intro"), { name, company })}</p>
      <p className="cc-panel-note">{fillMessage(t("settings.photoEdits.sends"), { host })}</p>
      <p className="cc-panel-note" data-photo-edits-price={price.kind}>
        {price.kind === "unknown" || listed === undefined
          ? fillMessage(t("settings.photoEdits.priceUnknown"), { company })
          : fillMessage(t("settings.photoEdits.priceListed"), { price: usdLabel(locale, listed), date: dayLabel(locale, price.asOf), company })}
      </p>
      <form onSubmit={save} noValidate style={{ display: "grid", gap: "var(--cc-space-sm)", marginTop: "var(--cc-space-sm)" }}>
        <label className="cc-field" htmlFor={`${id}-key`}>
          <span className="cc-field-label">{fillMessage(t("settings.photoEdits.key"), { company })}</span>
          {/* Never prefilled: the node does not hand a saved key back, and this field only ever sends a new one. */}
          <input id={`${id}-key`} className="cc-field-input" type="password" autoComplete="new-password" spellCheck={false} value={key}
            onChange={(event) => setKey(event.currentTarget.value)} aria-describedby={`${id}-hint`} data-photo-edits-key={keySaved ? "saved" : "none"} />
          <span className="cc-panel-note" id={`${id}-hint`}>
            {keySaved && `${t("settings.photoEdits.keySaved")} `}{fillMessage(t("settings.photoEdits.keyHint"), { host })}
          </span>
        </label>
        {/* `aria-disabled` while a write is in flight: a disabled button drops the focus it was pressed with. */}
        <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--cc-space-sm)" }}>
          <button type="submit" className="cc-action" aria-disabled={busy || key.trim() === ""} data-photo-edits-save-key>{t("settings.photoEdits.saveKey")}</button>
          {keySaved && (
            <button type="button" className="cc-action" data-tone="danger" aria-disabled={busy} data-photo-edits-remove-key
              onClick={() => { if (!busy) change(client.deleteImageEditKey(), "settings.photoEdits.keyRemovedNow"); }}>
              {t("settings.photoEdits.removeKey")}
            </button>
          )}
        </div>
      </form>
      {said && <p className="cc-panel-note" role={said.tone} data-photo-edits-said>{t(said.text)}</p>}
      <SettingsRow label={fillMessage(t("settings.photoEdits.allow"), { company })} description={t("settings.photoEdits.allowHint")}>
        <ToggleSwitch name="photo-edits-allow" checked={allowed} label={fillMessage(t("settings.photoEdits.allow"), { company })}
          pending={prefs.isPending(IMAGE_EDIT_ALLOWANCE_PREFERENCE)}
          onChange={(on) => prefs.write(IMAGE_EDIT_ALLOWANCE_PREFERENCE, on ? { provider, boundary } : null)} />
      </SettingsRow>
      {refused && <p className="cc-panel-note" data-photo-edits-policy>{fillMessage(t("settings.photoEdits.policy"), { tab: t("settings.tab.control") })}</p>}
      <InlineStatus status={prefs.status} forKey={IMAGE_EDIT_ALLOWANCE_PREFERENCE} />
    </section>
  );
}
