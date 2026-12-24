import { type EvidenceRecord, RecordError } from "../record.ts";
import { type Take } from "./script.ts";
import { TURNS_VERSION, type Turn, type TurnLog } from "./turns.ts";

/**
 * Plays recordings to a node the way a microphone does, one at a time and no faster than they were spoken, and writes
 * down what came back. It answers no question and allows nothing: a request that needs the person waits, as it would.
 */
export interface PlayDeps {
  /** The address of the node, such as `http://127.0.0.1:7777`. */
  url: string;
  token: string;
  build: EvidenceRecord["build"];
  /** How many things the node has done in this conversation, read from its own tables. */
  effects?: (conversationId: string) => number;
  /** How long to wait for an answer after the recording ends. */
  waitMs?: number;
  /** How long after the last recording the effects are counted: work can start once the answer has been said. */
  settleMs?: number;
  /** Told as each recording ends, before the effects are counted. */
  played?: (turn: Turn, index: number) => void;
}

const FRAME_BYTES = 640;
const FRAME_MS = 20;
const SILENCE = Buffer.alloc(FRAME_BYTES);
type Listener = (frame: { payload: string | Buffer }) => void;

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

async function playOne(take: Take, pcm: Uint8Array, deps: PlayDeps): Promise<{ turn: Turn; conversationId: string }> {
  // The same marks the browser journeys use, fed from this socket instead of a page's.
  const { measureVoiceTurn, isFinalVoiceAnswer } = await import("../../../apps/web/e2e/voice-turn-timing.ts");
  const timing = measureVoiceTurn();
  const listeners: Record<"framesent" | "framereceived", Listener[]> = { framesent: [], framereceived: [] };
  timing.opening();
  timing.observe({ on: (event, listener) => void listeners[event].push(listener) });

  // Without a conversation the voice provider answers by itself and the node keeps nothing. Each recording gets its own,
  // so that no sentence is understood with the help of the one before it.
  const opened = await fetch(new URL("/conversations", deps.url), {
    method: "POST", headers: { authorization: `Bearer ${deps.token}`, "content-type": "application/json" }, body: JSON.stringify({ title: take.id }),
  }).catch(() => undefined);
  if (opened?.ok !== true) {
    throw new RecordError(`Nothing was played: the node ${opened === undefined ? "could not be reached" : `answered ${String(opened.status)} when asked for a conversation`}.`);
  }
  // SAFETY: the node's own answer; without an id the session is refused below.
  const { conversationId } = (await opened.json()) as { conversationId: string };

  const address = new URL("/voice", deps.url);
  address.protocol = address.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(address);
  socket.binaryType = "arraybuffer";
  const send = (payload: string | Buffer): void => {
    if (socket.readyState !== WebSocket.OPEN) return;
    for (const listener of listeners.framesent) listener({ payload });
    socket.send(payload);
  };
  let ready = false;
  let closed = false;
  let heard: string | null = null;
  let settledAt = 0;
  let answered = false;
  let failure: string | undefined;
  socket.addEventListener("open", () => send(JSON.stringify({ type: "auth", token: deps.token, conversationId })));
  socket.addEventListener("close", () => (closed = true));
  socket.addEventListener("error", () => (failure ??= "the node could not be reached"));
  socket.addEventListener("message", ({ data }: MessageEvent<string | ArrayBuffer>) => {
    const payload = typeof data === "string" ? data : Buffer.from(data);
    for (const listener of listeners.framereceived) listener({ payload });
    if (typeof payload !== "string") return;
    // SAFETY: read field by field as unknown.
    const frame = JSON.parse(payload) as Record<string, unknown>;
    if (frame.type === "ready") ready = true;
    // A person can pause and go on; what the node kept is all of it.
    if (frame.type === "transcript" && frame.role === "user" && frame.final === true && typeof frame.text === "string") {
      heard = [heard, frame.text].filter(Boolean).join(" ");
      settledAt ||= performance.now();
    }
    if (isFinalVoiceAnswer(frame)) answered = true;
    if (frame.type === "denied" || frame.type === "error") failure ??= `the node answered ${String(frame.code)}`;
  });
  const until = async (done: () => boolean, ms: number): Promise<boolean> => {
    const deadline = performance.now() + ms;
    while (!done() && !closed && performance.now() < deadline) await wait(FRAME_MS / 2);
    return done();
  };

  try {
    if (!(await until(() => ready || failure !== undefined, 15_000)) || !ready) {
      throw new RecordError(`Nothing was played: ${failure ?? "the node did not open a voice session"}.`);
    }
    // Paced by the clock, not by the last wait, so a late timer does not stretch the speech.
    const started = performance.now();
    let frame = 0;
    const keepPace = async (payload: Buffer): Promise<void> => {
      send(payload);
      frame += 1;
      await wait(Math.max(0, started + frame * FRAME_MS - performance.now()));
    };
    for (let at = 0; at < pcm.byteLength && !closed; at += FRAME_BYTES) await keepPace(Buffer.from(pcm.subarray(at, at + FRAME_BYTES)));
    // A recogniser ends a sentence on the quiet after it.
    const deadline = performance.now() + (deps.waitMs ?? 60_000);
    while (heard === null && failure === undefined && !closed && performance.now() < deadline) await keepPace(SILENCE);
    await until(() => (answered && timing.marks().firstReturn > 0) || failure !== undefined, Math.max(0, deadline - performance.now()));
  } finally {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "end" }));
    await until(() => closed, 2_000);
    socket.close();
  }

  const { inputEnd, acknowledgement, finalReply, firstReturn, requests, replies } = timing.marks();
  const after = (at: number): number | null => (inputEnd > 0 && at >= inputEnd ? Math.round(at - inputEnd) : null);
  // There is a time only when one request was followed by one answer, and the sound heard is that answer's: otherwise
  // the end of one sentence could be paired with the reply to another.
  const untimed = failure ?? (heard === null ? "the node kept no words"
    : settledAt < inputEnd ? "the node took the sentence for finished while it was still being said"
    : requests !== 1 || replies > 1 ? "more than one request or answer, so it was not timed"
    : replies === 0 || firstReturn < finalReply ? "no spoken answer in time" : undefined);
  const turn: Turn = {
    take: take.id, kept: heard, answerMs: untimed === undefined ? after(firstReturn) : null, receiptMs: untimed === undefined ? after(acknowledgement) : null,
    effects: null, completed: null, wrongTarget: null, ...(untimed === undefined ? {} : { note: untimed }),
  };
  return { turn, conversationId };
}

export async function playTakes(takes: readonly { take: Take; pcm: Uint8Array }[], deps: PlayDeps): Promise<TurnLog> {
  const played: Awaited<ReturnType<typeof playOne>>[] = [];
  for (const { take, pcm } of takes) {
    const one = await playOne(take, pcm, deps);
    played.push(one);
    deps.played?.(one.turn, played.length);
  }
  const { effects } = deps;
  if (effects !== undefined) await wait(deps.settleMs ?? 10_000);
  // By conversation, and only now: what started late still belongs to the recording that asked for it.
  const turns = played.map(({ turn, conversationId }) => ({ ...turn, effects: effects?.(conversationId) ?? null }));
  return { version: TURNS_VERSION, build: deps.build, turns };
}
