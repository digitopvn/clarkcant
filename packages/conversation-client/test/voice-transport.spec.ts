import { describe, expect, it, vi } from "vitest";
import { VOICE_PROGRESS_VERSION, type WebsiteEditOutcome, type WebsiteShotEdit, websiteReviewSchema } from "@clarkcant/contracts";

import { GatewayClient } from "../src/api.ts";
import { CATALOGS } from "../src/i18n/messages.ts";
import { createMediaFocus } from "../src/media-focus.ts";
import type { StartVoiceSessionOptions, VoiceSession, VoiceSessionEvents } from "../src/voice-session.ts";

/**
 * T68: mute and end stop capture on the real transport.
 *
 * The client is the side that holds the microphone, so this is where "mute" and "end" either stop the track or do
 * not. The other two halves are asserted where they belong: the node's half - the frames arriving and the adapter
 * being told - in `apps/runtime/test/voice-gateway.spec.ts`, and the same path against a real socket in
 * `apps/web/e2e/voice.spec.ts`. What was missing was this one, and it is the one that fails if the client keeps
 * sending audio while muted or leaves the microphone open after the session ends.
 */

/** The session reads this off the global, so it has to exist before the module is exercised. */
(globalThis as { WebSocket?: unknown }).WebSocket = { OPEN: 1 };

/** The harness connects the worklet port to the session when the microphone source connects. */
(globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = class {
  port = { onmessage: null as unknown };
  connect(): { connect: (destination: unknown) => void } {
    return { connect: () => undefined };
  }
  disconnect(): void {
    return undefined;
  }
};

interface Frame {
  readonly type?: string;
  readonly muted?: boolean;
}

/**
 * A socket, an audio context and a microphone, each reduced to what the session touches.
 *
 * The socket opens as soon as somebody listens for it and answers the frames this test is about, which is what a
 * node does - and it means `end` does not sit through its two-second fallback waiting for an acknowledgement that
 * a stub never sends.
 */
function harness(attachmentSelectionVersion?: number, {
  autoEnd = true, playbackVersion, progressVersion, attachmentPickVersion, websiteReviewVersion, websiteEditVersion, projectSelectionVersion,
  sampleRate = 16000, autoEchoPicks = true, photoEditVersion, photoRemovalVersion, photoEditsVersion, willRecord = false, turnSceneVersion, trayVersion,
}: {
  trayVersion?: number;
  turnSceneVersion?: number;
  autoEnd?: boolean;
  playbackVersion?: number;
  progressVersion?: number;
  attachmentPickVersion?: number | undefined;
  websiteReviewVersion?: number | undefined;
  websiteEditVersion?: number | undefined;
  projectSelectionVersion?: number | undefined;
  photoEditVersion?: number | undefined;
  photoRemovalVersion?: number | undefined;
  photoEditsVersion?: number | undefined;
  willRecord?: boolean;
  sampleRate?: number;
  autoEchoPicks?: boolean;
} = {}): {
  sent: Frame[];
  tracks: { enabled: boolean; stopped: number; stop(): void; onended?: () => void; onmute?: () => void }[];
  deliver: (data: string | ArrayBuffer | Blob) => void;
  disconnect: (event: "close" | "error") => void;
  sources: { startAt: number; stopped: boolean }[];
  finishSource: (index: number) => void;
  capture: (frame: Float32Array) => void;
  echoPick: () => void;
  audioSent: Int16Array[];
  socket: unknown;
  context: unknown;
  contextClosed: () => boolean;
} {
  const sent: Frame[] = [];
  const sources: { startAt: number; stopped: boolean }[] = [];
  const finishes: (() => void)[] = [];
  const audioSent: Int16Array[] = [];
  let capture: AudioWorkletNode | undefined;
  const markers: { pick: number }[] = [];
  const echoPick = (): void => {
    const marker = markers.shift();
    if (!marker) throw new Error("No pending pick marker");
    capture?.port.onmessage?.(new MessageEvent("message", { data: marker }));
  };
  const tracks = [
    {
      enabled: true,
      readyState: "live",
      stopped: 0,
      stop(): void {
        this.stopped += 1;
      },
    },
  ];
  let closed = false;
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const emit = (type: string, event: unknown): void => {
    for (const listener of listeners.get(type) ?? []) listener(event);
  };

  const socket = {
    readyState: 1,
    send(payload: string | Int16Array): void {
      if (typeof payload !== "string") {
        audioSent.push(payload);
        return;
      }
      const frame = JSON.parse(payload) as Frame;
      sent.push(frame);
      if (frame.type === "end" && autoEnd) {
        emit("message", { data: JSON.stringify({ type: "ended", recordedMessages: 0 }) });
      }
    },
    close(): void {
      socket.readyState = 3;
    },
    addEventListener(type: string, listener: (event: unknown) => void): void {
      const list = listeners.get(type) ?? [];
      list.push(listener);
      listeners.set(type, list);
      if (type === "open") {
        // Opening sends the credential, which is what a real socket does when the handshake completes.
        listener({});
      }
      if (type === "message") {
        // Answered on a microtask rather than here: the session registers this listener after the open one, so a
        // frame sent during registration would arrive before anybody was listening for it - which is exactly what
        // made the first version of this harness hang.
        queueMicrotask(() => {
          emit("message", { data: JSON.stringify({
            type: "ready", willRecord, attachmentSelectionVersion, attachmentPickVersion, playbackVersion, progressVersion,
            websiteReviewVersion, websiteEditVersion, projectSelectionVersion, photoEditVersion, photoRemovalVersion, photoEditsVersion, turnSceneVersion, trayVersion,
          }) });
        });
      }
    },
  };

  const context = {
    state: "running",
    sampleRate,
    currentTime: 0,
    destination: {},
    resume: () => Promise.resolve(),
    close: async (): Promise<void> => {
      closed = true;
    },
    createMediaStreamSource: () => ({
      connect(node: AudioWorkletNode) {
        capture = node;
        node.port.postMessage = (marker: { pick: number }) => {
          markers.push(marker);
          if (autoEchoPicks) echoPick();
        };
      },
    }),
    createGain: () => ({ gain: { value: 0 }, connect: () => ({ connect: () => undefined }) }),
    createBuffer: (_channels: number, length: number, rate: number) => ({
      duration: length / rate,
      getChannelData: () => new Float32Array(length),
    }),
    createBufferSource: () => {
      const source = { startAt: 0, stopped: false };
      return {
        onended: undefined as (() => void) | undefined,
        connect: () => undefined,
        start(at: number) {
          source.startAt = at;
          sources.push(source);
          finishes.push(() => this.onended?.());
        },
        stop() {
          source.stopped = true;
        },
      };
    },
    audioWorklet: { addModule: () => Promise.resolve() },
  };

  return {
    sent,
    tracks,
    socket,
    context,
    contextClosed: () => closed,
    finishSource: (index) => finishes[index]!(),
    sources,
    deliver: (data) => emit("message", { data }),
    disconnect: (event) => emit(event, {}),
    capture: (frame) => capture?.port.onmessage?.(new MessageEvent("message", { data: { frame } })),
    echoPick,
    audioSent,
  };
}

async function open(
  h: ReturnType<typeof harness>,
  options: Pick<StartVoiceSessionOptions,
    "conversationId" | "attachmentIds" | "pickWhileSpeaking" | "project" | "turnScreen" | "websiteReview" | "websiteEdit"
    | "photoEdit" | "onPhotoEdit" | "signal" | "mediaDevices" | "createAudioContext" | "repliesMuted" | "mediaFocus"> = {},
  events: Partial<VoiceSessionEvents> = {},
): Promise<VoiceSession> {
  const client = new GatewayClient({ baseUrl: "http://127.0.0.1:9", token: "a-token" });
  return client.openVoiceSession({
    // The four the session calls unconditionally. The optional ones are left out on purpose: a session must not
    // depend on a surface that wants to hear about every frame.
    events: {
      onState: () => undefined,
      onTranscript: () => undefined,
      onError: () => undefined,
      onEnded: () => undefined,
      ...events,
    },
    createSocket: () => h.socket as unknown as WebSocket,
    createAudioContext: () => h.context as unknown as AudioContext,
    mediaDevices: {
      getUserMedia: () => Promise.resolve({ getTracks: () => h.tracks } as unknown as MediaStream),
    },
    ...options,
  });
}

describe.each(["conversation", "photo"])("%s voice startup", (mode) => {
  it.each(["create", "resume", "rejected"])("releases the socket when audio fails during %s", async (stage) => {
    const h = harness(undefined, { photoEditVersion: 1 });
    const createAudioContext = () => {
      if (stage === "create") throw new Error("audio unavailable");
      return Object.assign(h.context as AudioContext, {
        state: "suspended",
        resume() {
          if (stage === "resume") throw new Error("cannot resume");
          return Promise.reject(new Error("activation denied"));
        },
      });
    };
    await expect(open(h, {
      createAudioContext,
      ...(mode === "photo" && { photoEdit: { version: 1, revision: crypto.randomUUID() }, onPhotoEdit: vi.fn() }),
    })).rejects.toThrow();
    expect((h.socket as WebSocket).readyState).toBe(3);
    expect(h.contextClosed()).toBe(stage !== "create");
    expect(h.audioSent).toEqual([]);
  });
});

describe("the microphone while a voice session runs", () => {
  it("is taken from a microphone check, kept while muted and given back when the session ends", async () => {
    const h = harness();
    const focus = createMediaFocus();
    const stopCheck = vi.fn();
    focus.takeMicrophone({ owner: "other-widget", stop: stopCheck });

    const session = await open(h, { mediaFocus: focus });
    expect(stopCheck).toHaveBeenCalledOnce();
    session.setMuted(true);
    expect(focus.takeMicrophone({ owner: "other-widget", stop: vi.fn() })).toEqual({ ok: false, heldBy: "assistant-voice" });

    await session.end();
    expect(h.tracks[0]?.stopped).toBeGreaterThan(0);
    expect(focus.state().microphoneOwner).toBeUndefined();
  });

  it("is given back when the browser refuses the microphone", async () => {
    const h = harness();
    const focus = createMediaFocus();
    await expect(open(h, {
      mediaFocus: focus,
      mediaDevices: { getUserMedia: () => Promise.reject(new DOMException("no", "NotAllowedError")) } as unknown as MediaDevices,
    })).rejects.toThrow();
    expect(focus.state().microphoneOwner).toBeUndefined();
  });

  it("goes to a newer session, which ends the older one", async () => {
    const first = harness();
    const second = harness();
    const focus = createMediaFocus();
    const onEnded = vi.fn();
    await open(first, { mediaFocus: focus }, { onEnded });
    await open(second, { mediaFocus: focus });
    await vi.waitFor(() => expect(onEnded).toHaveBeenCalled());
    expect(first.tracks[0]?.stopped).toBeGreaterThan(0);
    expect(focus.state().microphoneOwner).toBe("assistant-voice");
  });
});

describe("a connection that breaks", () => {
  it("offers to start again and says so in the person's language, whether or not anything was heard yet", async () => {
    for (const listening of [true, false]) {
      const h = harness();
      const onError = vi.fn();
      const onTrouble = vi.fn();
      const pending = open(h, listening ? {} : { mediaDevices: { getUserMedia: () => new Promise(() => undefined) } as unknown as MediaDevices }, { onError, onTrouble });
      pending.catch(() => undefined);
      if (listening) await pending;
      h.disconnect("error");
      expect(onTrouble).toHaveBeenCalledWith("ended");
      expect(onError).toHaveBeenCalledWith(CATALOGS.vi["voice.connectionFailed"]);
    }
  });
});

describe("a session opened before anybody touched the page", () => {
  it("asks for audio again once the microphone is open, instead of waiting for a request the browser left unanswered", async () => {
    const h = harness();
    const order: string[] = [];
    const waiting: (() => void)[] = [];
    let microphone = false;
    // What Chromium does: the early request stays open, and one made with the microphone open settles both.
    const context = Object.assign(h.context as AudioContext, {
      state: "suspended",
      resume: () => new Promise<void>((resolve) => {
        order.push(microphone ? "asked with the microphone open" : "asked early");
        waiting.push(resolve);
        if (!microphone) return;
        Object.assign(context, { state: "running" });
        for (const settle of waiting) settle();
      }),
    });
    const states: string[] = [];
    const session = await open(h, {
      createAudioContext: () => context,
      mediaDevices: { getUserMedia: () => {
        microphone = true;
        return Promise.resolve({ getTracks: () => h.tracks } as unknown as MediaStream);
      } },
    }, { onState: (state) => states.push(state) });
    expect(order).toEqual(["asked early", "asked with the microphone open"]);
    expect([session.state, states.at(-1)]).toEqual(["listening", "listening"]);
  });
});

describe("one spoken edit in a local photo preview", () => {
  const photoEdit = { version: 1, revision: crypto.randomUUID() } as const;
  const edit = { kind: "adjust", field: "brightness", delta: 10 };
  const result = { type: "photo-edit", ...photoEdit, edit };
  const supported = { photoEditVersion: 1 };

  it("opts into removal suggestions only after the node advertises support", async () => {
    const h = harness(undefined, { ...supported, photoRemovalVersion: 1 });
    const onPhotoEdit = vi.fn();
    await open(h, { photoEdit, onPhotoEdit });
    expect(h.sent).toEqual([{ type: "auth", token: "a-token", photoEdit }, { type: "photo-removal", ...photoEdit }]);
    h.capture(new Float32Array([1]));
    h.deliver(JSON.stringify({ ...result, edit: { kind: "select-removal", brighten: true } }));
    expect(onPhotoEdit).toHaveBeenCalledExactlyOnceWith([edit, { kind: "select-removal" }]);
  });

  describe("with a node that reads several edits", () => {
    const several = { type: "photo-edit", version: 2, revision: photoEdit.revision, edits: [edit, { kind: "set", field: "contrast", value: 20 }, { kind: "crop", shape: "square" }] };
    const reads = { ...supported, photoRemovalVersion: 1, photoEditsVersion: 2 };

    it("asks for them once, in place of the older offer, and hands over the whole sentence", async () => {
      const h = harness(undefined, reads);
      const onPhotoEdit = vi.fn();
      await open(h, { photoEdit, onPhotoEdit });
      expect(h.sent).toEqual([{ type: "auth", token: "a-token", photoEdit }, { type: "photo-edits", version: 2, revision: photoEdit.revision }]);
      h.capture(new Float32Array([1]));
      h.deliver(JSON.stringify(several));
      h.deliver(JSON.stringify(several));
      expect(onPhotoEdit).toHaveBeenCalledExactlyOnceWith(several.edits);
      expect(h.tracks[0]?.stopped).toBe(1);
    });

    it.each([
      ["one that was not asked for in this form", result],
      ["another photo's", { ...several, revision: crypto.randomUUID() }],
      ["more than one sentence may ask for", { ...several, edits: Array.from({ length: 5 }, () => edit) }],
      ["none", { ...several, edits: [] }],
      ["a step back among changes", { ...several, edits: [edit, { kind: "undo" }] }],
      ["a kind nobody knows", { ...several, edits: [{ kind: "export" }] }],
    ])("changes nothing on an answer with %s", async (_name, answer) => {
      const h = harness(undefined, reads);
      const onPhotoEdit = vi.fn();
      const onError = vi.fn();
      await open(h, { photoEdit, onPhotoEdit }, { onError });
      h.capture(new Float32Array([1]));
      h.deliver(JSON.stringify(answer));
      expect(onPhotoEdit).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledTimes(1);
      expect(h.tracks[0]?.stopped).toBe(1);
    });

    it("does not take several edits from a node that never offered them", async () => {
      const h = harness(undefined, supported);
      const onPhotoEdit = vi.fn();
      await open(h, { photoEdit, onPhotoEdit });
      h.capture(new Float32Array([1]));
      h.deliver(JSON.stringify(several));
      expect(onPhotoEdit).not.toHaveBeenCalled();
    });
  });

  it("sends only the revision and stops capture before delivering the first matching edit synchronously", async () => {
    const h = harness(undefined, supported);
    const onPhotoEdit = vi.fn(() => expect(h.tracks[0]?.stopped).toBe(1));
    const onEnded = vi.fn();
    const session = await open(h, { photoEdit, onPhotoEdit }, { onWidgetPerform: vi.fn(), onEnded });
    expect(session.willRecord).toBe(false);
    session.focus("widget_unrelated");
    h.capture(new Float32Array([1]));
    h.deliver(JSON.stringify(result));
    expect(onPhotoEdit).toHaveBeenCalledExactlyOnceWith([edit]);
    h.deliver(JSON.stringify({ ...result, edit: { kind: "undo" } }));
    h.capture(new Float32Array([1]));
    expect(onPhotoEdit).toHaveBeenCalledTimes(1);
    expect(h.sent).toEqual([{ type: "auth", token: "a-token", photoEdit }]);
    expect(h.audioSent).toHaveLength(1);
    expect(h.socket).toMatchObject({ readyState: 3 });
    await session.end();
    expect(onEnded).toHaveBeenCalledExactlyOnceWith(0);
  });

  it("requires a valid exclusive binding and its handler before opening the socket", async () => {
    const h = harness(undefined, supported);
    const onPhotoEdit = vi.fn();
    const options = { photoEdit, onPhotoEdit };
    const invalid = [
      { photoEdit }, { onPhotoEdit },
      { ...options, photoEdit: { ...photoEdit, revision: "old" } },
      { ...options, photoEdit: { ...photoEdit, attachmentId: "att_one" } },
      { ...options, conversationId: "conv_photo" },
      { ...options, attachmentIds: ["att_one"] },
      { ...options, websiteEdit: { revision: "rev_1", count: 2, current: () => true, apply: () => "applied" as const } },
    ];
    for (const conflict of invalid) await expect(open(h, conflict)).rejects.toThrow();
    expect(h.sent).toEqual([]);
  });

  it.each([{}, { photoEditVersion: 2 }, { ...supported, willRecord: true }])(
    "never requests the microphone when ready lacks non-recording photo support %j", async (ready) => {
      const h = harness(undefined, ready);
      const getUserMedia = vi.fn<MediaDevices["getUserMedia"]>();
      await expect(open(h, { photoEdit, onPhotoEdit: vi.fn(), mediaDevices: { getUserMedia } })).rejects.toThrow();
      expect(getUserMedia).not.toHaveBeenCalled();
      expect(h.contextClosed()).toBe(true);
    },
  );

  it.each([{ type: "ready", ...supported }, { type: "denied" }, { type: "error" }])(
    "rejects %j before a later ready can start capture", async (frame) => {
      const h = harness(undefined, supported);
      const getUserMedia = vi.fn<MediaDevices["getUserMedia"]>();
      const pending = open(h, { photoEdit, onPhotoEdit: vi.fn(), mediaDevices: { getUserMedia } });
      h.deliver(JSON.stringify(frame));
      await expect(pending).rejects.toThrow(CATALOGS.vi["voice.startFailedGeneric"]);
      expect(getUserMedia).not.toHaveBeenCalled();
      expect(h.socket).toMatchObject({ readyState: 3 });
    },
  );

  it.each(["end", "mute", "abort", "close", "error", "device lost", "device muted"] as const)(
    "discards a result racing %s and never resumes capture", async (reason) => {
      const h = harness(undefined, { ...supported, autoEnd: false });
      const controller = new AbortController();
      const onPhotoEdit = vi.fn();
      const session = await open(h, { photoEdit, onPhotoEdit, signal: controller.signal });
      if (reason === "end") void session.end();
      if (reason === "mute") { session.setMuted(true); session.setMuted(false); }
      if (reason === "abort") controller.abort();
      if (reason === "close" || reason === "error") h.disconnect(reason);
      if (reason === "device lost") h.tracks[0]?.onended?.();
      if (reason === "device muted") h.tracks[0]?.onmute?.();
      expect(h.tracks[0]?.stopped).toBe(1);
      h.deliver(JSON.stringify(result));
      h.capture(new Float32Array([1]));
      expect(onPhotoEdit).not.toHaveBeenCalled();
      expect(h.audioSent).toEqual([]);
      expect(h.contextClosed()).toBe(true);
    },
  );

  it.each([
    JSON.stringify({ ...result, revision: crypto.randomUUID() }),
    JSON.stringify({ ...result, version: 2 }),
    JSON.stringify({ ...result, edit: { ...edit, delta: 101 } }),
    JSON.stringify({ ...result, edit: { kind: "export" } }),
    JSON.stringify({ ...result, edit: { kind: "select-removal", brighten: true } }),
    JSON.stringify({ type: "error", message: "provider unavailable" }),
    JSON.stringify({ type: "denied" }),
    JSON.stringify({ type: "transcript", text: "undo", final: true }),
    JSON.stringify({ type: "widget-action-result", ok: true }),
    "{",
    new ArrayBuffer(16),
  ])("closes on an invalid or unrelated frame %j, even before a valid edit", async (frame) => {
    const h = harness(undefined, supported);
    const onPhotoEdit = vi.fn();
    const onError = vi.fn();
    const unrelated = vi.fn();
    await open(h, { photoEdit, onPhotoEdit }, { onError, onTranscript: unrelated, onWidgetActionResult: unrelated });
    h.deliver(frame);
    h.deliver(JSON.stringify(result));
    expect(h.tracks[0]?.stopped).toBe(1);
    expect(onPhotoEdit).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(unrelated).not.toHaveBeenCalled();
    expect(h.contextClosed()).toBe(true);
    await Promise.resolve();
    expect(h.sources).toEqual([]);
  });

  it("rejects a result received before permission and releases a late microphone grant", async () => {
    const h = harness(undefined, supported);
    const onPhotoEdit = vi.fn();
    let grant!: (stream: MediaStream) => void;
    const pending = open(h, {
      photoEdit, onPhotoEdit,
      mediaDevices: { getUserMedia: () => new Promise((resolve) => { grant = resolve; }) },
    });
    await Promise.resolve();
    h.deliver(JSON.stringify(result));
    await expect(pending).rejects.toThrow();
    grant({ getTracks: () => h.tracks } as unknown as MediaStream);
    await Promise.resolve();
    expect(onPhotoEdit).not.toHaveBeenCalled();
    expect(h.tracks[0]?.stopped).toBe(1);
  });
});

describe("one spoken lookup in a chosen project", () => {
  const conversationId = "conv_project";
  const revision = crypto.randomUUID();
  const selection = { version: 1, conversationId, projectId: "proj_first", label: "Atlas", revision } as const;
  const check = { type: "check-voice-project", requestId: crypto.randomUUID(), revision };
  const answer = { ...check, type: "voice-project-current" };
  const project = { selection, current: () => true };

  it("authenticates just the chosen project and echoes one matching check", async () => {
    const h = harness(undefined, { projectSelectionVersion: 1 });
    const session = await open(h, { conversationId, project });
    h.deliver(JSON.stringify({ type: "transcript", role: "user", text: "Fix get user", final: false }));
    expect(h.sent).toEqual([{ type: "auth", token: "a-token", playbackVersion: 1, conversationId, projectSelection: selection }]);
    h.deliver(JSON.stringify(check));
    h.deliver(JSON.stringify(check));
    expect(h.sent.slice(1)).toEqual([{ ...answer, current: true }, { ...answer, current: false }]);
    await session.end();
  });

  it("ignores unsolicited checks on the ordinary microphone", async () => {
    const h = harness(undefined, { projectSelectionVersion: 1 });
    const session = await open(h, { conversationId });
    h.deliver(JSON.stringify(check));
    expect(h.sent).toEqual([{ type: "auth", token: "a-token", playbackVersion: 1, conversationId }]);
    await session.end();
  });

  it.each([undefined, 2])("never requests microphone access with project support version %s", async (projectSelectionVersion) => {
    const h = harness(undefined, { projectSelectionVersion });
    const getUserMedia = vi.fn<MediaDevices["getUserMedia"]>();
    await expect(open(h, { conversationId, project, mediaDevices: { getUserMedia } }))
      .rejects.toThrow(CATALOGS.vi["voice.projectUnsupported"]);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(h.contextClosed()).toBe(true);
  });

  it("rejects invalid, stale or combined selections before auth", async () => {
    const h = harness(1, { projectSelectionVersion: 1 });
    const review = websiteReviewSchema.parse({
      version: 1, taskId: "task_site", cardId: "run_site", conversationId, revision: "rev_1",
      shots: [{ slot: "section", digest: `sha256:${"1".repeat(64)}` }, { slot: "overview", digest: `sha256:${"2".repeat(64)}` }],
    });
    const invalid = [
      { conversationId: "conv_other" },
      { project: { ...project, current: () => false } },
      { project: { ...project, selection: { ...selection, revision: "" } } },
      { project: { ...project, selection: { ...selection, draft: "unsent" } } },
      { attachmentIds: ["att_one"] },
      { attachmentIds: ["att_one", "att_two"], pickWhileSpeaking: true },
      { websiteReview: { review, current: () => true } },
      { websiteEdit: { revision: "rev_1", count: 2, current: () => true, apply: () => "applied" as const } },
    ];
    for (const conflict of invalid) {
      await expect(open(h, { conversationId, project, ...conflict })).rejects.toThrow(CATALOGS.vi["voice.projectUnavailable"]);
    }
    expect(h.sent).toEqual([]);
  });

  it.each(["changed", "muted", "dismissed", "malformed", "mismatched"])(
    "never confirms a %s selection, even on a second check", async (reason) => {
      let current = true;
      const h = harness(undefined, { projectSelectionVersion: 1 });
      const controller = new AbortController();
      const session = await open(h, { conversationId, project: { selection, current: () => current }, signal: controller.signal });
      if (reason === "changed") current = false;
      if (reason === "muted") { session.setMuted(true); session.setMuted(false); }
      if (reason === "dismissed") controller.abort();
      const request = reason === "mismatched" ? { ...check, revision: crypto.randomUUID() }
        : reason === "malformed" ? { ...check, projectId: "proj_other" } : check;
      h.deliver(JSON.stringify(request));
      if (reason === "malformed") expect(h.sent).toHaveLength(1);
      else expect(h.sent.at(-1)).toEqual({ ...answer, revision: request.revision, current: false });
      current = true;
      h.deliver(JSON.stringify(check));
      expect(h.sent.at(-1)).toEqual({ ...answer, current: false });
      await session.end();
    },
  );

  it.each(["error", "denied"])("localizes project %s and stops capture without a fallback", async (type) => {
    const h = harness(undefined, { projectSelectionVersion: 1 });
    const onError = vi.fn();
    const onRefused = vi.fn();
    await open(h, { conversationId, project }, { onError, onRefused });
    h.deliver(JSON.stringify({ type, code: "VOICE_PROJECT_UNAVAILABLE", message: "internal detail" }));
    h.capture(new Float32Array([1]));
    expect(onError).toHaveBeenCalledExactlyOnceWith(CATALOGS.vi["voice.projectUnavailable"]);
    if (type === "denied") expect(onRefused).toHaveBeenCalledExactlyOnceWith({
      code: "VOICE_PROJECT_UNAVAILABLE", message: CATALOGS.vi["voice.projectUnavailable"],
    });
    expect(h.tracks[0]?.stopped).toBe(1);
    expect(h.audioSent).toEqual([]);
    expect(h.sent).toHaveLength(1);
  });
});

describe("the website review at voice open", () => {
  const review = websiteReviewSchema.parse({
    version: 1, taskId: "task_site", cardId: "run_site", conversationId: "conv_site", revision: "rev_1",
    shots: [{ slot: "section", digest: `sha256:${"1".repeat(64)}` }, { slot: "overview", digest: `sha256:${"2".repeat(64)}` }],
  });
  const conversationId = review.conversationId;
  const freeze = JSON.stringify({ type: "freeze-website-review", requestId: "request_1" });
  const requestId = "edit_1";
  const revision = review.revision;
  const freezeEdit = JSON.stringify({ type: "freeze-website-edit", requestId });
  const request = { type: "apply-website-edit", requestId, revision, edit: { swap: [1, 2] } };
  const bothVersions = { websiteReviewVersion: 1, websiteEditVersion: 2 };

  it.each<WebsiteShotEdit>([{ swap: [1, 2] }, { swap: [3, 1] }, { omit: 2 }, "undo"])("applies %j once, only after checking the opening view twice", async (edit) => {
    const h = harness(undefined, bothVersions);
    const current = vi.fn(() => true);
    const apply = vi.fn((): WebsiteEditOutcome => "applied");
    const websiteReview = edit === "undo" ? undefined : { review, current };
    const session = await open(h, {
      conversationId, ...(websiteReview && { websiteReview }), websiteEdit: { revision, count: 3, current, apply },
    });
    for (const final of [false, true]) h.deliver(JSON.stringify({ type: "transcript", role: "user", text: "Swap screenshots", final }));
    expect(h.sent).toEqual([{
      type: "auth", token: "a-token", playbackVersion: 1, conversationId,
      ...(websiteReview && { websiteReview: review }), websiteEdit: { version: 2, revision, count: 3 },
    }]);
    expect(current).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    h.deliver(freezeEdit);
    expect(apply).not.toHaveBeenCalled();
    h.deliver(JSON.stringify({ ...request, edit }));
    h.deliver(JSON.stringify({ ...request, edit }));
    expect(h.sent.slice(1)).toEqual([
      { type: "website-edit-current", requestId, current: true },
      { type: "website-edit-result", requestId, outcome: "applied" },
      { type: "website-edit-result", requestId, outcome: "unavailable" },
    ]);
    expect(current).toHaveBeenCalledTimes(2);
    expect(apply).toHaveBeenCalledExactlyOnceWith(edit);
    await session.end();
  });

  it("ignores unsolicited edit frames without preventing a review-only session from confirming a retake", async () => {
    const h = harness(undefined, bothVersions);
    const session = await open(h, { conversationId, websiteReview: { review, current: () => true } });
    h.deliver(freezeEdit);
    h.deliver(JSON.stringify(request));
    h.deliver(freeze);
    expect(h.sent.slice(1)).toEqual([{ type: "website-review-current", requestId: "request_1", current: true }]);
    await session.end();
  });

  it.each(["edit", "retake"])("consumes both opening options on the first %s freeze", async (first) => {
    const h = harness(undefined, bothVersions);
    const current = () => true;
    const apply = vi.fn((): WebsiteEditOutcome => "applied");
    const session = await open(h, { conversationId, websiteReview: { review, current }, websiteEdit: { revision, count: 3, current, apply } });
    h.deliver(first === "edit" ? freezeEdit : freeze);
    h.deliver(first === "edit" ? freeze : freezeEdit);
    expect(h.sent.slice(1)).toMatchObject([{ current: true }, { current: false }]);
    h.deliver(JSON.stringify(request));
    expect(apply).not.toHaveBeenCalled();
    await session.end();
  });

  it.each([
    { requestId: "another" }, { revision: "new" }, { edit: "delete" }, { edit: { omit: 0 } }, { url: "https://example.com" }, { requestId: 42 },
  ])("rejects a mismatched or malformed edit %j and a later replay", async (changes) => {
    const h = harness(undefined, bothVersions);
    const apply = vi.fn((): WebsiteEditOutcome => "applied");
    const session = await open(h, { conversationId, websiteEdit: { revision, count: 3, current: () => true, apply } });
    h.deliver(freezeEdit);
    h.deliver(JSON.stringify({ ...request, ...changes }));
    const id = "requestId" in changes ? changes.requestId : requestId;
    expect(h.sent.slice(2)).toEqual(typeof id === "string" ? [{ type: "website-edit-result", requestId: id, outcome: "unavailable" }] : []);
    h.deliver(JSON.stringify(request));
    expect(apply).not.toHaveBeenCalled();
    expect(h.sent.at(-1)).toEqual({ type: "website-edit-result", requestId, outcome: "unavailable" });
    await session.end();
  });

  it.each(["no freeze", "malformed freeze", "stale at freeze", "changed", "muted", "dismissed", "expired", "refused"])(
    "does not confirm an unavailable edit (%s)", async (reason) => {
      const h = harness(undefined, bothVersions);
      const controller = new AbortController();
      let current = reason !== "stale at freeze";
      const apply = vi.fn((): WebsiteEditOutcome => "nothing");
      const session = await open(h, { conversationId, signal: controller.signal, websiteEdit: { revision, count: 3, current: () => current, apply } });
      const now = vi.spyOn(performance, "now").mockReturnValue(100);
      try {
        if (reason === "malformed freeze") h.deliver(JSON.stringify({ type: "freeze-website-edit", requestId, edit: "undo" }));
        if (reason !== "no freeze") h.deliver(freezeEdit);
        if (reason === "stale at freeze" || reason === "malformed freeze") {
          expect(h.sent.at(-1)).toEqual({ type: "website-edit-current", requestId, current: false });
        }
        current = reason !== "changed";
        if (reason === "muted") { session.setMuted(true); session.setMuted(false); }
        if (reason === "dismissed") controller.abort();
        if (reason === "expired") now.mockReturnValue(2100);
        h.deliver(JSON.stringify(request));
      } finally {
        now.mockRestore();
      }
      expect(apply).toHaveBeenCalledTimes(reason === "refused" ? 1 : 0);
      expect(h.sent.at(-1)).toEqual({ type: "website-edit-result", requestId, outcome: reason === "refused" ? "nothing" : "unavailable" });
      await session.end();
    },
  );

  it("cannot apply an edit in flight when End has stopped capture", async () => {
    const h = harness(undefined, { autoEnd: false, websiteEditVersion: 2 });
    const apply = vi.fn((): WebsiteEditOutcome => "applied");
    const session = await open(h, { conversationId, websiteEdit: { revision, count: 3, current: () => true, apply } });
    h.deliver(freezeEdit);
    const ending = session.end();
    h.deliver(JSON.stringify(request));
    expect(apply).not.toHaveBeenCalled();
    expect(h.sent.at(-1)).toEqual({ type: "end" });
    h.deliver(JSON.stringify({ type: "ended", recordedMessages: 0 }));
    await ending;
  });

  it.each([undefined, 1])("keeps voice and retakes usable without negotiating edits (got %s)", async (websiteEditVersion) => {
    const h = harness(undefined, { websiteReviewVersion: 1, websiteEditVersion });
    const apply = vi.fn((): WebsiteEditOutcome => "applied");
    const current = () => true;
    const unsupported = vi.fn();
    const session = await open(h, {
      conversationId, websiteReview: { review, current }, websiteEdit: { revision, count: 3, current, apply },
    }, { onWebsiteEditUnavailable: unsupported });
    expect(unsupported).toHaveBeenCalledOnce();
    h.deliver(freezeEdit);
    h.deliver(JSON.stringify(request));
    expect(apply).not.toHaveBeenCalled();
    h.deliver(freeze);
    expect(h.sent.slice(1)).toEqual([{ type: "website-review-current", requestId: "request_1", current: true }]);
    await session.end();
  });

  it("rejects an unbound edit, a different revision or simultaneous file selection before auth", async () => {
    const h = harness(1, bothVersions);
    const websiteEdit = { revision, count: 3, current: () => true, apply: (): WebsiteEditOutcome => "applied" };
    await expect(open(h, { websiteEdit })).rejects.toThrow();
    await expect(open(h, { conversationId, websiteEdit: { ...websiteEdit, revision: "" } })).rejects.toThrow();
    await expect(open(h, { conversationId, websiteEdit, websiteReview: { review: { ...review, revision: "other" }, current: () => true } })).rejects.toThrow();
    await expect(open(h, { conversationId, websiteEdit, attachmentIds: ["att_one"] })).rejects.toThrow();
    await expect(open(h, { conversationId, websiteEdit, attachmentIds: ["att_one", "att_two"], pickWhileSpeaking: true })).rejects.toThrow();
    expect(h.sent).toEqual([]);
  });

  it("sends only the opening review, then confirms it once and only on a freeze request", async () => {
    const h = harness(undefined, { websiteReviewVersion: 1 });
    let checks = 0;
    const session = await open(h, { conversationId, websiteReview: { review, current: () => ++checks > 0 } });
    h.deliver(JSON.stringify({ type: "transcript", role: "user", text: "Chụp lại số hai", final: false }));
    expect(h.sent).toEqual([{ type: "auth", token: "a-token", playbackVersion: 1, conversationId, websiteReview: review }]);
    expect(checks).toBe(0);
    h.deliver(freeze);
    h.deliver(freeze);
    expect(h.sent.slice(1)).toEqual([
      { type: "website-review-current", requestId: "request_1", current: true },
      { type: "website-review-current", requestId: "request_1", current: false },
    ]);
    expect(checks).toBe(1);
    await session.end();
  });

  it.each(["changed", "muted", "malformed"])("rejects an opening review that was %s before the final", async (reason) => {
    const h = harness(undefined, { websiteReviewVersion: 1 });
    let current = true;
    const session = await open(h, { conversationId, websiteReview: { review, current: () => current } });
    if (reason === "changed") current = false;
    if (reason === "muted") { session.setMuted(true); session.setMuted(false); }
    if (reason === "malformed") h.deliver(JSON.stringify({ type: "freeze-website-review", requestId: 1 }));
    h.deliver(freeze);
    expect(h.sent.at(-1)).toEqual({ type: "website-review-current", requestId: "request_1", current: false });
    await session.end();
  });

  it.each([undefined, 2])("leaves the microphone off when the review version is %s", async (websiteReviewVersion) => {
    const h = harness(undefined, { websiteReviewVersion });
    const getUserMedia = vi.fn<MediaDevices["getUserMedia"]>();
    await expect(open(h, { conversationId, websiteReview: { review, current: () => true }, mediaDevices: { getUserMedia } }))
      .rejects.toThrow(CATALOGS.vi["voice.reviewUnsupported"]);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(h.contextClosed()).toBe(true);
  });

  it("rejects a different conversation or simultaneous file selection before opening the socket", async () => {
    const h = harness(1, { websiteReviewVersion: 1 });
    const websiteReview = { review, current: () => true };
    await expect(open(h, { conversationId: "conv_other", websiteReview })).rejects.toThrow();
    await expect(open(h, { conversationId, attachmentIds: ["att_one"], websiteReview })).rejects.toThrow();
    expect(h.sent).toEqual([]);
  });

  it("cannot confirm a freeze racing overlay dismissal or the transport's final acknowledgement", async () => {
    const h = harness(undefined, { autoEnd: false, websiteReviewVersion: 1 });
    const controller = new AbortController();
    const current = vi.fn(() => true);
    const session = await open(h, { conversationId, websiteReview: { review, current }, signal: controller.signal });
    controller.abort();
    h.deliver(freeze);
    expect(h.sent.at(-1)).toEqual({ type: "website-review-current", requestId: "request_1", current: false });
    const ending = session.end();
    h.deliver(freeze);
    expect(h.sent.at(-1)).toEqual({ type: "end" });
    h.deliver(JSON.stringify({ type: "ended", recordedMessages: 0 }));
    await ending;
    expect(current).not.toHaveBeenCalled();
    expect(h.tracks[0]?.stopped).toBe(1);
  });
});

describe("files for one spoken request", () => {
  const files = { conversationId: "conv_files", attachmentIds: ["att_z", "att_a"] };
  const receipt = JSON.stringify({ type: "attachments-used", attachmentIds: files.attachmentIds });

  it("keeps ordinary voice compatible and ignores unsolicited receipts", async () => {
    const h = harness();
    let used = 0;
    const session = await open(h, { conversationId: files.conversationId }, { onAttachmentsUsed: () => used++ });
    expect(h.sent).toEqual([{ type: "auth", token: "a-token", playbackVersion: 1, conversationId: files.conversationId }]);
    h.deliver(receipt);
    expect(used).toBe(0);
    await session.end();
  });

  it("sends only selected ids in order and accepts one exact receipt, never a transcript or a partial match", async () => {
    const h = harness(1);
    let used = 0;
    const session = await open(h, files, { onAttachmentsUsed: () => used++ });
    expect(h.sent).toEqual([{
      type: "auth", token: "a-token", playbackVersion: 1, conversationId: files.conversationId,
      attachmentSelection: { version: 1, attachmentIds: files.attachmentIds },
    }]);
    for (const final of [false, true]) h.deliver(JSON.stringify({ type: "transcript", role: "user", text: "ghép lại", final }));
    for (const attachmentIds of [undefined, ["att_z"], ["att_a", "att_z"], ["att_z", "att_other"], "att_z"]) {
      h.deliver(JSON.stringify({ type: "attachments-used", attachmentIds }));
    }
    expect(used).toBe(0);
    h.deliver(receipt);
    h.deliver(receipt);
    expect(used).toBe(1);
    await session.end();
  });

  it("honours a stored-message receipt in flight while End stops capture", async () => {
    const h = harness(1, { autoEnd: false });
    let used = 0;
    const session = await open(h, files, { onAttachmentsUsed: () => used++ });
    const ending = session.end();
    expect(h.sent.at(-1)).toEqual({ type: "end" });
    expect(h.tracks[0]?.stopped).toBe(1);
    h.deliver(receipt);
    h.deliver(JSON.stringify({ type: "ended", recordedMessages: 1 }));
    await ending;
    h.deliver(receipt);
    expect(used).toBe(1);
  });

  it.each([undefined, 2])("stops before microphone permission with unsupported file version %s", async (version) => {
    const h = harness(version);
    let requested = false;
    await expect(open(h, {
      ...files,
      mediaDevices: { getUserMedia: async () => {
        requested = true;
        return { getTracks: () => h.tracks } as unknown as MediaStream;
      } },
    })).rejects.toThrow(CATALOGS.vi["voice.filesUnsupported"]);
    h.deliver(JSON.stringify({ type: "ready", attachmentSelectionVersion: 1 }));
    expect(requested).toBe(false);
    expect(h.audioSent).toEqual([]);
    expect(h.contextClosed()).toBe(true);
    expect(h.socket).toMatchObject({ readyState: 3 });
  });

  it("refuses invalid or unscoped files before sending an auth frame", async () => {
    const h = harness(1);
    await expect(open(h, { attachmentIds: files.attachmentIds })).rejects.toThrow(CATALOGS.vi["voice.filesInvalid"]);
    await expect(open(h, { ...files, attachmentIds: ["att_z", "att_z"] })).rejects.toThrow(CATALOGS.vi["voice.filesInvalid"]);
    expect(h.sent).toEqual([]);
  });

  it("releases a microphone granted after cancellation and never accepts a late receipt", async () => {
    const h = harness(1);
    const controller = new AbortController();
    let used = 0;
    const states: string[] = [];
    let grant!: (stream: MediaStream) => void;
    const pending = open(h, {
      ...files, signal: controller.signal,
      mediaDevices: { getUserMedia: () => new Promise((resolve) => { grant = resolve; }) },
    }, { onAttachmentsUsed: () => used++, onState: (state) => states.push(state) });
    h.deliver(JSON.stringify({ type: "state", state: "listening" }));
    await Promise.resolve();
    expect(states).not.toContain("listening");
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    grant({ getTracks: () => h.tracks } as unknown as MediaStream);
    await Promise.resolve();
    h.deliver(receipt);
    expect(used).toBe(0);
    expect(h.tracks[0]?.stopped).toBe(1);
    expect(h.audioSent).toEqual([]);
    expect(h.contextClosed()).toBe(true);
  });

  it("keeps the files after a rejection and a closed session", async () => {
    const h = harness(1);
    let used = 0;
    const errors: string[] = [];
    const session = await open(h, files, { onAttachmentsUsed: () => used++, onError: (message) => errors.push(message) });
    h.deliver(JSON.stringify({ type: "error", code: "VOICE_ATTACHMENTS_UNAVAILABLE", message: "Files expired" }));
    expect(errors).toEqual(["Files expired"]);
    expect(h.tracks[0]?.stopped).toBe(1);
    await session.end();
    h.deliver(receipt);
    expect(used).toBe(0);
  });
});

describe("the context tray during a conversation", () => {
  const files = { conversationId: "conv_files", attachmentIds: ["att_a", "att_b"] };
  const used = (attachmentIds: string[]) => JSON.stringify({ type: "attachments-used", attachmentIds });

  it("tells a session opened with files what is attached now, and takes the receipt for that and no other", async () => {
    const h = harness(1, { trayVersion: 1 });
    let receipts = 0;
    const session = await open(h, files, { onAttachmentsUsed: () => receipts++ });
    expect(session.tray?.({ items: 1, attachmentIds: ["att_b"] })).toBe(true);
    expect(h.sent.at(-1)).toEqual({ type: "tray", version: 1, items: 1, attachmentIds: ["att_b"] });
    h.deliver(used(["att_a"]));
    expect(receipts).toBe(0);
    h.deliver(used(["att_b"]));
    expect(receipts).toBe(1);
    await session.end();
  });

  it("tells an ordinary microphone only how many there are, never which", async () => {
    const h = harness(undefined, { trayVersion: 1 });
    const session = await open(h, { conversationId: "conv_files" });
    session.tray?.({ items: 2, attachmentIds: files.attachmentIds });
    expect(h.sent.at(-1)).toEqual({ type: "tray", version: 1, items: 2 });
    await session.end();
  });

  it("sends nothing to a node that does not know the tray", async () => {
    const h = harness(1);
    const session = await open(h, files);
    const before = h.sent.length;
    expect(session.tray?.({ items: 1, attachmentIds: ["att_b"] })).toBe(false);
    expect(h.sent).toHaveLength(before);
    await session.end();
  });
});

describe("why a session is not listening", () => {
  it.each([["NotAllowedError", "microphone-denied"], ["NotFoundError", "microphone-missing"]])("names a microphone refused with %s", async (name, trouble) => {
    const h = harness();
    const said: string[] = [];
    await open(h, { mediaDevices: { getUserMedia: () => Promise.reject(new DOMException("no", name)) } }, { onTrouble: (why) => said.push(why) }).catch(() => undefined);
    expect(said).toEqual([trouble]);
  });
});

describe("choosing files while speaking", () => {
  const files = { conversationId: "conv_files", attachmentIds: ["att_a", "att_b", "att_c"], pickWhileSpeaking: true };
  const freeze = (sequence: number, attachmentIds: string[]) =>
    JSON.stringify({ type: "freeze-attachment-picks", version: 1, sequence, attachmentIds });
  const receipt = (attachmentIds: string[]) => JSON.stringify({ type: "attachments-used", attachmentIds });

  it("requires at least two distinct eligible files before opening a socket", async () => {
    const h = harness(1, { attachmentPickVersion: 1 });
    await expect(open(h, { pickWhileSpeaking: true })).rejects.toThrow(CATALOGS.vi["voice.filesInvalid"]);
    for (const attachmentIds of [[], ["att_a"], ["att_a", "att_a"]]) {
      await expect(open(h, { ...files, attachmentIds })).rejects.toThrow(CATALOGS.vi["voice.filesInvalid"]);
    }
    expect(h.sent).toEqual([]);
  });

  it.each([undefined, 2])("requires pick version 1 before microphone permission, got %s", async (attachmentPickVersion) => {
    const h = harness(1, { attachmentPickVersion });
    let requested = false;
    await expect(open(h, {
      ...files,
      mediaDevices: { getUserMedia: async () => {
        requested = true;
        return { getTracks: () => h.tracks } as unknown as MediaStream;
      } },
    })).rejects.toThrow(CATALOGS.vi["voice.picksUnsupported"]);
    expect(requested).toBe(false);
    expect(h.contextClosed()).toBe(true);
    expect(h.socket).toMatchObject({ readyState: 3 });
  });

  it("binds corrections to sent PCM samples and accepts only the frozen order once, even during End", async () => {
    const h = harness(1, { attachmentPickVersion: 1, autoEnd: false, sampleRate: 48000 });
    const used: (readonly string[])[] = [];
    let frozen = 0;
    const session = await open(h, files, {
      onPicksFrozen: () => frozen++,
      onAttachmentsUsed: (ids) => used.push(ids),
    });
    expect(h.sent).toEqual([{
      type: "auth", token: "a-token", playbackVersion: 1, conversationId: files.conversationId,
      attachmentSelection: { version: 1, attachmentIds: files.attachmentIds }, attachmentPickVersion: 1,
    }]);
    expect(session.pickAttachment?.("att_other")).toBe(false);
    expect(session.pickAttachment?.("att_a")).toBe(true);
    h.capture(new Float32Array(2048));
    expect(session.pickAttachment?.("att_b")).toBe(true);
    expect(session.pickAttachment?.("att_a")).toBe(true);
    h.capture(new Float32Array(2048));
    expect(session.pickAttachment?.("att_a")).toBe(true);
    expect(h.sent.filter((frame) => frame.type === "attachment-pick")).toEqual([
      { type: "attachment-pick", version: 1, sequence: 1, since: 0, through: 0, attachmentId: "att_a", selected: true },
      { type: "attachment-pick", version: 1, sequence: 2, since: 682, through: 682, attachmentId: "att_b", selected: true },
      { type: "attachment-pick", version: 1, sequence: 3, since: 682, through: 682, attachmentId: "att_a", selected: false },
      { type: "attachment-pick", version: 1, sequence: 4, since: 1364, through: 1364, attachmentId: "att_a", selected: true },
    ]);

    const order = ["att_b", "att_a"];
    h.deliver(receipt(files.attachmentIds));
    h.deliver(receipt(order));
    expect(used).toEqual([]);
    h.deliver(freeze(4, order));
    h.deliver(freeze(4, order));
    expect(frozen).toBe(1);
    expect(session.pickAttachment?.("att_c")).toBe(false);
    expect(h.sent.filter((frame) => frame.type === "attachment-picks-frozen")).toEqual([
      { type: "attachment-picks-frozen", version: 1, sequence: 4, attachmentIds: order },
    ]);
    const ending = session.end();
    h.deliver(receipt(files.attachmentIds));
    h.deliver(receipt(["att_a", "att_b"]));
    expect(used).toEqual([]);
    h.deliver(receipt(order));
    h.deliver(receipt(order));
    h.deliver(JSON.stringify({ type: "ended", recordedMessages: 1 }));
    await ending;
    expect(used).toEqual([order]);
  });

  it("counts queued audio through each worklet echo and preserves rapid corrections made before either echo", async () => {
    const h = harness(1, { attachmentPickVersion: 1, autoEchoPicks: false, sampleRate: 48000 });
    const session = await open(h, files);
    h.capture(new Float32Array(2048));
    expect(session.pickAttachment?.("att_a")).toBe(true);
    expect(session.pickAttachment?.("att_a")).toBe(true);
    // This chunk was already in the port queue when the page handled the presses.
    h.capture(new Float32Array(2048));
    expect(h.sent).toHaveLength(1);
    h.echoPick();
    expect(h.sent.slice(1)).toEqual([
      { type: "attachment-pick", version: 1, sequence: 1, since: 682, through: 1364, attachmentId: "att_a", selected: true },
    ]);
    h.capture(new Float32Array(2048));
    h.echoPick();
    expect(h.audioSent.map((chunk) => chunk.length)).toEqual([682, 682, 682]);
    expect(h.sent.at(-1)).toEqual({
      type: "attachment-pick", version: 1, sequence: 2, since: 682, through: 2046, attachmentId: "att_a", selected: false,
    });
    await session.end();
  });

  it("uses only audio delivered strictly before the DOM timestamp when a press waited in the event queue", async () => {
    const h = harness(1, { attachmentPickVersion: 1 });
    const session = await open(h, files);
    const now = vi.spyOn(performance, "now");
    try {
      for (const time of [100, 200, 300]) {
        now.mockReturnValue(time);
        h.capture(new Float32Array(2048));
      }
      expect(session.pickAttachment?.("att_a", 100)).toBe(true);
      expect(session.pickAttachment?.("att_b", 200)).toBe(true);
    } finally {
      now.mockRestore();
    }
    expect(h.sent.slice(1)).toEqual([
      { type: "attachment-pick", version: 1, sequence: 1, since: 0, through: 6144, attachmentId: "att_a", selected: true },
      { type: "attachment-pick", version: 1, sequence: 2, since: 2048, through: 6144, attachmentId: "att_b", selected: true },
    ]);
    await session.end();
  });

  it("discards the whole selection when a correction predates a press in the same audio chunk", async () => {
    const h = harness(1, { attachmentPickVersion: 1 });
    const errors: string[] = [];
    const used: (readonly string[])[] = [];
    const session = await open(h, files, { onError: (message) => errors.push(message), onAttachmentsUsed: (ids) => used.push(ids) });
    const now = vi.spyOn(performance, "now").mockReturnValue(100);
    h.capture(new Float32Array(2048));
    now.mockReturnValue(300);
    expect(session.pickAttachment?.("att_a", 150)).toBe(true);
    expect(session.pickAttachment?.("att_b", 250)).toBe(true);
    expect(session.pickAttachment?.("att_a", 200)).toBe(false);
    h.deliver(freeze(2, ["att_a", "att_b"]));
    h.deliver(receipt(["att_a", "att_b"]));
    expect(h.sent.map((frame) => frame.type)).toEqual(["auth", "attachment-pick", "attachment-pick"]);
    expect(errors).toEqual([CATALOGS.vi["voice.picksChanged"]]);
    expect(h.tracks[0]?.stopped).toBe(1);
    expect(used).toEqual([]);
    await session.end();
  });

  it("rejects a matching freeze during a correction press before its click reaches the worklet", async () => {
    const h = harness(1, { attachmentPickVersion: 1 });
    const errors: string[] = [];
    const used: (readonly string[])[] = [];
    let pressing = false;
    const session = await open(h, files, {
      isAttachmentPickPending: () => pressing,
      onError: (message) => errors.push(message),
      onAttachmentsUsed: (ids) => used.push(ids),
    });
    h.capture(new Float32Array(2048));
    expect(session.pickAttachment?.("att_a")).toBe(true);
    pressing = true;
    h.deliver(freeze(1, ["att_a"]));
    pressing = false;
    h.deliver(receipt(["att_a"]));
    expect(h.sent.map((frame) => frame.type)).toEqual(["auth", "attachment-pick"]);
    expect(errors).toEqual([CATALOGS.vi["voice.picksChanged"]]);
    expect(h.tracks[0]?.stopped).toBe(1);
    expect(used).toEqual([]);
    await session.end();
  });

  it("rejects even a matching freeze while the worklet marker is pending", async () => {
    const h = harness(1, { attachmentPickVersion: 1, autoEchoPicks: false });
    const errors: string[] = [];
    let frozen = 0;
    const session = await open(h, files, { onError: (message) => errors.push(message), onPicksFrozen: () => frozen++ });
    h.capture(new Float32Array(2048));
    expect(session.pickAttachment?.("att_a")).toBe(true);
    h.deliver(freeze(1, ["att_a"]));
    h.echoPick();
    expect(h.sent.map((frame) => frame.type)).toEqual(["auth"]);
    expect(frozen).toBe(0);
    expect(errors).toEqual([CATALOGS.vi["voice.picksChanged"]]);
    expect(h.tracks[0]?.stopped).toBe(1);
    await session.end();
  });

  it("counts time spent in the event queue against the first press's 15-second freeze deadline", async () => {
    const h = harness(1, { attachmentPickVersion: 1 });
    const errors: string[] = [];
    const session = await open(h, files, { onError: (message) => errors.push(message) });
    const now = vi.spyOn(performance, "now").mockReturnValue(100);
    try {
      h.capture(new Float32Array(2048));
      now.mockReturnValue(500);
      expect(session.pickAttachment?.("att_a", 200)).toBe(true);
      expect(session.pickAttachment?.("att_b", 400)).toBe(true);
      now.mockReturnValue(15_201);
      h.deliver(freeze(2, ["att_a", "att_b"]));
    } finally {
      now.mockRestore();
    }
    expect(h.sent.map((frame) => frame.type)).toEqual(["auth", "attachment-pick", "attachment-pick"]);
    expect(errors).toEqual([CATALOGS.vi["voice.picksChanged"]]);
    await session.end();
  });

  it.each(["Mute", "End"])("ignores a worklet marker that arrives after %s", async (action) => {
    const h = harness(1, { attachmentPickVersion: 1, autoEnd: false, autoEchoPicks: false });
    const session = await open(h, files);
    expect(session.pickAttachment?.("att_a")).toBe(true);
    const ending = action === "End" ? session.end() : session.setMuted(true);
    h.echoPick();
    expect(h.sent.map((frame) => frame.type)).toEqual(["auth", action.toLowerCase()]);
    h.deliver(JSON.stringify({ type: "ended", recordedMessages: 0 }));
    await ending;
  });

  it.each([
    { sequence: 1, ids: ["att_a"] },
    { sequence: 2, ids: ["att_b", "att_a"] },
    { sequence: 2, ids: ["att_a", "att_c"] },
    { sequence: 2, ids: [] },
  ])("stops without acknowledging a stale or mismatched freeze $sequence $ids", async ({ sequence, ids }) => {
    const h = harness(1, { attachmentPickVersion: 1 });
    const errors: string[] = [];
    const used: (readonly string[])[] = [];
    const session = await open(h, files, { onError: (message) => errors.push(message), onAttachmentsUsed: (ids) => used.push(ids) });
    h.capture(new Float32Array(2048));
    session.pickAttachment?.("att_a");
    session.pickAttachment?.("att_b");
    h.deliver(freeze(sequence, ids));
    h.deliver(freeze(2, ["att_a", "att_b"]));
    h.deliver(receipt(ids));
    expect(h.sent.some((frame) => frame.type === "attachment-picks-frozen")).toBe(false);
    expect(errors).toEqual([CATALOGS.vi["voice.picksChanged"]]);
    expect(h.tracks[0]?.stopped).toBe(1);
    expect(used).toEqual([]);
    await session.end();
  });

  it.each(["Mute", "End"])("discards an unresolved selection on %s, even with a freeze in flight", async (action) => {
    const h = harness(1, { attachmentPickVersion: 1, autoEnd: false });
    const used: (readonly string[])[] = [];
    const session = await open(h, files, { onAttachmentsUsed: (ids) => used.push(ids) });
    h.capture(new Float32Array(2048));
    expect(session.pickAttachment?.("att_a")).toBe(true);
    const ending = action === "End" ? session.end() : session.setMuted(true);
    h.capture(new Float32Array(2048));
    expect(h.audioSent).toHaveLength(1);
    expect(session.pickAttachment?.("att_b")).toBe(false);
    h.deliver(freeze(1, ["att_a"]));
    h.deliver(receipt(["att_a"]));
    h.deliver(receipt(files.attachmentIds));
    h.deliver(JSON.stringify({ type: "ended", recordedMessages: 0 }));
    await ending;
    expect(h.sent.map((frame) => frame.type)).toEqual(["auth", "attachment-pick", action.toLowerCase()]);
    expect(used).toEqual([]);
  });

  it("bounds the number of edits on the socket", async () => {
    const h = harness(1, { attachmentPickVersion: 1 });
    const session = await open(h, files);
    for (let i = 0; i < 64; i++) expect(session.pickAttachment?.("att_a")).toBe(true);
    expect(session.pickAttachment?.("att_a")).toBe(false);
    expect(h.sent).toHaveLength(65);
    await session.end();
  });

  it("ignores an unsolicited freeze for a regular selection", async () => {
    const h = harness(1, { attachmentPickVersion: 1 });
    const used: (readonly string[])[] = [];
    const session = await open(h, { ...files, pickWhileSpeaking: false }, { onAttachmentsUsed: (ids) => used.push(ids) });
    expect(session.pickAttachment?.("att_a")).toBeFalsy();
    h.deliver(freeze(1, ["att_a"]));
    h.deliver(receipt(["att_a"]));
    h.deliver(receipt(files.attachmentIds));
    expect(h.sent).toHaveLength(1);
    expect(used).toEqual([files.attachmentIds]);
    await session.end();
  });
});

describe("spoken work in Chat", () => {
  const conversationId = "conv_chat";
  const progress = {
    type: "voice-progress", version: VOICE_PROGRESS_VERSION, conversationId, turnId: "msg_request",
    event: { type: "begin" },
  };

  it("requires an opted-in conversation and a compatible ready frame", async () => {
    const onProgress = vi.fn();
    const old = harness();
    const session = await open(old, { conversationId }, { onProgress });
    expect(old.sent[0]).toMatchObject({ progressVersion: VOICE_PROGRESS_VERSION });
    old.deliver(JSON.stringify(progress));
    expect(onProgress).not.toHaveBeenCalled();
    await session.end();

    const unbound = harness(undefined, { progressVersion: VOICE_PROGRESS_VERSION });
    const other = await open(unbound, {}, { onProgress });
    expect(unbound.sent[0]).not.toHaveProperty("progressVersion");
    unbound.deliver(JSON.stringify(progress));
    expect(onProgress).not.toHaveBeenCalled();
    await other.end();
  });

  it("keeps display events separate from transcripts and actions, including during mute and interruption", async () => {
    const h = harness(undefined, { progressVersion: VOICE_PROGRESS_VERSION, willRecord: true });
    const onProgress = vi.fn();
    const onTranscript = vi.fn();
    const onAppIntent = vi.fn();
    const onWidgetPerform = vi.fn();
    const session = await open(h, { conversationId }, { onProgress, onTranscript, onAppIntent, onWidgetPerform });
    for (const invalid of [
      { conversationId: "conv_other" }, { version: 2 }, { turnId: "conv_bad" },
      { event: { type: "host-control", decision: { kind: "none" } } },
      { event: { type: "widget-perform", request: {} } },
      { event: { type: "tool-end", toolCallId: "tool", status: "unknown", result: "nothing" } },
    ]) h.deliver(JSON.stringify({ ...progress, ...invalid }));
    expect(onProgress).not.toHaveBeenCalled();
    h.deliver(JSON.stringify(progress));
    session.setMuted(true);
    session.setRepliesMuted(true);
    h.deliver(JSON.stringify({ type: "playback-interrupted" }));
    const reasoning = { ...progress, event: { type: "reasoning-delta", text: "Checking" } };
    h.deliver(JSON.stringify(reasoning));
    expect(onProgress.mock.calls).toEqual([[progress], [reasoning]]);
    expect(onTranscript).not.toHaveBeenCalled();
    expect(onAppIntent).not.toHaveBeenCalled();
    expect(onWidgetPerform).not.toHaveBeenCalled();
    await session.end();
    h.deliver(JSON.stringify(progress));
    expect(onProgress).toHaveBeenCalledTimes(2);
  });
});

describe("voice playback", () => {
  const frame = new Int16Array(2400).buffer;
  const decoded = () => new Promise<void>((resolve) => setImmediate(resolve));

  it("reports actual drain through the last received frame, including pending decodes", async () => {
    const h = harness(undefined, { playbackVersion: 1 });
    const session = await open(h);
    h.deliver(frame);
    await decoded();
    let release!: (frame: ArrayBuffer) => void;
    const pending = new Promise<ArrayBuffer>((resolve) => { release = resolve; });
    h.deliver(Object.assign(new Blob(), { arrayBuffer: () => pending }));
    h.deliver(JSON.stringify({ type: "state", state: "listening" }));
    h.finishSource(0);
    expect(h.sent).toHaveLength(1);
    release(frame);
    await decoded();
    h.finishSource(1);
    expect(h.sent.slice(1)).toEqual([{ type: "playback-drained", version: 1, through: 2 }]);
    h.deliver(frame);
    await decoded();
    h.deliver(JSON.stringify({ type: "playback-interrupted" }));
    h.deliver(frame);
    await decoded();
    h.finishSource(2);
    expect(h.sent).toHaveLength(2);
    h.finishSource(3);
    expect(h.sent.at(-1)).toEqual({ type: "playback-drained", version: 1, through: 4 });
    await session.end();
  });

  it("silences queued and late audio without muting capture or replaying skipped frames", async () => {
    const h = harness(undefined, { playbackVersion: 1 });
    const session = await open(h);
    h.deliver(frame);
    h.deliver(frame);
    await decoded();
    let finish!: (value: ArrayBuffer) => void;
    const pending = new Promise<ArrayBuffer>((resolve) => { finish = resolve; });
    h.deliver(Object.assign(new Blob(), { arrayBuffer: () => pending }));
    session.setRepliesMuted(true);
    expect(h.sources).toEqual([{ startAt: 0, stopped: true }, { startAt: 0.1, stopped: true }]);
    expect(h.tracks[0]).toMatchObject({ enabled: true, stopped: 0 });
    h.capture(new Float32Array([0.5]));
    expect(h.audioSent).toEqual([new Int16Array([16384])]);
    h.deliver(frame);
    session.setRepliesMuted(false);
    finish(frame);
    await decoded();
    expect(h.sources).toHaveLength(2);
    h.finishSource(0);
    h.finishSource(1);
    expect(h.sent.slice(1)).toEqual([
      { type: "playback-drained", version: 1, through: 3 },
      { type: "playback-drained", version: 1, through: 4 },
    ]);
    h.deliver(frame);
    await decoded();
    expect(h.sources[2]).toEqual({ startAt: 0, stopped: false });
    h.finishSource(2);
    expect(h.sent.at(-1)).toEqual({ type: "playback-drained", version: 1, through: 5 });
    await session.end();
  });

  it("starts quietly without reporting playback to an older node or turning on a muted mic", async () => {
    const h = harness();
    const session = await open(h, { repliesMuted: true });
    h.deliver(frame);
    await decoded();
    expect(h.sources).toEqual([]);
    session.setMuted(true);
    session.setRepliesMuted(false);
    expect(h.tracks[0]).toMatchObject({ enabled: false, stopped: 0 });
    h.deliver(frame);
    await decoded();
    expect(h.sources).toHaveLength(1);
    expect(h.sent.slice(1)).toEqual([{ type: "mute", muted: true }]);
    await session.end();
  });

  it("does not send playback reports to an older node", async () => {
    const h = harness();
    const session = await open(h);
    h.deliver(frame);
    await decoded();
    h.finishSource(0);
    expect(h.sent).toHaveLength(1);
    await session.end();
  });

  it("lets the tail of a completed reply play even if its last frame is still decoding", async () => {
    const h = harness();
    const session = await open(h);
    h.deliver(frame);
    h.deliver(JSON.stringify({ type: "state", state: "speaking" }));
    await decoded();
    h.deliver(frame);
    h.deliver(JSON.stringify({ type: "state", state: "listening" }));
    await decoded();
    expect(h.sources).toEqual([{ startAt: 0, stopped: false }, { startAt: 0.1, stopped: false }]);
    await session.end();
  });

  it("immediately silences current and queued sound, skips a late decode and starts the next reply on time", async () => {
    const h = harness();
    const session = await open(h);
    h.deliver(frame);
    h.deliver(frame);
    await decoded();
    let release!: (frame: ArrayBuffer) => void;
    const pending = new Promise<ArrayBuffer>((resolve) => {
      release = resolve;
    });
    h.deliver(Object.assign(new Blob(), { arrayBuffer: () => pending }));

    h.deliver(JSON.stringify({ type: "playback-interrupted" }));
    expect(h.sources).toEqual([{ startAt: 0, stopped: true }, { startAt: 0.1, stopped: true }]);
    expect(h.tracks[0]).toMatchObject({ enabled: true, stopped: 0 });
    expect(h.contextClosed()).toBe(false);
    expect(h.sent.map((message) => message.type)).toEqual(["auth"]);
    h.capture(new Float32Array([0.5]));
    expect(h.audioSent).toEqual([new Int16Array([16384])]);

    h.deliver(frame);
    await decoded();
    release(frame);
    await decoded();
    expect(h.sources.slice(2)).toEqual([{ startAt: 0, stopped: false }]);
    await session.end();
  });

  it("silences queued, decoding and arriving audio before the node acknowledges End", async () => {
    const h = harness(undefined, { autoEnd: false, playbackVersion: 1 });
    const onEnded = vi.fn();
    const session = await open(h, {}, { onEnded });
    h.deliver(frame);
    h.deliver(frame);
    await decoded();
    let release!: (audio: ArrayBuffer) => void;
    const pending = new Promise<ArrayBuffer>((resolve) => { release = resolve; });
    h.deliver(Object.assign(new Blob(), { arrayBuffer: () => pending }));

    const ending = session.end();
    expect(h.tracks[0]?.stopped).toBe(1);
    expect(h.sources.map((source) => source.stopped)).toEqual([true, true]);
    release(frame);
    h.deliver(frame);
    await decoded();
    expect(h.sources).toHaveLength(2);
    expect(onEnded).not.toHaveBeenCalled();
    expect(h.sent.map((message) => message.type)).toEqual(["auth", "end"]);

    h.deliver(JSON.stringify({ type: "ended", recordedMessages: 3 }));
    await ending;
    expect(onEnded).toHaveBeenCalledExactlyOnceWith(3);
    expect(h.contextClosed()).toBe(true);
  });

  it("ignores pending and newly delivered audio once the session ends", async () => {
    const h = harness();
    const session = await open(h);
    h.deliver(frame);
    await session.end();
    h.deliver(frame);
    await decoded();
    expect(h.sources).toEqual([]);
  });
});

describe("mute and end on the transport", () => {
  it("mute stops the track producing and tells the node", async () => {
    const h = harness();
    const session = await open(h);

    session.setMuted(true);
    expect(h.tracks[0]?.enabled).toBe(false);
    expect(h.sent.some((frame) => frame.type === "mute" && frame.muted === true)).toBe(true);

    // And it is a mute rather than a stop: the microphone is usable again without a new session.
    session.setMuted(false);
    expect(h.tracks[0]?.enabled).toBe(true);
    expect(h.sent.some((frame) => frame.type === "mute" && frame.muted === false)).toBe(true);
  });

  it("end tells the node, stops every capture track, and closes the audio context", async () => {
    const h = harness();
    const session = await open(h);
    expect(h.tracks[0]?.stopped).toBe(0);

    await session.end();

    expect(h.sent.some((frame) => frame.type === "end")).toBe(true);
    expect(h.tracks[0]?.stopped).toBe(1);
    expect(h.contextClosed()).toBe(true);
  });

  it("a muted session still ends, rather than being left open because it was silent", async () => {
    const h = harness();
    const session = await open(h);

    session.setMuted(true);
    await session.end();

    expect(h.tracks[0]?.stopped).toBe(1);
    expect(h.contextClosed()).toBe(true);
  });
});

describe("what is on the screen while somebody speaks", () => {
  type Heard = Parameters<NonNullable<StartVoiceSessionOptions["turnScreen"]>["remember"]>[0];
  const screenOf = () => {
    const state: { press?: Heard | undefined; shown: unknown[]; asked: (number | null)[] } = { shown: [], asked: [] };
    const screen: NonNullable<StartVoiceSessionOptions["turnScreen"]> = {
      clientId: "client_here",
      remember: (heard) => {
        state.press = heard;
        return () => { state.press = undefined; };
      },
      at: (time) => {
        state.asked.push(time);
        return null;
      },
      forMessage: () => undefined,
      captures: async () => ({ attachmentIds: [], refused: "off" }),
      show: (marks) => void state.shown.push(marks),
    };
    return { state, screen };
  };
  const chunk = new Float32Array(1_600).fill(0.1);

  it("is offered, remembered only for a node that asks for it, and never without a conversation", async () => {
    const { state, screen } = screenOf();
    const h = harness(undefined, { turnSceneVersion: 1 });
    await open(h, { conversationId: "conv_here", turnScreen: screen });
    expect(h.sent[0]).toMatchObject({ type: "auth", turnScene: { version: 1, clientId: "client_here" } });
    expect(state.press).toBeDefined();
    const older = screenOf();
    await open(harness(), { conversationId: "conv_here", turnScreen: older.screen });
    expect(older.state.press).toBeUndefined();
    const nowhere = harness(undefined, { turnSceneVersion: 1 });
    await open(nowhere, { turnScreen: screenOf().screen });
    expect(nowhere.sent[0]).not.toHaveProperty("turnScene");
  });

  it("places a press by the audio on both sides of it, and tells its marker from a file's", async () => {
    const { state, screen } = screenOf();
    const h = harness(1, { turnSceneVersion: 1, attachmentPickVersion: 1, autoEchoPicks: false });
    const session = await open(h, { conversationId: "conv_here", turnScreen: screen, attachmentIds: ["att_one", "att_two"], pickWhileSpeaking: true });
    h.capture(chunk);
    state.press?.({ ref: "item:sitem_a", label: "A", at: performance.now() + 1 });
    session.pickAttachment?.("att_one");
    h.capture(chunk);
    h.echoPick();
    h.echoPick();
    expect(h.sent.slice(1)).toEqual([
      { type: "turn-press", version: 1, clientId: "client_here", sequence: 1, since: 1_600, through: 3_200, ref: "item:sitem_a", label: "A" },
      { type: "attachment-pick", version: 1, sequence: 1, since: 1_600, through: 3_200, attachmentId: "att_one", selected: true },
    ]);
  });

  it("forgets presses and the screen when the microphone is muted, and starts afresh when it is on again", async () => {
    const { state, screen } = screenOf();
    const h = harness(undefined, { turnSceneVersion: 1, autoEchoPicks: false });
    const session = await open(h, { conversationId: "conv_here", turnScreen: screen });
    state.press?.({ ref: "item:sitem_a", label: "A", at: performance.now() });
    session.setMuted(true);
    expect(state.press).toBeUndefined();
    h.deliver(JSON.stringify({ type: "turn-scene-ask", version: 1, turn: 1, sample: null }));
    expect(state.asked).toEqual([]);
    expect(h.sent.at(-1)).toEqual({ type: "turn-scene", version: 1, turn: 1, snapshot: null });
    session.setMuted(false);
    h.echoPick();
    state.press?.({ ref: "item:sitem_b", label: "B", at: performance.now() });
    h.echoPick();
    expect(h.sent.filter((frame) => frame.type === "turn-press")).toEqual([expect.objectContaining({ sequence: 1, ref: "item:sitem_b" })]);
    await session.end();
    expect(state.press).toBeUndefined();
  });

  it("dates a spoken command to where its own sentence began, through a pause and past an earlier noise", async () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    try {
      const h = harness(undefined, { turnSceneVersion: 1 });
      const onAppIntent = vi.fn();
      await open(h, { conversationId: "conv_here", turnScreen: screenOf().screen }, { onAppIntent });
      for (const at of [1_000, 9_000, 17_000]) {
        clock.mockReturnValue(at);
        h.capture(chunk);
      }
      const began = (turn: number, sample: number) => h.deliver(JSON.stringify({ type: "turn-scene-ask", version: 1, turn, sample }));
      const heard = (text: string, final: boolean) => h.deliver(JSON.stringify({ type: "transcript", role: "user", text, final }));
      began(1, 1_600);
      began(2, 3_200);
      heard("bỏ ảnh", false);
      began(3, 4_800);
      heard("bỏ ảnh thứ hai", true);
      const decision = { kind: "intent", intent: { kind: "tray.remove", trayPosition: 2, trayThing: "picture" }, requiresConfirmation: false, readBack: "Bỏ ảnh thứ hai." };
      h.deliver(JSON.stringify({ type: "app-intent", decision }));
      expect(onAppIntent.mock.calls).toEqual([[decision, 9_000]]);
    } finally {
      clock.mockRestore();
    }
  });

  it("shows what the node understood, and starts nothing by itself", async () => {
    const { state, screen } = screenOf();
    const h = harness(undefined, { turnSceneVersion: 1 });
    const onAppIntent = vi.fn();
    await open(h, { conversationId: "conv_here", turnScreen: screen }, { onAppIntent });
    const marks = { state: "found", targets: [{ ref: "item:sitem_a", label: "A", why: "pressed" }] };
    h.deliver(JSON.stringify({ type: "turn-targets", version: 1, turn: 1, ...marks }));
    h.deliver(JSON.stringify({ type: "turn-targets", version: 1, turn: 1, state: "found", targets: [{ ref: "javascript:alert(1)", label: "A", why: "pressed" }] }));
    expect(state.shown).toEqual([marks]);
    expect(onAppIntent).not.toHaveBeenCalled();
  });
});
