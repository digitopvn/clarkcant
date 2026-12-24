import type { AppIntentDecision, AppIntentSource, RecallCandidate, TurnCaptureRefusal } from "@clarkcant/contracts";
import { getInstance, matchAppIntent, type PointedThing } from "@clarkcant/core";

import { decideAppIntent, preferredAppIntentLocale } from "../app-intents.ts";
import { canvasCandidates, canvasNow, canvasOffered } from "../application/canvas-intents.ts";
import type { NodeServices } from "../services.ts";
import { captureRefusal, CAPTURES_NOTE, groundSentence, REMARK_NOTE, targetsForClark, TARGETS_NOTE, type GroundingDeps, type TargetMarks } from "./ground.ts";
import { referencesTo } from "./references.ts";
import { asksForNothing } from "./remarks.ts";
import type { TurnEvidence } from "./resolve.ts";

export type { TargetMarks } from "./ground.ts";

type Host = Pick<NodeServices, "runtime" | "conductor">;

/** What the node knows now. Read again at every step, because a turn can wait behind another. */
function groundingDeps(services: Host): GroundingDeps {
  const { db, identity } = services.runtime;
  const now = Date.now();
  const canvas = { db, nodeId: identity.nodeId, principalId: identity.ownerPrincipalId, now: () => new Date(now).toISOString() as never };
  const scene = canvasOffered(canvas) ? canvasNow(canvas) : undefined;
  let candidates: RecallCandidate[] | undefined;
  return {
    locale: preferredAppIntentLocale(services.conductor, identity.ownerPrincipalId),
    now,
    scene,
    // Reading what every item shows takes a moment, and most sentences point at nothing.
    get candidates() {
      return (candidates ??= canvasCandidates(canvas, scene));
    },
    widgetRevision: (instanceId) => getInstance(services.conductor, instanceId)?.revision,
    isCommand: (text) => {
      const match = matchAppIntent(text);
      return match?.kind === "intent" && match.intent.kind !== "canvas.focus" && match.intent.kind !== "canvas.select";
    },
  };
}

export type MeantTurn =
  | { kind: "none" }
  | { kind: "say"; say: string; marks: TargetMarks }
  /** One of the canvas's own actions, decided and recorded like a click on the same things. */
  | { kind: "intent"; decision: Extract<AppIntentDecision, { kind: "intent" }>; marks: TargetMarks }
  /** For Clark, with exactly what was meant as data, and as something a tool of this turn may hand on. */
  | { kind: "data"; note: string; dataAtStart: () => string; pointedAt: () => readonly PointedThing[]; marks: TargetMarks };

/** What a sentence points at, whichever way it was said: the one reading for speech and for typing. */
export function meantByTurn(
  services: Host,
  input: { conversationId: string; text: string; evidence: TurnEvidence | undefined; source: AppIntentSource; captures?: TurnCaptureRefusal | null | undefined },
): MeantTurn {
  const { conversationId, source, captures } = input;
  const deps = groundingDeps(services);
  // Pictures that could not be brought are no reason to drop what was said: Clark gets the sentence and why they are missing.
  const missing = captures ? { picturesJustTaken: "not brought", why: captureRefusal(deps.locale, captures) } : undefined;
  const grounded = groundSentence(deps, input);
  if (grounded.kind === "none" && missing) return { kind: "data", note: CAPTURES_NOTE, dataAtStart: () => JSON.stringify(missing), pointedAt: () => [], marks: { state: "none", targets: [] } };
  if (grounded.kind === "none" || grounded.kind === "say") return grounded;
  const { marks } = grounded;
  if (grounded.kind === "data") {
    // Issued when a tool first asks, and the same ones however often it does: each is one thing that was pointed at.
    let things: readonly PointedThing[] | undefined;
    const pointedAt = () => (things ??= referencesTo(services.runtime, groundingDeps(services), { ...grounded, conversationId }));
    const about = grounded.request === null && asksForNothing(input.text) ? REMARK_NOTE : TARGETS_NOTE;
    return {
      kind: "data", pointedAt, marks,
      note: missing ? `${CAPTURES_NOTE} ${about}` : about,
      dataAtStart: () => targetsForClark(groundingDeps(services), grounded, missing),
    };
  }
  const { conductor, runtime } = services;
  const decision = decideAppIntent(
    { db: runtime.db, nodeId: runtime.identity.nodeId, now: conductor.now, newId: conductor.newId },
    { principalId: runtime.identity.ownerPrincipalId, request: { kind: grounded.intent.kind, source }, intent: grounded.intent, conversationId: conversationId as never },
    // None of the canvas's actions waits for a yes: each can be undone.
    () => {
      throw new Error("a canvas action asks for no confirmation");
    },
  );
  if (decision.kind === "intent") return { kind: "intent", decision, marks };
  return decision.kind === "refused" ? { kind: "say", say: decision.say, marks: { state: "none", targets: [] } } : { kind: "none" };
}
