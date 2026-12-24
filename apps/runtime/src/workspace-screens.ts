import { SCREEN_LIMITS, type Instant, type OtherScreen, type ScreenAnswer, type ScreenReport, type ScreenShape } from "@clarkcant/contracts";

import type { Runtime } from "./node.ts";

/**
 * The person's open screens, as they last reported themselves.
 *
 * Kept in memory for as long as each goes on reporting. Nothing here is a permission and no route asks it for one: a
 * screen that is forgotten, or never heard of, can do everything it could before.
 */
export interface Screens {
  report(clientId: string, report: ScreenReport, at: Instant): ScreenAnswer;
  /** The person goes on talking here: every screen that has the microphone, or is about to, is told to let go of it. */
  takeOver(clientId: string, shape: ScreenShape, at: Instant): ScreenAnswer;
  /** The page was closed, so nobody waits for it. */
  leave(clientId: string): void;
}

interface Held {
  report: ScreenReport;
  seen: number;
  /** When the person was last at it. */
  used: number;
  /** Waiting for another screen to let go, so that it can have the microphone itself. */
  taking: boolean;
  movedTo: ScreenAnswer["movedTo"];
}

/** As many notices as anybody still asks about: a screen asks again for a little over a minute. */
const TOLD_MAX = 512;
/**
 * How long a notice counts as shown. Every screen has asked about it within a few minutes, and one the person puts aside
 * comes back under the same name, an hour later at the soonest: then it is news again, wherever it was shown before.
 */
const TOLD_MS = 30 * 60_000;

export function createScreens(): Screens {
  const held = new Map<string, Held>();
  /** Which screen each notice was given to. It outlives the screen: what was shown there is not shown again elsewhere. */
  const toldBy = new Map<string, { clientId: string; at: number }>();

  const talks = (screen: Held, now: number): boolean => screen.report.voice && now - screen.seen < SCREEN_LIMITS.voiceGoneMs;
  const isAt = (screen: Held, now: number): boolean => screen.report.attended && now - screen.seen < SCREEN_LIMITS.attendedGoneMs;

  function forget(now: number): void {
    for (const [clientId, screen] of held) if (now - screen.seen >= SCREEN_LIMITS.goneMs) held.delete(clientId);
    const oldest = [...held].sort(([, a], [, b]) => a.seen - b.seen);
    for (const [clientId] of oldest.slice(0, Math.max(0, held.size - SCREEN_LIMITS.screens))) held.delete(clientId);
  }

  function sendAway(from: string, shape: ScreenShape, at: Instant): void {
    for (const [clientId, screen] of held) {
      if (clientId === from || !(screen.report.voice || screen.taking)) continue;
      screen.movedTo = { shape, at };
      screen.taking = false;
    }
  }

  /** The screen a notice goes to: none while the person is at one of them, else the last one they used that can show it. */
  function teller(now: number): string | undefined {
    const screens = [...held];
    if (screens.some(([, screen]) => isAt(screen, now))) return undefined;
    return screens.filter(([, screen]) => screen.report.notifies).sort(([idA, a], [idB, b]) => b.used - a.used || idA.localeCompare(idB))[0]?.[0];
  }

  function answer(clientId: string, now: number): ScreenAnswer {
    const others: OtherScreen[] = [...held]
      .filter(([id]) => id !== clientId)
      .sort(([, a], [, b]) => b.used - a.used || b.seen - a.seen)
      .slice(0, SCREEN_LIMITS.screens)
      .map(([, screen]) => ({
        shape: screen.report.shape,
        attended: isAt(screen, now),
        conversationId: screen.report.conversationId,
        voice: talks(screen, now),
        // SAFETY: `toISOString` is the form `Instant` names.
        seenAt: new Date(screen.seen).toISOString() as Instant,
      }));
    return { v: 1, others, tells: teller(now) === clientId, movedTo: held.get(clientId)?.movedTo ?? null };
  }

  function give(clientId: string, notices: readonly string[], tells: boolean, now: number): string[] {
    for (const [notice, { at }] of toldBy) if (now - at >= TOLD_MS) toldBy.delete(notice);
    const told = notices.filter((notice) => (toldBy.get(notice)?.clientId ?? clientId) !== clientId);
    if (tells) for (const notice of notices) if (!toldBy.has(notice)) toldBy.set(notice, { clientId, at: now });
    for (const notice of [...toldBy.keys()].slice(0, Math.max(0, toldBy.size - TOLD_MAX))) toldBy.delete(notice);
    return told;
  }

  return {
    report(clientId, { notices = [], ...report }, at) {
      const now = Date.parse(at);
      const before = held.get(clientId);
      // A microphone newly on, without the person having said "here", does not take the talk from the screen that has it: the
      // press was made before that page had heard of the other, or the computer slept until it was forgotten.
      const opened = report.voice && before?.report.voice !== true;
      const there = opened && before?.taking !== true ? [...held].find(([id, other]) => id !== clientId && talks(other, now))?.[1] : undefined;
      const screen: Held = {
        report,
        seen: now,
        used: report.attended ? now : (before?.used ?? 0),
        // Having the microphone is what it was waiting for.
        taking: before?.taking === true && !report.voice,
        // Told until it has let go, however many answers were lost on the way.
        movedTo: before !== undefined && (before.report.voice ? report.voice : !report.voice) ? before.movedTo : there === undefined ? null : { shape: there.report.shape, at },
      };
      held.set(clientId, screen);
      // It has the talk now: one that still waits for it, or fell silent with its microphone on, lets go.
      if (opened && there === undefined) sendAway(clientId, report.shape, at);
      forget(now);
      const said = answer(clientId, now);
      return { ...said, told: give(clientId, notices, said.tells, now) };
    },
    takeOver(clientId, shape, at) {
      const now = Date.parse(at);
      forget(now);
      const before = held.get(clientId);
      const report: ScreenReport = before?.report ?? { v: 1, shape, attended: true, conversationId: null, voice: false, notifies: false };
      held.set(clientId, { report, seen: now, used: now, taking: true, movedTo: null });
      sendAway(clientId, shape, at);
      return answer(clientId, now);
    },
    leave(clientId) {
      held.delete(clientId);
    },
  };
}

const byDatabase = new WeakMap<Runtime["db"], Screens>();

/** The screens of the person this node belongs to, for as long as it runs. */
export function screensOf(runtime: Pick<Runtime, "db">): Screens {
  let screens = byDatabase.get(runtime.db);
  if (screens === undefined) {
    screens = createScreens();
    byDatabase.set(runtime.db, screens);
  }
  return screens;
}
