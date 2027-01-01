import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode } from "react";

import type { SceneItem, WaitingItem } from "@clarkcant/contracts";

import { AgentWords, StopWork, waitsForWords } from "../../agent-work.tsx";
import { renderBlock, type BlockActions } from "../../blocks.tsx";
import { CanvasBody } from "../../canvas/canvas-body.tsx";
import { LookIcon, SignIcon } from "../../canvas/canvas-icons.tsx";
import { CanvasReply } from "../../canvas/canvas-reply.tsx";
import { CanvasReview } from "../../canvas/canvas-review.tsx";
import { CanvasStatus } from "../../canvas/canvas-status.tsx";
import { storageOr } from "../../canvas/canvas-state.ts";
import type { CanvasViewProps } from "../../canvas/canvas-view.tsx";
import { CanvasHomeProvider } from "../../canvas/canvas-widget.tsx";
import { activityOf, lookName, lookOf, stateSentence } from "../../canvas/item-names.ts";
import { useAboveComposer } from "../../canvas/use-above-composer.ts";
import { fillMessage } from "../../i18n/fill-message.ts";
import { useLocale, useT } from "../../i18n/locale-context.tsx";
import type { MessageKey } from "../../i18n/messages.ts";
import { effectCategoryLabels, relativeAge, timeLeft, waitingKey } from "../../inbox/inbox-model.ts";
import { SurfaceViewScope, SurfaceViewStoreProvider } from "../../surface-view-state.tsx";
import { keepCopy, thingsKept } from "../offline-cache.ts";
import { phoneWork, type PhoneTask } from "./phone-model.ts";
import { notShown } from "./shown-in-full.tsx";
import { usePhoneLists } from "./use-phone-lists.ts";

export interface PhoneWorkProps extends Omit<CanvasViewProps, "phone"> {
  /** What the cards of the conversation can do, so a card here does the same. */
  blockActions: BlockActions;
  /** Opens the inbox on this question: it is answered there, with all of what it covers. */
  onOpenWaiting: (target: string) => void;
  /** Nothing half written or running keeps the person in this conversation. */
  mayLeave: boolean;
  /** This browser is signed in from elsewhere, so it keeps a copy to read when the node is away. */
  keepsCopy: boolean;
}

type Translate = (key: MessageKey) => string;

/** Which task is open, for as long as this tab: going to its conversation and back finds it open. */
const OPEN_KEY = "clarkcant.phone.open";
const SHORT = 160;
const short = (text: string): string => (text.length <= SHORT ? text : `${text.slice(0, SHORT - 1).trimEnd()}…`);

/**
 * The workspace on a phone: what waits for the person, what is being done, what it changed and what is on the canvas,
 * one under another in that order.
 *
 * It is the canvas's place on a phone and everything in it is the canvas's or the conversation's own: a card is drawn by
 * the same renderer, a note is written through the same queue, and a question is answered in the inbox. Opening it, or
 * opening a task that is running, starts nothing. Closing it stops nothing.
 */
export function PhoneWork(props: PhoneWorkProps): ReactElement {
  const { controller, clientId, home, composerWrap, voiceOpen, replying, blockActions, onOpenConversation, onOpenWaiting, onClose, mayLeave, keepsCopy } = props;
  const t = useT();
  const locale = useLocale();
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const root = useRef<HTMLElement>(null);
  useAboveComposer(root, false);
  const { client, conversationId, messages } = home;
  const { read, away: unread } = usePhoneLists(client);
  const { store, contents } = state;
  const away = unread || store?.status === "offline";
  const items = store?.scene?.items;

  const lists = useMemo(() => {
    const order = new Map(controller.order().map((itemId, index) => [itemId, index]));
    return phoneWork({
      work: read?.work ?? [],
      waiting: read?.waiting ?? [],
      messages,
      conversationId,
      items: [...(items ?? [])].sort((a, b) => (order.get(a.itemId) ?? 0) - (order.get(b.itemId) ?? 0)),
    });
  }, [controller, conversationId, items, messages, read]);

  /* What is shown is what is kept, once the node has said all of it. */
  const complete = keepsCopy && !away && items !== undefined ? read : undefined;
  useEffect(() => {
    if (complete === undefined) return;
    keepCopy(storageOr(() => window.localStorage), {
      savedAt: complete.at,
      waiting: complete.waiting.length,
      // A command line is not a name: what is in one can be a secret.
      tasks: [...lists.running, ...lists.ended]
        .filter(({ id }) => complete.work.find((entry) => entry.workId === id)?.kind !== "command")
        .map(({ title, state: how, endedAt, startedAt }) => {
          const at = endedAt ?? startedAt;
          return { title, state: how, ...(at === undefined ? {} : { at }) };
        }),
      things: thingsKept(lists.things, contents, t),
    });
  }, [complete, contents, lists, t]);

  /* The widgets and the view of the canvas count on a size. Here it is that of the list. */
  useEffect(() => {
    const element = root.current;
    if (element === null) return;
    const measure = (): void => {
      if (element.clientWidth > 0 && element.clientHeight > 0) controller.setArea({ width: element.clientWidth, height: element.clientHeight });
    };
    measure();
    const watching = new ResizeObserver(measure);
    watching.observe(element);
    return () => watching.disconnect();
  }, [controller]);

  /* Opened by hand, it takes the keyboard. Words half written in the composer keep it. */
  useEffect(() => {
    const composer = composerWrap.current;
    const writing = composer?.contains(document.activeElement) === true && [...composer.querySelectorAll("textarea")].some((field) => field.value.trim() !== "");
    if (!voiceOpen && !writing) root.current?.focus({ preventScroll: true });
    // Only as it opens.
  }, []);

  const { attention } = state;
  useEffect(() => {
    if (attention?.kind !== "item") return;
    const row = root.current?.querySelector<HTMLElement>(`[data-phone-thing="${CSS.escape(attention.id)}"]`);
    row?.scrollIntoView({ block: "nearest" });
    (attention.write ? row?.querySelector<HTMLElement>("[data-canvas-note]") : row?.querySelector<HTMLElement>("button"))?.focus({ preventScroll: true });
  }, [attention?.count]);

  const tab = useMemo(() => storageOr(() => window.sessionStorage), []);
  const [openTask, setOpenTask] = useState(() => tab.getItem(OPEN_KEY) ?? undefined);
  const showTask = (id: string | undefined): void => {
    setOpenTask(id);
    if (id === undefined) tab.removeItem(OPEN_KEY);
    else tab.setItem(OPEN_KEY, id);
  };
  const focused = store?.view.focusItemId ?? undefined;
  const closeReview = useCallback(() => controller.setSheet(undefined), [controller]);
  const openInChat = (item: SceneItem): (() => void) | undefined => {
    const from = "conversationId" in item.target ? item.target.conversationId : contents.get(item.itemId)?.conversationId;
    if (from == null) return undefined;
    if (from === conversationId) return onClose;
    if (onOpenConversation === undefined || !mayLeave) return undefined;
    return () => {
      onClose();
      onOpenConversation(from);
    };
  };

  const now = new Date().toISOString();
  const seenAt = read?.at;
  const nothing = lists.waiting.length + lists.running.length + lists.ended.length + lists.things.length === 0;

  const task = (entry: PhoneTask): ReactElement => {
    const { id, title, card } = entry;
    const shown = openTask === id;
    const going = entry.state === "running" || entry.state === "queued";
    const when = going ? entry.startedAt : (entry.endedAt ?? entry.startedAt);
    const elsewhere = entry.conversationId !== undefined && entry.conversationId !== conversationId ? entry.conversationId : undefined;
    return (
      <Row
        key={id}
        shown={shown}
        onToggle={() => showTask(shown ? undefined : id)}
        data={{ "data-phone-task": id, "data-task-state": entry.state }}
        title={title}
        about={[entry.agent, waitsForWords(entry, t) ?? (when === undefined ? undefined : fillMessage(t(going ? "phone.since" : "phone.ended.at"), { age: relativeAge(when, now, t) }))]}
        badge={<TaskBadge state={entry.state} t={t} />}
        // Said a while ago, it says nothing of what the agent is at now.
        under={going && !away ? <AgentWords agent={entry.agent} words={entry.lastWords} /> : null}
      >
        {card !== undefined ? (
          // Everything in a card talks to the node, so without one it is there to read and nothing in it can be pressed.
          <fieldset className="cc-phone-card" disabled={away}>
            <SurfaceViewStoreProvider store={home.views}>
              <SurfaceViewScope id={`${card.messageId}#${String(card.index)}`}>
                {renderBlock(card.block, card.index, home.renderSurface, blockActions, client, t, locale)}
              </SurfaceViewScope>
            </SurfaceViewStoreProvider>
          </fieldset>
        ) : (
          <>
            <p className="cc-phone-full">{title}</p>
            {going && entry.agent !== undefined && (
              <div className="cc-card-actions">
                <StopWork client={client} workId={id} title={title} disabled={away} />
              </div>
            )}
            {/* What still waits for another agent has nothing to promise: it may only read, or never start. */}
            {entry.waitsFor === undefined && <p className="cc-freshness">{t(going ? "phone.task.going" : elsewhere === undefined ? "phone.task.noCard" : "phone.task.elsewhere")}</p>}
          </>
        )}
        {(elsewhere !== undefined || card === undefined) && entry.conversationId !== undefined && (
          <div className="cc-card-actions">
            <button
              type="button"
              className="cc-action"
              data-phone-open-conversation={entry.conversationId}
              disabled={elsewhere !== undefined && (!mayLeave || away || onOpenConversation === undefined)}
              onClick={() => (elsewhere === undefined ? onClose() : onOpenConversation?.(elsewhere))}
            >
              {t("inbox.openConversation")}
            </button>
            {elsewhere !== undefined && !mayLeave && <span className="cc-freshness">{t("inbox.openConversation.blocked")}</span>}
          </div>
        )}
      </Row>
    );
  };

  const thing = (item: SceneItem): ReactElement => {
    const entry = contents.get(item.itemId);
    const title = controller.named(item);
    const shown = focused === item.itemId;
    const wrong = entry === undefined ? undefined : stateSentence(entry, t);
    const note = item.target.kind === "note";
    return (
      <Row
        key={item.itemId}
        shown={shown}
        onToggle={() => {
          if (shown) controller.leaveFocus();
          else controller.focus(item.itemId);
        }}
        // The revision its words are from, so what is said about it later is not carried out on other words.
        data={{ "data-phone-thing": item.itemId, "data-semantic-label": title, "data-item-revision": String(item.revision) }}
        title={title}
        about={[wrong ?? lookName(lookOf(item, entry), t), activityOf(entry, t)?.words]}
        badge={<LookIcon look={lookOf(item, entry)} size={18} />}
      >
        {note || !away ? (
          <div className="cc-canvas-body cc-phone-body" data-canvas-content="true" data-look={item.target.kind}>
            <CanvasBody
              item={item}
              title={title}
              contents={entry}
              running={state.live.has(item.itemId)}
              inChat={false}
              note={state.notes.get(item.itemId)}
              controller={controller}
              openInChat={openInChat}
            />
          </div>
        ) : (
          <p className="cc-freshness">{t("phone.thing.away")}</p>
        )}
      </Row>
    );
  };

  return (
    <>
      <section ref={root} className="cc-canvas cc-phone" aria-label={t("phone.title")} tabIndex={-1} data-phone-work="true" data-away={away ? "true" : undefined} onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        onClose();
      }}>
        <header className="cc-phone-head">
          <h2>{t("phone.title")}</h2>
          <button type="button" className="cc-icon-btn" aria-label={t("canvas.add.note")} title={t("canvas.add.note")} data-phone-note="true" disabled={items === undefined} onClick={() => controller.addNote()}>
            <SignIcon sign="add" size={18} />
          </button>
          <button type="button" className="cc-action" data-phone-close="true" onClick={onClose}>
            {t("canvas.tools.closeShort")}
          </button>
        </header>
        <div className="cc-phone-lists">
          {away && (
            <p className="cc-phone-away" role="status" data-phone-away={seenAt ?? "never"}>
              {seenAt === undefined ? t("phone.away.never") : fillMessage(t("phone.away"), { age: relativeAge(seenAt, now, t) })} {t("phone.away.how")}
            </p>
          )}
          {read === undefined && !away && nothing && <p className="cc-freshness" role="status">{t("phone.reading")}</p>}
          {read !== undefined && nothing && <p className="cc-freshness" data-phone-empty="true">{t("phone.nothing")}</p>}
          <Section title={t("inbox.waiting.heading")} name="waiting" count={lists.waiting.length}>
            {lists.waiting.map((item) => (
              <WaitingRow key={waitingKey(item)} item={item} readAt={seenAt ?? now} away={away} t={t} onOpen={() => onOpenWaiting(waitingKey(item))} />
            ))}
          </Section>
          <Section title={t("phone.running")} name="running" count={lists.running.length}>
            {lists.running.map(task)}
          </Section>
          <Section title={t("phone.ended")} name="ended" count={lists.ended.length}>
            {lists.ended.map(task)}
          </Section>
          <CanvasHomeProvider value={home}>
            <Section title={t("phone.things")} name="things" count={lists.things.length}>
              {lists.things.map(thing)}
            </Section>
          </CanvasHomeProvider>
        </div>
        <div className="cc-canvas-foot">
          <div className="cc-canvas-foot-start">
            <CanvasStatus state={state} controller={controller} />
            <CanvasReply messages={messages} conversationId={conversationId} replying={replying} onOpenChat={onClose} onAdd={controller.addResult} />
          </div>
        </div>
      </section>
      <CanvasReview state={state} controller={controller} ownClientId={clientId} named={controller.named} onClose={closeReview} />
    </>
  );
}

function Section({ title, name, count, children }: { title: string; name: string; count: number; children: ReactNode }): ReactElement | null {
  if (count === 0) return null;
  return (
    <section className="cc-phone-section" data-phone-section={name} aria-label={title}>
      <h3>
        {title} <span aria-hidden="true">{count}</span>
      </h3>
      <ul>{children}</ul>
    </section>
  );
}

function Row({ shown, onToggle, data, title, about, badge, under, children }: {
  shown: boolean;
  onToggle: () => void;
  data: Readonly<Record<string, string>>;
  title: string;
  about: readonly (string | undefined)[];
  badge: ReactElement;
  /** Seen with the row closed too, and not part of what the row is called. */
  under?: ReactNode;
  children: ReactNode;
}): ReactElement {
  const words = about.filter(Boolean).join(" · ");
  return (
    <li className="cc-phone-row" {...data} data-shown={shown ? "true" : undefined}>
      <button type="button" className="cc-phone-row-head" aria-expanded={shown} onClick={onToggle}>
        <span className="cc-phone-row-text">
          <span className="cc-phone-row-title">{title}</span>
          {words !== "" && <span className="cc-phone-row-about">{words}</span>}
        </span>
        {badge}
      </button>
      {under}
      {shown && <div className="cc-phone-detail">{children}</div>}
    </li>
  );
}

function TaskBadge({ state, t }: { state: PhoneTask["state"]; t: Translate }): ReactElement {
  const tone = state === "done" ? "ok" : state === "failed" ? "danger" : state === "interrupted" ? "warn" : undefined;
  return (
    <span className="cc-badge" data-tone={tone}>
      {t(`canvas.activity.${state}`)}
    </span>
  );
}

/** What a question is about, in a line, and what kind of answer it wants. */
function wordsOf(item: WaitingItem, t: Translate): { title: string; about: string } {
  switch (item.kind) {
    case "command-approval":
      return { title: short(item.command ?? item.description), about: t("inbox.command.title") };
    case "task-approval":
      return { title: short(item.description), about: t("inbox.task.title").replace("{capability}", effectCategoryLabels(t)[item.effectCategory]) };
    case "install-approval":
      return { title: t("inbox.install.title").replace("{name}", item.displayName).replace("{version}", item.version), about: t("phone.waiting.install") };
    case "capability-approval":
      return { title: short(item.description), about: t("phone.waiting.capability") };
    case "question":
      return { title: short(item.prompt), about: t("phone.waiting.question") };
    case "credential-request":
      return { title: short(item.prompt), about: t("inbox.credential.title") };
  }
}

function WaitingRow({ item, readAt, away, t, onOpen }: { item: WaitingItem; readAt: string; away: boolean; t: Translate; onOpen: () => void }): ReactElement {
  const { title, about } = wordsOf(item, t);
  const partly = notShown(item) !== undefined;
  return (
    <li className="cc-phone-row" data-phone-waiting={waitingKey(item)} data-kind={item.kind}>
      <button type="button" className="cc-phone-row-head" disabled={away} onClick={onOpen}>
        <span className="cc-phone-row-text">
          <span className="cc-phone-row-title">{title}</span>
          <span className="cc-phone-row-about">{[about, away ? undefined : timeLeft(item.expiresAt, readAt, t)].filter(Boolean).join(" · ")}</span>
        </span>
        <span className="cc-badge" data-tone="warn">
          {t(partly ? "phone.waiting.larger" : "phone.waiting.open")}
        </span>
      </button>
    </li>
  );
}
