import type { VoiceActivity } from "./provider.ts";

/**
 * The Gemini Live wire, in one file.
 *
 * Everything that knows the provider's message shapes lives here, so the rest of the system
 * deals in normalised events and a provider change is a change to this file rather than a hunt
 * through the codebase. The shapes below were established by probing the real endpoint rather
 * than by reading the reference, and the places where reality disagreed with the reference are
 * called out where they bite.
 *
 * One rule is enforced by construction rather than by convention: **no credential ever travels
 * in a message body.** The key belongs in the socket URL's query parameter and nowhere else, and
 * `containsCredential` exists so a test can assert that against every shape this module builds
 * instead of a reviewer taking it on trust.
 */

/** The Live endpoint. The key is appended by the adapter, never by a caller. */
export const GEMINI_LIVE_ENDPOINT =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

/** Verified on BidiGenerateContent. An explicit model always wins, including on reconnect. */
export const DEFAULT_LIVE_MODEL = "gemini-live-1";

/** What the provider accepts as input: raw PCM16, 16 kHz, mono, little-endian. */
export const LIVE_INPUT_MIME = "audio/pcm;rate=16000";
export const LIVE_INPUT_SAMPLE_RATE_HZ = 16000;

/**
 * What the provider returns. Measured at 24 kHz, and deliberately not assumed to equal the input
 * rate: playback at the wrong rate is audible at once and reads as the model sounding wrong
 * rather than as a buffer being wrong.
 */
export const LIVE_OUTPUT_SAMPLE_RATE_HZ = 24000;

/**
 * How long a silence has to run before the provider treats a spoken turn as finished.
 *
 * Measured against the real endpoint rather than chosen for taste: without a value here the provider began activity
 * and never ended it, and the session answered nothing at all. See the note where it is used.
 */
export const SILENCE_BEFORE_TURN_END_MS = 400;

export type VoiceRole = "user" | "assistant" | "system";

const USAGE_FIELDS = ["promptTokenCount", "responseTokenCount", "totalTokenCount"] as const;
/** Counts from one Live frame. The provider may omit fields or report a different total. */
export type GeminiLiveUsage = Partial<Record<typeof USAGE_FIELDS[number], number>>;

/**
 * One provider message can carry several things at once — audio parts, a transcription update,
 * and the end of a turn — so parsing returns a list. Collapsing to a single event would silently
 * drop whichever arrived second.
 */
export type LiveEvent =
  | { kind: "ready" }
  | { kind: "voiceActivity"; activity: VoiceActivity }
  | { kind: "audio"; pcm16: Uint8Array; sampleRateHz: number }
  | { kind: "transcript"; role: VoiceRole; text: string; final: boolean }
  | { kind: "turnComplete" }
  | { kind: "interrupted" }
  | { kind: "waitingForInput" }
  | { kind: "goAway"; timeLeftMs: number }
  | { kind: "providerError"; message: string }
  | { kind: "unrecognised"; keys: string[] };

export interface LiveSetupOptions {
  /** Model id without the `models/` prefix. */
  model?: string;
  /** System instruction, as plain text. */
  systemInstruction?: string;
  /**
   * The voice to speak in, as the provider names it.
   *
   * A name the provider does not know is not validated here: this module builds the message, and the
   * provider is the authority on what it accepts. A wrong name fails loudly at connect rather than being
   * silently replaced by a default, which is the failure mode worth having — a session that speaks in the
   * wrong voice is harder to notice than one that does not start.
   */
  voiceName?: string;
}

/**
 * The first message on a session.
 *
 * Three details are deliberate:
 *
 * - `responseModalities: ["AUDIO"]` because this is a voice surface. A session configured for
 *   text answers in text, and the surface then looks broken rather than misconfigured.
 * - Both transcription configs are on, because the contract's intent routing consumes a
 *   transcript, and a transcript produced anywhere else would be a second, less accurate source.
 * - Omit the thinking level to use fast turns on Gemini Live 1 and Gemini 4 Live.
 *
 * Automatic activity detection is left at its default, which is the measured-good configuration:
 * turn boundaries are the provider's job and the client streams continuously.
 */
export function buildSetupMessage(options: LiveSetupOptions = {}): Record<string, unknown> {
  const setup: Record<string, unknown> = {
    model: `models/${options.model ?? DEFAULT_LIVE_MODEL}`,
    generationConfig: {
      responseModalities: ["AUDIO"],
      /*
       * The chosen voice, in the shape the provider documents: a speech config whose prebuilt voice config
       * names it. Built only when a voice was chosen, so a session with no preference sends exactly the
       * message it always did rather than one naming a default this application picked.
       */
      ...(options.voiceName === undefined || options.voiceName.trim() === ""
        ? {}
        : {
            speechConfig: {
              voiceConfig: { prebuiltVoiceConfig: { voiceName: options.voiceName } },
            },
          }),
    },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    /*
     * The silence run that ends a turn.
     *
     * Without it the provider starts activity and never ends it. On this endpoint, with this model, a session that
     * streamed real speech answered exactly two messages and then nothing — no input transcription, no reply — for as
     * long as the audio continued, and it looked live the whole time. Measured against the real endpoint: 2 messages
     * without this field, 65 with it.
     *
     * Of the fields `automaticActivityDetection` offers, only this one changed anything. The start and end sensitivity
     * hints made no difference on their own, and a setting that does not change behaviour is one nobody can justify
     * later.
     */
    realtimeInputConfig: {
      automaticActivityDetection: {
        silenceDurationMs: SILENCE_BEFORE_TURN_END_MS,
      },
    },
  };
  if (options.systemInstruction !== undefined) {
    setup["systemInstruction"] = { parts: [{ text: options.systemInstruction }] };
  }
  return { setup };
}

/**
 * One chunk of microphone audio.
 *
 * The sample rate travels inside the MIME type because that is where the provider reads it, and
 * a mismatch is silently transcribed wrongly rather than rejected.
 */
export function buildAudioMessage(pcm16: Uint8Array): Record<string, unknown> {
  return { realtimeInput: { audio: { data: encodeBase64(pcm16), mimeType: LIVE_INPUT_MIME } } };
}

/**
 * A text turn.
 *
 * Two callers, for two reasons. Tests and scripted sessions use it to open a conversation without a
 * microphone, and the adapter itself uses it to read the agent's reply out loud: the session's voice
 * is the provider's, the words are not.
 */
export function buildTextMessage(text: string): Record<string, unknown> {
  return { clientContent: { turns: [{ role: "user", parts: [{ text }] }], turnComplete: true } };
}

/** Parse the `rate` out of a MIME type like `audio/pcm;rate=24000`. */
export function sampleRateFromMime(mimeType: string | undefined): number {
  const rate = /rate=(\d+)/.exec(mimeType ?? "")?.[1];
  return rate === undefined ? LIVE_OUTPUT_SAMPLE_RATE_HZ : Number.parseInt(rate, 10);
}

/** Gemini reports activity as a duration from the start of the input audio stream. */
export function parseVoiceActivity(value: unknown): VoiceActivity {
  const activity = asRecord(value);
  const type = activity?.["type"];
  if (type !== "ACTIVITY_START" && type !== "ACTIVITY_END") return { kind: "invalid" };

  const duration = /^(\d+)(?:\.(\d{1,9}))?s$/u.exec(asString(activity?.["audioOffset"]) ?? "");
  if (duration === null) return { kind: "invalid" };
  // Round just the fractional second to avoid losing precision at a half-sample boundary.
  const nanos = Number((duration[2] ?? "").padEnd(9, "0"));
  const sample = Number(duration[1]) * LIVE_INPUT_SAMPLE_RATE_HZ + Math.round((nanos * LIVE_INPUT_SAMPLE_RATE_HZ) / 1e9);
  if (!Number.isSafeInteger(sample)) return { kind: "invalid" };
  return { kind: type === "ACTIVITY_START" ? "start" : "end", sample };
}

/** Bidi GoAway.timeLeft is a protobuf duration. An overflowing Node timer would fire after 1 ms. */
function goAwayDelay(value: unknown): number | undefined {
  const timeLeft = asString(asRecord(value)?.["timeLeft"]);
  const duration = /^(\d{1,7})(?:\.(\d{1,9}))?s$/u.exec(timeLeft ?? "");
  if (!duration) return undefined;
  const nanos = Number((duration[2] ?? "").padEnd(9, "0"));
  const ms = Number(duration[1]) * 1000 + Math.ceil(nanos / 1e6);
  return ms <= 2_147_483_647 ? ms : undefined;
}

/**
 * Turn one raw provider frame into zero or more normalised events.
 *
 * A frame that cannot be understood yields `unrecognised` with its top-level keys rather than
 * being dropped, because a provider that starts sending a new field should show up in the log:
 * that is the difference between noticing an upgrade and living through an outage.
 */
export function parseServerMessage(raw: string, onUsage?: (usage: GeminiLiveUsage) => void): LiveEvent[] {
  const frame = parseFrame(raw);
  if (frame === undefined) return [{ kind: "unrecognised", keys: ["unparseable"] }];

  const metadata = onUsage && asRecord(frame["usageMetadata"]);
  if (onUsage && metadata) {
    const usage: GeminiLiveUsage = {};
    for (const key of USAGE_FIELDS) {
      const count = metadata[key];
      if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) usage[key] = count;
    }
    if (Object.keys(usage).length) onUsage(usage);
  }

  const failure = asRecord(frame["error"]);
  if (failure !== undefined) {
    return [{ kind: "providerError", message: asString(failure["message"]) ?? JSON.stringify(failure) }];
  }

  const events: LiveEvent[] = [];
  if (frame["setupComplete"] !== undefined) events.push({ kind: "ready" });
  if (frame["voiceActivity"] !== undefined) {
    events.push({ kind: "voiceActivity", activity: parseVoiceActivity(frame["voiceActivity"]) });
  }

  const server = asRecord(frame["serverContent"]);
  if (server !== undefined) {
    events.push(...audioFrom(server), ...transcriptsFrom(server));
    if (server["interrupted"] === true) events.push({ kind: "interrupted" });
    if (server["waitingForInput"] === true) events.push({ kind: "waitingForInput" });
    if (server["turnComplete"] === true) events.push({ kind: "turnComplete" });
  }
  // A notice does not end a turn. Preserve any real final or PCM in the same frame.
  if (frame["goAway"] !== undefined) {
    const timeLeftMs = goAwayDelay(frame["goAway"]);
    if (timeLeftMs !== undefined) events.push({ kind: "goAway", timeLeftMs });
  }

  if (events.length === 0) {
    // These two are understood and simply not events we act on. Everything else is reported, so
    // a new field is noticed rather than assumed harmless.
    const silent = ["sessionResumptionUpdate", "usageMetadata"];
    const unknown = Object.keys(frame).filter((key) => !silent.includes(key));
    if (unknown.length > 0) events.push({ kind: "unrecognised", keys: unknown });
  }

  return events;
}

/** Audio parts of a model turn, decoded and with their rate made explicit. */
function audioFrom(server: Record<string, unknown>): LiveEvent[] {
  const turn = asRecord(server["modelTurn"]);
  const parts = turn?.["parts"];
  if (!Array.isArray(parts)) return [];

  const events: LiveEvent[] = [];
  for (const part of parts) {
    const inline = asRecord(asRecord(part)?.["inlineData"]);
    const data = asString(inline?.["data"]);
    if (inline === undefined || data === undefined) continue;
    events.push({
      kind: "audio",
      pcm16: decodeBase64(data),
      sampleRateHz: sampleRateFromMime(asString(inline["mimeType"])),
    });
  }
  return events;
}

/**
 * Transcription fields of a server message.
 *
 * Only committed input belongs in the append-only fragment stream. An interim hypothesis
 * replaces prior guesses and cannot be made final by silence, interruption or a turn boundary.
 * The dedicated recognizer has its own replacing interim channel.
 */
function transcriptsFrom(server: Record<string, unknown>): LiveEvent[] {
  const fields: Array<[string, VoiceRole]> = [
    ["inputTranscription", "user"],
    ["outputTranscription", "assistant"],
  ];

  const events: LiveEvent[] = [];
  for (const [field, role] of fields) {
    const record = asRecord(server[field]);
    const text = asString(record?.["text"]);
    if (!text && record?.["finished"] !== true) continue;
    // `finished` is the provider saying this utterance is whole. It is the only end-of-utterance signal
    // that does not depend on the model producing a turn: a session whose model has been told to stay
    // quiet still finishes transcribing, while a boundary read from the model's turn never arrives - and
    // that is exactly how a sentence was heard and then lost.
    events.push({ kind: "transcript", role, text: text ?? "", final: record?.["finished"] === true });
  }
  return events;
}

/**
 * Whether a message body contains the credential.
 *
 * A property for a test to assert, not a runtime guard: it turns "the key never travels in a
 * message" into something checked against every shape this module can build.
 */
export function containsCredential(message: unknown, credential: string): boolean {
  return credential !== "" && JSON.stringify(message).includes(credential);
}

/**
 * Decode one frame to a record, or nothing.
 *
 * This is the boundary: it is the only place in the module that touches untyped parsed JSON, and
 * it returns a named shape so nothing downstream has to handle `unknown`.
 */
export function parseFrame(raw: string): Record<string, unknown> | undefined {
  try {
    return asRecord(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

/**
 * Narrow to a record, which is what every step of parsing JSON needs.
 *
 * The `typeof` checks here are the I/O boundary itself rather than a check that belongs
 * elsewhere: this function is where an untyped frame becomes a shape the rest of the module can
 * read, and it is deliberately the only place that touches raw parsed JSON.
 */
export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Feature-detect a global rather than branching on the environment: this module is loaded by the
 * node, and `Buffer` is the fast path there, but reading it off `globalThis` keeps the module
 * usable somewhere `Buffer` does not exist instead of throwing a ReferenceError.
 */
function nodeBuffer(): typeof Buffer | undefined {
  return (globalThis as { Buffer?: typeof Buffer }).Buffer;
}

function decodeBase64(text: string): Uint8Array {
  const buffer = nodeBuffer();
  if (buffer !== undefined) return new Uint8Array(buffer.from(text, "base64"));
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function encodeBase64(bytes: Uint8Array): string {
  const buffer = nodeBuffer();
  if (buffer !== undefined) return buffer.from(bytes).toString("base64");
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
