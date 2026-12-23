import { useEffect, useId, useRef, useState, type ReactElement } from "react";

import type { GatewayClient } from "../api.ts";
import { artifactReason, desktopDialogLabels, DesktopFileError } from "../artifact-messages.ts";
import { saveForPerson } from "../download.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";
import { readMemoryFile } from "../memory/memory-text.ts";
import { MemoryNoticeLine, useMemoryAct, type MemoryNotice, type MemoryTab } from "./memory-tab.tsx";

const SAVED = {
  saved: "settings.memory.copy.exported",
  downloaded: "widgets.artifacts.downloaded",
  cancelled: "settings.memory.copy.exportCancelled",
} as const;

/** Everything as a file the owner keeps, the way back in from one, and forgetting a project altogether. */
export function MemoryCopySection({ client, tab }: { client: GatewayClient; tab: MemoryTab }): ReactElement {
  const t = useT();
  const change = useMemoryAct();
  const input = useRef<HTMLInputElement>(null);
  const { learning, refresh } = tab;
  const projects = learning.state === "ready" ? learning.view.projects : [];

  const save = async (): Promise<MemoryNotice> => {
    const file = await client.memory.exportAll();
    const name = `clark-memory-${file.exportedAt.slice(0, 10)}.json`;
    try {
      const blob = new Blob([`${JSON.stringify(file, undefined, 2)}\n`], { type: "application/json" });
      const saved = await saveForPerson(blob, name, { mimeType: "application/json", labels: desktopDialogLabels(t) });
      return { tone: "ok", text: fillMessage(t(SAVED[saved.outcome]), { name: saved.name }) };
    } catch (cause) {
      if (cause instanceof DesktopFileError) return { tone: "error", text: artifactReason(cause, t) };
      throw cause;
    }
  };
  const add = async (file: File): Promise<MemoryNotice> => {
    const { notes, names, skipped } = await client.memory.importAll(readMemoryFile(await file.text()));
    await refresh();
    return {
      tone: "ok",
      text: [
        fillMessage(t("settings.memory.copy.imported"), { notes, names }),
        ...skipped.map(({ count, reason }) => fillMessage(t("settings.memory.copy.skipped"), { count, reason: t(`settings.memory.left.${reason}`) })),
      ].join(" "),
    };
  };
  const forget = (project: { projectId: string; name: string }): Promise<boolean> =>
    change.act("forget", async () => {
      await client.memory.forgetProject(project.projectId);
      await refresh();
      return { tone: "ok", text: fillMessage(t("settings.memory.project.done"), { name: project.name }) };
    });
  const busy = change.busy !== undefined;

  return (
    <section className="cc-panel-section" data-memory-copy="true">
      <h3>{t("settings.memory.copy.heading")}</h3>
      <p className="cc-panel-note">{t("settings.memory.copy.note")}</p>
      <div className="cc-panel-row">
        <button type="button" className="cc-action" data-memory-export="true" aria-disabled={busy} onClick={() => void change.act("export", save)}>
          {t("settings.memory.copy.export")}
        </button>
        <input
          hidden ref={input} type="file" accept="application/json,.json" data-memory-import-file="true"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file !== undefined) void change.act("import", () => add(file));
          }}
        />
        <button type="button" className="cc-action" data-memory-import="true" aria-disabled={busy} onClick={() => { if (!busy) input.current?.click(); }}>
          {t("settings.memory.copy.import")}
        </button>
      </div>
      {projects.length > 0 && <ForgetProject projects={projects} busy={busy} onForget={forget} />}
      <MemoryNoticeLine of={change} name="copy" />
    </section>
  );
}

/** Asked twice, in place: this is the one thing on the tab that cannot be undone. */
function ForgetProject({ projects, busy, onForget }: {
  projects: readonly { projectId: string; name: string; items: number }[];
  busy: boolean;
  onForget: (project: { projectId: string; name: string }) => Promise<boolean>;
}): ReactElement {
  const t = useT();
  const id = useId();
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [asking, setAsking] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const forget = useRef<HTMLButtonElement>(null);
  const project = projects.find((one) => one.projectId === picked) ?? projects[0];
  useEffect(() => { if (asking) cancel.current?.focus(); }, [asking]);
  if (project === undefined) return <></>;
  return (
    <div className="cc-field cc-memory-project" data-memory-project={project.projectId}>
      <label className="cc-field-label" htmlFor={id}>{t("settings.memory.project.label")}</label>
      <p className="cc-field-help">{t("settings.memory.project.note")}</p>
      {asking ? (
        <div role="group" aria-labelledby={`${id}-sure`}>
          <p id={`${id}-sure`} data-out-of-scope-i18n="user-text">
            {fillMessage(t("settings.memory.project.sure"), { count: project.items, name: project.name })}
          </p>
          <div className="cc-panel-row">
            <button ref={cancel} type="button" className="cc-action" onClick={() => { setAsking(false); requestAnimationFrame(() => forget.current?.focus()); }}>
              {t("settings.memory.cancel")}
            </button>
            <button
              type="button" className="cc-action" data-tone="danger" data-memory-project-confirm="true" aria-disabled={busy}
              onClick={() => { void onForget(project).then(() => { setAsking(false); setPicked(undefined); }); }}
            >
              {t("settings.memory.project.confirm")}
            </button>
          </div>
        </div>
      ) : (
        <div className="cc-panel-row">
          <select id={id} className="cc-field-input" value={project.projectId} data-out-of-scope-i18n="user-text" onChange={(event) => { setPicked(event.target.value); }}>
            {projects.map((one) => (
              <option key={one.projectId} value={one.projectId}>{fillMessage(t("settings.memory.project.option"), { name: one.name, count: one.items })}</option>
            ))}
          </select>
          <button ref={forget} type="button" className="cc-action" data-tone="danger" data-memory-project-forget="true" onClick={() => { setAsking(true); }}>
            {t("settings.memory.project.forget")}
          </button>
        </div>
      )}
    </div>
  );
}
