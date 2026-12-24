import type { AppIntentDecision, AppIntentSource, AttachmentRef, MessageBlock, RecallCandidate, TurnCaptureRefusal } from "@clarkcant/contracts";
import { getInstance, matchAppIntent, type PointedThing } from "@clarkcant/core";

import { resolveAttachmentRefs } from "../attachments.ts";
import { decideAppIntent, preferredAppIntentLocale } from "../app-intents.ts";
import { canvasCandidates, canvasNow, canvasOffered } from "../application/canvas-intents.ts";
import type { NodeServices } from "../services.ts";
import { CODE_NOTE, codeMeant } from "./code.ts";
import { captureRefusal, CAPTURES_NOTE, groundSentence, REMARK_NOTE, targetsForClark, TARGETS_NOTE, type GroundingDeps, type TargetMarks } from "./ground.ts";
import { chosenPictures, PICTURES_NOTE, whichPictures } from "./pictures.ts";
import { askPictures, dropTargetQuestion, takePictureQuestion, takeTargetQuestion } from "./questions.ts";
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
  /** `shown` stands under what is said: the pictures a question is about, each with its number. */
  | { kind: "say"; say: string; marks: TargetMarks; shown?: MessageBlock[] }
  /** One of the canvas's own actions, decided and recorded like a click on the same things. */
  | { kind: "intent"; decision: Extract<AppIntentDecision, { kind: "intent" }>; marks: TargetMarks }
  /** For Clark, with exactly what was meant as data, and as something a tool of this turn may hand on. */
  | { kind: "data"; note: string; dataAtStart: () => string; pointedAt: () => readonly PointedThing[]; marks: TargetMarks; pictures?: AttachmentRef[] };

const NOTHING: TargetMarks = { state: "none", targets: [] };

export interface MeantInput {
  conversationId: string;
  text: string;
  evidence: TurnEvidence | undefined;
  source: AppIntentSource;
  captures?: TurnCaptureRefusal | null | undefined;
  /** With `captures: "unsure"`: files of the conversation that may be the pictures that were meant. */
  candidates?: readonly string[] | undefined;
}

/** What a sentence points at, whichever way it was said: the one reading for speech and for typing. */
export function meantByTurn(services: Host, input: MeantInput): MeantTurn {
  const { conversationId } = input;
  const deps = groundingDeps(services);
  const filesOf = (ids: readonly string[]): AttachmentRef[] => {
    const { db, identity } = services.runtime;
    const found = resolveAttachmentRefs({ db, principalId: identity.ownerPrincipalId, conversationId, ids: [...ids] });
    return found.ok ? found.refs : [];
  };
  // Taken whatever comes next, so one answer counts once.
  const asked = takePictureQuestion(conversationId, deps.now);
  const offered = asked === undefined ? [] : filesOf(asked.attachmentIds);
  const chosen = offered.length === 0 ? undefined : chosenPictures(input.text, offered);
  if (chosen === "off") return { kind: "say", say: deps.locale === "en" ? "OK, I have not used any of them." : "Được, tôi không dùng ảnh nào cả.", marks: NOTHING };
  if (asked !== undefined && chosen !== undefined) {
    const pictures = chosen.flatMap((at) => offered[at] ?? []);
    const beside = { request: asked.sentence, pictures: pictures.map(({ filename }) => filename) };
    // The rest of that sentence is read as it was said, by the screen it was said to.
    takeTargetQuestion(conversationId, deps.now);
    const turn = meantBeside(services, deps, { ...input, text: asked.sentence, evidence: asked.evidence }, { note: PICTURES_NOTE, data: beside });
    if (turn.kind === "data") return { ...turn, pictures };
    // What else it names is not settled, and asking again would lose the pictures. Clark has the sentence and can ask.
    dropTargetQuestion(conversationId);
    return { kind: "data", note: PICTURES_NOTE, dataAtStart: () => JSON.stringify(beside), pointedAt: () => [], marks: NOTHING, pictures };
  }
  if (input.captures === "unsure") {
    const refs = filesOf(input.candidates ?? []);
    if (refs.length > 0) {
      askPictures(conversationId, { sentence: input.text, evidence: input.evidence, attachmentIds: refs.map(({ attachmentId }) => attachmentId) }, deps.now);
      return { kind: "say", ...whichPictures(deps.locale, input.text, refs), marks: NOTHING };
    }
  }
  // Pictures that could not be brought are no reason to drop what was said: Clark gets the sentence and why they are missing.
  const why = input.captures === "unsure" ? "failed" : input.captures;
  return meantBeside(services, deps, input, why ? { note: CAPTURES_NOTE, data: { picturesJustTaken: "not brought", why: captureRefusal(deps.locale, why) } } : undefined);
}

/** The things on the screen a sentence points at, with what is known about its pictures beside them. */
function meantBeside(services: Host, deps: GroundingDeps, input: MeantInput, beside: { note: string; data: Record<string, unknown> } | undefined): MeantTurn {
  const { conversationId, source } = input;
  const grounded = groundSentence(deps, input);
  // Nothing on the screen was meant: then it may be what was pointed at in an editor.
  const code = grounded.kind === "none" ? codeMeant(services.runtime, { conversationId, text: input.text, now: deps.now, locale: deps.locale }) : undefined;
  if (code !== undefined && "say" in code) return { kind: "say", say: code.say, marks: NOTHING };
  if (code !== undefined) {
    return { kind: "data", note: beside ? `${beside.note} ${CODE_NOTE}` : CODE_NOTE, dataAtStart: () => JSON.stringify({ ...beside?.data, code: code.data() }), pointedAt: code.references, marks: NOTHING };
  }
  if (grounded.kind === "none" && beside) return { kind: "data", note: beside.note, dataAtStart: () => JSON.stringify(beside.data), pointedAt: () => [], marks: NOTHING };
  if (grounded.kind === "none" || grounded.kind === "say") return grounded;
  const { marks } = grounded;
  if (grounded.kind === "data") {
    // Issued when a tool first asks, and the same ones however often it does: each is one thing that was pointed at.
    let things: readonly PointedThing[] | undefined;
    const pointedAt = () => (things ??= referencesTo(services.runtime, groundingDeps(services), { ...grounded, conversationId }));
    const about = grounded.request === null && asksForNothing(input.text) ? REMARK_NOTE : TARGETS_NOTE;
    return {
      kind: "data", pointedAt, marks,
      note: beside ? `${beside.note} ${about}` : about,
      dataAtStart: () => targetsForClark(groundingDeps(services), grounded, beside?.data),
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
  return decision.kind === "refused" ? { kind: "say", say: decision.say, marks: NOTHING } : { kind: "none" };
}
