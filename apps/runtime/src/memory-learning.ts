import {
  DEFAULT_MEMORY_LEARNING, MEMORY_LEARNING_PREFERENCE, memoryLearningPreferenceSchema, memoryLearningViewSchema, memoryPassSchema,
  type Instant, type MemoryLearningNow, type MemoryLearningPreference, type MemoryLearningView, type MemoryPass,
} from "@clarkcant/contracts";
import { readRegisteredPreference } from "@clarkcant/core";
import {
  type Database, type MemoryRecordInput,
  closeInterruptedMemoryPasses, deleteMemoryRecord, endMemoryPass, forgottenAt, forgottenCount, getProject, insertMemoryRecord, latestMemoryPass, listLearnedNames,
  listMemoryRecords, listMemoryVersions, memorySpentSince, memoryState, memoryVersionNotes, outdateMemoryGiven, recentMemoryPassStates, recordMemoryPassCost, replaceMemoryRecords,
  saveMemoryVersion, setMemoryReadPosition, startMemoryPass, sweepExpiredNames, transaction,
} from "@clarkcant/storage";

import { hostIsBusy, readPowerSource, type PowerSource } from "./host-power.ts";
import { isOwnersHand, judgeProposals, memoryPrompt, noteRefs, parseProposals } from "./memory-candidates.ts";
import { CHARS_PER_PASS, readOwnerSentences, type OwnerSentences } from "./memory-evidence.ts";
import { aboutProject } from "./memory-forgetting.ts";
import type { MemoryReader } from "./memory-reader.ts";
import { noteDigest } from "./memory-words.ts";
import { nameKey } from "./project-aliases.ts";
import { projectNameMatcher } from "./project-name.ts";

/**
 * Keeping useful things the owner says, in the background and only when they turned it on.
 *
 * One check reads the owner's new sentences, asks a model which are worth keeping, and then decides for itself. Nothing
 * is written while the model thinks. The result is applied in one transaction that starts by looking again: a note the
 * owner changed, a project they forgot, a message they deleted or a switch they turned off since the check began means
 * the whole result is dropped and the notes stay exactly as the owner left them.
 */

/** How many earlier versions stay available to go back to. */
export const VERSIONS_KEPT = 20;
/** New sentences it takes before a check on the node's own initiative is worth its cost. */
export const SENTENCES_WORTH_CHECKING = 8;
/** What one check may cost at most, and the least that is worth starting with. */
const TOKENS_PER_PASS = 12_000;
const TOKENS_WORTH_STARTING = 2_000;
const QUIET_MS = 5 * 60_000;
const BETWEEN_PASSES_MS = 30 * 60_000;
const AFTER_FAILURE_MS = 2 * 60 * 60_000;
const TICK_MS = 60_000;
/** Failed checks in a row after which the sentences they kept failing on are left behind. */
const FAILURES_BEFORE_SKIPPING = 3;

export interface MemoryLearningDeps {
  db: Database;
  nodeId: string;
  principalId: string;
  now: () => string;
  newId: (prefix: string) => string;
  /** Absent on a node with no model: nothing is ever checked, and the setting says why. */
  reader?: MemoryReader;
  /** Whether a conversation is being answered or work is running. */
  working: () => boolean;
  power?: () => Promise<PowerSource>;
  busy?: () => boolean;
}

export type PassOutcome = MemoryPass["state"] | Exclude<MemoryLearningNow, "ready">;

export type RestoreOutcome = { ok: true; version: number } | { ok: false; reason: "missing" | "current" };

export interface MemoryLearning {
  view(): MemoryLearningView;
  /** The owner asked for a check now. Quiet moments, power and load are theirs to ignore; the budget is not. */
  check(): PassOutcome;
  /** Stop the running check. `false` when none is running. */
  stop(): boolean;
  /** One look at whether the node should check on its own. Resolves when that look, and any check it began, is over. */
  tick(): Promise<PassOutcome | "ready">;
  /** Resolves when no check is running. */
  settled(): Promise<void>;
  start(): void;
  close(): void;
}

export function memoryLearningPreference(db: Database, principalId: string): MemoryLearningPreference {
  const stored = memoryLearningPreferenceSchema.safeParse(
    readRegisteredPreference({ db, now: () => new Date().toISOString() as Instant }, { principalId, key: MEMORY_LEARNING_PREFERENCE })?.value,
  );
  // An unreadable choice is not permission to read what somebody says.
  return stored.success ? stored.data : DEFAULT_MEMORY_LEARNING;
}

export function createMemoryLearning(deps: MemoryLearningDeps): MemoryLearning {
  const { db, principalId } = deps;
  const power = deps.power ?? readPowerSource;
  const busy = deps.busy ?? hostIsBusy;
  let running: { controller: AbortController; done: Promise<PassOutcome> } | undefined;
  /** What the last look found about the machine itself, for the setting to say. */
  let host: "battery" | "power-unknown" | "busy" | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  // A check the previous process left open changed nothing: its switch and its end are one write.
  closeInterruptedMemoryPasses(db, principalId, deps.now());

  const dayStart = (): string => {
    const day = new Date(deps.now());
    day.setHours(0, 0, 0, 0);
    return day.toISOString();
  };
  const spent = () => memorySpentSince(db, principalId, dayStart());
  const unread = (maxChars?: number): OwnerSentences => {
    const { readAt, readId } = memoryState(db, principalId);
    return readOwnerSentences(deps, { at: readAt, messageId: readId }, maxChars);
  };

  /** Why no check can start, whoever asks. */
  const refusal = (preference: MemoryLearningPreference): Extract<PassOutcome, "off" | "paused" | "running" | "no-model" | "budget"> | undefined => {
    // Turned off or paused while a check runs: it stops now rather than when the model is done.
    if (closed || preference.mode !== "on") running?.controller.abort();
    if (closed || preference.mode === "off") return "off";
    if (preference.mode === "paused") return "paused";
    if (running !== undefined) return "running";
    if (!deps.reader?.available()) return "no-model";
    if (preference.dailyTokens - spent().tokens < TOKENS_WORTH_STARTING) return "budget";
    return undefined;
  };

  function begin(preference: MemoryLearningPreference, least: number): PassOutcome | Promise<PassOutcome> {
    const reader = deps.reader!;
    const budget = Math.min(TOKENS_PER_PASS, preference.dailyTokens - spent().tokens);
    const evidence = unread(Math.min(CHARS_PER_PASS, (budget - 1_000) * 2));
    if (evidence.through === undefined || evidence.sentences.length < Math.max(1, least)) {
      // Messages that held nothing to learn from are still read; without this a node would look at them forever.
      if (evidence.through !== undefined && evidence.sentences.length === 0) {
        setMemoryReadPosition(db, principalId, evidence.through.at, evidence.through.messageId);
      }
      return "nothing-new";
    }
    const passId = deps.newId("mpass");
    if (!startMemoryPass(db, { passId, principalId, at: deps.now(), sentences: evidence.sentences.length })) return "running";
    const controller = new AbortController();
    const done = readAndApply(reader, passId, evidence, budget, controller.signal).finally(() => {
      running = undefined;
    });
    running = { controller, done };
    return done;
  }

  async function readAndApply(
    reader: MemoryReader, passId: string, evidence: OwnerSentences, budget: number, signal: AbortSignal,
  ): Promise<PassOutcome> {
    const base = memoryState(db, principalId).changeCount;
    const offered = noteRefs(listMemoryRecords(db, { principalId }), evidence.sentences);
    const end = (state: "conflict" | "stopped" | "failed"): PassOutcome => {
      endMemoryPass(db, { passId, principalId, state, at: deps.now() });
      // A model that fails on the same sentences every time would spend the budget on them for good.
      if (state === "failed" && recentMemoryPassStates(db, principalId, FAILURES_BEFORE_SKIPPING).every((recent, _index, all) =>
        recent === "failed" && all.length === FAILURES_BEFORE_SKIPPING)) {
        setMemoryReadPosition(db, principalId, evidence.through!.at, evidence.through!.messageId);
      }
      return state;
    };
    try {
      const answer = await reader.read({
        prompt: memoryPrompt(evidence.sentences, offered),
        texts: [...evidence.sentences.map(({ text }) => text), ...offered.map(({ note }) => note.text)],
        signal,
        maxTokens: budget,
        onCost: (cost) => recordMemoryPassCost(db, passId, cost),
      });
      if (signal.aborted) return end("stopped");
      const proposals = parseProposals(answer);
      if (proposals === undefined) return end("failed");
      return transaction(db, () => {
        // Everything is looked at again here, and nothing can move between this look and the write.
        if (memoryLearningPreference(db, principalId).mode !== "on") return end("stopped");
        if (memoryState(db, principalId).changeCount !== base) return end("conflict");
        const current = listMemoryRecords(db, { principalId });
        const at = deps.now();
        const judged = judgeProposals({ ...deps, at }, proposals, evidence.sentences, offered, current);
        const changed = judged.add.length + judged.remove.length > 0;
        let version: number | undefined;
        if (changed) {
          keepCurrentVersion(db, principalId, current, at);
          for (const memoryId of judged.remove) deleteMemoryRecord(db, principalId, memoryId);
          for (const note of judged.add) insertMemoryRecord(db, note);
          version = saveMemoryVersion(db, principalId, { cause: "learned", at, keep: VERSIONS_KEPT });
        }
        setMemoryReadPosition(db, principalId, evidence.through!.at, evidence.through!.messageId);
        const state = changed ? "applied" as const : "nothing" as const;
        endMemoryPass(db, {
          passId, principalId, state, at, kept: judged.add.length, replaced: judged.remove.length, leftOut: judged.leftOut,
          ...(version === undefined ? {} : { version }),
        });
        return state;
      });
    } catch (cause) {
      if (!signal.aborted) process.stderr.write(`memory: a background check did not finish (${cause instanceof Error ? cause.name : "unknown"})\n`);
      try {
        return end(signal.aborted ? "stopped" : "failed");
      } catch {
        // The database is closing. The next start marks this check as stopped.
        return "stopped";
      }
    }
  }

  async function tick(): Promise<PassOutcome | "ready"> {
    sweepExpiredNames(db, deps.now());
    const preference = memoryLearningPreference(db, principalId);
    const refused = refusal(preference);
    if (refused !== undefined) return refused;
    const last = latestMemoryPass(db, principalId);
    const now = Date.parse(deps.now());
    const since = now - Date.parse(last?.endedAt ?? last?.startedAt ?? new Date(0).toISOString());
    if (since < (last?.state === "failed" ? AFTER_FAILURE_MS : BETWEEN_PASSES_MS)) return "ready";
    const { sentences } = unread();
    if (sentences.length < SENTENCES_WORTH_CHECKING) return "nothing-new";
    if (now - Date.parse(sentences.at(-1)!.at) < QUIET_MS) return "ready";
    if (deps.working() || busy()) {
      host = "busy";
      return "busy";
    }
    const source = await power();
    host = source === "battery" ? "battery" : source === "unknown" ? "power-unknown" : undefined;
    if (host !== undefined) return host;
    // Asked again: the owner can have turned it off, or started talking, while the machine answered.
    const again = memoryLearningPreference(db, principalId);
    return refusal(again) ?? (deps.working() ? "busy" : begin(again, SENTENCES_WORTH_CHECKING));
  }

  return {
    view() {
      const preference = memoryLearningPreference(db, principalId);
      const { tokens, costUsd } = spent();
      const last = latestMemoryPass(db, principalId);
      const now: MemoryLearningNow = refusal(preference) ??
        (unread().sentences.length < SENTENCES_WORTH_CHECKING ? "nothing-new" : host ?? "ready");
      return memoryLearningViewSchema.parse({
        ...preference,
        now,
        today: { tokens, ...(costUsd > 0 ? { costUsd } : {}) },
        ...(last === undefined ? {} : { lastPass: passView(last) }),
        versions: versionViews(db, principalId),
        removed: forgottenCount(db, principalId),
        projects: rememberedProjects(db, principalId, deps.now()),
      });
    },
    check() {
      const preference = memoryLearningPreference(db, principalId);
      const refused = refusal(preference);
      if (refused !== undefined) return refused;
      const begun = begin(preference, 1);
      return typeof begun === "string" ? begun : "running";
    },
    stop() {
      if (running === undefined) return false;
      running.controller.abort();
      return true;
    },
    tick,
    async settled() {
      await running?.done;
    },
    start() {
      timer = setInterval(() => {
        void tick().catch((cause: unknown) => {
          process.stderr.write(`memory: could not look for something to remember (${cause instanceof Error ? cause.message : String(cause)})\n`);
        });
      }, TICK_MS);
      timer.unref();
    },
    close() {
      closed = true;
      clearInterval(timer);
      running?.controller.abort();
    },
  };
}

function passView(pass: NonNullable<ReturnType<typeof latestMemoryPass>>): MemoryPass {
  const { version: _version, ...rest } = pass;
  return memoryPassSchema.parse(rest);
}

/** Whether two sets of notes read the same: which notes, their words and their reach. */
function sameNotes(left: readonly MemoryRecordInput[], right: readonly MemoryRecordInput[]): boolean {
  const key = (notes: readonly MemoryRecordInput[]): string =>
    JSON.stringify(notes.map((note) => [note.memoryId, note.text, note.scope]).sort());
  return key(left) === key(right);
}

/** Before anything replaces the notes, make sure what they were is a version the owner can go back to. */
export function keepCurrentVersion(db: Database, principalId: string, current: readonly MemoryRecordInput[], at: string): void {
  const [latest] = listMemoryVersions(db, principalId);
  const saved = latest && memoryVersionNotes(db, principalId, latest.version);
  if (saved === undefined || !sameNotes(saved, current)) saveMemoryVersion(db, principalId, { cause: "before", at, keep: VERSIONS_KEPT });
}

/** Every version, and whether going back to it would change anything. */
function versionViews(db: Database, principalId: string): MemoryLearningView["versions"] {
  const current = listMemoryRecords(db, { principalId });
  return listMemoryVersions(db, principalId).map((version) => {
    const after = notesAfterGoingBack(db, principalId, memoryVersionNotes(db, principalId, version.version) ?? [], current);
    return { ...version, at: version.at as Instant, cause: version.cause as "learned", current: sameNotes(after, current) };
  });
}

/** What the notes would be after going back: the version's own, and whatever the owner put their hand to since. */
function notesAfterGoingBack(
  db: Database, principalId: string, saved: readonly MemoryRecordInput[], current: readonly MemoryRecordInput[],
): MemoryRecordInput[] {
  const own = current.filter(isOwnersHand);
  const ids = new Set(own.map((note) => note.memoryId));
  const live = new Map(current.map((note) => [note.memoryId, note.text]));
  // Words that are here now were not removed. Only ones that would come back can be something the owner took away.
  return [...own, ...saved.filter((note) => !ids.has(note.memoryId) &&
    (live.get(note.memoryId) === note.text || forgottenAt(db, principalId, noteDigest(note.text)) === undefined))];
}

/** The projects something is remembered about, each with everything that forgetting it would take. */
function rememberedProjects(db: Database, principalId: string, now: string): MemoryLearningView["projects"] {
  const notes = listMemoryRecords(db, { principalId }).map((note) => ({ note, mentions: projectNameMatcher(note.text) }));
  const learned = listLearnedNames(db, principalId, now);
  const named = new Map<string, string>();
  for (const row of learned) named.set(row.projectId, row.projectName);
  for (const { note } of notes) if (note.projectId !== undefined) named.set(note.projectId, note.projectName ?? note.projectId);
  return [...named].map(([projectId, name]) => {
    const project = getProject(db, projectId);
    const spellings = [...(project?.aliases ?? []), ...learned.filter((row) => row.projectId === projectId).map((row) => row.heard)];
    const about = aboutProject(projectId, [name, ...(project === undefined ? [] : [project.name]), ...spellings]);
    return { projectId, name, items: notes.filter(({ note, mentions }) => about(note, mentions)).length + new Set(spellings.map(nameKey)).size };
  }).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 200);
}

/**
 * Go back to an earlier version of the notes.
 *
 * What the owner removed since is not in any version, so it cannot come back. What they asked for, wrote or changed
 * themselves stays as it is: going back takes away what a check or a file did, never what the owner said to keep. It is
 * a version of its own, so it can be taken back as well.
 */
export function restoreMemoryVersion(db: Database, principalId: string, version: number, at: string): RestoreOutcome {
  return transaction(db, () => {
    const saved = memoryVersionNotes(db, principalId, version);
    if (saved === undefined) return { ok: false, reason: "missing" };
    const current = listMemoryRecords(db, { principalId });
    const notes = notesAfterGoingBack(db, principalId, saved, current);
    if (sameNotes(notes, current)) return { ok: false, reason: "current" };
    keepCurrentVersion(db, principalId, current, at);
    replaceMemoryRecords(db, principalId, notes, at);
    // What it took away is as gone for the model as a note the owner removed.
    const words = new Map(notes.map((note) => [note.memoryId, note.text]));
    outdateMemoryGiven(db, current.filter((note) => words.get(note.memoryId) !== note.text).map((note) => note.memoryId));
    return { ok: true, version: saveMemoryVersion(db, principalId, { cause: "restored", at, keep: VERSIONS_KEPT }) };
  });
}
