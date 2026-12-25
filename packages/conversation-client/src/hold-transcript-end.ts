/**
 * Rows laid out on arrival measure differently from their estimates, more so in a narrow column, and would leave a view
 * sent to the newest message short of it: the chat drawer as it opens, and "jump to latest". The view is held at the end
 * until the height settles, until the person moves it, until a reply starts being written (the transcript follows that itself, gliding), or until anything else
 * takes it up and far from the end.
 */
import { reportScroll, scrollAsTranscript, stillFollowsBottom, type ScrollReport } from "./follow-bottom.ts";

const READER_MOVES = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
/** Frames the height must stay the same to count as settled, and the most frames spent waiting for it. */
const SETTLED_FRAMES = 12;
const MOST_FRAMES = 90;

export function holdTranscriptEnd(scroller: HTMLElement): () => void {
  let frame = 0;
  let steady = 0;
  let height = -1;
  let left = MOST_FRAMES;
  let held: ScrollReport | undefined;
  const writing = (): boolean => scroller.querySelector("[data-live]") !== null;
  const wasWriting = writing();
  const release = (): void => {
    cancelAnimationFrame(frame);
    for (const move of READER_MOVES) scroller.removeEventListener(move, release);
  };
  const step = (): void => {
    if (!wasWriting && writing()) return release();
    /*
     * Rows settling move the view a little: the transcript keeping a row in place, or the browser pulling it up as rows
     * above shrink. Only something else taking it up and more than a screen away from the end is a reason to let go.
     */
    if (held !== undefined && !stillFollowsBottom(true, held, scroller, scroller.clientHeight)) return release();
    scrollAsTranscript(scroller, { top: scroller.scrollHeight, behavior: "instant" });
    held = reportScroll(scroller);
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
