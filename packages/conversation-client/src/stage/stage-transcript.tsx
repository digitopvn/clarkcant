/**
 * The transcript, as much of it as the layout shows: all of it in the classic layout and in the stage's chat drawer, and
 * the current turn on the stage with the drawer closed.
 *
 * It is the same transcript either way, so results are the same blocks, widgets and actions in both.
 */
import { useEffect, useRef, useState, type ReactElement, type RefObject } from "react";

import { VirtualTranscript, type VirtualTranscriptProps } from "../VirtualTranscript.tsx";
import { arrivedAfter, currentTurnStart } from "./current-turn.ts";
import { useStageView } from "./shell-store.ts";

/** Rows with something playing, which stay shown so closing the drawer does not stop what is being watched or heard. */
function usePlayingRows(scroller: RefObject<HTMLElement | null>, watching: boolean): ReadonlySet<string> {
  const [playing, setPlaying] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const node = scroller.current;
    if (!watching || node === null) return undefined;
    const rowOf = (event: Event): string | undefined =>
      event.target instanceof Element ? event.target.closest<HTMLElement>("[data-row-id]")?.dataset.rowId : undefined;
    const change = (event: Event): void => {
      const row = rowOf(event);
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
    for (const name of events) node.addEventListener(name, change, true);
    return () => {
      for (const name of events) node.removeEventListener(name, change, true);
    };
  }, [scroller, watching]);
  return playing;
}

export function StageTranscript({ pending, ...props }: VirtualTranscriptProps & { pending: boolean }): ReactElement {
  const view = useStageView();
  const playing = usePlayingRows(props.scroller, view.active);

  // Kept up whatever is shown, so a message that arrived is announced even when the rows before it are not drawn.
  const tail = useRef<string | undefined>(undefined);
  const arrivals = useRef(new Set<string>());
  for (const id of arrivedAfter(props.messages, tail.current)) arrivals.current.add(id);
  tail.current = props.messages.at(-1)?.messageId ?? tail.current;

  if (!view.active || view.chatOpen) return <VirtualTranscript {...props} />;

  const start = currentTurnStart(props.messages, props.undoIndex, pending);
  const messages = props.messages.filter((message, index) => index >= start || playing.has(message.messageId));
  const undone = props.messages[props.undoIndex];
  return (
    <VirtualTranscript
      {...props}
      messages={messages}
      undoIndex={undone === undefined ? props.undoIndex : messages.indexOf(undone)}
      hasOlder={false}
      olderLoading={false}
      olderFailed={false}
      arrivals={arrivals.current}
    />
  );
}
