import type { VoiceProviderAdapter } from "@clarkcant/voice-adapters";

type ReadingOutcome = "completed" | "failed" | "interrupted";

/**
 * One approved text per connection. The microphone connection has no reliable
 * way to correlate returned PCM with an input. Never forward its audio here.
 */
export function createReplyReader(options: {
  create: () => VoiceProviderAdapter;
  sessionId: string;
  tokenProvider: () => Promise<string>;
  timeoutMs: number;
  play: (pcm: Uint8Array) => void;
  settled: (outcome: ReadingOutcome) => void;
}) {
  type Reading = { adapter: VoiceProviderAdapter; timer: NodeJS.Timeout };
  let active: Reading | undefined;
  function stop() {
    const reading = active;
    if (!reading) return;
    active = undefined;
    clearTimeout(reading.timer);
    return reading.adapter.disconnect().catch(() => undefined);
  }

  function read(text: string) {
    const adapter = options.create();
    const reading: Reading = { adapter, timer: setTimeout(() => finish("failed"), options.timeoutMs) };
    active = reading;
    let submitted = false;
    function finish(outcome: ReadingOutcome) {
      if (active !== reading) return;
      void stop();
      options.settled(outcome);
    }
    adapter.onStateChange((state) => {
      if (state === "ended" || state === "failed" || state === "reconnecting") finish("failed");
      if (state === "listening" && submitted && !adapter.pendingOutput) finish("completed");
    });
    adapter.onPlaybackInterrupted?.(() => finish("interrupted"));
    adapter.onAudio((pcm) => {
      if (active !== reading || !submitted || adapter.pendingOutput !== "speech") return;
      reading.timer.refresh();
      options.play(pcm);
    });
    void adapter.connect({ sessionId: options.sessionId, tokenProvider: options.tokenProvider }).then(() => {
      if (active !== reading) return;
      if (adapter.pendingOutput) return finish("failed");
      submitted = true;
      adapter.speak(text);
    }).catch(() => finish("failed"));
  }
  return { read, stop, busy: () => active !== undefined };
}
