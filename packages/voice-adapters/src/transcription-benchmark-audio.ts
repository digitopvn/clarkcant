import { setTimeout as delay } from "node:timers/promises";

import type { RecognizedUtterance, VoiceState, VoiceTranscriptFragment } from "@clarkcant/contracts";

import { GeminiLiveAdapter, globalSocketFactory } from "./gemini-live.ts";
import { GEMINI_TRANSCRIBE_LIVE_MODEL, GeminiTranscribeLiveAdapter } from "./gemini-transcribe.ts";
import { DEFAULT_LIVE_MODEL } from "./protocol.ts";
import type { VoiceActivity } from "./provider.ts";
import { type BenchmarkCorpus, corpusContext } from "./transcription-benchmark.ts";

const PCM_BYTES_PER_SECOND = 32_000;
const QUIET_MS = 1_500;
const TIMEOUT_MS = 15_000;

class RecordingFailure extends Error {}

/** Dedicated interims are replacements. Conversational input arrives in deltas, sometimes closed by an empty marker. */
export class RecordingTranscript {
  #text = "";
  #partial: string | undefined;
  #lastFinalAt: number | undefined;
  #failed = false;
  #pendingStarts = 0;

  activity(event: VoiceActivity): void {
    // A correction can start before its first text arrives. An activity end is not a transcript.
    if (event.kind === "invalid") this.#failed = true;
    if (event.kind === "start") this.#pendingStarts += 1;
  }

  state(state: VoiceState): void {
    if (state === "failed" || state === "ended" || state === "reconnecting") this.#failed = true;
  }

  utterance(value: Pick<RecognizedUtterance, "isFinal" | "settledBy" | "text">, at: number): void {
    if (!value.isFinal) {
      this.#partial = value.text;
      return;
    }
    if (value.settledBy !== "provider") this.#failed = true;
    this.#finish(value.text, at);
  }

  fragment(value: Pick<VoiceTranscriptFragment, "role" | "isFinal" | "text">, at: number): void {
    if (value.role !== "user") return;
    this.#partial = (this.#partial ?? "") + value.text;
    if (value.isFinal) this.#finish(this.#partial, at);
  }

  #finish(text: string, at: number): void {
    if (!text.trim()) this.#failed = true;
    this.#text = (this.#text + " " + text.trim()).trim();
    // A delayed final can precede the transcript of a correction already detected in the audio.
    if (this.#pendingStarts > 0) this.#pendingStarts -= 1;
    this.#lastFinalAt = at;
    this.#partial = undefined;
  }

  checkSession(): void {
    if (this.#failed) throw new RecordingFailure("recording interrupted or missing a provider final");
  }

  result(audioEnd: number, streamEnd: number, now: number): { text: string; finalizeMs: number } | undefined {
    this.checkSession();
    const deadline = streamEnd + TIMEOUT_MS;
    const complete = this.#pendingStarts === 0 && this.#partial === undefined;
    if (complete && this.#lastFinalAt !== undefined && Math.min(now, deadline) - Math.max(this.#lastFinalAt, streamEnd) >= QUIET_MS) {
      return { text: this.#text, finalizeMs: Math.max(0, this.#lastFinalAt - audioEnd) };
    }
    if (now >= deadline) throw new RecordingFailure("timed out waiting for a complete provider transcript");
    return undefined;
  }
}

function dedicated(model: string) {
  return {
    model,
    create: (turn: RecordingTranscript) => new GeminiTranscribeLiveAdapter({
      model,
      // Replaying an interrupted stream would change the latency and could settle a partial at session end.
      maxReopens: 0,
      createSocket: (url) => {
        const socket = globalSocketFactory(url);
        socket.onError(() => turn.state("failed"));
        return socket;
      },
    }),
  };
}

export const AUDIO_RECOGNIZERS: Record<string, {
  model: string;
  create: (turn: RecordingTranscript) => GeminiTranscribeLiveAdapter | GeminiLiveAdapter;
}> = {
  "gemini-transcribe-live": dedicated(GEMINI_TRANSCRIBE_LIVE_MODEL),
  "gemini-transcribe-live-1": dedicated("gemini-transcribe-live-1"),
  "gemini-live": {
    model: DEFAULT_LIVE_MODEL,
    create: (turn) => new GeminiLiveAdapter({
      systemInstruction: "Stay silent. Do not answer.",
      onInferredInputFinal: () => turn.state("failed"),
    }),
  },
};

export async function recognizeRecording(id: string, pcm: Uint8Array, apiKey: string, corpus: BenchmarkCorpus) {
  const turn = new RecordingTranscript();
  const adapter = AUDIO_RECOGNIZERS[id]!.create(turn);
  adapter.onStateChange((state) => turn.state(state));
  adapter.onVoiceActivity((event) => turn.activity(event));
  const session = { sessionId: "bench", tokenProvider: async () => apiKey };
  const send = (frame: Uint8Array) => {
    turn.checkSession();
    adapter.sendAudio(frame);
    if (adapter.audioFrameCounts.dropped) throw new RecordingFailure("recognizer dropped audio");
  };
  try {
    if (adapter instanceof GeminiTranscribeLiveAdapter) {
      adapter.onUtterance((value) => turn.utterance(value, performance.now()));
      await adapter.start({ ...session, context: corpusContext(corpus) });
    } else {
      adapter.onTranscript((value) => turn.fragment(value, performance.now()));
      const timeout = setTimeout(() => void adapter.disconnect(), TIMEOUT_MS);
      try {
        await adapter.connect(session);
      } finally {
        clearTimeout(timeout);
      }
    }
    const audioEnd = await streamRealtime(pcm, send);
    // Only conversational Live needs an extra second of silence for turn detection. Exclude it from the audio length.
    let streamEnd = audioEnd;
    if (adapter instanceof GeminiTranscribeLiveAdapter) adapter.endAudio();
    else streamEnd = await streamRealtime(new Uint8Array(PCM_BYTES_PER_SECOND), send);
    for (;;) {
      const result = turn.result(audioEnd, streamEnd, performance.now());
      if (result !== undefined) return result;
      await delay(100);
    }
  } catch (cause) {
    // A transport error can include the socket URL or provider text.
    if (cause instanceof RecordingFailure) throw cause;
    throw new RecordingFailure("recognizer setup or audio transport failed");
  } finally {
    if (adapter instanceof GeminiTranscribeLiveAdapter) await adapter.stop();
    else await adapter.disconnect();
  }
}

/** Send PCM at microphone speed in 100 ms frames, including a short last frame. */
async function streamRealtime(pcm: Uint8Array, send: (frame: Uint8Array) => void): Promise<number> {
  const size = PCM_BYTES_PER_SECOND / 10;
  for (let at = 0; at < pcm.byteLength; at += size) {
    const frame = pcm.subarray(at, at + size);
    send(frame);
    await delay(1000 * frame.byteLength / PCM_BYTES_PER_SECOND);
  }
  return performance.now();
}
