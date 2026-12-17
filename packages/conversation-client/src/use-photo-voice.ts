import { useLayoutEffect, useRef, useState } from "react";

import type { PhotoEditIntent } from "@clarkcant/contracts";

import type { GatewayClient } from "./api.ts";
import { useT } from "./i18n/locale-context.tsx";

export type PhotoVoiceClient = Pick<GatewayClient, "openVoiceSession">;

/** The revision lives only for this gesture. Aborting also stops an already-open photo microphone. */
export function usePhotoVoice(client: PhotoVoiceClient | undefined, apply: (edit: PhotoEditIntent) => string) {
  const t = useT();
  const active = useRef<AbortController | undefined>(undefined);
  const [phase, setPhase] = useState<"idle" | "opening" | "listening">("idle");
  const [message, setMessage] = useState("");

  const stop = () => {
    if (active.current) active.current.abort();
    setMessage("");
  };

  useLayoutEffect(() => {
    const hide = () => {
      if (document.hidden) active.current?.abort();
    };
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      active.current?.abort();
    };
  }, [client]);

  const toggle = async () => {
    if (active.current) return stop();
    if (!client || document.hidden) return;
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
      setPhase("idle");
      setMessage("");
    }, { once: true });
    setPhase("opening");
    setMessage("");
    try {
      await client.openVoiceSession({
        signal,
        photoEdit: { version: 1, revision: crypto.randomUUID() },
        onPhotoEdit(edit) {
          if (signal.aborted || document.hidden) return;
          // A queued socket message can run before an overdue timer on a busy page.
          if (performance.now() >= deadline) return fail();
          controller.abort();
          setMessage(apply(edit));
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
  return { phase, message, toggle, stop };
}
