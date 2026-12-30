import { isAbsolute, relative, resolve } from "node:path";

import {
  GRANTABLE_EFFECT_CATEGORIES,
  type GrantOffer,
  type GrantScope,
  type GrantSubject,
  type Instant,
  type PermissionGrant,
  PERMISSION_GRANT_VERSION,
  SESSION_GRANT_TTL_MS,
  grantOfferSchema,
  permissionGrantSchema,
} from "@clarkcant/contracts";
import { type Database, allRows, oneRow } from "@clarkcant/storage";

import { type ExecutionQuestion, type PolicyDecision, decideExecution, grantMayAnswer } from "./execution-policy.ts";
import { programName, readShellLine } from "./shell-words.ts";

/**
 * Remembered permission: offered on a host card, stored by the person's answer, and read at the moment of the next
 * question. A grant is checked against the policy as it is then, so anything the person tightens afterwards wins.
 */

export interface PermissionGrantDeps {
  db: Database;
  newId: (prefix: string) => string;
  now: () => Instant;
}

/** What is about to run, as a grant names it. */
export type GrantUse =
  | { kind: "command"; command: string; cwd: string }
  | { kind: "capability"; capabilityRef: string; generation: string };

/** Verbs whose meaning the words after them cannot change into another kind of act. Everything else is remembered word for word. */
const PREFIXES: readonly (readonly string[])[] = [
  ["git", "push"], ["git", "fetch"], ["git", "pull"], ["git", "add"], ["git", "commit"],
  ["gh", "pr", "create"], ["gh", "pr", "comment"], ["gh", "issue", "create"], ["gh", "issue", "comment"],
  ["docker", "push"], ["npm", "publish"], ["pnpm", "publish"],
];
/** Arguments that hand a prefix a program to run or a place of the caller's choosing to talk to. */
const UNCOVERED_ARGUMENT = /^--(upload-pack|receive-pack|exec)(=|$)|::|:\/\/|^[^/\\]+@[^/\\]+:/;

/** The words of a line that is one plain command, or nothing when a remembered answer must not cover it. */
function plainWords(command: string): readonly string[] | undefined {
  const line = readShellLine(command);
  const segment = line.segments[0];
  if (line.substitutes || line.segments.length !== 1 || segment === undefined || segment.writes || segment.expands) return undefined;
  const first = segment.words[0];
  return first === undefined || first.includes("=") ? undefined : segment.words;
}

/** What "always" would mean for this command in this folder. */
export function commandGrantSubject(command: string, cwd: string): GrantSubject | undefined {
  const words = plainWords(command);
  if (words === undefined || words.length > 64) return undefined;
  const prefix = PREFIXES.find(
    (candidate) => candidate.every((word, index) => (index === 0 ? programName(words[0] as string) : words[index]) === word) &&
      !words.slice(candidate.length).some((word) => UNCOVERED_ARGUMENT.test(word)),
  );
  return {
    kind: "command",
    root: resolve(cwd),
    executablePrefix: prefix === undefined ? [...words] : [words[0] as string, ...prefix.slice(1)],
    exact: prefix === undefined,
  };
}

function inside(root: string, target: string): boolean {
  const rel = relative(root, resolve(target));
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\") && !isAbsolute(rel));
}

/** Whether a grant's subject covers what is about to run. */
export function grantCovers(subject: GrantSubject, use: GrantUse): boolean {
  if (subject.kind === "capability") {
    return use.kind === "capability" && use.capabilityRef === subject.capabilityRef && use.generation === subject.generation;
  }
  if (use.kind !== "command" || !inside(subject.root, use.cwd)) return false;
  const words = plainWords(use.command);
  if (words === undefined) return false;
  if (subject.exact ? words.length !== subject.executablePrefix.length : words.length < subject.executablePrefix.length) return false;
  if (!subject.executablePrefix.every((word, index) => words[index] === word)) return false;
  return subject.exact || !words.slice(subject.executablePrefix.length).some((word) => UNCOVERED_ARGUMENT.test(word));
}

/**
 * The offer a card may carry for this question, or nothing. Nothing is offered that could not later be honoured: the
 * policy that asked has to be one a grant may answer.
 */
export function grantOfferFor(question: ExecutionQuestion, subject: GrantSubject | undefined): GrantOffer | undefined {
  if (subject === undefined || question.action.kind !== "effect" || !grantMayAnswer(question)) return undefined;
  const category = GRANTABLE_EFFECT_CATEGORIES.find((candidate) => candidate === (question.action as { category: string }).category);
  if (category === undefined) return undefined;
  const offer = grantOfferSchema.safeParse({
    version: PERMISSION_GRANT_VERSION, effectCategory: category, scopes: ["session", "standing"], subject,
  });
  return offer.success ? offer.data : undefined;
}

export function saveGrantOffer(db: Database, input: { approvalId: string; principalId: string; offer: GrantOffer }): void {
  db.prepare("INSERT OR REPLACE INTO permission_grant_offers (approval_id, principal_id, document) VALUES (?, ?, ?)")
    .run(input.approvalId, input.principalId, JSON.stringify(input.offer));
}

export function readGrantOffer(db: Database, approvalId: string, principalId: string): GrantOffer | undefined {
  const row = oneRow<{ document: string }>(
    db, "SELECT document FROM permission_grant_offers WHERE approval_id = ? AND principal_id = ?", approvalId, principalId,
  );
  if (row === undefined) return undefined;
  const offer = grantOfferSchema.safeParse(JSON.parse(row.document));
  return offer.success ? offer.data : undefined;
}

/**
 * Store what the node itself offered on this approval, at the scope the person chose. The caller has checked that the
 * answer was the owner's and that the approval was granted; nothing they send can name a subject.
 */
export function createGrantFromOffer(
  deps: PermissionGrantDeps,
  input: { approvalId: string; principalId: string; scope: GrantScope; conversationId: string },
): PermissionGrant | undefined {
  const offer = readGrantOffer(deps.db, input.approvalId, input.principalId);
  if (offer === undefined || !offer.scopes.includes(input.scope)) return undefined;
  const createdAt = deps.now();
  const expiresAt = input.scope === "session" ? (new Date(Date.parse(createdAt) + SESSION_GRANT_TTL_MS).toISOString() as Instant) : undefined;
  const grant = permissionGrantSchema.parse({
    version: PERMISSION_GRANT_VERSION,
    grantId: deps.newId("perm"),
    effectCategory: offer.effectCategory,
    scope: input.scope,
    subject: offer.subject,
    ...(input.scope === "session" ? { conversationId: input.conversationId } : {}),
    approvalId: input.approvalId,
    createdAt,
    ...(expiresAt === undefined ? {} : { expiresAt }),
  });
  deps.db.prepare("INSERT INTO permission_grants (grant_id, principal_id, document, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
    .run(grant.grantId, input.principalId, JSON.stringify(grant), grant.createdAt, grant.expiresAt ?? null);
  return grant;
}

/** The grants that stand now, newest first. */
export function listPermissionGrants(db: Database, principalId: string, at: Instant): PermissionGrant[] {
  return allRows<{ document: string }>(
    db,
    `SELECT document FROM permission_grants
      WHERE principal_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
      ORDER BY created_at DESC, grant_id DESC`,
    principalId,
    at,
  ).flatMap((row) => {
    // A row this build cannot read grants nothing.
    const grant = permissionGrantSchema.safeParse(JSON.parse(row.document));
    return grant.success ? [grant.data] : [];
  });
}

export function revokePermissionGrant(db: Database, input: { grantId: string; principalId: string; at: Instant }): boolean {
  const result = db.prepare("UPDATE permission_grants SET revoked_at = ? WHERE grant_id = ? AND principal_id = ? AND revoked_at IS NULL")
    .run(input.at, input.grantId, input.principalId);
  return Number(result.changes) > 0;
}

/**
 * `decideExecution`, then the person's saved permissions for the one outcome they can change: a question their mode
 * would have asked. A refusal is never turned into anything else.
 */
export function decideWithGrants(
  deps: { db: Database; principalId: string; now: () => Instant; conversationId?: string },
  question: ExecutionQuestion,
  use: GrantUse | undefined,
): PolicyDecision {
  const decision = decideExecution(question);
  if (decision.kind !== "ask" || use === undefined || question.action.kind !== "effect" || !grantMayAnswer(question)) return decision;
  const category = question.action.category;
  const grant = listPermissionGrants(deps.db, deps.principalId, deps.now()).find(
    (candidate) => candidate.effectCategory === category &&
      (candidate.scope === "standing" || (deps.conversationId !== undefined && candidate.conversationId === deps.conversationId)) &&
      grantCovers(candidate.subject, use),
  );
  return grant === undefined ? decision : { kind: "execute", reason: `the person's saved permission ${grant.grantId}`, audit: true };
}
