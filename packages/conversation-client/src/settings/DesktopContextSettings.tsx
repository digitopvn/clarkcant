import { Fragment, useId, useState, type FormEvent, type ReactElement } from "react";

import { DESKTOP_GRANTS, type DesktopCapabilityReport, type DesktopContextStatus, type DesktopGrant } from "@clarkcant/contracts";

import { SettingsRow, ToggleSwitch } from "./controls/primitives.tsx";
import { capabilitiesWithoutBridge, type ContextAnswer, type ContextRefusal } from "../desktop-context.ts";
import { refusalText } from "../DesktopContextTray.tsx";
import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import { useDesktopContext } from "../use-desktop-context.ts";

/** What this computer can do, one line for each power, each with the reason it is so. */
export function DesktopCapabilityList({ capabilities }: { capabilities: readonly DesktopCapabilityReport[] }): ReactElement {
  const t = useT();
  return (
    <ul className="cc-desk-capabilities">
      {capabilities.map(({ capability, state, reason }) => (
        <li key={capability} data-desk-capability={capability} data-state={state}>
          <strong>{t(`desk.capability.${capability}`)}</strong> · {t(`desk.state.${state}`)}
          <span className="cc-panel-note">{t(`desk.reason.${reason}`)}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * What Clark may take from the rest of this computer.
 *
 * Five switches, because they are five different powers and none of them turns another on. Turning one on is answered by
 * a dialog the desktop's main process shows: a switch here asks, and the switch moves only once the shell says it did.
 */
export function DesktopContextSettings(): ReactElement {
  const t = useT();
  const { client, status, problem, accept } = useDesktopContext(useLocale());
  const [asking, setAsking] = useState<string | undefined>(undefined);
  const [refused, setRefused] = useState<{ on: string; refusal: ContextRefusal } | undefined>(undefined);

  if (client === undefined || status === undefined) {
    return (
      <section className="cc-panel-section" data-desk-settings={client === undefined ? "none" : "waiting"}>
        <h3>{t("settings.desk.heading")}</h3>
        {client === undefined ? <DesktopContextAbsent /> : problem === undefined
          ? <p className="cc-panel-note">{t("settings.desk.loading")}</p>
          : <p className="cc-panel-note" role="alert" data-desk-refused={problem.refused}>{refusalText(t, problem)}</p>}
      </section>
    );
  }

  const ask = (on: string, answer: Promise<ContextAnswer<{ status: DesktopContextStatus }>>) => {
    setAsking(on);
    setRefused(undefined);
    void answer
      .then((outcome) => {
        if (outcome.ok) accept(outcome.status);
        else setRefused({ on, refusal: outcome });
      })
      .finally(() => setAsking(undefined));
  };
  const refusalFor = (on: string) =>
    refused?.on === on ? (
      <p className="cc-panel-note" role="alert" data-desk-refused={refused.refusal.refused}>{refusalText(t, refused.refusal)}</p>
    ) : null;

  const capture = status.capabilities.find((entry) => entry.capability === "display-capture");
  const input = status.capabilities.find((entry) => entry.capability === "input");
  const selection = status.capabilities.find((entry) => entry.capability === "selection");
  /** Why a grant could not be used here. One that is already on can always be turned off. */
  const blocked = (grant: DesktopGrant): string | undefined => {
    if (status.grants[grant]) return undefined;
    if (grant === "input") return t(`desk.reason.${input?.reason ?? "no-input-driver"}`);
    // The system's own permission is asked for by the first picture, so it is not a reason to keep the switch still.
    if (grant !== "capture" || capture?.state !== "unsupported" || ["os-permission", "helper-failed"].includes(capture.reason)) return undefined;
    return t(`desk.reason.${capture.reason}`);
  };

  const { shortcut, screenshotFolder } = status;
  return (
    <section className="cc-panel-section" data-desk-settings="ready">
      <h3>{t("settings.desk.heading")}</h3>
      <p className="cc-panel-note">{t("settings.desk.intro")}</p>
      {DESKTOP_GRANTS.map((grant) => {
        const label = t(`desk.grant.${grant}`);
        const reason = blocked(grant);
        return (
          <Fragment key={grant}>
            <SettingsRow label={label} description={t(`desk.grant.${grant}.note`)}>
              <ToggleSwitch
                name={`desk-${grant}`}
                label={label}
                checked={status.grants[grant]}
                pending={asking === grant}
                {...(reason === undefined ? {} : { disabledReason: reason })}
                onChange={(on) => ask(grant, client.setGrant(grant, on))}
              />
            </SettingsRow>
            {refusalFor(grant)}
          </Fragment>
        );
      })}

      <SettingsRow
        label={t("settings.desk.shortcut")}
        description={fillMessage(t("settings.desk.shortcut.description"), { keys: shortcut.accelerator.replace("CommandOrControl", "Ctrl/⌘").replaceAll("+", " + ") })}
      >
        <ToggleSwitch
          name="desk-shortcut"
          label={t("settings.desk.shortcut")}
          checked={shortcut.enabled}
          pending={asking === "shortcut"}
          onChange={(on) => ask("shortcut", client.setShortcut(on))}
        />
      </SettingsRow>
      {/* What the system said about the key, not what was asked for. */}
      {shortcut.enabled && !shortcut.registered && (
        <p className="cc-panel-note" data-desk-shortcut="idle">
          {status.grants.read
            ? t(selection?.state === "unsupported" ? `desk.reason.${selection.reason}` : "settings.desk.shortcut.taken")
            : fillMessage(t("settings.desk.shortcut.needsRead"), { grant: t("desk.grant.read") })}
        </p>
      )}
      {refusalFor("shortcut")}

      <SettingsRow
        label={t("settings.desk.folder")}
        description={screenshotFolder === undefined ? t("settings.desk.folder.none") : fillMessage(t("settings.desk.folder.is"), { name: screenshotFolder })}
      >
        <div className="cc-panel-row">
          <button type="button" className="cc-action" data-desk-folder="choose" onClick={() => ask("folder", client.chooseScreenshotFolder())}>
            {t("settings.desk.folder.choose")}
          </button>
          {screenshotFolder !== undefined && (
            <button type="button" className="cc-action" data-desk-folder="forget" onClick={() => ask("folder", client.forgetScreenshotFolder())}>
              {t("settings.desk.folder.forget")}
            </button>
          )}
        </div>
      </SettingsRow>
      {refusalFor("folder")}

      <ExcludedApps names={status.excludedApps} onChange={(names) => ask("excluded", client.setExcludedApps(names))} />
      {refusalFor("excluded")}

      <details>
        <summary>{t("settings.desk.capabilities")}</summary>
        <DesktopCapabilityList capabilities={status.capabilities} />
      </details>
    </section>
  );
}

/** A browser, or a shell from before this existed: nothing to switch, and the five powers it does not have, with why. */
function DesktopContextAbsent(): ReactElement {
  const t = useT();
  const capabilities = capabilitiesWithoutBridge();
  return (
    <>
      <p className="cc-panel-note">{t(capabilities[0]?.reason === "older-shell" ? "desk.reason.older-shell" : "settings.desk.browser")}</p>
      <details>
        <summary>{t("settings.desk.capabilities")}</summary>
        <DesktopCapabilityList capabilities={capabilities} />
      </details>
    </>
  );
}

function ExcludedApps({ names, onChange }: { names: readonly string[]; onChange: (names: readonly string[]) => void }): ReactElement {
  const t = useT();
  const field = useId();
  const [draft, setDraft] = useState("");
  const add = (event: FormEvent) => {
    event.preventDefault();
    const name = draft.trim();
    if (name === "") return;
    setDraft("");
    onChange([...names, name]);
  };
  return (
    <SettingsRow layout="stacked" label={t("settings.desk.excluded")} description={t("settings.desk.excluded.description")}>
      {names.length > 0 && (
        <ul className="cc-desk-excluded">
          {names.map((name) => (
            <li key={name} data-desk-excluded={name}>
              <bdi>{name}</bdi>
              <button
                type="button" className="cc-action" aria-label={fillMessage(t("settings.desk.excluded.remove"), { name })}
                onClick={() => onChange(names.filter((other) => other !== name))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="cc-panel-row" onSubmit={add}>
        <label htmlFor={field} className="cc-sr-only">{t("settings.desk.excluded.name")}</label>
        <input
          id={field} type="text" className="cc-field-input" maxLength={100} value={draft} autoComplete="off"
          placeholder={t("settings.desk.excluded.name")} data-desk-excluded-name onChange={(event) => setDraft(event.target.value)}
        />
        <button type="submit" className="cc-action">{t("settings.desk.excluded.add")}</button>
      </form>
    </SettingsRow>
  );
}
