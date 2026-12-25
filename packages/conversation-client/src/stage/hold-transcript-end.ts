/**
 * The chat drawer lays the history out anew as it opens, narrower than the stage drew it, and the rows measured again
 * would leave the view short of the newest message. It is held at the end until the height settles, until the person
 * moves it, or until anything else takes it up and away from the end.
 */
const READER_MOVES = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
/** Frames the height must stay the same to count as settled, and the most frames spent waiting for it. */
const SETTLED_FRAMES = 12;
const MOST_FRAMES = 90;

export function holdTranscriptEnd(scroller: HTMLElement): () => void {
  let frame = 0;
  let steady = 0;
  let height = -1;
  let left = MOST_FRAMES;
  let held: number | undefined;
  const release = (): void => {
    cancelAnimationFrame(frame);
    for (const move of READER_MOVES) scroller.removeEventListener(move, release);
  };
  const step = (): void => {
    // Rows that shrink above keep the view at the end; a view that went up and left the end was taken there.
    const away = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 1;
    if (held !== undefined && scroller.scrollTop < held - 1 && away) return release();
    scroller.scrollTop = scroller.scrollHeight;
    held = scroller.scrollTop;
    steady = scroller.scrollHeight === height ? steady + 1 : 0;
    height = scroller.scrollHeight;
    left -= 1;
    if (steady < SETTLED_FRAMES && left > 0) frame = requestAnimationFrame(step);
    else release();
  };
  for (const move of READER_MOVES) scroller.addEventListener(move, release, { passive: true });
  frame = requestAnimationFrame(step);
  return release;
}
