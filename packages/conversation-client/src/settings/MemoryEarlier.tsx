import { useEffect, useState, type ReactElement } from "react";

import type { MemoryRevision } from "@clarkcant/contracts";

import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import { scopeLabel } from "../memory-groups.ts";
import { memoryRefusalText, shortened, whenText } from "../memory/memory-text.ts";

type Shown = { state: "loading" } | { state: "ready"; revisions: MemoryRevision[] } | { state: "failed"; cause: unknown };

/**
 * How one note or one name read before, each with a way back to it.
 *
 * Closed until somebody asks, and only then is it read. `stamp` moves whenever the thing changes, so a list that is open
 * never offers what is already there.
 */
export function MemoryEarlier({ count, stamp, busy, load, onRestore }: {
  count: number;
  stamp: string;
  busy: boolean;
  load: () => Promise<MemoryRevision[]>;
  onRestore: (revision: MemoryRevision) => void;
}): ReactElement {
  const t = useT();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<Shown>({ state: "loading" });
  useEffect(() => {
    if (!open) return;
    let wanted = true;
    load().then(
      (revisions) => { if (wanted) setShown({ state: "ready", revisions }); },
      (cause: unknown) => { if (wanted) setShown({ state: "failed", cause }); },
    );
    return () => { wanted = false; };
    // `load` is made anew on every render and asks for the same thing.
  }, [open, stamp]);
  const now = shown.state === "ready" ? shown.revisions.find(({ current }) => current) : undefined;

  return (
    <details className="cc-memory-more" data-memory-earlier={count} onToggle={(event) => { setOpen(event.currentTarget.open); }}>
      <summary>{fillMessage(t("settings.memory.earlier.heading"), { count })}</summary>
      {shown.state === "failed" && <p className="cc-memory-meta" role="alert">{memoryRefusalText(shown.cause, t)}</p>}
      {shown.state === "ready" && (
        <ul className="cc-memory-rows">
          {shown.revisions.filter(({ current }) => !current).map((revision) => {
            const about = [
              whenText(revision.at, locale), t(`settings.memory.earlier.${revision.cause}`),
              ...(revision.scope === now?.scope ? [] : [scopeLabel(revision.scope, t)]),
            ];
            // Still pressed-on after going back to it, so focus has somewhere to stay; there is just nothing more to do.
            const same = revision.text === now?.text && revision.scope === now.scope;
            return (
              <li key={revision.revision} className="cc-memory-row" data-inline="true" data-memory-revision={revision.revision}>
                <div>
                  <p className="cc-memory-text" data-out-of-scope-i18n="user-text">{revision.text}</p>
                  <p className="cc-memory-meta">{about.join(" · ")}</p>
                </div>
                <button
                  type="button" className="cc-action" data-memory-revision-restore={revision.revision} aria-disabled={busy || same}
                  aria-label={fillMessage(t("settings.memory.earlier.restoreAria"), { text: shortened(revision.text) })}
                  onClick={() => { if (!same) onRestore(revision); }}
                >
                  {t("settings.memory.earlier.restore")}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </details>
  );
}
