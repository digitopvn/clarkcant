import { type ButtonHTMLAttributes, type ReactElement, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { footprint, overlaps, placeQuestion, visibleArea, type Area } from "./host-question-place.ts";

/**
 * What every question the host asks about a widget has in common.
 *
 * The widget chooses when to ask, so it can ask in the middle of a person pressing one spot in it over and over. Four
 * things follow. The question takes no room beside the frame and arrives clear of it (`host-question-place.ts`), and a
 * frame that reaches under it afterwards takes no press. One question is on screen at a time, so none lands over the one
 * being read. Its buttons take only a press that stands alone: not one of a quick run, and not one made before the
 * question had been in front of the person for a moment. And a question the person closed is not put back at once.
 */

/** How long a question is in front of the person before its buttons answer, and how long they must have pressed nothing. */
export const QUESTION_READING_MS = 1_000;
/** What the person just closed or turned down is not asked again for this long. */
export const ASK_AGAIN_MS = 3_000;

export const windowIsAttended = (): boolean => document.visibilityState === "visible" && document.hasFocus();

/**
 * Says `true` once `attended` has held, with the question standing in one place, for the whole reading time, and `false`
 * again as soon as either stops. Returns what stops it.
 */
export function watchReadingPause(
  say: (ready: boolean) => void,
  attended: () => boolean,
  place: () => string | undefined = () => "",
): () => void {
  let since: number | undefined;
  let stood: string | undefined;
  const look = (): void => {
    const stands = place();
    if (!attended() || stands === undefined || stands !== stood) since = undefined;
    stood = stands;
    if (attended() && stands !== undefined) since ??= Date.now();
    say(since !== undefined && Date.now() - since >= QUESTION_READING_MS);
  };
  look();
  // Asked again and again rather than by events: a window that had the keyboard inside a frame hears none of its own.
  const timer = setInterval(look, 100);
  return () => clearInterval(timer);
}

/* ------------------------------------------------------------------ *
 * Presses
 * ------------------------------------------------------------------ */

interface Press {
  at: number;
  on: EventTarget | null;
  /** Nothing else was pressed for the reading time before this. */
  alone: boolean;
  answered: boolean;
}

/** The latest press on the page itself. A frame's document keeps its own presses, so those are never seen here. */
let latest: Press | undefined;
let watched = false;

export function notePress(event: Pick<Event, "type" | "target"> & { key?: string }): void {
  // Only what presses a button: moving between controls with Tab or the arrows is not a press.
  if (event.type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
  const at = Date.now();
  latest = { at, on: event.target, alone: at - (latest?.at ?? -Infinity) >= QUESTION_READING_MS, answered: false };
}

export function watchPresses(): void {
  if (watched || typeof window === "undefined") return;
  watched = true;
  window.addEventListener("pointerdown", notePress, true);
  window.addEventListener("keydown", notePress, true);
}

/**
 * Whether a press made now would stand alone. A button says it is waiting until this holds, so it never looks ready to a
 * person who is still pressing and then does nothing.
 */
export const pressesSettled = (): boolean => latest === undefined || Date.now() - latest.at >= QUESTION_READING_MS;

/** Whether a click on this button answers a question that has been ready since `readyAt`. */
export function pressAnswers(button: Pick<Node, "contains">, readyAt: number | undefined): boolean {
  if (readyAt === undefined) return false;
  const press = latest;
  if (press === undefined) return true;
  if (!press.answered && press.on !== null && button.contains(press.on as Node)) {
    press.answered = true;
    return press.alone && press.at >= readyAt;
  }
  // A click with no press of its own: assistive technology or a switch device activating the button.
  return Date.now() - press.at >= QUESTION_READING_MS;
}

/** Only for tests: forget what has been pressed. */
export function forgetPresses(): void {
  latest = undefined;
}

/* ------------------------------------------------------------------ *
 * The question on screen
 * ------------------------------------------------------------------ */

/** A frame the question lies over takes no press. Inert, so a press there reaches the host and counts in a run. */
function holdFrame(frame: HTMLElement, held: boolean): void {
  frame.inert = held;
  frame.toggleAttribute("data-held-by-question", held);
}

/** Another view of the host is in front of this one, and a question in the top layer would be drawn over it. */
function keptBack(section: HTMLElement): boolean {
  if (section.closest("[inert]") !== null) return true;
  return [...document.querySelectorAll('[aria-modal="true"], [data-modal="true"]')].some((dialog) => !dialog.contains(section));
}

/* One question at a time, whichever widget in the window asks it. */

interface InLine {
  section: HTMLElement;
  /** Off the screen until its turn comes. */
  standDown: () => void;
}

/** Every question and notice there is, in the order each was asked. */
const line = new Set<InLine>();
let onScreen: InLine | undefined;

/** A notice asks nothing: it gives way to a question, and lies over no widget it would have to hold. */
const isNotice = (section: HTMLElement): boolean => section.dataset.artifactPrompt === "notice";

/** Its view is being shown, with nothing of the host's in front of it. */
const presentable = (section: HTMLElement): boolean =>
  section.isConnected && !keptBack(section) && section.parentElement?.checkVisibility?.({ visibilityProperty: true }) !== false;

/** Whether this one is on screen now. The one there stays until answered, or until its view is out of sight. */
function hasTurn(me: InLine): boolean {
  if (!presentable(me.section)) {
    if (onScreen === me) onScreen = undefined;
    return false;
  }
  if (onScreen !== undefined && onScreen !== me && (!presentable(onScreen.section) || (isNotice(onScreen.section) && !isNotice(me.section)))) {
    onScreen.standDown();
    onScreen = undefined;
  }
  if (onScreen === undefined) {
    const waiting = [...line].filter((entry) => presentable(entry.section));
    if ((waiting.find((entry) => !isNotice(entry.section)) ?? waiting[0]) === me) onScreen = me;
  }
  return onScreen === me;
}

export interface Docked {
  /** Put the question where it belongs if it is not there yet, and say where it stands; nothing while it is not shown. */
  stand: () => string | undefined;
  leave: () => void;
}

export function dockQuestion(section: HTMLElement): Docked {
  const floats = typeof section.showPopover === "function";
  /** Where the surface stood when the question was placed: a widget moved from the chat to the canvas takes it along. */
  let placedIn: Node | null | undefined;
  /** The frames this question holds now, and its own when there was no room clear of it. */
  let held = new Set<HTMLElement>();
  let noRoomBeside: HTMLElement | undefined;
  let inFlow = false;
  const open = (): boolean => floats && section.matches(":popover-open");
  const allFrames = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>("iframe.cc-widget-frame-document")];

  const hold = (frames: Set<HTMLElement>): void => {
    for (const frame of held) if (!frames.has(frame)) holdFrame(frame, false);
    for (const frame of frames) holdFrame(frame, true);
    held = frames;
  };
  /*
   * No widget takes a press while the question lies over it. Looked at again after it is placed: a frame can grow, or be
   * scrolled, under a question that arrived clear of it.
   */
  const holdWhatIsUnder = (): void => {
    if (!open()) return;
    const under = new Set(noRoomBeside === undefined ? [] : [noRoomBeside]);
    if (!isNotice(section)) {
      const box = section.getBoundingClientRect();
      for (const frame of allFrames()) {
        const area = visibleArea(frame);
        if (area !== undefined && overlaps(box, area)) under.add(frame);
      }
    }
    hold(under);
  };
  // Told of a new height before the next press can land; anything else that moves a frame is seen by the timer.
  const resized = typeof ResizeObserver === "function" ? new ResizeObserver(holdWhatIsUnder) : undefined;

  const withdraw = (): void => {
    if (open()) section.hidePopover();
    section.removeAttribute("popover");
    noRoomBeside = undefined;
    hold(new Set());
    placedIn = undefined;
  };
  const me: InLine = {
    section,
    standDown: () => {
      withdraw();
      section.toggleAttribute("data-question-waiting", true);
    },
  };
  line.add(me);

  const place = (): void => {
    section.popover = "manual";
    if (!open()) section.showPopover();
    Object.assign(section.style, { left: "0px", top: "0px", bottom: "auto" });
    const size = { width: section.offsetWidth, height: section.offsetHeight };
    const frames = allFrames();
    const mine = section.parentElement?.querySelector<HTMLElement>("iframe.cc-widget-frame-document") ?? undefined;
    const areas = (elements: Iterable<Element>): Area[] => [...elements].flatMap((element) => visibleArea(element) ?? []);
    const view = {
      width: document.documentElement.clientWidth,
      height: Math.min(window.innerHeight, window.visualViewport?.height ?? window.innerHeight),
    };
    const at = placeQuestion(
      size,
      view,
      mine === undefined ? [] : footprint(mine),
      areas([...frames.filter((frame) => frame !== mine), ...document.querySelectorAll(".cc-composer-wrap")]),
    );
    if (at.covers && isNotice(section)) {
      // Only news, and no room beside the widget: it stays in the page rather than lie over the widget.
      withdraw();
      inFlow = true;
    } else {
      section.style.left = `${String(at.left)}px`;
      if (at.from === "top") section.style.top = `${String(at.top)}px`;
      else Object.assign(section.style, { top: "auto", bottom: `${String(window.innerHeight - at.top - size.height)}px` });
      noRoomBeside = at.covers ? mine : undefined;
      holdWhatIsUnder();
      for (const frame of frames) resized?.observe(frame);
    }
    placedIn = section.parentElement?.parentElement;
  };

  const onResize = (): void => {
    placedIn = undefined;
    inFlow = false;
  };
  window.addEventListener("resize", onResize);

  return {
    stand: () => {
      if (!hasTurn(me)) {
        me.standDown();
        return undefined;
      }
      section.removeAttribute("data-question-waiting");
      const moved = section.parentElement?.parentElement !== placedIn;
      if (floats && (moved || (!inFlow && !open()))) place();
      else holdWhatIsUnder();
      if (section.checkVisibility?.({ visibilityProperty: true }) === false) return undefined;
      const box = section.getBoundingClientRect();
      return [box.left, box.top, box.width, box.height].map(Math.round).join(" ");
    },
    leave: () => {
      window.removeEventListener("resize", onResize);
      resized?.disconnect();
      withdraw();
      line.delete(me);
      if (onScreen === me) onScreen = undefined;
    },
  };
}

export interface HostQuestion<E extends HTMLElement> {
  /** The question's own section: it is what goes in the top layer. */
  ref: RefObject<E | null>;
  /** It has been in front of the person, where it is now, for the reading time, and no press would be part of a run. */
  ready: boolean;
  /** It has had its turn on screen: one still waiting takes no keyboard and is not read out. */
  shown: boolean;
  /** Whether this click is an answer. */
  answers: (event: { currentTarget: HTMLElement }) => boolean;
}

const NOT_READ = Symbol("not read");

/** `asked` is what is being asked: a new one is placed and read on its own. */
export function useHostQuestion<E extends HTMLElement>(asked: unknown): HostQuestion<E> {
  const ref = useRef<E>(null);
  /** Which question has been in front of the person long enough: each one is waited for on its own. */
  const [read, setRead] = useState<unknown>(NOT_READ);
  const [seen, setSeen] = useState<unknown>(NOT_READ);
  const readyAt = useRef<number | undefined>(undefined);
  const stoodAt = useRef<string | undefined>(undefined);
  const docked = useRef<Docked | undefined>(undefined);
  useEffect(watchPresses, []);
  useLayoutEffect(() => {
    const section = ref.current;
    if (section === null) return undefined;
    const dock = dockQuestion(section);
    docked.current = dock;
    readyAt.current = undefined;
    const stop = watchReadingPause(
      (ready) => {
        if (ready) {
          readyAt.current ??= Date.now();
          stoodAt.current = dock.stand();
        } else readyAt.current = undefined;
        // Shown apart from `readyAt`: the press being judged must not undo the wait it is judged against.
        setRead(ready && pressesSettled() ? asked : NOT_READ);
      },
      windowIsAttended,
      () => {
        const stands = dock.stand();
        if (stands !== undefined) setSeen(asked);
        return stands;
      },
    );
    return () => {
      stop();
      dock.leave();
      docked.current = undefined;
      readyAt.current = undefined;
    };
  }, [asked]);
  const answers = useMemo(
    () =>
      (event: { currentTarget: HTMLElement }): boolean => {
        // Looked at again at the press: a question that has just moved is not the one the person read.
        const stands = docked.current?.stand();
        return pressAnswers(event.currentTarget, stands !== undefined && stands === stoodAt.current && windowIsAttended() ? readyAt.current : undefined);
      },
    [],
  );
  return { ref, ready: read === asked, shown: seen === asked, answers };
}

/** A button of a host question. It keeps its place in the tab order while the question is being read. */
export function QuestionButton({
  question,
  inactive = false,
  onAnswer,
  ...rest
}: {
  question: Pick<HostQuestion<HTMLElement>, "ready" | "answers">;
  /** Something is already under way: a press does nothing. */
  inactive?: boolean;
  onAnswer: () => void;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "type">): ReactElement {
  return (
    <button
      type="button"
      className="cc-artifact-button"
      {...rest}
      aria-disabled={!question.ready || inactive}
      onClick={(event) => {
        if (question.answers(event) && !inactive) onAnswer();
      }}
    />
  );
}

/** Remembers a "no", so what the person just closed is not put back in front of them. */
export function useRefusalPause(): { turnedDown: () => void; holds: () => boolean } {
  const at = useRef(-Infinity);
  return useMemo(
    () => ({
      turnedDown: () => {
        at.current = Date.now();
      },
      holds: () => Date.now() - at.current < ASK_AGAIN_MS,
    }),
    [],
  );
}
