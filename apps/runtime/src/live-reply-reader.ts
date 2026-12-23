import type { VoiceProviderAdapter } from "@clarkcant/voice-adapters";

type ReadingOutcome = "completed" | "failed" | "interrupted";
const PREPARATION_MS = 5_000;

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
  type Reading = {
    adapter: VoiceProviderAdapter;
    timer: NodeJS.Timeout;
    expiresAt: number;
    text: string | undefined;
    claim: (text: string) => void;
  };
  let active: Reading | undefined;
  function stop() {
    const reading = active;
    if (!reading) return;
    active = undefined;
    clearTimeout(reading.timer);
    return reading.adapter.disconnect().catch(() => undefined);
  }

  function open(text?: string) {
    const adapter = options.create();
    const timeout = () => finish("failed");
    const reading: Reading = {
      adapter, text,
      expiresAt: performance.now() + PREPARATION_MS,
      timer: setTimeout(timeout, text === undefined ? PREPARATION_MS : options.timeoutMs),
      claim(approved) {
        reading.text = approved;
        clearTimeout(reading.timer);
        reading.timer = setTimeout(timeout, options.timeoutMs);
        submit();
      },
    };
    active = reading;
    let ready = false;
    let submitted = false;
    let hasSamples = false;
    function finish(outcome: ReadingOutcome) {
      if (active !== reading) return;
      void stop();
      if (reading.text !== undefined) options.settled(outcome);
    }
    function submit() {
      if (active !== reading || !ready || submitted || reading.text === undefined) return;
      if (adapter.pendingOutput) return finish("failed");
      submitted = true;
      adapter.speak(reading.text);
    }
    adapter.onStateChange((state) => {
      if (state === "ended" || state === "failed" || state === "reconnecting") finish("failed");
      // A provider can finish the output transcript without returning any speech.
      if (state === "listening" && submitted && !adapter.pendingOutput) finish(hasSamples ? "completed" : "failed");
    });
    adapter.onPlaybackInterrupted?.(() => finish("interrupted"));
    adapter.onAudio((pcm) => {
      if (active !== reading) return;
      // Unsolicited audio means this connection cannot isolate a future reply.
      if (!submitted) return finish("failed");
      if (adapter.pendingOutput !== "speech" || pcm.byteLength < 2) return;
      hasSamples = true;
      reading.timer.refresh();
      // Each frame is decoded separately by the client. Drop a dangling half-sample.
      options.play(pcm.byteLength % 2 === 0 ? pcm : pcm.subarray(0, -1));
    });
    void adapter.connect({ sessionId: options.sessionId, tokenProvider: options.tokenProvider }).then(() => {
      ready = true;
      submit();
    }).catch(() => finish("failed"));
  }

  function prepare() {
    if (active) return;
    try {
      open();
    } catch {
      void stop();
    }
  }
  const busy = () => active?.text !== undefined;
  function discardPreparation() {
    if (!busy()) return stop();
    return undefined;
  }
  function read(text: string) {
    if (busy()) return;
    // A delayed timer must not extend the lifetime of an unused connection.
    if (active && performance.now() >= active.expiresAt) void stop();
    if (active) active.claim(text);
    else open(text);
  }
  return { prepare, discardPreparation, read, stop, busy };
}
