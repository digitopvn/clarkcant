import { useLayoutEffect, useRef, useState } from "react";

import type { PhotoEdits } from "@clarkcant/contracts";
import { randomUuid } from "@clarkcant/contracts";

import type { GatewayClient } from "./api.ts";
import { desktopIsAway, onDesktopAway } from "./desktop-away.ts";
import { useT } from "./i18n/locale-context.tsx";

/** False when the photo has been closed since it was asked for. */
type OpenPhotoMicrophone = () => boolean;

/** The photo's microphone while it is on, for whoever has to close it because the person goes on talking on another screen. */
export interface PhotoMicrophone {
  stop: () => void;
  /** Opens it again when the person comes back. */
  again: OpenPhotoMicrophone;
}

export interface PhotoVoiceClient extends Pick<GatewayClient, "openVoiceSession"> {
  /** Opens the microphone, unless another screen has the talk: then the person is asked first. */
  talk: (open: OpenPhotoMicrophone) => void;
  onMicrophone: (microphone: PhotoMicrophone | undefined) => void;
}

/** The revision lives only for this gesture. Aborting also stops an already-open photo microphone. */
export function usePhotoVoice(client: PhotoVoiceClient | undefined, apply: (edits: PhotoEdits) => string) {
  const t = useT();
  const active = useRef<AbortController | undefined>(undefined);
  const [phase, setPhase] = useState<"idle" | "opening" | "listening">("idle");
  const [message, setMessage] = useState("");

  const stop = () => {
    if (active.current) active.current.abort();
    setMessage("");
  };

  /** The photo that is open, and nothing once it was closed. */
  const current = useRef<PhotoVoiceClient | undefined>(undefined);
  useLayoutEffect(() => {
    current.current = client;
    const hide = () => {
      if (document.hidden) active.current?.abort();
    };
    document.addEventListener("visibilitychange", hide);
    const unwatch = onDesktopAway(() => active.current?.abort());
    return () => {
      unwatch();
      document.removeEventListener("visibilitychange", hide);
      current.current = undefined;
      active.current?.abort();
    };
  }, [client]);

  const open = async () => {
    if (active.current || !client || document.hidden || desktopIsAway()) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    const fail = () => {
      if (signal.aborted) return;
      controller.abort();
      setMessage(t("photo.voiceFailed"));
    };
    const duration = 30_000;
    const deadline = performance.now() + duration;
    const timeout = window.setTimeout(fail, duration);
    signal.addEventListener("abort", () => {
      window.clearTimeout(timeout);
      active.current = undefined;
      client.onMicrophone(undefined);
      setPhase("idle");
      setMessage("");
    }, { once: true });
    setPhase("opening");
    setMessage("");
    client.onMicrophone({ stop: () => controller.abort(), again });
    try {
      await client.openVoiceSession({
        signal,
        photoEdit: { version: 1, revision: randomUuid() },
        onPhotoEdit(edits) {
          if (signal.aborted || document.hidden) return;
          // A queued socket message can run before an overdue timer on a busy page.
          if (performance.now() >= deadline) return fail();
          controller.abort();
          setMessage(apply(edits));
        },
        events: {
          onState(state) {
            if (state === "failed" || state === "reconnecting") fail();
          },
          onTranscript() {},
          onError: fail,
          onEnded: fail,
        },
      });
      if (!signal.aborted) setPhase("listening");
    } catch {
      fail();
    }
  };
  const again: OpenPhotoMicrophone = () => {
    if (current.current !== client) return false;
    void open();
    return true;
  };
  const toggle = () => {
    if (active.current) stop();
    else client?.talk(again);
  };
  return { phase, message, toggle, stop };
}
