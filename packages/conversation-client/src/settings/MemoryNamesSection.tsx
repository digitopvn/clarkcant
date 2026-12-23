import { useEffect, useId, useRef, useState, type ReactElement } from "react";

import { LEARNED_NAME_MAX_CHARS, type LearnedName, type MemoryRevision, type MemoryScope } from "@clarkcant/contracts";

import type { GatewayClient } from "../api.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import { scopeLabel } from "../memory-groups.ts";
import { changedText, memoryRefusalText, nameSourceText, whenText } from "../memory/memory-text.ts";
import { useLocalVoice } from "../memory/speak-name.ts";
import { MemoryEarlier } from "./MemoryEarlier.tsx";
import { ScopeField } from "./MemoryNotesSection.tsx";
import { MemoryForm, MemoryNoticeLine, useMemoryAct, type MemoryAct, type MemoryTab } from "./memory-tab.tsx";

/**
 * The spellings that stand for a project, and the ones waiting for a yes or a no.
 *
 * An offer already works in its own conversation and runs out by itself. Nothing here is kept further than that until
 * the owner picks where, and forgetting one here holds against later corrections and files.
 */
export function MemoryNamesSection({ client, tab }: { client: GatewayClient; tab: MemoryTab }): ReactElement {
  const t = useT();
  const locale = useLocale();
  const hear = useLocalVoice(locale);
  const change = useMemoryAct();
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const { names, refresh } = tab;

  const forget = (name: LearnedName): void => {
    const undo = (): void => {
      void change.act("undo", async () => {
        await client.memory.writeName({
          heard: name.heard, projectId: name.project.projectId, scope: name.scope,
          ...(name.sourceConversationId === undefined ? {} : { conversationId: name.sourceConversationId }),
        });
        await refresh();
        return { tone: "ok", text: t("settings.memory.undone") };
      });
    };
    void change.act(name.nameId, async () => {
      await client.memory.forgetName(name.nameId);
      await refresh();
      return {
        tone: "ok",
        text: fillMessage(t("settings.memory.names.forgotten"), { heard: name.heard }),
        // Saying no to an offer leaves nothing to put back: the correction itself was never kept.
        ...(name.state === "kept" ? { undo } : {}),
      };
    });
  };
  const goBack = (name: LearnedName, revision: MemoryRevision): void => {
    void change.act(name.nameId, async () => {
      await client.memory.restoreName(name.nameId, revision.revision);
      await refresh();
      return { tone: "ok", text: fillMessage(t("settings.memory.earlier.done"), { text: revision.text }) };
    });
  };
  const takeBack = (name: LearnedName): void => {
    void change.act("undo", async () => {
      const before = (await client.memory.nameRevisions(name.nameId)).find(({ current }) => !current);
      if (before !== undefined) await client.memory.restoreName(name.nameId, before.revision);
      await refresh();
      return { tone: "ok", text: t("settings.memory.undone") };
    });
  };
  const edit = async (name: LearnedName, next: { heard?: string; scope?: MemoryScope }): Promise<boolean> => {
    const saved = await change.act(name.nameId, async () => {
      await client.memory.editName(name.nameId, next);
      await refresh();
      const heard = next.heard?.trim() ?? name.heard;
      const scope = next.scope ?? name.scope;
      // An offer that was just accepted has nothing before it, and a form saved as it was changed nothing.
      if (name.state === "offered" || (heard === name.heard && scope === name.scope)) return undefined;
      return { tone: "ok", text: changedText(name.heard, { text: heard, scope }, "settings.memory.names.changed", t), undo: () => { takeBack(name); } };
    });
    if (saved) setEditing(undefined);
    return saved;
  };

  return (
    <section className="cc-panel-section" data-memory-names={names.state}>
      <h3>{t("settings.memory.names.heading")}</h3>
      <p className="cc-panel-note">{t("settings.memory.names.note")}</p>
      <MemoryNoticeLine of={change} name="names" />
      {names.state === "failed" && (
        <>
          <p className="cc-panel-note" role="alert">{fillMessage(t("settings.memory.learning.failed"), { reason: memoryRefusalText(names.cause, t) })}</p>
          <button type="button" className="cc-action" onClick={() => void refresh()}>{t("settings.memory.retry")}</button>
        </>
      )}
      {names.state === "ready" && (names.names.length === 0 ? <p>{t("settings.memory.names.empty")}</p> : (
        <ul className="cc-memory-rows">
          {[...names.names].sort((a, b) => Number(b.state === "offered") - Number(a.state === "offered")).map((name) => (
            <NameRow
              key={name.nameId} name={name} change={change} hear={hear}
              editing={editing === name.nameId}
              setEditing={(open) => { setEditing(open ? name.nameId : undefined); }}
              onForget={() => { forget(name); }}
              onEdit={(next) => edit(name, next)}
              earlier={name.earlier === undefined ? null : (
                <MemoryEarlier
                  count={name.earlier} stamp={`${String(name.earlier)} ${name.scope} ${name.heard}`} busy={change.busy !== undefined}
                  load={() => client.memory.nameRevisions(name.nameId)}
                  onRestore={(revision) => { goBack(name, revision); }}
                />
              )}
            />
          ))}
        </ul>
      ))}
    </section>
  );
}

function NameRow({ name, change, hear, editing, setEditing, onForget, onEdit, earlier }: {
  name: LearnedName;
  change: MemoryAct;
  hear: ((text: string) => void) | undefined;
  editing: boolean;
  setEditing: (editing: boolean) => void;
  onForget: () => void;
  onEdit: (next: { heard?: string; scope?: MemoryScope }) => Promise<boolean>;
  earlier: ReactElement | null;
}): ReactElement {
  const t = useT();
  const locale = useLocale();
  const editButton = useRef<HTMLButtonElement>(null);
  const backToEdit = (): void => { requestAnimationFrame(() => editButton.current?.focus()); };
  // Kept, the row has an Edit button where the two answers were.
  const keep = (where: MemoryScope): void => { void onEdit({ scope: where }).then((saved) => { if (saved) backToEdit(); }); };
  const { heard } = name;
  const busy = change.busy !== undefined;
  const about = [nameSourceText(name, t), ...(name.at === undefined ? [] : [whenText(name.at, locale)])];
  return (
    <li className="cc-memory-row" data-memory-name={name.nameId} data-memory-name-state={name.state} data-memory-name-works={name.works}>
      {editing ? (
        <NameForm
          name={name}
          busy={busy}
          onSave={(next) => { void onEdit(next).then((saved) => { if (saved) backToEdit(); }); }}
          onCancel={() => { setEditing(false); backToEdit(); }}
        />
      ) : (
        <>
          <p className="cc-memory-text" data-out-of-scope-i18n="user-text">
            {fillMessage(t("settings.memory.names.means"), { heard, project: name.project.name })}
          </p>
          <p className="cc-memory-meta">
            <span data-out-of-scope-i18n="user-text">{about.join(" · ")}</span>
            {name.state === "kept" && <> · <span>{scopeLabel(name.scope, t)}</span></>}
          </p>
          {name.works !== "yes" && <p className="cc-memory-meta" data-tone="warning">{t(`settings.memory.names.works.${name.works}`)}</p>}
          {name.state === "offered" && (
            <p className="cc-memory-meta">
              {fillMessage(t("settings.memory.names.offered"), { when: name.expiresAt === undefined ? "" : whenText(name.expiresAt, locale) })}
            </p>
          )}
          <div className="cc-panel-row">
            {hear !== undefined && (
              <button
                type="button" className="cc-action" data-memory-hear="true"
                aria-label={fillMessage(t("settings.memory.names.hearAria"), { heard })} onClick={() => { hear(heard); }}
              >
                {t("settings.memory.names.hear")}
              </button>
            )}
            {name.state === "offered" ? (
              <>
                <button type="button" className="cc-action" data-memory-keep="node" aria-disabled={busy} onClick={() => { keep("node"); }}>
                  {t("settings.memory.names.keep")}
                </button>
                <button type="button" className="cc-action" data-memory-keep="conversation" aria-disabled={busy} onClick={() => { keep("conversation"); }}>
                  {t("settings.memory.scope.conversation")}
                </button>
              </>
            ) : (
              <button
                ref={editButton} type="button" className="cc-action" data-memory-edit="true"
                aria-label={fillMessage(t("settings.memory.names.editAria"), { heard })} onClick={() => { setEditing(true); }}
              >
                {t("settings.memory.notes.edit")}
              </button>
            )}
            <button
              type="button" className="cc-action" data-memory-forget="true" aria-disabled={busy}
              {...(name.state === "offered" ? {} : { "aria-label": fillMessage(t("settings.memory.names.forgetAria"), { heard }) })}
              onClick={onForget}
            >
              {t(name.state === "offered" ? "settings.memory.names.reject" : "settings.memory.names.forget")}
            </button>
          </div>
          {earlier}
        </>
      )}
    </li>
  );
}

function NameForm({ name, busy, onSave, onCancel }: {
  name: LearnedName;
  busy: boolean;
  onSave: (next: { heard: string; scope: MemoryScope }) => void;
  onCancel: () => void;
}): ReactElement {
  const t = useT();
  const id = useId();
  const spelling = useRef<HTMLInputElement>(null);
  const [heard, setHeard] = useState(name.heard);
  const [scope, setScope] = useState(name.scope);
  useEffect(() => { spelling.current?.focus(); }, []);
  return (
    <MemoryForm name="name" busy={busy} onSave={() => { onSave({ heard, scope }); }} onCancel={onCancel}>
      <div className="cc-field">
        <label className="cc-field-label" htmlFor={`${id}-heard`}>{t("settings.memory.names.spelling")}</label>
        <input
          ref={spelling} id={`${id}-heard`} className="cc-field-input" required maxLength={LEARNED_NAME_MAX_CHARS} value={heard}
          data-out-of-scope-i18n="user-text" onChange={(event) => { setHeard(event.target.value); }}
        />
      </div>
      {name.sourceConversationId !== undefined && <ScopeField id={`${id}-scope`} scope={scope} onChange={setScope} />}
    </MemoryForm>
  );
}
