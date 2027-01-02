/**
 * The transcript, as much of it as the layout shows: all of it in the classic layout and in the stage's chat drawer, and
 * the current turn on the stage with the drawer closed.
 *
 * With the drawer closed it also keeps what the person is watching or working in, a question or an approval still
 * waiting for them, and the newest thing made until a later turn makes something else. It is the same transcript either way, so results are the same blocks, widgets and actions in both. On a window wide
 * enough the stage draws a turn's cards itself, and its steps as chips; the transcript leaves those places empty.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from "react";

import { readableInstant } from "../blocks.tsx";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import { VirtualTranscript, type VirtualTranscriptProps } from "../VirtualTranscript.tsx";
import { arrivedAfter, currentTurnStart, waitingOnPerson } from "./current-turn.ts";
import { dayStarts } from "./day-labels.ts";
import { useStageView } from "./shell-store.ts";
import { showStageWaiting, useStageSlots, wasSpoken } from "./stage-presence.ts";
import { StageCards, StageHeadline, StageReferences, StageSteps } from "./stage-results.tsx";
import { onlyResults, replyHeadline, resultsIn, stageResults, turnElapsedMs, turnSteps, withoutLifted, type StageResult } from "./turn-view.ts";

type Message = VirtualTranscriptProps["messages"][number];

/** Messages with something playing in one of `nodes`, which stay where they are so it is not stopped. */
function usePlayingRows(nodes: () => readonly (HTMLElement | null | undefined)[], watching: boolean, again: unknown): ReadonlySet<string> {
  const [playing, setPlaying] = useState<ReadonlySet<string>>(() => new Set());
  const read = useRef(nodes);
  read.current = nodes;
  useEffect(() => {
    const listened = watching ? read.current().filter((node): node is HTMLElement => node != null) : [];
    const change = (event: Event): void => {
      const holder = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-row-id], [data-stage-message]") : null;
      const row = holder?.dataset.rowId ?? holder?.dataset.stageMessage;
      if (row === undefined) return;
      const on = event.type === "play" || event.type === "playing";
      setPlaying((current) => {
        if (current.has(row) === on) return current;
        const next = new Set(current);
        if (on) next.add(row);
        else next.delete(row);
        return next;
      });
    };
    const events = ["play", "playing", "pause", "ended", "emptied"];
    for (const node of listened) for (const name of events) node.addEventListener(name, change, true);
    return () => {
      for (const node of listened) for (const name of events) node.removeEventListener(name, change, true);
    };
  }, [watching, again]);
  return playing;
}

/** The embedded frame the person used last: the message holding it, and whether it was in a card or in the transcript. */
interface EmbedInUse {
  readonly messageId: string;
  readonly onCard: boolean;
}

/**
 * A frame (a video, a map, a widget that runs on its own) plays and keeps its state inside a document of its own, which
 * nothing out here can read. Focus moving into one is all there is to see: the window loses it with the frame as the
 * active element. The one used last is taken to be in use, so it is not removed or moved (`VirtualTranscript.tsx` keeps
 * its row mounted for the same reason).
 */
function useEmbedInUse(nodes: () => readonly (HTMLElement | null | undefined)[], watching: boolean): EmbedInUse | undefined {
  const [embed, setEmbed] = useState<EmbedInUse | undefined>(undefined);
  const read = useRef(nodes);
  read.current = nodes;
  useEffect(() => {
    if (!watching) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onBlur = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const active = document.activeElement;
        if (!(active instanceof HTMLIFrameElement) || !read.current().some((node) => node?.contains(active) === true)) return;
        const holder = active.closest<HTMLElement>("[data-row-id], [data-stage-message]");
        const messageId = holder?.dataset.rowId ?? holder?.dataset.stageMessage;
        if (messageId === undefined) return;
        const onCard = holder?.dataset.stageMessage !== undefined;
        setEmbed((current) => (current?.messageId === messageId && current.onCard === onCard ? current : { messageId, onCard }));
      }, 0);
    };
    window.addEventListener("blur", onBlur);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("blur", onBlur);
    };
  }, [watching]);
  return embed;
}

/**
 * The card or row the keyboard is in. Moving it draws it again, which would drop the keyboard, so it stays until
 * something else is focused. A press with a pointer shows no focus and holds nothing, except in a field someone types
 * in. Focus going nowhere, as when a pressed button goes away, does not release it.
 */
function useKeyboardRow(nodes: () => readonly (HTMLElement | null | undefined)[], watching: boolean): EmbedInUse | undefined {
  const [held, setHeld] = useState<EmbedInUse | undefined>(undefined);
  const read = useRef(nodes);
  read.current = nodes;
  useEffect(() => {
    if (!watching) return undefined;
    const onFocus = (event: FocusEvent): void => {
      const target = event.target instanceof Element ? event.target : undefined;
      const inside = target !== undefined && read.current().some((node) => node?.contains(target) === true);
      // The message's own slot: a table or a list inside it names its rows with the same attribute.
      const holder = inside ? target.closest<HTMLElement>(".cc-transcript-slot, [data-stage-message]") : null;
      const messageId = holder?.dataset.rowId ?? holder?.dataset.stageMessage;
      const onCard = holder?.dataset.stageMessage !== undefined;
      const shown = inside && target.matches(":focus-visible");
      setHeld((current) => {
        if (messageId === undefined) return undefined;
        if (current?.messageId === messageId && current.onCard === onCard) return current;
        return shown ? { messageId, onCard } : undefined;
      });
    };
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, [watching]);
  return held;
}

/** Writes a data attribute only when it changes, so marking the rows again while a reply streams leaves them alone. */
function mark(element: HTMLElement, name: string, value: string | undefined): void {
  if (element.dataset[name] === value) return;
  if (value === undefined) delete element.dataset[name];
  else element.dataset[name] = value;
}

/** When each of the person's messages was sent, and whether this window heard it said, for the stage to show. */
function useRowMarks(scroller: VirtualTranscriptProps["scroller"], messages: readonly Message[], watching: boolean): void {
  const t = useT();
  const locale = useLocale();
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!watching || node === null) return undefined;
    const sent = new Map(messages.filter((message) => message.role === "user").map((message) => [message.messageId, message]));
    const days = dayStarts(messages, new Date(), locale, { today: t("stage.row.today"), yesterday: t("stage.row.yesterday") });
    const label = (): void => {
      for (const holder of node.querySelectorAll<HTMLElement>("[data-row-id]")) {
        const day = days.get(holder.dataset.rowId ?? "");
        mark(holder, "stageDay", day);
        const message = sent.get(holder.dataset.rowId ?? "");
        const row = holder.querySelector<HTMLElement>(".cc-row[data-role='user']");
        if (message === undefined || row === null) continue;
        const said = wasSpoken(message.blocks.map((block) => (typeof block.content === "string" ? block.content : "")).join(" "));
        const at = readableInstant(message.createdAt, locale);
        mark(row, "stageAt", said ? `${t("stage.row.voice")} · ${at}` : at);
        mark(row, "stageSpoken", said ? "true" : undefined);
      }
      // A reply that is several lines (a list, a command's output) is read from the left, not centred.
      for (const text of node.querySelectorAll<HTMLElement>(".cc-assistant-body > .cc-text")) {
        text.toggleAttribute("data-stage-lines", /\S[^\S\n]*\n\s*\S/.test(text.textContent ?? ""));
      }
    };
    label();
    // Rows are mounted as they are scrolled to.
    const watch = new MutationObserver(label);
    watch.observe(node, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [locale, messages, scroller, t, watching]);
}

export function StageTranscript({ pending, ...props }: VirtualTranscriptProps & { pending: boolean }): ReactElement {
  const view = useStageView();
  const slots = useStageSlots();
  const { messages, scroller } = props;
  const playing = usePlayingRows(() => [scroller.current], view.active, scroller);
  const playingOnStage = usePlayingRows(() => [slots?.start, slots?.end], view.active, slots);
  const embed = useEmbedInUse(() => [scroller.current, slots?.start, slots?.end], view.active);
  const keyboard = useKeyboardRow(() => [scroller.current, slots?.start, slots?.end], view.active);
  useRowMarks(scroller, messages, view.active);

  // Kept up whatever is shown, so a message that arrived is announced even when the rows before it are not drawn.
  const tail = useRef<string | undefined>(undefined);
  const arrivals = useRef(new Set<string>());
  for (const id of arrivedAfter(messages, tail.current)) arrivals.current.add(id);
  tail.current = messages.at(-1)?.messageId ?? tail.current;

  // Which column each card was drawn in. A card in use stays in its column, since moving it would start it again.
  const sides = useRef(new Map<string, number>());

  // A message with something taken out is the same object for as long as the same things are, so its row stays still.
  const trimmed = useRef(new WeakMap<Message, { key: string; message: Message }>());

  // Said before the layout is drawn, which gives a waiting card the room it needs.
  const waiting = view.active ? waitingOnPerson(messages, props.blockActions, Date.now()) : new Set<string>();
  useLayoutEffect(() => showStageWaiting(waiting.size > 0), [waiting.size]);
  useLayoutEffect(() => () => showStageWaiting(false), []);

  if (!view.active) return <VirtualTranscript {...props} />;

  const start = currentTurnStart(messages, props.undoIndex, pending);
  // What is being watched, heard or worked in stays where it is: a card stays a card, and a row stays a row.
  const used = (onCard: boolean, id: string): boolean => [embed, keyboard].some((use) => use?.onCard === onCard && use.messageId === id);
  const inCard = (id: string): boolean => playingOnStage.has(id) || used(true, id);
  const inRow = (id: string): boolean => playing.has(id) || used(false, id);
  // The turn's results and what still stands from before it, with the cards waiting for the person and the ones in use.
  const held = stageResults(messages, start, props.blockActions.answeredQuestions);
  const heldKeys = new Set(held.map((result) => result.key));
  const others = messages.flatMap((message, index) =>
    inCard(message.messageId) || waiting.has(message.messageId) ? resultsIn(messages, index, index + 1).filter((result) => !heldKeys.has(result.key)) : [],
  );
  const onStage: StageResult<Message>[] = [...others, ...held].filter((result) => inCard(result.message.messageId) || !inRow(result.message.messageId));
  const results = view.lift && slots !== undefined ? onStage : [];
  results.forEach((result, index) => {
    if (!inCard(result.message.messageId) || !sides.current.has(result.key)) sides.current.set(result.key, index % 2);
  });
  const lifting = { results: new Set(results.map((result) => result.key)), stepsFrom: view.chatOpen ? undefined : start };
  // With no room for cards, a result from before the current turn stays in the transcript: the card alone, not the talk.
  const earlier = view.chatOpen || view.lift ? [] : held.filter((result) => messages.indexOf(result.message) < start);
  const earlierKeys = new Set(earlier.map((result) => result.key));
  const earlierMessages = new Set(earlier.map((result) => result.message.messageId));
  const trim = (message: Message, index: number): Message => {
    const cutToResults = index < start && !inRow(message.messageId) && !waiting.has(message.messageId) && earlierMessages.has(message.messageId);
    const key = `${String(cutToResults)}|${String(lifting.stepsFrom !== undefined && index >= lifting.stepsFrom)}|${results
      .filter((result) => result.message === message)
      .map((result) => result.key)
      .join()}`;
    const kept = trimmed.current.get(message);
    if (kept?.key === key) return kept.message;
    const next = cutToResults ? onlyResults(message, earlierKeys) : withoutLifted(message, index, lifting);
    trimmed.current.set(message, { key, message: next });
    return next;
  };

  // A waiting card drawn beside the Orb needs no row of its own; the rest of its message is in the drawer.
  const lifted = new Set(results.map((result) => result.message.messageId));
  const rows = messages
    .map(trim)
    .filter(
      (message, index) =>
        view.chatOpen || index >= start || inRow(message.messageId) || earlierMessages.has(message.messageId) || (waiting.has(message.messageId) && !lifted.has(message.messageId)),
    );
  const undone = messages[props.undoIndex];
  const undoneAt = undone === undefined ? props.undoIndex : rows.findIndex((message) => message.messageId === undone.messageId);
  return (
    <>
      <VirtualTranscript
        {...props}
        messages={rows}
        undoIndex={undoneAt}
        {...(view.chatOpen ? {} : { hasOlder: false, olderLoading: false, olderFailed: false, arrivals: arrivals.current })}
      />
      {view.chatOpen ? (
        <StageReferences slots={slots} results={results} />
      ) : (
        <StageSteps steps={turnSteps(messages, start)} elapsedMs={turnElapsedMs(messages, start)} onOpen={() => slots?.openChat()} />
      )}
      {slots !== undefined && (
        <StageCards
          slots={slots}
          results={results}
          sides={sides.current}
          renderSurface={props.renderSurface}
          blockActions={props.blockActions}
          client={props.client}
        />
      )}
      {view.chatOpen && slots !== undefined && <StageHeadline slot={slots.headline} headline={pending ? undefined : replyHeadline(messages)} />}
    </>
  );
}
