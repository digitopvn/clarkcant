import { RecordError, type EvidenceRecord } from "../record.ts";
import { type Recordings } from "./script.ts";

/**
 * What a node made of each recording: the words it kept, when it answered, and what it changed.
 *
 * `pnpm evidence speech play` fills in what a machine can read off. Whether the request was carried out, and on the
 * right thing, is for the person who watched: those two stay null until somebody writes true or false.
 *
 * It holds what people said, so it stays beside the recordings and never goes into the repository.
 */
export const TURNS_VERSION = "clarkcant.speech-turns/1";

export interface Turn {
  take: string;
  /** The words the node went on with. Null when it kept nothing. */
  kept: string | null;
  /** From the end of speech to the first sound of the answer itself; a “one moment” does not count. */
  answerMs: number | null;
  /** From the end of speech to the first sound of the receipt. */
  receiptMs: number | null;
  /**
   * Code work, reviews and image requests the node's own tables hold for this recording ten seconds after the last one was
   * played. Anything else it did, or did later than that, is for the person to see.
   */
  effects: number | null;
  /** Written by the person who watched. */
  completed: boolean | null;
  wrongTarget: boolean | null;
  /** Why there is no answer or no time. */
  note?: string;
}

export interface TurnLog {
  version: typeof TURNS_VERSION;
  build: EvidenceRecord["build"];
  turns: Turn[];
}

type Fields = Record<string, unknown>;
const refuse = (message: string): never => {
  throw new RecordError(message);
};
// SAFETY: a non-null object that is not an array has string keys; every value is read as unknown.
const fields = (value: unknown, where: string): Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : refuse(`${where} is not an object`);

export function parseTurns(value: unknown, recordings: Recordings): TurnLog {
  const from = fields(value, "the turns");
  if (from.version !== TURNS_VERSION) refuse(`the turns are not ${TURNS_VERSION}`);
  const build = fields(from.build, "the build of the turns");
  if (typeof build.commit !== "string" || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u.test(build.commit)) refuse("the turns do not name the commit of the node that made them");
  const seen = new Set<string>();
  const turns = (Array.isArray(from.turns) ? from.turns : refuse("the turns are not a list")).map((entry: unknown): Turn => {
    const turn = fields(entry, "a turn");
    const take = typeof turn.take === "string" ? turn.take : refuse("a turn does not name its take");
    if (!recordings.takes.some(({ id }) => id === take)) refuse(`there is no take ${take}`);
    if (seen.has(take)) refuse(`the take ${take} was played twice; keep one turn`);
    seen.add(take);
    const amount = (name: string): number | null => {
      const given = turn[name] ?? null;
      return given === null || (typeof given === "number" && Number.isFinite(given) && given >= 0) ? given : refuse(`${take}: ${name} is not a number`);
    };
    const judged = (name: string): boolean | null => {
      const given = turn[name] ?? null;
      return given === null || typeof given === "boolean" ? given : refuse(`${take}: ${name} is true, false or null`);
    };
    return {
      take,
      kept: typeof turn.kept === "string" && turn.kept.trim() !== "" ? turn.kept : null,
      answerMs: amount("answerMs"), receiptMs: amount("receiptMs"), effects: amount("effects"),
      completed: judged("completed"), wrongTarget: judged("wrongTarget"),
      ...(typeof turn.note === "string" && turn.note !== "" ? { note: turn.note } : {}),
    };
  });
  return {
    version: TURNS_VERSION,
    build: { commit: build.commit as string, dirty: build.dirty === true, app: typeof build.app === "string" ? build.app : "unknown" },
    turns,
  };
}
