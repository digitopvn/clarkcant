import type { RecallCandidate } from "@clarkcant/contracts";
import { getInstance, matchAppIntent } from "@clarkcant/core";

import { preferredAppIntentLocale } from "../app-intents.ts";
import { canvasCandidates, canvasNow, canvasOffered } from "../application/canvas-intents.ts";
import type { NodeServices } from "../services.ts";
import { groundSentence, targetsForClark, TARGETS_NOTE, type Grounded, type GroundingDeps } from "./ground.ts";
import type { TurnEvidence } from "./resolve.ts";

export type { Grounded, TargetMarks } from "./ground.ts";
export type { TurnEvidence } from "./resolve.ts";
export { dropTargetQuestion, targetAsked } from "./questions.ts";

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

export type GroundedTurn = Exclude<Grounded, { kind: "data" }> | (Extract<Grounded, { kind: "data" }> & { note: string; dataAtStart: () => string });

/** What a sentence points at, whichever way it was said. The one reading for speech and for typing. */
export function groundTurn(services: Host, input: { conversationId: string; text: string; evidence: TurnEvidence | undefined }): GroundedTurn {
  const grounded = groundSentence(groundingDeps(services), input);
  if (grounded.kind !== "data") return grounded;
  const { targets, evidence } = grounded;
  return {
    ...grounded,
    note: TARGETS_NOTE,
    dataAtStart: () => targetsForClark(groundingDeps(services), targets, evidence),
  };
}
