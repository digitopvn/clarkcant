import {
  MEMORY_FILE_MAX_ROWS, memoryFileSchema, memoryRevisionSchema, redactSecrets,
  type Instant, type MemoryFile, type MemoryImportResult, type MemoryLeftOutReason, type MemoryRecord, type MemoryRevision,
} from "@clarkcant/contracts";
import {
  type MemoryRecordInput, type MemoryRevisionCause, type ProjectRecord,
  clearForgotten, countEarlierRevisions, deleteMemoryRecord, forgetLeftOutText, forgottenAt, getConversation, getMemoryRecord, getProject,
  insertMemoryRecord, listLearnedNames, listMemoryRecords, listMemoryRevisions, listProjects, markForgotten, memoryState, saveMemoryVersion,
  takeMemoryRevisions, touchMemoryState, transaction, updateMemoryRecord, upsertProject, versionedMemoryNotes,
} from "@clarkcant/storage";

import { dropName, liveProject, writeName, type LearnedNameDeps } from "./learned-names.ts";
import { aboutProject, forgetNotes, forgetWords, forgottenProjectNamed, PROJECT_NAME_MIN_CHARS } from "./memory-forgetting.ts";
import { keepCurrentVersion, VERSIONS_KEPT } from "./memory-learning.ts";
import { conversationTitles, toRecord } from "./memory.ts";
import { carriesSecret, learnedNameDigest, noteDigest, projectDigest, projectNameDigest, readsAsPermission, type Related, relatedTexts } from "./memory-words.ts";
import { nameKey } from "./project-aliases.ts";

/**
 * What the owner does to the notes themselves: write one, correct one, take everything about a project away, and carry
 * the notes out to a file or in from one.
 *
 * Their hand is the last word. It needs no check, works while one runs, and makes that check drop its result. Nothing
 * here, and nothing in a file, can say what Clark is allowed to do.
 */

/** Where a note that came from no conversation says it is from. */
const FROM_SETTINGS = "settings";
const FROM_FILE = "file";

export type NoteRefusal = Extract<MemoryLeftOutReason, "unclear" | "secret" | "known" | "no-conversation"> | "missing" | "current";
export type NoteOutcome = { ok: true; note: MemoryRecord } | { ok: false; reason: NoteRefusal };

export function writeNote(
  deps: LearnedNameDeps,
  input: { kind: string; scope: string; text: string; conversationId?: string | undefined; projectId?: string | undefined },
): NoteOutcome {
  const { projects: { db, now, newId }, principalId } = deps;
  const text = input.text.trim();
  const unfit = unfitWords(text);
  if (unfit !== undefined) return { ok: false, reason: unfit };
  if (input.scope === "conversation" && !conversationExists(deps, input.conversationId)) return { ok: false, reason: "no-conversation" };
  const project = input.projectId === undefined ? undefined : getProject(db, input.projectId);
  const note: MemoryRecordInput = {
    memoryId: newId("mem"), principalId, conversationId: input.conversationId ?? FROM_SETTINGS, kind: input.kind, scope: input.scope, text,
    at: now(), origin: "written",
    ...(project === undefined ? {} : { projectId: project.projectId, projectName: project.name }),
  };
  return transaction(db, () => {
    const known = listMemoryRecords(db, { principalId }).some((other) => sameReach(other, note) && noteDigest(other.text) === noteDigest(text));
    if (known) return { ok: false, reason: "known" };
    clearForgotten(db, principalId, noteDigest(text));
    insertMemoryRecord(db, note);
    return { ok: true, note: view(deps, note) };
  });
}

/** Words that cannot be a note at all: none, or a key or private detail. The owner is told, rather than given back half of it. */
function unfitWords(text: string): "unclear" | "secret" | undefined {
  return text === "" ? "unclear" : carriesSecret(text) ? "secret" : undefined;
}

/** Correct a note's words or where it counts. How it read before stays its earlier version, and no check returns to it. */
export function editNote(deps: LearnedNameDeps, memoryId: string, change: { text?: string | undefined; scope?: string | undefined }): NoteOutcome {
  const { projects: { db }, principalId } = deps;
  const text = change.text?.trim();
  const unfit = text === undefined ? undefined : unfitWords(text);
  if (unfit !== undefined) return { ok: false, reason: unfit };
  return transaction(db, () => {
    const note = getMemoryRecord(db, memoryId);
    if (note === undefined) return { ok: false, reason: "missing" };
    const next = { ...note, principalId, text: text ?? note.text, scope: change.scope ?? note.scope };
    // Said in other words it is the owner's writing. With only its reach changed it is still what they said.
    if (next.text !== note.text && note.origin !== "asked") next.origin = "written";
    return rewriteNote(deps, note, next, "changed");
  });
}

/** Go back to how one note read before. That is a change like any other: it adds a version and takes none away. */
export function restoreNote(deps: LearnedNameDeps, memoryId: string, revision: number): NoteOutcome {
  const { projects: { db }, principalId } = deps;
  return transaction(db, () => {
    const note = getMemoryRecord(db, memoryId);
    const saved = listMemoryRevisions<MemoryRecordInput>(db, principalId, memoryId).find((one) => one.revision === revision);
    if (note === undefined || saved === undefined) return { ok: false, reason: "missing" };
    if (saved.text === note.text && saved.scope === note.scope) return { ok: false, reason: "current" };
    // Where and when those words were said comes back with them.
    return rewriteNote(deps, note, { ...saved.was, principalId, memoryId, at: note.at }, "restored");
  });
}

function rewriteNote(deps: LearnedNameDeps, note: MemoryRecordInput, next: MemoryRecordInput, cause: MemoryRevisionCause): NoteOutcome {
  const { projects: { db, now }, principalId } = deps;
  if (next.scope === "conversation" && !conversationExists(deps, next.conversationId)) return { ok: false, reason: "no-conversation" };
  const digest = noteDigest(next.text);
  const twin = listMemoryRecords(db, { principalId }).some((other) => other.memoryId !== note.memoryId && sameReach(other, next) && noteDigest(other.text) === digest);
  if (twin) return { ok: false, reason: "known" };
  const at = now();
  // The date says the owner put their hand to it, and from then on no check may replace it.
  const written = { ...next, editedAt: at };
  if (!updateMemoryRecord(db, principalId, note.memoryId, written, { cause, at })) return { ok: false, reason: "missing" };
  if (digest !== noteDigest(note.text)) {
    forgetWords(db, principalId, [note], at);
    clearForgotten(db, principalId, digest);
  }
  return { ok: true, note: view(deps, written) };
}

/** How one note has read, newest first, or nothing when there is no such note. */
export function noteRevisions(deps: LearnedNameDeps, memoryId: string): MemoryRevision[] | undefined {
  const { projects: { db }, principalId } = deps;
  const note = listMemoryRecords(db, { principalId }).find((one) => one.memoryId === memoryId);
  if (note === undefined) return undefined;
  const titles = conversationTitles(db);
  return listMemoryRevisions<MemoryRecordInput>(db, principalId, memoryId).map(({ was, ...one }, index) => {
    const title = titles(was.conversationId);
    return memoryRevisionSchema.parse({ ...one, current: index === 0, ...(title === undefined ? {} : { sourceTitle: title }) });
  });
}

/**
 * Forget everything about one project: notes, the same notes in earlier versions, and every name it was given.
 *
 * `undefined` when nothing here knows the project. The project itself and its files are not touched.
 */
export function forgetProject(deps: LearnedNameDeps, projectId: string): { notes: number; names: number } | undefined {
  const { projects: { db, now }, principalId } = deps;
  return transaction(db, () => {
    const at = now();
    const project = getProject(db, projectId);
    const live = listMemoryRecords(db, { principalId });
    const earlier = versionedMemoryNotes(db, principalId);
    const learned = listLearnedNames(db, principalId, at).filter((row) => row.projectId === projectId);
    const named = [
      ...(project === undefined ? [] : [project.name, ...project.aliases]),
      ...learned.flatMap((row) => [row.projectName, row.heard]),
      ...[...live, ...earlier].flatMap((note) => (note.projectId === projectId && note.projectName !== undefined ? [note.projectName] : [])),
    ].filter((name) => name.trim().length >= PROJECT_NAME_MIN_CHARS);
    if (named.length === 0) return undefined;
    const about = aboutProject(projectId, named);
    const removed = live.filter((note) => about(note));
    for (const note of removed) deleteMemoryRecord(db, principalId, note.memoryId);
    forgetNotes(db, principalId, [...new Map([...earlier, ...live].filter((note) => about(note)).map((note) => [note.memoryId, note])).values()], at);
    // A note that no longer speaks of it can have done so before. Those words go as well, and the note stays.
    forgetWords(db, principalId, takeMemoryRevisions<MemoryRecordInput>(db, principalId, (was) => "memoryId" in was && about(was)), at);
    // What a check showed as left out goes too, though it never became a note.
    forgetLeftOutText(db, principalId, (text) => about({ text }));
    for (const row of learned) dropName(deps, row);
    const aliases = getProject(db, projectId)?.aliases ?? [];
    if (project !== undefined && aliases.length > 0) {
      const { aliasRepositoryId: _binding, ...bare } = project;
      upsertProject(db, { ...bare, aliases: [] });
    }
    markForgotten(db, principalId, [
      projectDigest(projectId),
      ...named.map(projectNameDigest),
      ...(project === undefined ? [] : aliases.map((alias) => learnedNameDigest(alias, project.name))),
    ], at);
    // A running check may hold sentences about it that never became a note.
    touchMemoryState(db, principalId);
    return { notes: removed.length, names: new Set([...learned.map((row) => row.heardKey), ...aliases.map(nameKey)]).size };
  });
}

/** Everything remembered, as a file the owner keeps. Projects are named, never located. */
export function exportMemory(deps: LearnedNameDeps): MemoryFile {
  const { projects: { db, now }, principalId } = deps;
  const exportedAt = now();
  return memoryFileSchema.parse({
    clarkMemory: 1,
    exportedAt,
    notes: listMemoryRecords(db, { principalId }).slice(0, MEMORY_FILE_MAX_ROWS).map((note) => ({
      kind: note.kind,
      scope: note.scope,
      text: redactSecrets(note.text),
      at: note.at,
      ...(note.scope === "conversation" ? { conversationId: note.conversationId } : {}),
      ...(note.projectName === undefined ? {} : { project: note.projectName }),
    })),
    names: listLearnedNames(db, principalId, exportedAt).filter((row) => row.state === "kept").slice(0, MEMORY_FILE_MAX_ROWS).map((row) => ({
      heard: row.heard,
      project: row.projectName,
      scope: row.scope,
      at: row.at === "" ? exportedAt : row.at,
      ...(row.scope === "conversation" ? { conversationId: row.conversationId } : {}),
    })),
  });
}

/** How long reading a file works before the node gets to answer somebody else. */
const IMPORT_TURN_MS = 20;
/** Times it starts over because the notes changed meanwhile, before it finishes without letting go. */
const IMPORT_RESTARTS = 3;

/** Lets the node do its other work once a turn is used up. */
function takingTurns(): () => Promise<void> | undefined {
  let since = performance.now();
  return () => performance.now() - since < IMPORT_TURN_MS ? undefined : new Promise((resolve) => {
    setImmediate(() => {
      since = performance.now();
      resolve();
    });
  });
}

/**
 * Add what a file holds to what is here.
 *
 * A file never replaces or removes anything, and never returns what the owner removed on this node. What it brought is
 * one version the owner can go back from. Every row left out is counted by its reason.
 *
 * Deciding about thousands of rows takes seconds, so it takes turns with the node's other work and writes nothing until
 * it is done. A note the owner changed in between makes it decide again.
 */
export async function importMemory(deps: LearnedNameDeps, file: MemoryFile): Promise<MemoryImportResult> {
  const { projects: { db, now }, principalId } = deps;
  const skipped = new Map<MemoryLeftOutReason, number>();
  const skip = (reason: MemoryLeftOutReason): void => { skipped.set(reason, (skipped.get(reason) ?? 0) + 1); };
  const indexed = listProjects(db, deps.projects.nodeId, -1);
  const projectNamed = (name: string): ProjectRecord | undefined => {
    const matches = indexed.filter((project) => nameKey(project.name) === nameKey(name));
    return matches.length === 1 ? matches[0] : undefined;
  };
  const purged = (name: string, at: string): boolean => (forgottenAt(db, principalId, projectNameDigest(name)) ?? "") >= at;
  const turn = takingTurns();

  const readNotes = async (letGo: boolean): Promise<number | undefined> => {
    const at = now();
    const { changeCount } = memoryState(db, principalId);
    const current = listMemoryRecords(db, { principalId });
    const added: MemoryRecordInput[] = [];
    const standing = relatedTexts<MemoryRecordInput>((note) => note.text);
    for (const note of current) standing.add(note);
    skipped.clear();
    for (const row of file.notes) {
      if (letGo) await turn();
      const text = row.text.trim();
      const note: MemoryRecordInput = {
        memoryId: deps.projects.newId("mem"), principalId, conversationId: row.scope === "conversation" ? row.conversationId ?? "" : FROM_FILE,
        kind: row.kind, scope: row.scope, text, at: row.at < at ? row.at : at, origin: "imported",
      };
      const refused = refuseImported(deps, note, standing.of(text), row.at) ??
        (row.project !== undefined && purged(row.project, row.at) ? "forgotten" : undefined);
      if (refused !== undefined) {
        skip(refused);
        continue;
      }
      const project = row.project === undefined ? undefined : projectNamed(row.project);
      added.push(project === undefined ? note : { ...note, projectId: project.projectId, projectName: project.name });
      standing.add(note);
    }
    return transaction(db, () => {
      const moved = memoryState(db, principalId).changeCount !== changeCount ||
        added.some((note) => note.scope === "conversation" && !conversationExists(deps, note.conversationId));
      if (moved) return undefined;
      if (added.length > 0) {
        keepCurrentVersion(db, principalId, current, at);
        for (const note of added) insertMemoryRecord(db, note);
        saveMemoryVersion(db, principalId, { cause: "imported", at, keep: VERSIONS_KEPT });
      }
      return added.length;
    });
  };
  let notes: number | undefined;
  for (let start = 0; notes === undefined; start += 1) notes = await readNotes(start < IMPORT_RESTARTS);

  let names = 0;
  for (const row of file.names) {
    await turn();
    const project = projectNamed(row.project);
    if (forgottenAt(db, principalId, learnedNameDigest(row.heard, row.project)) !== undefined || purged(row.project, row.at)) skip("forgotten");
    else if (project === undefined || liveProject(deps.projects, project.projectId) === undefined) skip("no-project");
    else if (alreadyNamed(deps, project.projectId, row)) skip("known");
    else {
      const written = writeName(deps, { heard: row.heard, projectId: project.projectId, scope: row.scope, conversationId: row.conversationId, origin: "imported" });
      if (written.ok) names += 1;
      else if (written.reason !== "missing") skip(written.reason);
    }
  }
  return { notes, names, skipped: [...skipped].map(([reason, count]) => ({ reason, count })) };
}

function refuseImported(
  deps: LearnedNameDeps, note: MemoryRecordInput, related: readonly Related<MemoryRecordInput>[], writtenAt: string,
): MemoryLeftOutReason | undefined {
  const { projects: { db }, principalId } = deps;
  const { text } = note;
  if (text === "") return "unclear";
  if (carriesSecret(text)) return "secret";
  if (readsAsPermission(text)) return "permission";
  if (forgottenAt(db, principalId, noteDigest(text)) !== undefined || (forgottenProjectNamed(db, principalId, text) ?? "") >= writtenAt) return "forgotten";
  if (note.scope === "conversation" && !conversationExists(deps, note.conversationId)) return "no-conversation";
  const relations = related.filter(({ item }) => sameReach(item, note) || item.scope === "node").map(({ relation }) => relation);
  return relations.includes("same") ? "known" : relations.includes("opposite") ? "conflict" : undefined;
}

function alreadyNamed(deps: LearnedNameDeps, projectId: string, row: { heard: string; scope: string; conversationId?: string | undefined }): boolean {
  const { projects: { db, now }, principalId } = deps;
  const key = nameKey(row.heard);
  return Boolean(getProject(db, projectId)?.aliases.some((alias) => nameKey(alias) === key)) ||
    listLearnedNames(db, principalId, now()).some((name) => name.projectId === projectId && name.heardKey === key && name.state === "kept" &&
      (name.scope === "node" || name.conversationId === row.conversationId));
}

function conversationExists(deps: LearnedNameDeps, conversationId: string | undefined): boolean {
  return conversationId !== undefined && conversationId !== "" && getConversation(deps.projects.db, conversationId) !== undefined;
}

/** Whether two notes count in the same place: everywhere, or in the same one conversation. */
function sameReach(left: MemoryRecordInput, right: MemoryRecordInput): boolean {
  return left.scope === right.scope && (left.scope === "node" || left.conversationId === right.conversationId);
}

function view(deps: LearnedNameDeps, note: MemoryRecordInput): MemoryRecord {
  const { projects: { db }, principalId } = deps;
  return toRecord({ ...note, at: note.at as Instant }, conversationTitles(db)(note.conversationId), countEarlierRevisions(db, principalId).get(note.memoryId));
}
