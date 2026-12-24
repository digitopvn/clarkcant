import {
  SCREEN_LIMITS,
  readNodeView,
  screenAnswerSchema,
  type OtherScreen,
  type ScreenAnswer,
  type ScreenReport,
  type ScreenShape,
  type WorkspaceClientId,
} from "@clarkcant/contracts";

import { WorkspaceAnswerError, type WorkspaceRequest } from "./workspace-api.ts";

/**
 * This screen among the person's others: which one they are at, which one they are talking to, and how the talk moves.
 *
 * It says what this page is doing, hears what the others are, and does the two things that need more than one of them:
 * taking the conversation over, which only a press here asks for, and letting it go when that was pressed elsewhere.
 * Nothing it hears opens a microphone or starts a voice.
 */

export interface ScreensApi {
  report(clientId: WorkspaceClientId, report: ScreenReport): Promise<ScreenAnswer>;
  takeOver(clientId: WorkspaceClientId, shape: ScreenShape): Promise<ScreenAnswer>;
  /** Sent as the page goes, so nobody is asked to wait for its answer. */
  leave(clientId: WorkspaceClientId): Promise<void>;
}

export function createScreensApi(request: WorkspaceRequest): ScreensApi {
  const path = (clientId: string): string => `/workspace/screens/${encodeURIComponent(clientId)}`;
  const read = (candidate: unknown): ScreenAnswer => {
    const answer = readNodeView(screenAnswerSchema, candidate);
    if (!answer.success) throw new WorkspaceAnswerError(answer.error);
    return answer.data;
  };
  return {
    report: async (clientId, report) => read(await request("PUT", path(clientId), report)),
    takeOver: async (clientId, shape) => read(await request("POST", `${path(clientId)}/take-over`, { v: 1, shape })),
    leave: async (clientId) => void (await request("DELETE", path(clientId), undefined, { keepalive: true })),
  };
}

/** How often this screen says it is here: often while it has the microphone, so that another can take over quickly. */
const REPORT_MS = { talking: 2_000, seen: 10_000, hidden: 30_000 } as const;
/** While it waits for the other screen to let go. */
const WAIT_MS = 400;
/** A node that is slow to say who has the talk does not keep the person from talking. It still says so when both do. */
const ASK_MS = 1_500;

export interface ScreenLinkState {
  others: readonly OtherScreen[];
  /** The person went on talking there. It stands until they talk here again or put it away. */
  movedTo: ScreenShape | undefined;
  /** Waiting for the other screen to let go of the microphone. */
  taking: boolean;
}

export interface ScreenLinkDeps {
  api: ScreensApi;
  clientId: WorkspaceClientId;
  /** What this page is doing now, read each time it is said. */
  read: () => Omit<ScreenReport, "v">;
  /** Whether anybody can see the page: a hidden one says less often that it is here. */
  hidden: () => boolean;
  /** The talk was taken over elsewhere, so this screen closes its microphone and stops speaking. */
  onLetGo: (to: ScreenShape) => void;
  now?: () => number;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface ScreenLink {
  getState(): ScreenLinkState;
  subscribe(listener: () => void): () => void;
  start(): void;
  /** The page is going, or the conversation left it. */
  stop(): void;
  /** Something about this screen changed: say so now. */
  changed(): void;
  /**
   * The screen the person is talking to now, when it is not this one. Asked of the node every time: what this page heard a
   * few seconds ago says nothing about a screen that opened since.
   */
  talkingElsewhere(): Promise<OtherScreen | undefined>;
  /**
   * Those of the notices that arrived that are this screen's to show.
   *
   * "No" is believed only once the screen it was left to has had time to say it is still there. A page that was killed or
   * cut off says nothing as it goes, and a notice left to it would be told by nobody. One it did show before it went is not
   * told again.
   */
  tells(notices: readonly string[]): Promise<readonly string[]>;
  /** Go on talking here. Resolves once every other screen has let go of the microphone, or has been silent too long to have it. */
  takeOver(): Promise<void>;
  dismissMoved(): void;
}

const refusedAsUnknown = (cause: unknown): boolean => (cause as { status?: unknown } | null)?.status === 404;

export function createScreenLink(deps: ScreenLinkDeps): ScreenLink {
  const { api, clientId } = deps;
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((run, ms) => setTimeout(run, ms));
  const clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const listeners = new Set<() => void>();
  let state: ScreenLinkState = { others: [], movedTo: undefined, taking: false };
  let running = false;
  /** A node from before screens knew of each other: every screen is on its own, as it was. */
  let alone = false;
  /** The node remembers which notices were shown. An older one refuses a report that names any. */
  let remembers = false;
  let timer: unknown;
  let asked = 0;
  /** The move last heard of. The node repeats it until this screen has let go, and it is told and put away once. */
  let heardMove: string | undefined;

  function set(patch: Partial<ScreenLinkState>): void {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  }

  function hear(answer: ScreenAnswer, talked: boolean): void {
    remembers = answer.told !== undefined;
    const { others, movedTo } = answer;
    const fresh = movedTo !== null && movedTo.at !== heardMove;
    if (movedTo !== null) heardMove = movedTo.at;
    set({ others, ...(fresh ? { movedTo: movedTo.shape } : {}) });
    if (movedTo !== null && talked) deps.onLetGo(movedTo.shape);
  }

  async function say(notices: readonly string[] = []): Promise<ScreenAnswer | undefined> {
    if (alone) return undefined;
    const report: ScreenReport = { v: 1, ...deps.read(), ...(remembers && notices.length > 0 ? { notices: notices.slice(0, SCREEN_LIMITS.notices) } : {}) };
    const turn = ++asked;
    try {
      const answer = await api.report(clientId, report);
      // An answer that was overtaken by a later one says how things were before it.
      if (running && turn === asked) hear(answer, report.voice);
      return answer;
    } catch (cause) {
      if (refusedAsUnknown(cause)) alone = true;
      return undefined;
    }
  }

  function schedule(): void {
    clearTimer(timer);
    if (!running || alone) return;
    timer = setTimer(() => void say().finally(schedule), deps.read().voice ? REPORT_MS.talking : deps.hidden() ? REPORT_MS.hidden : REPORT_MS.seen);
  }

  const changed = (): void => {
    if (running) void say().finally(schedule);
  };

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    start() {
      if (running) return;
      running = true;
      changed();
    },
    stop() {
      if (!running) return;
      running = false;
      clearTimer(timer);
      if (!alone) void api.leave(clientId).catch(() => undefined);
    },
    changed,
    async talkingElsewhere() {
      if (alone) return undefined;
      const slow = new Promise<undefined>((resolve) => void setTimer(() => resolve(undefined), ASK_MS));
      const answer = await Promise.race([say(), slow]);
      return (answer?.others ?? state.others).find((screen) => screen.voice);
    },
    async tells(notices) {
      let left = notices;
      const waited = new Set<number>();
      for (;;) {
        const answer = await say(left);
        left = left.filter((notice) => answer?.told?.includes(notice) !== true);
        if (answer === undefined || answer.tells || left.length === 0) return left;
        const wait = answer.others.some((screen) => screen.attended) ? SCREEN_LIMITS.attendedGoneMs : SCREEN_LIMITS.goneMs;
        if (!running || !deps.read().notifies || waited.has(wait)) return [];
        waited.add(wait);
        await new Promise<void>((resolve) => void setTimer(resolve, wait));
      }
    },
    async takeOver() {
      set({ taking: true });
      try {
        let { others } = await api.takeOver(clientId, deps.read().shape);
        const until = now() + SCREEN_LIMITS.voiceGoneMs + 1_000;
        while (others.some((screen) => screen.voice) && now() < until) {
          await new Promise<void>((resolve) => void setTimer(resolve, WAIT_MS));
          others = (await say())?.others ?? others;
        }
        set({ others, movedTo: undefined });
      } finally {
        set({ taking: false });
      }
    },
    dismissMoved: () => set({ movedTo: undefined }),
  };
}
