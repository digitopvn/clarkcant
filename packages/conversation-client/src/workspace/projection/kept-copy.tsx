import { useState, type ReactElement } from "react";

import { storageOr } from "../../canvas/canvas-state.ts";
import { fillMessage } from "../../i18n/fill-message.ts";
import { useT } from "../../i18n/locale-context.tsx";
import { MESSAGES_EN, type MessageKey } from "../../i18n/messages.ts";
import { relativeAge } from "../../inbox/inbox-model.ts";
import { readKeptCopy } from "../offline-cache.ts";

/** A name the copy holds may be one a later version wrote, so it is looked up before it is said. */
const known = (key: string): key is MessageKey => Object.hasOwn(MESSAGES_EN, key);

/**
 * What this browser last saw of the workspace, on the page that says the node does not answer.
 *
 * It is there to read. Nothing in it can be pressed, because everything a person could do with it needs the node.
 */
export function KeptCopyView(): ReactElement | null {
  const t = useT();
  const [copy] = useState(() => readKeptCopy(storageOr(() => window.localStorage)));
  if (copy === undefined || copy.tasks.length + copy.things.length + copy.waiting === 0) return null;
  const now = new Date().toISOString();
  const named = (prefix: string, name: string): string => (known(`${prefix}.${name}`) ? t(`${prefix}.${name}` as MessageKey) : name);
  return (
    <section className="cc-kept" data-kept-copy={copy.savedAt} aria-label={t("phone.kept.title")}>
      <h2>{t("phone.kept.title")}</h2>
      <p>{relativeAge(copy.savedAt, now, t)}</p>
      {copy.waiting > 0 && <p data-kept-waiting={copy.waiting}>{fillMessage(t("phone.kept.waiting"), { count: copy.waiting })}</p>}
      <ul>
        {copy.tasks.map(({ title, state, at }, index) => (
          <li key={`task-${String(index)}`} data-kept="task">
            <strong>{title}</strong>
            <span>{[named("canvas.activity", state), at === undefined ? undefined : relativeAge(at, now, t)].filter(Boolean).join(" · ")}</span>
          </li>
        ))}
        {copy.things.map(({ title, look, note }, index) => (
          <li key={`thing-${String(index)}`} data-kept="thing">
            <strong>{title}</strong>
            <span>{named("canvas.look", look)}</span>
            {note !== undefined && note.trim() !== "" && note.trim() !== title && <p>{note}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}
