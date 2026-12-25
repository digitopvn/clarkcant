import { type ButtonHTMLAttributes, type ReactElement, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { footprint, placeQuestion, visibleArea, type Area } from "./host-question-place.ts";

/**
 * What every question the host asks about a widget has in common.
 *
 * The widget chooses when to ask, so it can ask in the middle of a person pressing one spot in it over and over. Three
 * things follow. The question takes no room beside the frame and arrives clear of it (`host-question-place.ts`). Its
 * buttons take only a press that stands alone: not one of a quick run, and not one made before the question had been in
 * front of the person for a moment. And a question the person closed is not put back at once.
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

/** The questions in the top layer now, so a new one does not land on one already being read. */
const onScreen = new Set<HTMLElement>();
/** Which questions lie over each frame, when there was no room beside it: the frame takes no press while any does. */
const lyingOver = new WeakMap<HTMLElement, Set<HTMLElement>>();

function layOver(frame: HTMLElement, question: HTMLElement, over: boolean): void {
  const questions = lyingOver.get(frame) ?? new Set<HTMLElement>();
  if (over) questions.add(question);
  else questions.delete(question);
  lyingOver.set(frame, questions);
  // Inert, so a press there reaches the host, which can then tell that it is one of a run.
  frame.inert = questions.size > 0;
  frame.toggleAttribute("data-held-by-question", questions.size > 0);
}

/** Another view of the host is in front of this one, and a question in the top layer would be drawn over it. */
function keptBack(section: HTMLElement): boolean {
  if (section.closest("[inert]") !== null) return true;
  return [...document.querySelectorAll('[aria-modal="true"], [data-modal="true"]')].some((dialog) => !dialog.contains(section));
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
  let over: HTMLElement | undefined;
  let inFlow = false;
  const open = (): boolean => floats && section.matches(":popover-open");

  const uncover = (): void => {
    if (over !== undefined) layOver(over, section, false);
    over = undefined;
  };
  const withdraw = (): void => {
    if (open()) section.hidePopover();
    section.removeAttribute("popover");
    onScreen.delete(section);
    uncover();
    placedIn = undefined;
  };

  const place = (): void => {
    section.popover = "manual";
    if (!open()) section.showPopover();
    Object.assign(section.style, { left: "0px", top: "0px", bottom: "auto" });
    const size = { width: section.offsetWidth, height: section.offsetHeight };
    const frames = [...document.querySelectorAll<HTMLElement>("iframe.cc-widget-frame-document")];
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
      areas([...onScreen].filter((other) => other !== section && other.isConnected)),
      areas([...frames.filter((frame) => frame !== mine), ...document.querySelectorAll(".cc-composer-wrap")]),
    );
    const notice = section.dataset.artifactPrompt === "notice";
    uncover();
    if (at.covers && notice) {
      // Only news, and no room beside the widget: it stays in the page rather than lie over the widget.
      withdraw();
      inFlow = true;
    } else {
      section.style.left = `${String(at.left)}px`;
      if (at.from === "top") section.style.top = `${String(at.top)}px`;
      else Object.assign(section.style, { top: "auto", bottom: `${String(window.innerHeight - at.top - size.height)}px` });
      onScreen.add(section);
      if (at.covers && mine !== undefined) {
        over = mine;
        layOver(mine, section, true);
      }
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
      if (!section.isConnected) return undefined;
      if (keptBack(section)) {
        withdraw();
        section.toggleAttribute("data-question-waiting", true);
        return undefined;
      }
      section.removeAttribute("data-question-waiting");
      const moved = section.parentElement?.parentElement !== placedIn;
      if (floats && (moved || (!inFlow && !open()))) place();
      if (section.checkVisibility?.({ visibilityProperty: true }) === false) return undefined;
      const box = section.getBoundingClientRect();
      return [box.left, box.top, box.width, box.height].map(Math.round).join(" ");
    },
    leave: () => {
      window.removeEventListener("resize", onResize);
      withdraw();
    },
  };
}

export interface HostQuestion<E extends HTMLElement> {
  /** The question's own section: it is what goes in the top layer. */
  ref: RefObject<E | null>;
  /** It has been in front of the person, where it is now, for the reading time. */
  ready: boolean;
  /** Whether this click is an answer. */
  answers: (event: { currentTarget: HTMLElement }) => boolean;
}

const NOT_READ = Symbol("not read");

/** `asked` is what is being asked: a new one is placed and read on its own. */
export function useHostQuestion<E extends HTMLElement>(asked: unknown): HostQuestion<E> {
  const ref = useRef<E>(null);
  /** Which question has been in front of the person long enough: each one is waited for on its own. */
  const [read, setRead] = useState<unknown>(NOT_READ);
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
        setRead(ready ? asked : NOT_READ);
      },
      windowIsAttended,
      dock.stand,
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
  return { ref, ready: read === asked, answers };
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
