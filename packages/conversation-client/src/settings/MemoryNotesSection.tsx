import { useEffect, useId, useRef, useState, type ReactElement } from "react";

import { conversationIdSchema, MEMORY_TEXT_MAX_CHARS, type MemoryKind, type MemoryRecord, type MemoryRevision, type MemoryScope, type MemoryVersion } from "@clarkcant/contracts";

import type { GatewayClient } from "../api.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import { memoryView, type MemoryRowView } from "../memory-groups.ts";
import { shortened, whenText } from "../memory/memory-text.ts";
import { MemoryEarlier } from "./MemoryEarlier.tsx";
import { MemoryForm, MemoryNoticeLine, useMemoryAct, type MemoryNotice, type MemoryTab } from "./memory-tab.tsx";

const KINDS = ["preference", "project-fact", "decision"] as const satisfies readonly MemoryKind[];
const KIND_LABEL = {
  preference: "widgets.memory.kind.preference",
  "project-fact": "widgets.memory.kind.projectFact",
  decision: "widgets.memory.kind.decision",
} as const;

/** The conversation a note came from, when it came from one. */
const conversationOf = (record: MemoryRecord): string | undefined => conversationIdSchema.safeParse(record.sourceConversationId).data;

/**
 * Every note, where it came from, and the owner's hand on it: write, change, delete, undo, and go back.
 *
 * Four states, and the failure one matters most: a node that cannot answer still has a screen, which says why and offers
 * to ask again. A blank panel would look the same as having remembered nothing, and those are very different things.
 *
 * Nothing leaves the list before the node says it is gone. A row that disappeared at once would come back on the next
 * read if the delete had failed, and the person would have been told something untrue.
 */
export function MemoryNotesSection({ client, tab, editable }: { client: GatewayClient; tab: MemoryTab; editable: boolean }): ReactElement {
  const t = useT();
  const change = useMemoryAct();
  const [open, setOpen] = useState<string | undefined>(undefined);
  const writeButton = useRef<HTMLButtonElement>(null);
  // After the form has gone and the button is back.
  const backToWrite = (): void => { requestAnimationFrame(() => writeButton.current?.focus()); };
  const { notes, learning, loadNotes, refresh } = tab;

  /** Put back a note that was just deleted. The person's own word, so it comes back as theirs. */
  const bringBack = (record: MemoryRecord): void => {
    const conversationId = conversationOf(record);
    void change.act("undo", async () => {
      await client.memory.writeNote({
        kind: record.kind, scope: record.scope, text: record.text,
        ...(conversationId === undefined ? {} : { conversationId }),
        ...(record.project === undefined ? {} : { projectId: record.project.projectId }),
      });
      await refresh();
      return { tone: "ok", text: t("settings.memory.undone") };
    });
  };
  const remove = (record: MemoryRecord): void => {
    void change.act(record.memoryId, async (): Promise<MemoryNotice> => {
      await client.memory.removeNote(record.memoryId);
      await refresh();
      return {
        tone: "ok",
        text: fillMessage(t("settings.memory.notes.removed"), { text: shortened(record.text) }),
        ...(editable ? { undo: () => { bringBack(record); } } : {}),
      };
    });
  };
  const goBack = (record: MemoryRecord, revision: MemoryRevision): void => {
    void change.act(record.memoryId, async () => {
      await client.memory.restoreNote(record.memoryId, revision.revision);
      await refresh();
      return { tone: "ok", text: fillMessage(t("settings.memory.earlier.done"), { text: shortened(revision.text) }) };
    });
  };
  /** How it read just before the change that is being undone is the newest version that is not the present one. */
  const takeBack = (record: MemoryRecord): void => {
    void change.act("undo", async () => {
      const before = (await client.memory.noteRevisions(record.memoryId)).find(({ current }) => !current);
      if (before !== undefined) await client.memory.restoreNote(record.memoryId, before.revision);
      await refresh();
      return { tone: "ok", text: t("settings.memory.undone") };
    });
  };
  const save = async (work: () => Promise<MemoryNotice | undefined>): Promise<boolean> => {
    const saved = await change.act("save", async () => {
      const notice = await work();
      await refresh();
      return notice;
    });
    if (saved) setOpen(undefined);
    return saved;
  };
  const edit = async (record: MemoryRecord, next: NoteChange): Promise<MemoryNotice | undefined> => {
    const note = await client.memory.editNote(record.memoryId, next);
    // Saved as it was: there is nothing to say and nothing to undo.
    if (note.text === record.text && note.scope === record.scope) return undefined;
    return { tone: "ok", text: fillMessage(t("settings.memory.notes.changed"), { text: shortened(note.text) }), undo: () => { takeBack(record); } };
  };

  return (
    <section className="cc-panel-section" data-memory-notes={notes.state}>
      <h3>{t("settings.memory.notes.heading")}</h3>
      {editable && notes.state === "ready" && (open === "new" ? (
        <NoteForm
          busy={change.busy !== undefined}
          onSave={(note) => {
            void save(() => client.memory.writeNote({ ...note, scope: "node" }).then(() => undefined)).then((saved) => { if (saved) backToWrite(); });
          }}
          onCancel={() => { setOpen(undefined); backToWrite(); }}
        />
      ) : (
        <button ref={writeButton} type="button" className="cc-action" data-memory-write="true" onClick={() => { setOpen("new"); }}>
          {t("settings.memory.notes.write")}
        </button>
      ))}
      <MemoryNoticeLine of={change} name="notes" />
      {notes.state === "loading" && <p className="cc-memory-loading" data-memory-state="loading">{t("settings.memory.loading")}</p>}
      {notes.state === "failed" && (
        <div className="cc-memory-failed" data-memory-state="failed">
          <p role="alert">{notes.reason}</p>
          <button type="button" className="cc-action" data-memory-retry="true" onClick={() => void loadNotes()}>
            {t("settings.memory.retry")}
          </button>
        </div>
      )}
      {notes.state === "ready" && (notes.records.length === 0 ? (
        <div className="cc-memory-empty" data-memory-state="empty">
          <p>{t("settings.memory.empty")}</p>
          <p className="cc-panel-note">{t("settings.memory.emptyNote")}</p>
        </div>
      ) : (
        <NoteList
          records={notes.records}
          nodeNewer={notes.nodeNewer === true}
          editable={editable}
          open={open}
          setOpen={setOpen}
          busy={change.busy}
          onRemove={remove}
          onSave={(record, note) => save(() => edit(record, note))}
          earlier={(record) => record.earlier === undefined || !editable ? null : (
            <MemoryEarlier
              count={record.earlier} stamp={`${String(record.earlier)} ${record.scope} ${record.text}`} busy={change.busy !== undefined}
              load={() => client.memory.noteRevisions(record.memoryId)}
              onRestore={(revision) => { goBack(record, revision); }}
            />
          )}
        />
      ))}
      {learning.state === "ready" && learning.view.removed.count > 0 && (
        <p className="cc-panel-note" data-memory-removed={learning.view.removed.count}>
          {fillMessage(t("settings.memory.notes.removedCount"), { count: learning.view.removed.count })}
        </p>
      )}
      {learning.state === "ready" && learning.view.versions.length > 0 && (
        <Versions client={client} versions={learning.view.versions} refresh={refresh} />
      )}
    </section>
  );
}

interface NoteChange { text: string; scope: MemoryScope }

function NoteList({ records, nodeNewer, editable, open, setOpen, busy, onRemove, onSave, earlier }: {
  records: readonly MemoryRecord[];
  nodeNewer: boolean;
  editable: boolean;
  open: string | undefined;
  setOpen: (id: string | undefined) => void;
  busy: string | undefined;
  onRemove: (record: MemoryRecord) => void;
  onSave: (record: MemoryRecord, change: NoteChange) => Promise<boolean>;
  earlier: (record: MemoryRecord) => ReactElement | null;
}): ReactElement {
  const t = useT();
  const view = memoryView(records, new Date().toISOString(), t);
  const byId = new Map(records.map((record) => [record.memoryId as string, record]));
  return (
    <div className="cc-memory" data-memory-state="ready" data-memory-count={view.count}>
      {nodeNewer && (
        // A newer node sent fields this app does not know; they were left out, and the list says so.
        <p className="cc-panel-note" role="status" data-memory-node-newer="true">
          {t("settings.memory.nodeNewer")}
        </p>
      )}
      {view.groups.map((group) => (
        <div key={group.kind} className="cc-memory-group" data-memory-kind={group.kind}>
          <h4 className="cc-memory-group-title">
            {group.label} <span className="cc-memory-group-count">{group.rows.length}</span>
          </h4>
          <ul className="cc-memory-rows">
            {group.rows.map((row) => {
              const record = byId.get(row.memoryId);
              return record === undefined ? null : (
                <NoteRow
                  key={row.memoryId}
                  row={row}
                  record={record}
                  editable={editable}
                  editing={open === row.memoryId}
                  setEditing={(editing) => { setOpen(editing ? row.memoryId : undefined); }}
                  busy={busy}
                  onRemove={() => { onRemove(record); }}
                  onSave={(change) => onSave(record, change)}
                  earlier={earlier(record)}
                />
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

function NoteRow({ row, record, editable, editing, setEditing, busy, onRemove, onSave, earlier }: {
  row: MemoryRowView;
  record: MemoryRecord;
  editable: boolean;
  editing: boolean;
  setEditing: (editing: boolean) => void;
  busy: string | undefined;
  onRemove: () => void;
  onSave: (change: NoteChange) => Promise<boolean>;
  earlier: ReactElement | null;
}): ReactElement {
  const t = useT();
  const editButton = useRef<HTMLButtonElement>(null);
  const backToEdit = (): void => { requestAnimationFrame(() => editButton.current?.focus()); };
  const removing = busy === row.memoryId;
  return (
    <li className="cc-memory-row" data-memory-id={row.memoryId} data-memory-state={removing ? "deleting" : "ready"}>
      {editing ? (
        <NoteForm
          record={record}
          busy={busy !== undefined}
          onSave={(change) => { void onSave(change).then((saved) => { if (saved) backToEdit(); }); }}
          onCancel={() => { setEditing(false); backToEdit(); }}
        />
      ) : (
        <>
          {/* The person's own words, in whatever language they said them. */}
          <p className="cc-memory-text" data-out-of-scope-i18n="user-text">{row.text}</p>
          <p className="cc-memory-meta">
            <span data-memory-source={row.sourceLabel} data-out-of-scope-i18n="user-text">{row.sourceLabel}</span>
            {" · "}
            <span>{row.timeLabel}</span>
            {" · "}
            <span>{row.scopeLabel}</span>
          </p>
          <div className="cc-panel-row">
            {editable && (
              <button
                ref={editButton} type="button" className="cc-action" data-memory-edit="true"
                aria-label={fillMessage(t("settings.memory.notes.editAria"), { text: shortened(row.text) })}
                onClick={() => { setEditing(true); }}
              >
                {t("settings.memory.notes.edit")}
              </button>
            )}
            <button
              type="button" className="cc-action" data-memory-delete="true"
              aria-label={fillMessage(t("settings.memory.notes.deleteAria"), { text: shortened(row.text) })}
              aria-disabled={busy !== undefined}
              onClick={onRemove}
            >
              {t("settings.memory.delete")}
            </button>
          </div>
          {earlier}
        </>
      )}
    </li>
  );
}

function NoteForm({ record, busy, onSave, onCancel }: {
  record?: MemoryRecord;
  busy: boolean;
  onSave: (change: NoteChange & { kind: MemoryKind }) => void;
  onCancel: () => void;
}): ReactElement {
  const t = useT();
  const id = useId();
  const words = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(record?.text ?? "");
  const [kind, setKind] = useState<MemoryKind>(record?.kind ?? "preference");
  const [scope, setScope] = useState<MemoryScope>(record?.scope ?? "node");
  useEffect(() => { words.current?.focus(); }, []);
  return (
    <MemoryForm name="note" busy={busy} onSave={() => { onSave({ text, kind, scope }); }} onCancel={onCancel}>
      <div className="cc-field">
        <label className="cc-field-label" htmlFor={`${id}-text`}>{t("settings.memory.notes.text")}</label>
        <textarea
          ref={words} id={`${id}-text`} className="cc-field-input" rows={3} required maxLength={MEMORY_TEXT_MAX_CHARS} value={text}
          data-out-of-scope-i18n="user-text" onChange={(event) => { setText(event.target.value); }}
        />
      </div>
      {record === undefined && (
        <div className="cc-field">
          <label className="cc-field-label" htmlFor={`${id}-kind`}>{t("settings.memory.notes.kind")}</label>
          <select id={`${id}-kind`} className="cc-field-input" value={kind} onChange={(event) => { setKind(KINDS.find((one) => one === event.target.value) ?? kind); }}>
            {KINDS.map((one) => <option key={one} value={one}>{t(KIND_LABEL[one])}</option>)}
          </select>
        </div>
      )}
      {/* A note that came from no conversation has none to be narrowed to. */}
      {record !== undefined && conversationOf(record) !== undefined && <ScopeField id={`${id}-scope`} scope={scope} onChange={setScope} />}
    </MemoryForm>
  );
}

/** Everywhere, or only the conversation it came from. */
export function ScopeField({ id, scope, onChange }: { id: string; scope: MemoryScope; onChange: (scope: MemoryScope) => void }): ReactElement {
  const t = useT();
  return (
    <div className="cc-field">
      <label className="cc-field-label" htmlFor={id}>{t("settings.memory.notes.scope")}</label>
      <select id={id} className="cc-field-input" data-memory-scope="true" value={scope} onChange={(event) => { onChange(event.target.value === "node" ? "node" : "conversation"); }}>
        <option value="node">{t("widgets.memory.scope.node")}</option>
        <option value="conversation">{t("settings.memory.scope.conversation")}</option>
      </select>
    </div>
  );
}

/** How the notes were before, each with a way back to it. */
function Versions({ client, versions, refresh }: {
  client: GatewayClient; versions: readonly MemoryVersion[]; refresh: () => Promise<void>;
}): ReactElement {
  const t = useT();
  const change = useMemoryAct();
  const locale = useLocale();
  const goBack = (version: MemoryVersion, when: string): void => {
    void change.act(`version-${String(version.version)}`, async () => {
      await client.memory.restore(version.version);
      await refresh();
      return { tone: "ok", text: fillMessage(t("settings.memory.versions.restored"), { when }) };
    });
  };
  return (
    <details className="cc-memory-more" data-memory-versions={versions.length}>
      <summary>{t("settings.memory.versions.heading")}</summary>
      <p className="cc-panel-note">{t("settings.memory.versions.note")}</p>
      <MemoryNoticeLine of={change} name="versions" />
      <ul className="cc-memory-rows">
        {versions.map((version) => {
          const when = whenText(version.at, locale);
          return (
            <li key={version.version} className="cc-memory-row" data-inline="true" data-memory-version={version.version}>
              <p className="cc-memory-text">
                {fillMessage(t("settings.memory.versions.row"), { when, cause: t(`settings.memory.version.${version.cause}`), count: version.notes })}
              </p>
              {version.current ? (
                <span className="cc-memory-meta" data-memory-version-current="true">{t("settings.memory.versions.current")}</span>
              ) : (
                <button
                  type="button" className="cc-action" data-memory-restore={version.version} aria-disabled={change.busy !== undefined}
                  aria-label={fillMessage(t("settings.memory.versions.restoreAria"), { when })}
                  onClick={() => { goBack(version, when); }}
                >
                  {t("settings.memory.versions.restore")}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
