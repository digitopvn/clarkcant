import { VOICE_PREVIEW_MAX_BYTES, voicePreviewSchema } from "@clarkcant/contracts";

import { voicePlaybackBuffer, voiceSocketUrl } from "./voice-session.ts";

/** Playback only. A preview never starts a voice session's capture pipeline. */
export async function playVoicePreview(input: {
  nodeBaseUrl: string;
  token: string;
  voiceName: string | null;
  signal: AbortSignal;
  onPlaying: () => void;
}): Promise<void> {
  const preview = voicePreviewSchema.parse({ version: 1, voiceName: input.voiceName });
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(28_000)]);
  signal.throwIfAborted();
  const context = new AudioContext();
  let socket: WebSocket | undefined;
  let source: AudioBufferSourceNode | undefined;
  let abort: (() => void) | undefined;
  try {
    // Start audio during the button press. Resuming after the handshake can lose the user gesture.
    await new Promise<void>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      const ready = context.resume();
      void ready.catch(reject);
      const connection = new WebSocket(voiceSocketUrl(input.nodeBaseUrl));
      socket = connection;
      connection.binaryType = "arraybuffer";
      connection.onopen = () => {
        if (!signal.aborted) connection.send(JSON.stringify({ type: "auth", token: input.token, voicePreview: preview }));
      };
      let received = false;
      const failed = () => reject(new Error("VOICE_PREVIEW_FAILED"));
      connection.onclose = connection.onerror = () => {
        if (!received) failed();
      };
      connection.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (signal.aborted || received) return;
        if (typeof data === "string") {
          try {
            const response = JSON.parse(data) as { type?: string; code?: string };
            if (response.type === "denied") return reject(new Error(response.code));
          } catch {
            // Never echo transport text or diagnostics into Settings.
          }
          return failed();
        }
        if (!(data instanceof ArrayBuffer) || !data.byteLength || data.byteLength % 2 || data.byteLength > VOICE_PREVIEW_MAX_BYTES) {
          return failed();
        }
        received = true;
        void ready.then(() => {
          signal.throwIfAborted();
          source = context.createBufferSource();
          source.buffer = voicePlaybackBuffer(context, new Int16Array(data));
          source.connect(context.destination);
          source.onended = () => resolve();
          source.start();
          input.onPlaying();
        }).catch(reject);
      };
    });
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
    socket?.close();
    source?.disconnect();
    await context.close().catch(() => undefined);
  }
}
