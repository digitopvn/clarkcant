import { type VoiceCapabilities, VOICE_PREVIEW_MAX_BYTES, nowInstant } from "@clarkcant/contracts";
import { readRegisteredPreference } from "@clarkcant/core";
import type { VoiceProviderAdapter } from "@clarkcant/voice-adapters";

import type { SpeechLocale } from "./application/action-speech.ts";
import { createReplyReader } from "./live-reply-reader.ts";
import type { NodeServices } from "./services.ts";

/** Null selects the provider default. An unavailable choice stays saved until the person replaces it. */
export function selectedVoice({ db, identity }: NodeServices["runtime"], capabilities: VoiceCapabilities): string | null | undefined {
  if (!capabilities.supportsVoiceSelection) return null;
  try {
    const name = readRegisteredPreference({ db, now: nowInstant }, {
      principalId: identity.ownerPrincipalId, key: "voice.voiceName",
    })?.value;
    return name === null ? null : capabilities.voices.find(({ id }) => id === name)?.id;
  } catch {
    // A failed read must not silently substitute a voice or leave the node's only voice slot held.
    return undefined;
  }
}

/** Only complete, finite readings leave the node. The browser cannot supply the text. */
export function readVoicePreview(input: {
  create: () => VoiceProviderAdapter;
  sessionId: string;
  tokenProvider: () => Promise<string>;
  locale: SpeechLocale;
  signal: AbortSignal;
}): Promise<Buffer | undefined> {
  const { create, sessionId, tokenProvider, locale, signal } = input;
  return new Promise((resolve) => {
    const frames: Uint8Array[] = [];
    let bytes = 0;
    const timeoutMs = 15_000;
    const reader = createReplyReader({
      create, sessionId, tokenProvider, timeoutMs,
      play: (pcm) => {
        bytes += pcm.byteLength;
        if (bytes > VOICE_PREVIEW_MAX_BYTES) return cancel();
        frames.push(pcm);
      },
      settled: (outcome) => finish(outcome === "completed" ? Buffer.concat(frames, bytes) : undefined),
    });
    function finish(sample?: Buffer) {
      clearTimeout(deadline);
      signal.removeEventListener("abort", cancel);
      void reader.stop();
      resolve(sample);
    }
    function cancel() { finish(); }
    // The reader refreshes its idle timer on each frame. Also cap total wait time.
    const deadline = setTimeout(cancel, timeoutMs);
    if (signal.aborted) return cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      reader.read(locale === "en" ? "Hi, I'm Clark. How can I help you today?" : "Chào bạn, mình là Clark. Hôm nay mình giúp gì được cho bạn?");
    } catch {
      cancel();
    }
  });
}
