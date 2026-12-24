import { learnedNameSchema, memoryRevisionSchema, redactSecrets, type LearnedName, type MemoryLeftOutReason, type MemoryRevision } from "@clarkcant/contracts";
import {
  type LearnedNameRow, type MemoryRevisionCause, type ProjectRecord,
  clearForgotten, countEarlierRevisions, deleteLearnedName, getConversation, getLearnedName, getProject, insertLearnedName, learnedNamesOf, listLearnedNames,
  listMemoryRevisions, listProjects, markForgotten, transaction,
} from "@clarkcant/storage";

import { conversationTitles } from "./memory.ts";
import { learnedNameDigest } from "./memory-words.ts";
import { nameKey, projectAliases, spokenName } from "./project-aliases.ts";
import { matchesProjectName, verifyProjectLocation, type ProjectFinderDeps } from "./project-finder.ts";
import { projectTarget } from "./project-name.ts";
import { selectedProject } from "./voice-project.ts";

/**
 * Spellings the owner corrected: what was heard, and the one project it means.
 *
 * A name kept for this device is one of the project's aliases, so everything that already finds a project by an alias
 * finds it by a corrected spelling too. A name for one conversation is only here. Either way a name says which project
 * was meant and nothing else: whether Clark may open that project is asked again, from the live checkout, on every use.
 */

export interface LearnedNameDeps {
  projects: ProjectFinderDeps;
  principalId: string;
}

export type LearnedNameRefusal = Extract<MemoryLeftOutReason, "no-project" | "no-conversation" | "name-taken" | "limit" | "unclear">;
export type LearnedNameOutcome = { ok: true; nameId: string } | { ok: false; reason: LearnedNameRefusal | "missing" };

/** The project as it is right now, or nothing when it is gone, moved, replaced or outside the approved folders. */
export function liveProject(projects: ProjectFinderDeps, projectId: string) {
  const project = getProject(projects.db, projectId);
  if (project === undefined) return undefined;
  try {
    return selectedProject({ projects }, { kind: "project", projectId, label: project.name });
  } catch {
    // A checkout that cannot be read cannot be told apart from another one put in its place.
    return undefined;
  }
}

/** How a name sounds: nobody says a hyphen, so “payments api” is what a project called payments-api is asked for by. */
const saidKey = (name: string): string => nameKey(name).replace(/[ _-]+/gu, " ").trim();

/** Whether another project that is really there answers to this spelling. One that is gone cannot be what somebody meant. */
function namesAnother(projects: ProjectFinderDeps, spelling: string, projectId: string): boolean {
  const key = saidKey(spelling);
  return listProjects(projects.db, projects.nodeId, -1).some((other) => {
    if (other.projectId === projectId || ![other.name, ...other.aliases].some((name) => saidKey(name) === key)) return false;
    const live = verifyProjectLocation(projects, other.projectId);
    return live.ok && [live.project.name, ...live.project.aliases].some((name) => saidKey(name) === key);
  });
}

/** Whether a name can be used now. The answer is worked out on every use, so revoking a folder takes effect at once. */
export function nameWorks(projects: ProjectFinderDeps, row: LearnedNameRow): LearnedName["works"] {
  const live = liveProject(projects, row.projectId);
  if (live === undefined || live.repositoryId !== row.repositoryId || live.name !== row.projectName) return "unavailable";
  if (namesAnother(projects, row.heard, row.projectId)) return "ambiguous";
  // A name for the whole device works through the project's aliases, which a changed checkout suspends.
  if (row.scope === "node" && !matchesProjectName(getProject(projects.db, row.projectId)!, row.heard)) return "unavailable";
  return "yes";
}

/** The spellings of this conversation only that stand for a project right now. */
function conversationNames(deps: LearnedNameDeps, conversationId: string): LearnedNameRow[] {
  const { projects, principalId } = deps;
  return learnedNamesOf(projects.db, principalId, conversationId, projects.now()).filter((row) => nameWorks(projects, row) === "yes");
}

/** The index without these spellings. Whoever else is still listed under one was looked at already and is not there. */
function withoutSpellings(projects: readonly ProjectRecord[], names: readonly LearnedNameRow[]): ProjectRecord[] {
  const keys = new Set(names.map((row) => row.heardKey));
  return projects.filter((project) => !keys.has(nameKey(project.name)))
    .map((project) => (project.aliases.some((alias) => keys.has(nameKey(alias)))
      ? { ...project, aliases: project.aliases.filter((alias) => !keys.has(nameKey(alias))) } : project));
}

/** The indexed projects, answering to this conversation's spellings as well as to their own names. */
export function projectsNamedHere(deps: LearnedNameDeps, conversationId: string): { projects: ProjectRecord[]; learned: LearnedNameRow[] } {
  const { db, nodeId } = deps.projects;
  const projects = listProjects(db, nodeId, -1);
  const learned = conversationNames(deps, conversationId);
  if (learned.length === 0) return { projects, learned };
  return {
    learned,
    projects: withoutSpellings(projects, learned).map((project) => {
      const own = learned.filter((row) => row.projectId === project.projectId);
      return own.length === 0 ? project : { ...project, aliases: [...project.aliases, ...own.map((row) => row.heard)] };
    }),
  };
}

/**
 * The sentence with a corrected spelling replaced by the project's real name, or nothing when there is nothing to change.
 *
 * Only where the sentence names a project to act on, only the exact spelling, and only when it means one live project.
 * Every other letter stays as it was said. When two projects could be meant the words are left alone, and the lookup
 * that follows asks.
 */
export function correctHeardName(deps: LearnedNameDeps, conversationId: string, text: string): string | undefined {
  const { db, nodeId } = deps.projects;
  const names = learnedNamesOf(db, deps.principalId, conversationId, deps.projects.now());
  if (names.length === 0) return undefined;
  const said = text.normalize();
  const lower = said.toLowerCase();
  // Lowercasing a few letters changes how long they are, and then a position in one is not a position in the other.
  if (lower.length !== said.length) return undefined;
  const heard = names.filter((row) => lower.includes(row.heard.normalize().toLowerCase()));
  if (heard.length === 0) return undefined;
  const spellings = heard.map((row): ProjectRecord => ({
    projectId: row.nameId, nodeId, path: "", name: row.heard, aliases: [], gitRemote: undefined, markers: [], kind: "generic", mtime: 0,
    lastUsedAt: undefined, indexedAt: "",
  }));
  const target = projectTarget(lower, [...withoutSpellings(listProjects(db, nodeId, -1), heard), ...spellings]);
  const row = target && heard.find((name) => name.nameId === target.project.projectId);
  if (target === undefined || row === undefined || nameWorks(deps.projects, row) !== "yes") return undefined;
  return said.slice(0, target.start) + row.projectName + said.slice(target.end);
}

/** Every spelling with where it came from and whether it works now, newest first. */
export function listNames(deps: LearnedNameDeps): LearnedName[] {
  const { projects, principalId } = deps;
  const titles = conversationTitles(projects.db);
  const earlier = countEarlierRevisions(projects.db, principalId);
  return listLearnedNames(projects.db, principalId, projects.now()).map((row) => {
    const title = titles(row.conversationId);
    const before = earlier.get(row.nameId);
    return learnedNameSchema.parse({
      nameId: row.nameId,
      heard: row.heard,
      project: { projectId: row.projectId, name: redactSecrets(row.projectName).slice(0, 200) },
      scope: row.scope,
      state: row.state,
      works: nameWorks(projects, row),
      origin: row.origin,
      ...(row.conversationId === "" ? {} : { sourceConversationId: row.conversationId }),
      ...(title === undefined ? {} : { sourceTitle: title }),
      ...(row.at === "" ? {} : { at: row.at }),
      ...(row.editedAt === undefined ? {} : { editedAt: row.editedAt }),
      ...(row.expiresAt === undefined ? {} : { expiresAt: row.expiresAt }),
      ...(before === undefined ? {} : { earlier: before }),
    });
  });
}

/** Thrown inside a write so that nothing of it stays. */
class NameRefused extends Error {
  readonly reason: LearnedNameRefusal;
  constructor(reason: LearnedNameRefusal) {
    super(reason);
    this.reason = reason;
  }
}

const ALIAS_REFUSAL = {
  stale: "no-project", replaced: "no-project", missing: "no-project", invalid: "unclear", conflict: "name-taken", limit: "limit",
} as const;

/** Take a device-wide name off its project. The checkout need not be there: forgetting must work when it is gone. */
function dropAlias(projects: ProjectFinderDeps, row: Pick<LearnedNameRow, "projectId" | "repositoryId" | "heard">): void {
  const project = getProject(projects.db, row.projectId);
  const alias = project?.aliases.find((name) => nameKey(name) === nameKey(row.heard));
  if (project && alias !== undefined) projectAliases(projects, { ...project, repositoryId: row.repositoryId }, { kind: "remove", alias });
}

/**
 * Words that point at something, or that name a place in Clark or a common branch. A search for "this project" that was
 * then corrected must not make every later "this project" mean that one.
 */
const POINTING_WORDS = new Set((
  "this that these those here there it its current same other another new old latest recent last next previous first all every any one my our your mine " +
  "open the project projects repo repository folder file files branch main master dev settings memory canvas inbox chat terminal clark " +
  "này đó kia ấy đây đấy khác mới cũ hiện tại trước sau của tôi mình tui tao em anh chị bạn chúng ta nào gì gần nhất đầu tiên cuối cùng tất cả mọi hết " +
  "vừa rồi nãy đang mở làm dở một dự án kho thư mục tệp nhánh cài đặt bộ nhớ"
).split(" "));
const onlyPoints = (heard: string): boolean => nameKey(heard).split(/[ _-]+/u).every((word) => POINTING_WORDS.has(word));

/** Write one name in its place, whatever was there. All of it or none of it: the row, the alias and what was forgotten. */
function place(deps: LearnedNameDeps, next: LearnedNameRow, previous?: LearnedNameRow, cause: MemoryRevisionCause = "changed"): LearnedNameOutcome {
  const { projects, principalId } = deps;
  const { db } = projects;
  const heard = spokenName(next.heard);
  if (heard === undefined || onlyPoints(heard)) return { ok: false, reason: "unclear" };
  const live = liveProject(projects, next.projectId);
  if (live === undefined || (previous !== undefined && live.repositoryId !== previous.repositoryId)) return { ok: false, reason: "no-project" };
  if (nameKey(heard) === nameKey(live.name) || namesAnother(projects, heard, next.projectId)) return { ok: false, reason: "name-taken" };
  if (next.scope === "conversation" && getConversation(db, next.conversationId) === undefined) return { ok: false, reason: "no-conversation" };
  const row: LearnedNameRow = { ...next, heard, heardKey: nameKey(heard), projectName: live.name, repositoryId: live.repositoryId };
  try {
    transaction(db, () => {
      if (previous !== undefined) {
        if (previous.scope === "node") dropAlias(projects, previous);
        deleteLearnedName(db, principalId, previous.nameId, true);
      }
      // The same spelling can be there already with the same reach: the owner's latest word takes its place.
      for (const other of listLearnedNames(db, principalId, projects.now())) {
        const samePlace = other.heardKey === row.heardKey && other.scope === row.scope &&
          (row.scope === "node" || other.conversationId === row.conversationId);
        if (!samePlace) continue;
        if (other.scope === "node") dropAlias(projects, other);
        deleteLearnedName(db, principalId, other.nameId);
      }
      if (row.scope === "node") {
        const project = getProject(db, row.projectId)!;
        if (!project.aliases.some((name) => nameKey(name) === row.heardKey)) {
          const added = projectAliases(projects, live, { kind: "add", alias: heard });
          if (!added.ok) throw new NameRefused(ALIAS_REFUSAL[added.reason]);
        }
      }
      insertLearnedName(db, row, { cause, at: projects.now() });
      clearForgotten(db, principalId, learnedNameDigest(heard, live.name));
      // A spelling the owner changed is one they no longer want, so a file or an old correction cannot return it.
      if (previous !== undefined && previous.heardKey !== row.heardKey) {
        markForgotten(db, principalId, [learnedNameDigest(previous.heard, previous.projectName)], projects.now());
      }
    });
  } catch (cause) {
    if (cause instanceof NameRefused) return { ok: false, reason: cause.reason };
    throw cause;
  }
  return { ok: true, nameId: row.nameId };
}

/** The owner's answer to an offer, or a later change of the spelling or of where it counts. All three mean "keep this". */
export function changeName(
  deps: LearnedNameDeps, nameId: string,
  /** `conversationId` where a name is limited to the conversation somebody is in now, not the one it was learned in. */
  change: { heard?: string | undefined; scope?: string | undefined; conversationId?: string | undefined },
): LearnedNameOutcome {
  const { projects, principalId } = deps;
  const row = getLearnedName(projects.db, principalId, nameId, projects.now());
  if (row === undefined) return { ok: false, reason: "missing" };
  const { expiresAt: _expiresAt, ...kept } = row;
  return place(deps, {
    ...kept,
    state: "kept",
    scope: change.scope ?? row.scope,
    conversationId: change.conversationId ?? row.conversationId,
    heard: change.heard ?? row.heard,
    ...(change.heard === undefined ? {} : { editedAt: projects.now() }),
  }, row);
}

/** Go back to how a name read before. The project is looked at again: an earlier spelling can be somebody else's by now. */
export function restoreName(deps: LearnedNameDeps, nameId: string, revision: number): LearnedNameOutcome | { ok: false; reason: "current" } {
  const { projects, principalId } = deps;
  const row = getLearnedName(projects.db, principalId, nameId, projects.now());
  const saved = listMemoryRevisions<LearnedNameRow>(projects.db, principalId, nameId).find((one) => one.revision === revision);
  if (row === undefined || saved === undefined) return { ok: false, reason: "missing" };
  if (saved.text === row.heard && saved.scope === row.scope) return { ok: false, reason: "current" };
  return place(deps, { ...row, heard: saved.text, scope: saved.scope, editedAt: projects.now() }, row, "restored");
}

/** How one name has read, newest first, or nothing when there is no such name. */
export function nameRevisions(deps: LearnedNameDeps, nameId: string): MemoryRevision[] | undefined {
  const { projects: { db, now }, principalId } = deps;
  const row = getLearnedName(db, principalId, nameId, now());
  if (row === undefined) return undefined;
  const title = conversationTitles(db)(row.conversationId);
  return listMemoryRevisions(db, principalId, nameId).map(({ was: _was, ...one }, index) =>
    memoryRevisionSchema.parse({ ...one, current: index === 0, ...(title === undefined ? {} : { sourceTitle: title }) }));
}

export interface NameToWrite {
  heard: string;
  projectId: string;
  scope: string;
  conversationId?: string | undefined;
  origin: "typed" | "imported" | "voice";
  state?: "offered";
  expiresAt?: string;
  sourceMessageId?: string;
  sourceRevision?: number;
}

export function writeName(deps: LearnedNameDeps, name: NameToWrite): LearnedNameOutcome {
  const { heard, projectId, scope, conversationId = "", origin, state = "kept", expiresAt, sourceMessageId, sourceRevision } = name;
  return place(deps, {
    nameId: deps.projects.newId("name"), principalId: deps.principalId, heard, heardKey: "", projectId, projectName: "", repositoryId: "",
    scope, conversationId, state, origin, at: deps.projects.now(),
    ...(expiresAt === undefined ? {} : { expiresAt }),
    ...(sourceMessageId === undefined ? {} : { sourceMessageId }),
    ...(sourceRevision === undefined ? {} : { sourceRevision }),
  });
}

/** Remove a spelling and keep it removed. `false` when there is no such name. */
export function forgetName(deps: LearnedNameDeps, nameId: string): boolean {
  const { projects, principalId } = deps;
  return transaction(projects.db, () => {
    const row = getLearnedName(projects.db, principalId, nameId, projects.now());
    if (row === undefined) return false;
    dropName(deps, row);
    return true;
  });
}

/** The same, for a caller already writing. */
export function dropName(deps: LearnedNameDeps, row: LearnedNameRow): void {
  const { projects, principalId } = deps;
  // Every spelling it ever had goes with it, so none of them comes back from a file or an old correction.
  const before = listMemoryRevisions(projects.db, principalId, row.nameId).map(({ text }) => learnedNameDigest(text, row.projectName));
  if (row.scope === "node") dropAlias(projects, row);
  deleteLearnedName(projects.db, principalId, row.nameId);
  markForgotten(projects.db, principalId, before, projects.now(), learnedNameDigest(row.heard, row.projectName));
}

/** Where an alias saved with a typed command came from. The command has already changed the project. */
export function recordTypedName(
  deps: LearnedNameDeps, saved: { projectId: string; heard: string; conversationId: string; messageId?: string; at: string },
): void {
  const { projects, principalId } = deps;
  const project = getProject(projects.db, saved.projectId);
  const repositoryId = project?.aliasRepositoryId ?? liveProject(projects, saved.projectId)?.repositoryId;
  if (project === undefined || repositoryId === undefined) return;
  const heardKey = nameKey(saved.heard);
  for (const other of listLearnedNames(projects.db, principalId, projects.now())) {
    if (other.scope === "node" && other.heardKey === heardKey) deleteLearnedName(projects.db, principalId, other.nameId);
  }
  insertLearnedName(projects.db, {
    nameId: projects.newId("name"), principalId, heard: saved.heard, heardKey, projectId: saved.projectId, projectName: project.name,
    repositoryId, scope: "node", conversationId: saved.conversationId, state: "kept", origin: "typed", at: saved.at,
    ...(saved.messageId === undefined ? {} : { sourceMessageId: saved.messageId }),
  });
  clearForgotten(projects.db, principalId, learnedNameDigest(saved.heard, project.name));
}

/** A typed command took an alias off its project: the same removal as from the settings. */
export function recordTypedRemoval(deps: LearnedNameDeps, removed: { projectId: string; heard: string; projectName: string }): void {
  const { projects, principalId } = deps;
  const heardKey = nameKey(removed.heard);
  for (const row of listLearnedNames(projects.db, principalId, projects.now())) {
    if (row.scope === "node" && row.projectId === removed.projectId && row.heardKey === heardKey) {
      deleteLearnedName(projects.db, principalId, row.nameId);
    }
  }
  markForgotten(projects.db, principalId, [], projects.now(), learnedNameDigest(removed.heard, removed.projectName));
}

/** Aliases saved before a name kept its source: they are listed like the others, without a date nobody recorded. */
export function adoptSavedAliases(deps: LearnedNameDeps): void {
  const { projects, principalId } = deps;
  const known = new Set(listLearnedNames(projects.db, principalId, projects.now())
    .filter((row) => row.scope === "node").map((row) => row.heardKey));
  for (const project of listProjects(projects.db, projects.nodeId, -1)) {
    for (const heard of project.aliases) {
      if (known.has(nameKey(heard)) || spokenName(heard) !== heard) continue;
      recordTypedName(deps, { projectId: project.projectId, heard, conversationId: "", at: "" });
      known.add(nameKey(heard));
    }
  }
}
