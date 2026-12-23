import { useId, type ReactElement } from "react";

import { MEMORY_DAILY_TOKENS, MEMORY_LEARNING_PREFERENCE, type MemoryLearningPreference, type MemoryPass } from "@clarkcant/contracts";

import type { GatewayClient } from "../api.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import { lastPassText, memoryRefusalText, usedTodayText } from "../memory/memory-text.ts";
import { InlineStatus, SegmentedControl, SettingsRow } from "./controls/primitives.tsx";
import type { PreferencesHandle } from "./controls/use-preferences.ts";
import { MemoryNoticeLine, useMemoryAct, type MemoryTab } from "./memory-tab.tsx";

const LIMITS = { small: MEMORY_DAILY_TOKENS[0], medium: MEMORY_DAILY_TOKENS[1], large: MEMORY_DAILY_TOKENS[2] } as const;
type Limit = keyof typeof LIMITS;

/**
 * Whether Clark keeps useful things by itself, how much it may read in a day, and what it is doing now.
 *
 * Off and paused are said in the same place as everything else: they are choices, not faults.
 */
export function MemoryLearningSection({ client, prefs, tab }: { client: GatewayClient; prefs: PreferencesHandle; tab: MemoryTab }): ReactElement | null {
  const t = useT();
  const locale = useLocale();
  const change = useMemoryAct();
  const { learning, refresh } = tab;
  if (learning.state === "loading" || learning.state === "absent") return null;
  if (learning.state === "failed") {
    return (
      <section className="cc-panel-section" data-memory-learning="failed">
        <h3>{t("settings.memory.learning.heading")}</h3>
        <p className="cc-panel-note" role="alert">
          {fillMessage(t("settings.memory.learning.failed"), { reason: memoryRefusalText(learning.cause, t) })}
        </p>
        <button type="button" className="cc-action" onClick={() => void refresh()}>{t("settings.memory.retry")}</button>
      </section>
    );
  }

  const { view } = learning;
  const choose = (next: Partial<MemoryLearningPreference>): void => {
    prefs.write(MEMORY_LEARNING_PREFERENCE, { mode: view.mode, dailyTokens: view.dailyTokens, ...next }, () => void refresh());
  };
  const pending = prefs.isPending(MEMORY_LEARNING_PREFERENCE);
  const reading = view.now === "running";
  // Pressing it with no model, or with the day's amount used up, would do nothing; the line beside it says why.
  const canRead = view.mode === "on" && view.now !== "no-model" && view.now !== "budget";
  const press = (): void => {
    void change.act("check", async () => {
      await (reading ? client.memory.stop() : client.memory.check());
      await refresh();
      return undefined;
    });
  };

  return (
    <section className="cc-panel-section" data-memory-learning={view.now}>
      <h3>{t("settings.memory.learning.heading")}</h3>
      <SettingsRow label={t("settings.memory.learning.label")} description={t("settings.memory.learning.note")} layout="stacked">
        <SegmentedControl
          name="memory-learning"
          label={t("settings.memory.learning.label")}
          options={(["off", "on", "paused"] as const).map((mode) => ({ value: mode, label: t(`settings.memory.learning.mode.${mode}`) }))}
          value={view.mode}
          pending={pending}
          onChange={(mode) => { choose({ mode }); }}
        />
      </SettingsRow>
      {view.mode !== "off" && (
        <SettingsRow label={t("settings.memory.learning.limit")} description={usedTodayText(view, t, locale)}>
          <SegmentedControl
            name="memory-limit"
            label={t("settings.memory.learning.limit")}
            options={(["small", "medium", "large"] as const).map((limit) => ({ value: limit, label: t(`settings.memory.learning.limit.${limit}`) }))}
            value={(Object.keys(LIMITS) as Limit[]).find((limit) => LIMITS[limit] === view.dailyTokens) ?? "medium"}
            pending={pending}
            onChange={(limit) => { choose({ dailyTokens: LIMITS[limit] }); }}
          />
        </SettingsRow>
      )}
      <InlineStatus status={prefs.status} forKey={MEMORY_LEARNING_PREFERENCE} />
      <div className="cc-memory-now">
        <p role="status" data-memory-now={view.now}>{t(`settings.memory.now.${view.now}`)}</p>
        {(canRead || reading) && (
          <button type="button" className="cc-action" data-memory-check={reading ? "stop" : "start"} aria-disabled={change.busy !== undefined} onClick={press}>
            {t(reading ? "settings.memory.learning.stop" : "settings.memory.learning.check")}
          </button>
        )}
      </div>
      <MemoryNoticeLine of={change} name="learning" />
      {view.lastPass !== undefined && <LastPass pass={view.lastPass} />}
    </section>
  );
}

/** What the last reading came to, what it cost, and every sentence it left out, with why. */
function LastPass({ pass }: { pass: MemoryPass }): ReactElement | null {
  const t = useT();
  const locale = useLocale();
  const heading = useId();
  const said = lastPassText(pass, t, locale);
  if (said === undefined) return null;
  return (
    <div data-memory-pass={pass.state}>
      <p className="cc-panel-note">{said}</p>
      {pass.leftOut.length > 0 && (
        <details className="cc-memory-more" data-memory-left={pass.leftOut.length}>
          <summary id={heading}>{fillMessage(t("settings.memory.left.heading"), { count: pass.leftOut.length })}</summary>
          <ul className="cc-memory-rows" aria-labelledby={heading}>
            {pass.leftOut.map((left, index) => (
              <li key={index} className="cc-memory-row" data-memory-left-reason={left.reason}>
                {left.text !== undefined && <p className="cc-memory-text" data-out-of-scope-i18n="user-text">{left.text}</p>}
                <p className="cc-memory-meta">{t(`settings.memory.left.${left.reason}`)}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
