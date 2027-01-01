import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";

import { conversationIdSchema, type OtherScreen, type ScreenShape, type WorkspaceClientId } from "@clarkcant/contracts";

import type { GatewayClient } from "../../api.ts";
import { createScreenLink, type ScreenLink } from "../handoff.ts";
import { pageClientId } from "../workspace-ids.ts";
import { readScreenShape } from "./screen-shape.ts";

/** Untouched for longer than this, a screen that is still in front has nobody at it. */
const USED_MS = 3 * 60_000;

/** Opens the microphone here. Resolves to why it could not, as `openVoice` does. */
export type OpenTalk = () => Promise<string | undefined> | undefined | void;

export interface Screens {
  /** Where the conversation went when it was taken over elsewhere, until it is put away. */
  movedTo: ScreenShape | undefined;
  /** Another screen has the voice conversation, and the person was asked whether to go on here. */
  asking: OtherScreen | undefined;
  taking: boolean;
  /** Open the microphone, unless another screen has it: then the person is asked first, and nothing is opened. */
  talk: (open: OpenTalk) => Promise<string | undefined>;
  /** The person's answer to that question, or "go on here" on the screen the talk was taken from. */
  goOnHere: () => Promise<string | undefined>;
  stayThere: () => void;
  /** Those of the notices that arrived that are this screen's to show. */
  tells: ScreenLink["tells"];
  /** The person is at this screen now: it is in front and was touched lately, or they are talking to it. */
  attended: () => boolean;
  /** Another screen has the voice conversation now. */
  otherTalks: () => Promise<boolean>;
}

/** This page among the person's other screens (`workspace/handoff.ts`), for as long as it is open. */
export function useScreens(input: {
  client: GatewayClient;
  clientId: WorkspaceClientId;
  conversationId: string | undefined;
  /** The voice conversation is here, or about to be. */
  voice: boolean;
  /** Whether this page could show a notice outside itself, as last found out. */
  canNotify: RefObject<boolean>;
  /** Close the microphone and stop speaking: the person goes on elsewhere. */
  onLetGo: () => void;
  /** How the microphone is opened when nothing more particular was asked for. */
  open: OpenTalk;
}): Screens {
  const latest = useRef(input);
  latest.current = input;
  const used = useRef(Date.now());
  const [link] = useState<ScreenLink>(() =>
    createScreenLink({
      api: {
        report: (...args) => latest.current.client.screens.report(...args),
        takeOver: (...args) => latest.current.client.screens.takeOver(...args),
        leave: (...args) => latest.current.client.screens.leave(...args),
      },
      // A duplicated tab has the first one's id, and would answer for it: these are two pages, each with a microphone.
      clientId: pageClientId(input.clientId),
      read: () => {
        const { conversationId, voice, canNotify } = latest.current;
        const inFront = document.visibilityState === "visible" && document.hasFocus();
        const here = conversationIdSchema.safeParse(conversationId);
        return {
          shape: readScreenShape(),
          // Talking is being there, whether or not anything was touched meanwhile.
          attended: inFront && (voice || Date.now() - used.current < USED_MS),
          conversationId: here.success ? here.data : null,
          voice,
          notifies: canNotify.current && !inFront,
        };
      },
      hidden: () => document.visibilityState !== "visible",
      onLetGo: () => latest.current.onLetGo(),
    }),
  );

  useEffect(() => {
    const touched = (): void => {
      const away = Date.now() - used.current >= USED_MS;
      used.current = Date.now();
      if (away) link.changed();
    };
    const gone = (): void => link.stop();
    const back = (): void => {
      link.start();
      link.changed();
    };
    const hand = ["pointerdown", "keydown", "wheel"] as const;
    const front = ["focus", "blur", "online"] as const;
    link.start();
    for (const name of hand) window.addEventListener(name, touched, { capture: true, passive: true });
    for (const name of front) window.addEventListener(name, link.changed);
    document.addEventListener("visibilitychange", link.changed);
    window.addEventListener("pagehide", gone);
    // A page the browser kept whole and showed again is here again.
    window.addEventListener("pageshow", back);
    return () => {
      for (const name of hand) window.removeEventListener(name, touched, { capture: true });
      for (const name of front) window.removeEventListener(name, link.changed);
      document.removeEventListener("visibilitychange", link.changed);
      window.removeEventListener("pagehide", gone);
      window.removeEventListener("pageshow", back);
      link.stop();
    };
  }, [link]);
  useEffect(() => link.changed(), [link, input.voice, input.conversationId]);

  const { movedTo, taking } = useSyncExternalStore(link.subscribe, link.getState);
  const [asking, setAsking] = useState<{ there: OtherScreen; open: OpenTalk }>();

  /** A press that is being asked about. A second one meanwhile is the same wish. */
  const pressing = useRef(false);
  const talk = useCallback(
    async (open: OpenTalk): Promise<string | undefined> => {
      if (pressing.current) return undefined;
      pressing.current = true;
      const there = await link.talkingElsewhere().finally(() => (pressing.current = false));
      if (there !== undefined) {
        setAsking({ there, open });
        return undefined;
      }
      link.dismissMoved();
      return (await open()) ?? undefined;
    },
    [link],
  );
  const goOnHere = useCallback(async (): Promise<string | undefined> => {
    const open = asking?.open ?? latest.current.open;
    try {
      await link.takeOver();
    } finally {
      setAsking(undefined);
    }
    return (await open()) ?? undefined;
  }, [asking, link]);
  const stayThere = useCallback(() => {
    setAsking(undefined);
    link.dismissMoved();
  }, [link]);

  const attended = useCallback(
    (): boolean => document.visibilityState === "visible" && document.hasFocus() && (latest.current.voice || Date.now() - used.current < USED_MS),
    [],
  );
  const otherTalks = useCallback(async (): Promise<boolean> => (await link.talkingElsewhere()) !== undefined, [link]);

  return { movedTo, asking: asking?.there, taking, talk, goOnHere, stayThere, tells: link.tells, attended, otherTalks };
}
