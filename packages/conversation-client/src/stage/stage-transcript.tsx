/**
 * The transcript, as much of it as the layout shows: all of it in the classic layout and in the stage's chat drawer, and
 * the current turn on the stage with the drawer closed.
 *
 * It is the same transcript either way, so results are the same blocks, widgets and actions in both. On a window wide
 * enough the stage draws a turn's cards itself, and its steps as chips; the transcript leaves those places empty.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from "react";

import { readableInstant } from "../blocks.tsx";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import { VirtualTranscript, type VirtualTranscriptProps } from "../VirtualTranscript.tsx";
import { arrivedAfter, currentTurnStart } from "./current-turn.ts";
import { dayStarts } from "./day-labels.ts";
import { useStageView } from "./shell-store.ts";
import { useStageSlots, wasSpoken } from "./stage-presence.ts";
import { StageCards, StageHeadline, StageReferences, StageSteps } from "./stage-results.tsx";
import { newestResultRange, replyHeadline, resultsIn, turnElapsedMs, turnSteps, withoutLifted, type StageResult } from "./turn-view.ts";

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
        if (day === undefined) delete holder.dataset.stageDay;
        else holder.dataset.stageDay = day;
        const message = sent.get(holder.dataset.rowId ?? "");
        const row = holder.querySelector<HTMLElement>(".cc-row[data-role='user']");
        if (message === undefined || row === null) continue;
        const said = wasSpoken(message.blocks.map((block) => (typeof block.content === "string" ? block.content : "")).join(" "));
        const at = readableInstant(message.createdAt, locale);
        row.dataset.stageAt = said ? `${t("stage.row.voice")} · ${at}` : at;
        if (said) row.dataset.stageSpoken = "true";
        else delete row.dataset.stageSpoken;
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
  useRowMarks(scroller, messages, view.active);

  // Kept up whatever is shown, so a message that arrived is announced even when the rows before it are not drawn.
  const tail = useRef<string | undefined>(undefined);
  const arrivals = useRef(new Set<string>());
  for (const id of arrivedAfter(messages, tail.current)) arrivals.current.add(id);
  tail.current = messages.at(-1)?.messageId ?? tail.current;

  // A message with something taken out is the same object for as long as the same things are, so its row stays still.
  const trimmed = useRef(new WeakMap<Message, { key: string; message: Message }>());

  if (!view.active) return <VirtualTranscript {...props} />;

  const start = currentTurnStart(messages, props.undoIndex, pending);
  const [from, to] = view.chatOpen ? newestResultRange(messages) : [start, messages.length];
  const results: StageResult<Message>[] =
    view.lift && slots !== undefined
      ? messages.flatMap((message, index) => ((index >= from && index < to) || playingOnStage.has(message.messageId) ? resultsIn(messages, index, index + 1) : []))
      : [];
  const lifting = { results: new Set(results.map((result) => result.key)), stepsFrom: view.chatOpen ? undefined : start };
  const trim = (message: Message, index: number): Message => {
    const key = `${String(lifting.stepsFrom !== undefined && index >= lifting.stepsFrom)}|${results
      .filter((result) => result.message === message)
      .map((result) => result.key)
      .join()}`;
    const kept = trimmed.current.get(message);
    if (kept?.key === key) return kept.message;
    const next = withoutLifted(message, index, lifting);
    trimmed.current.set(message, { key, message: next });
    return next;
  };

  const rows = messages.map(trim).filter((message, index) => view.chatOpen || index >= start || playing.has(message.messageId));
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
      {slots !== undefined && <StageCards slots={slots} results={results} renderSurface={props.renderSurface} blockActions={props.blockActions} client={props.client} />}
      {view.chatOpen && slots !== undefined && <StageHeadline slot={slots.headline} headline={pending ? undefined : replyHeadline(messages)} />}
    </>
  );
}
