import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import { type ConversationId, type RecognitionContext, redactSecrets } from "@clarkcant/contracts";
import { type ApprovedRoot, canonicalRoots, resolveInsideRoots } from "@clarkcant/pi-adapter";
import { type ProjectRecord, getProject, latestMessages, listProjects } from "@clarkcant/storage";
import { type VocabularySources, buildRecognitionContext, vocabularyFromText } from "@clarkcant/voice-adapters";

import type { SpeechLocale } from "./application/action-speech.ts";
import { isWithinRoot } from "./path-roots.ts";
import { aliasBindingCurrent } from "./project-finder.ts";
import { projectNameMatcher } from "./project-name.ts";
import { textOfMessage } from "./session-search.ts";
import type { NodeServices } from "./services.ts";

/**
 * The words this node expects to hear, gathered when a voice session opens.
 *
 * The local normalizer uses the ranked, bounded and redacted terms, including project names and identifiers
 * mentioned in the conversation. The dedicated Gemini recognizer's custom vocabulary is filtered separately
 * by transcribeVocabulary to eligible glossary words, provider names and model families.
 *
 * Every source is best effort and bounded in time: a voice session that waited on a slow skill catalogue would be a
 * session that does not start, and a vocabulary missing one source is still a better vocabulary than none.
 */

/** How many recent messages rank the vocabulary. */
const RECENT_MESSAGES = 40;
/** How many projects contribute their names. */
const PROJECTS = 12;
/** How many indexed projects are looked through for the one the conversation is about. */
const PROJECTS_SEARCHED = 200;
/** A name shorter than this is too common a word to say which project a conversation is about. */
const MIN_PROJECT_NAME = 3;
/** Dependencies taken from the active project's manifest. */
const MANIFEST_DEPENDENCIES = 40;
/** A manifest larger than this is not read: it is not a hand-written package.json. */
const MAX_MANIFEST_BYTES = 256 * 1024;
/** Git's HEAD and worktree pointers are single lines. */
const MAX_GIT_BYTES = 16 * 1024;
/** One slow source does not hold a session open longer than this. */
const SOURCE_TIMEOUT_MS = 1000;

export interface VoiceVocabularyInput {
  conversationId: ConversationId | undefined;
  projectId?: string;
  locale: SpeechLocale;
}

function vocabularyProjects(services: NodeServices, projectId: string | undefined, recentText: readonly string[]) {
  const { db, identity } = services.runtime;
  // An explicit selection replaces history even if the project is no longer available.
  if (projectId !== undefined) {
    const project = safely(() => getProject(db, projectId), undefined);
    const active = project?.nodeId === identity.nodeId ? project : undefined;
    return { active, ranked: active ? [active] : [] };
  }
  // One extra row tells us when the bounded lookup cannot rule out a duplicate name.
  const candidates = safely(() => listProjects(db, identity.nodeId, PROJECTS_SEARCHED + 1), []);
  const indexed = candidates.slice(0, PROJECTS_SEARCHED);
  // Choose the mention before checking access. A stale mention must not select an older, unrelated checkout.
  const active = candidates.length > PROJECTS_SEARCHED ? undefined : conversationProject(indexed, recentText);
  const ranked = active === undefined ? indexed : [active, ...indexed.filter((project) => project !== active)];
  return { active, ranked };
}

/** The session vocabulary. Never rejects: a source that fails is left out, and the glossary alone is a valid context. */
export async function voiceRecognitionContext(services: NodeServices, input: VoiceVocabularyInput): Promise<RecognitionContext> {
  const { db } = services.runtime;
  // Keep the storage order. Both project selection and vocabulary extraction read from the newest end.
  const recentText =
    input.conversationId === undefined
      ? []
      : safely(() => latestMessages(db, input.conversationId as string, RECENT_MESSAGES), [])
          .map((message) => redactSecrets(textOfMessage(message)))
          .filter((text) => text !== "");
  const { active, ranked } = vocabularyProjects(services, input.projectId, recentText);
  const roots = currentRoots(services);
  const checks: Promise<CheckedProject | undefined>[] = [];
  let selected: Promise<CheckedProject | undefined> | undefined;
  for (const project of ranked) {
    if (!isAbsolute(project.path)) continue;
    const root = roots.find((root) => isWithinRoot(root, project.path));
    if (root === undefined) continue;
    const check = bounded(checkProject(services, project, root));
    if (project === active) selected = check;
    checks.push(check);
    if (checks.length === PROJECTS) break;
  }
  const [checked, manifest, branch, skills, extensions] = await Promise.all([
    Promise.all(checks),
    selected && bounded(selected.then((project) => project && readManifest(project))),
    selected && bounded(selected.then((project) => project && readBranch(project))),
    services.skills === undefined ? Promise.resolve(undefined) : bounded(services.skills.list()),
    services.extensions === undefined ? Promise.resolve(undefined) : bounded(services.extensions()),
  ]);
  const model = safely(() => services.currentModel?.(), undefined);
  // A preference can change while a different vocabulary source is still pending.
  const remaining = currentRoots(services);
  const projects = checked.flatMap((entry) => entry && remaining.includes(entry.configured) ? [entry.project] : []);
  const activeAllowed = active !== undefined && projects.includes(active);

  const sources = {
    repositories: projects.flatMap((project) => [project.name, ...project.aliases]),
    packages: activeAllowed ? manifest ?? [] : [],
    branches: activeAllowed && branch !== undefined ? [branch] : [],
    tools: [...(skills ?? []).map((skill) => skill.name), ...(extensions ?? []).map((extension) => extension.name)],
    models: model === undefined ? [] : [model.id],
    providers: model === undefined ? [] : [model.provider],
    recentText,
  } satisfies VocabularySources;
  const mentioned = vocabularyFromText(recentText, undefined, sources);
  return buildRecognitionContext({
    ...sources,
    ...mentioned,
    branches: [...sources.branches, ...(mentioned.branches ?? [])],
  }, { languageHints: languageHintsFor(input.locale) });
}

/**
 * The latest message naming a project must identify just one, by name or alias.
 *
 * A conversation is not bound to a project in storage, so its own words are the evidence. Without a mention there is
 * no active project, and no manifest or branch is read: the node's most recently used project may belong to a
 * different conversation entirely, and its dependencies would bias recognition towards the wrong words.
 */
export function conversationProject<Project extends { name: string; aliases: readonly string[] }>(
  projects: readonly Project[],
  recentText: readonly string[],
): Project | undefined {
  const named = projects.map((project) => ({
    project,
    names: [project.name, ...project.aliases].map((name) => name.trim().normalize()).filter((name) => name.length >= MIN_PROJECT_NAME),
  }));
  for (let index = recentText.length - 1; index >= 0; index -= 1) {
    const mentions = projectNameMatcher(recentText[index]!);
    const matches = named.filter((entry) => entry.names.some(mentions));
    if (matches.length > 0) return matches.length === 1 ? matches[0]!.project : undefined;
  }
  return undefined;
}

/** The person's language first, English second: the sentences are theirs, the identifiers are mostly English. */
export function languageHintsFor(locale: SpeechLocale): string[] {
  return locale === "en" ? ["en-US", "vi-VN"] : ["vi-VN", "en-US"];
}

interface CheckedProject {
  project: ProjectRecord;
  configured: string;
  root: ApprovedRoot;
  path: string;
  stillApproved: () => boolean;
}

function currentRoots(services: NodeServices): string[] {
  // With nested roots the nearest one owns the checkout, including its Git metadata.
  return safely(() => services.projects.roots()
    .filter(isAbsolute)
    .map((path) => resolve(path))
    .sort((a, b) => b.length - a.length), []);
}

async function checkProject(services: NodeServices, project: ProjectRecord, configured: string): Promise<CheckedProject | undefined> {
  if (!(await lstat(configured)).isDirectory()) return undefined;
  const [root] = (await canonicalRoots([configured])).approved;
  if (!root) return undefined;
  const suffix = relative(configured, project.path);
  const checked = await resolveInsideRoots([root], suffix || ".");
  // An indexed folder redirected to a sibling is no longer the project that supplied these aliases.
  if (!checked.ok || checked.path !== join(root.path, suffix) || !(await lstat(checked.path)).isDirectory()) return undefined;
  if (!aliasBindingCurrent(project)) return undefined;
  return { project, configured, root, path: checked.path, stillApproved: () => currentRoots(services).includes(configured) };
}

/** Only direct, bounded metadata files. Check the open descriptor before reading any bytes. */
async function readMetadata(project: CheckedProject, file: string, limit = MAX_GIT_BYTES): Promise<string | undefined> {
  const { root } = project;
  if (!isWithinRoot(root.path, file) || !project.stillApproved()) return undefined;
  const checked = await resolveInsideRoots([root], relative(root.path, file));
  if (!checked.ok || checked.path !== file) return undefined;
  const info = await lstat(file);
  if (!info.isFile() || info.size > limit) return undefined;
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino || opened.size > limit) return undefined;
    const current = await resolveInsideRoots([root], relative(root.path, file));
    if (!current.ok || current.path !== file) return undefined;
    const atPath = await lstat(current.path);
    if (atPath.dev !== opened.dev || atPath.ino !== opened.ino || !project.stillApproved()) return undefined;
    const bytes = Buffer.alloc(opened.size);
    const { bytesRead } = await handle.read(bytes);
    return bytesRead === bytes.length ? bytes.toString("utf8") : undefined;
  } finally {
    await handle.close();
  }
}

/** The package name and its dependency names, from the project's own manifest. */
async function readManifest(project: CheckedProject): Promise<string[]> {
  const text = await readMetadata(project, join(project.path, "package.json"), MAX_MANIFEST_BYTES);
  if (text === undefined) return [];
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null) return [];
  const manifest = parsed as Record<string, unknown>;
  const names: string[] = [];
  if (typeof manifest["name"] === "string") names.push(manifest["name"]);
  for (const field of ["dependencies", "devDependencies"]) {
    const deps = manifest[field];
    if (typeof deps === "object" && deps !== null) names.push(...Object.keys(deps));
  }
  return names.slice(0, MANIFEST_DEPENDENCIES);
}

/** The checked-out branch. A worktree and its Git directory must identify one another under the same root. */
async function readBranch(project: CheckedProject): Promise<string | undefined> {
  const dotGit = join(project.path, ".git");
  const info = await lstat(dotGit);
  let gitDir = dotGit;
  if (info.isFile()) {
    const pointer = /^gitdir: (.+)$/.exec((await readMetadata(project, dotGit))?.trim() ?? "");
    if (pointer?.[1] === undefined) return undefined;
    gitDir = resolve(project.path, pointer[1]);
    if (basename(dirname(gitDir)) !== "worktrees") return undefined;
    const back = await readMetadata(project, join(gitDir, "gitdir"));
    if (!back || resolve(gitDir, back.trim()) !== dotGit) return undefined;
    const common = await readMetadata(project, join(gitDir, "commondir"));
    if (!common || resolve(gitDir, common.trim()) !== dirname(dirname(gitDir))) return undefined;
  } else if (!info.isDirectory()) return undefined;
  const head = await readMetadata(project, join(gitDir, "HEAD"));
  const ref = /^ref: refs\/heads\/(.+)$/.exec(head?.trim() ?? "");
  return ref?.[1]?.trim();
}

function safely<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

/** A source that fails or is slow contributes nothing rather than failing the session. */
async function bounded<T>(work: Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<undefined>((resolveLate) => {
        timer = setTimeout(() => resolveLate(undefined), SOURCE_TIMEOUT_MS);
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
