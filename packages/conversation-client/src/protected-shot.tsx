import { useEffect, useRef, useState, type ReactElement } from "react";

import { DESKTOP_CONTEXT_VERSION, type ProtectedShot, desktopRefExpiresAt } from "@clarkcant/contracts";

import { GatewayError } from "./api.ts";
import type { ContextRefusal, DesktopContextClient } from "./desktop-context.ts";
import { refusalText } from "./DesktopContextTray.tsx";
import { useLocale } from "./i18n/locale-context.tsx";
import type { MessageKey } from "./i18n/messages.ts";
import { LiveNote } from "./surface-status.tsx";
import { useDesktopContext } from "./use-desktop-context.ts";
import type { TakeShot } from "./website-preview-shots.ts";

export type ShotOutcome = { kind: "taken" } | { kind: "stopped" } | { kind: "desktop"; refusal: ContextRefusal } | { kind: "node"; code: string };

const base64 = async (file: Blob): Promise<string> => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
};

/**
 * One picture of the person's own screen, for one waiting shot.
 *
 * The desktop's main process asks, draws the frame and holds the picture; this side never sees more than the rectangle
 * the person chose. It is handed on only when the shell says it was captured for this shot, and forgotten there after.
 */
export async function captureForShot(
  client: Pick<DesktopContextClient, "pickRegion" | "attach" | "release">, taskId: string, shot: ProtectedShot, take: TakeShot,
): Promise<ShotOutcome> {
  const drawn = await client.pickRegion(shot.shotId);
  if (!drawn.ok) return drawn.refused === "STOPPED" ? { kind: "stopped" } : { kind: "desktop", refusal: drawn };
  const ref = drawn.collection.items[0];
  if (ref === undefined) return { kind: "desktop", refusal: { ok: false, refused: "NO_ANSWER" } };
  try {
    // An older shell draws the frame but cannot say what it was for.
    if (ref.shotId !== shot.shotId) return { kind: "desktop", refusal: { ok: false, refused: "NO_ANSWER" } };
    const answer = await client.attach(ref.handle);
    if (!answer.ok) return { kind: "desktop", refusal: answer };
    const request = {
      version: DESKTOP_CONTEXT_VERSION, conversationId: shot.conversationId, shotId: shot.shotId, ref, contentBase64: await base64(answer.file),
      // This window is on the desktop that took it, so both ends of this are one clock.
      remainingMs: Math.max(0, desktopRefExpiresAt(ref) - Date.now()),
    } as const;
    try {
      await take(taskId, request);
    } catch (cause) {
      if (cause instanceof GatewayError) throw cause;
      // The answer was lost, and maybe not the picture: the node answers the very same one with the card it made of it.
      await take(taskId, request);
    }
    return { kind: "taken" };
  } catch (cause) {
    return { kind: "node", code: cause instanceof GatewayError ? cause.code : "UNANSWERED" };
  } finally {
    void client.release(ref.handle);
  }
}

const NODE_WORDS = {
  CAPTURE_REFUSED: "shot.refused.CAPTURE_REFUSED", CAPTURE_EXPIRED: "shot.refused.CAPTURE_EXPIRED", SHOT_TAKEN: "shot.refused.SHOT_TAKEN",
  SHOT_NOT_WAITING: "shot.expired", SHOT_BUSY: "shot.refused.unanswered", UNANSWERED: "shot.refused.unanswered",
} as const satisfies Record<string, MessageKey>;

/** What came of it, in words. Nothing is said for a frame the person let go of. */
export function shotOutcomeText(t: (key: MessageKey) => string, outcome: ShotOutcome): string | undefined {
  if (outcome.kind === "stopped") return undefined;
  if (outcome.kind === "taken") return t("shot.taken");
  if (outcome.kind === "desktop") return refusalText(t, outcome.refusal);
  return t(Object.hasOwn(NODE_WORDS, outcome.code) ? NODE_WORDS[outcome.code as keyof typeof NODE_WORDS] : "shot.refused.other");
}

/** The way on that this very window has. A browser has none: the card's own words already say where there is one. */
export function ProtectedShotCapture({ taskId, shot, take, t }: {
  taskId: string; shot: ProtectedShot; take: TakeShot; t: (key: MessageKey) => string;
}): ReactElement | null {
  const { client, status } = useDesktopContext(useLocale());
  const [state, setState] = useState<"idle" | "working" | ShotOutcome>("idle");
  const [expired, setExpired] = useState(() => Date.parse(shot.expiresAt) <= Date.now());
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    const timer = setTimeout(() => setExpired(true), Math.max(0, Date.parse(shot.expiresAt) - Date.now()));
    return () => { live.current = false; clearTimeout(timer); };
  }, [shot.expiresAt]);
  if (client === undefined || status === undefined || !shot.ways.includes("desktop-capture")) return null;
  const { capture, storage, export: leave } = status.grants;
  const allowed = capture && storage && leave;
  const outcome = typeof state === "object" ? state : undefined;
  const said = expired && outcome?.kind !== "taken" ? t("shot.expired") : outcome && shotOutcomeText(t, outcome);
  const run = async () => {
    setState("working");
    const next = await captureForShot(client, taskId, shot, take);
    if (live.current) setState(next);
  };
  return (
    <div className="cc-card-actions" data-protected-shot={outcome?.kind ?? (expired ? "expired" : allowed ? String(state) : "permission")}>
      {!expired && outcome?.kind !== "taken" && (
        <>
          <button type="button" className="cc-action" data-shot-capture disabled={!allowed || state === "working"} onClick={() => void run()}>
            {t("shot.capture")}
          </button>
          <p className="cc-freshness">{t(allowed ? "shot.hint" : "shot.permission")}</p>
        </>
      )}
      <LiveNote phase={state === "working" ? "pending" : outcome?.kind === "taken" ? "success" : said ? "needs-action" : undefined}>
        {state === "working" ? t("shot.working") : said}
      </LiveNote>
    </div>
  );
}
