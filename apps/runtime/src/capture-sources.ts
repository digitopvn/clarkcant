import { randomBytes } from "node:crypto";

import { conversationIdSchema, type Instant, type ProtectedShot } from "@clarkcant/contracts";
import { type Database, listPeers } from "@clarkcant/storage";

import { isHeadless } from "./browser-handoff.ts";
import { hostText } from "./host-text.ts";
import { machineName } from "./machine-names.ts";

/**
 * Where one README screenshot may come from, and what each way needs.
 *
 * - The scoped browser on this node takes public pages, under the capture permission of the task (`project-website.ts`).
 * - A page behind the person's own sign-in is never opened by it. That shot waits, and goes on in one of two ways the
 *   person starts: a rectangle of their own screen from the desktop app, allowed there (`desktop-shot.ts`), or the
 *   reviewed browser at a terminal, where they sign in and mask themselves (`dashboard-review.ts`).
 * - Another of their machines captures and masks there. Only the pictures the person kept are sent, as the files of a
 *   task handed over to the machine with the checkout, by digest and after they saw which (`delegated-inputs.ts`).
 *
 * No way is a fallback for another: a refusal is said, and nothing moves to the person's screen by itself.
 */
const operators = new WeakSet<Database>();

/** Whether a terminal beside this node is set up to review a private page. Said by the process that set it up. */
export function setOperatorHandback(db: Database, ready: boolean): void {
  if (ready) operators.add(db);
  else operators.delete(db);
}

const delivered = new WeakMap<object, ProtectedShot["ways"][number]>();

/** Which way a waiting shot got its picture. The first one the person accepted stands, and the other way is told so. */
export const shotDeliveredBy = (source: object): ProtectedShot["ways"][number] | undefined => delivered.get(source);

/** Called in the same step that keeps the picture, after `shotDeliveredBy` said there is none. */
export function markShotDelivered(source: object, way: ProtectedShot["ways"][number]): void {
  delivered.set(source, way);
}

/** The private half of a request the public capture leaves waiting. */
export function protectedShotFor(input: {
  conversationId: string; expiresAt: Instant; variables?: NodeJS.ProcessEnv; platform?: string;
}): ProtectedShot {
  return {
    shotId: "shot_" + randomBytes(16).toString("hex"), conversationId: conversationIdSchema.parse(input.conversationId),
    target: "dashboard", reason: "own-sign-in",
    headless: isHeadless(input.variables ?? process.env, input.platform ?? process.platform),
    ways: ["desktop-capture", "operator-handback"], expiresAt: input.expiresAt,
  };
}

/** Why the shot waits and the ways on, as one sentence each, for a card, a voice and a screen reader alike. */
export function protectedShotText(db: Database, shot: ProtectedShot, locale: "vi" | "en"): string {
  const words = hostText(locale);
  const machines = listPeers(db).filter((peer) => peer.trustedAt !== null && peer.revokedAt === null)
    .slice(0, 3).map((peer) => machineName(peer, words));
  return words.captures.protectedShot({ headless: shot.headless, handback: operators.has(db), machines });
}
