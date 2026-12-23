import { getProject, listProjects, upsertProject, type ProjectRecord } from "@clarkcant/storage";
import { vocabularyTerm } from "@clarkcant/voice-adapters";

import type { ProjectFinderDeps } from "./project-finder.ts";

type AliasAction = { kind: "list" } | { kind: "add" | "remove"; alias: string };
type AliasResult =
  | { ok: true; aliases: string[]; suspended?: true }
  | { ok: false; reason: "stale" | "replaced" | "invalid" | "conflict" | "limit" | "missing" };

/** One comparable form of a name, for telling whether two people would say the same thing. */
export function nameKey(name: string) {
  return name.normalize().trim().replace(/\s+/gu, " ").toLowerCase();
}

/** The spelling as a name somebody can say, or nothing when it could be a path, a secret, a choice or a sentence. */
export function spokenName(raw: string) {
  if (/[^\p{L}\p{M}\p{N} _-]/u.test(raw)) return;
  const alias = vocabularyTerm(raw);
  if (!alias || alias.length < 3 || !/^[\p{L}\p{N}]/u.test(alias)) return;
  // A choice or a negation must never become part of one spoken target.
  if (/(?:^| )(?:or|and|hay|hoặc|và|not|không|đừng)(?: |$)/iu.test(alias)) return;
  return alias;
}

/** The host verifies the selected checkout. Only the current node's index can supply or change its names. */
export function projectAliases(
  { db, nodeId }: Pick<ProjectFinderDeps, "db" | "nodeId">,
  target: Pick<ProjectRecord, "projectId" | "path" | "name"> & { repositoryId: string },
  action: AliasAction,
): AliasResult {
  const project = getProject(db, target.projectId);
  if (!project || !target.repositoryId || project.nodeId !== nodeId || project.path !== target.path || project.name !== target.name) {
    return { ok: false, reason: "stale" };
  }
  // The verified selection can point at a replacement checkout. Its owner can clear old names,
  // but adding a name must never reassign the previous checkout's aliases to the replacement.
  const suspended = project.aliasRepositoryId !== undefined && project.aliasRepositoryId !== target.repositoryId;

  if (action.kind === "remove") {
    // Allow the owner to remove older spellings even if they would no longer be accepted.
    if (!project.aliases.includes(action.alias)) return { ok: false, reason: "missing" };
    project.aliases = project.aliases.filter((name) => name !== action.alias);
    if (!project.aliases.length) delete project.aliasRepositoryId;
  } else if (action.kind === "add") {
    if (suspended) return { ok: false, reason: "replaced" };
    const alias = spokenName(action.alias);
    if (!alias) return { ok: false, reason: "invalid" };
    if (project.aliases.length >= 8) return { ok: false, reason: "limit" };
    // Search limits and SQLite's ASCII-only NOCASE cannot rule out a second Vietnamese name.
    const key = nameKey(alias);
    if (listProjects(db, nodeId, -1).some((other) =>
      [other.name, ...other.aliases].some((name) => nameKey(name) === key))) {
      return { ok: false, reason: "conflict" };
    }
    project.aliases.push(alias);
    project.aliasRepositoryId = target.repositoryId;
  }
  if (action.kind !== "list") upsertProject(db, project);
  return { ok: true, aliases: project.aliases, ...(suspended && { suspended: true as const }) };
}
