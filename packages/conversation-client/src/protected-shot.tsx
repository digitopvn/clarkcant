import { useEffect, useRef, useState, type ReactElement } from "react";

import { DESKTOP_CONTEXT_VERSION, type ProtectedShot, desktopRefExpiresAt } from "@clarkcant/contracts";

import { GatewayError } from "./api.ts";
import type { ContextRefusal, DesktopContextClient } from "./desktop-context.ts";
import { refusalText } from "./DesktopContextTray.tsx";
import { useLocale } from "./i18n/locale-context.tsx";
import type { MessageKey } from "./i18n/messages.ts";
import { LiveNote } from "./surface-status.tsx";
import { useDesktopContext } from "./use-desktop-context.ts";
import { canTakeFromScreen, shotFromFile, shotFromScreen, type LocalShot } from "./local-shot.ts";
import type { TakeShot, WebsiteShot } from "./website-preview-shots.ts";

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

const LOCAL_WORDS = {
  blank: "shot.refused.CAPTURE_REFUSED", repeated: "shot.refused.CAPTURE_REFUSED",
  cancelled: "shot.refused.cancelled", unreadable: "shot.refused.unreadable",
} as const satisfies Record<string, MessageKey>;

/**
 * The step only the person can do: their dashboard, in the same preview as the public pictures.
 *
 * The desktop app has them draw a frame and the node keeps that picture. In a browser they pick a tab, or a picture they
 * have, and it stays in this page until they attach it. With a picture in place, the same step takes another one.
 */
export function DashboardStep({ taskId, shot, present, others, add, take, t }: {
  /** The request the picture belongs to, which a retake of another picture does not change. */
  taskId: string;
  shot: ProtectedShot;
  present: boolean;
  /** The digests of the pictures beside it. */
  others: readonly string[];
  add: (shot: WebsiteShot) => void;
  take: TakeShot | undefined;
  t: (key: MessageKey) => string;
}): ReactElement {
  const { client, status } = useDesktopContext(useLocale());
  const [working, setWorking] = useState(false);
  const [said, setSaid] = useState<string>();
  const chooser = useRef<HTMLInputElement>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  const desktop = client !== undefined && status !== undefined && take !== undefined && shot.ways.includes("desktop-capture");
  const allowed = !desktop || (status.grants.capture && status.grants.storage && status.grants.export);
  const screen = !desktop && canTakeFromScreen();

  const run = async (work: () => Promise<string | undefined>) => {
    if (working) return;
    setWorking(true);
    setSaid(undefined);
    const message = await work();
    if (!live.current) return;
    setWorking(false);
    setSaid(message);
  };
  const keep = (made: LocalShot): string | undefined => {
    if (!live.current) return;
    const refused = !made.ok ? made.refused : others.includes(made.digest) ? "repeated" : undefined;
    if (refused || !made.ok) return t(LOCAL_WORDS[refused ?? "unreadable"]);
    add({
      slot: "dashboard", file: made.file,
      preview: { version: 1, conversationId: shot.conversationId, digest: made.digest as WebsiteShot["preview"]["digest"],
        width: made.width, height: made.height, expiresAt: shot.expiresAt },
    });
    return undefined;
  };
  const fromDesktop = async () => {
    if (!client || !take) return;
    let kept: WebsiteShot["preview"] | undefined;
    const outcome = await captureForShot(client, taskId, shot, async (...input) => { kept = await take(...input) ?? undefined; });
    if (live.current && outcome.kind === "taken" && kept) add({ slot: "dashboard", preview: kept, taskId });
    return shotOutcomeText(t, outcome);
  };
  const choose = () => chooser.current?.click();
  const onScreen = desktop && !present || screen;

  return (
    <div className="cc-card-actions" data-dashboard-step={working ? "working" : present ? "present" : "waiting"}>
      {!present && (
        <p className="cc-freshness">
          {t(desktop ? allowed ? "shot.hint" : "shot.permission" : screen ? "shot.hint.browser" : "shot.hint.choose")} {t("shot.skip")}
        </p>
      )}
      {onScreen && (
        <button
          type="button" className="cc-action" data-shot-capture="" aria-disabled={working} disabled={!allowed}
          onClick={() => void run(desktop ? fromDesktop : async () => keep(await shotFromScreen()))}
        >
          {t(present ? "shot.again" : "shot.add")}
        </button>
      )}
      <button type="button" className="cc-action" data-shot-choose="" aria-disabled={working} onClick={() => { if (!working) choose(); }}>
        {t(present ? "shot.chooseOther" : onScreen ? "shot.choose" : "shot.add")}
      </button>
      <input
        ref={chooser} type="file" accept="image/png,image/jpeg,image/webp" hidden aria-label={t("shot.choose")}
        onChange={({ currentTarget }) => {
          const file = currentTarget.files?.[0];
          // The same file can be chosen again after it was refused.
          currentTarget.value = "";
          if (file) void run(async () => keep(await shotFromFile(file)));
        }}
      />
      <LiveNote phase={working ? "pending" : said ? "needs-action" : undefined}>{working ? t("shot.working") : said}</LiveNote>
    </div>
  );
}
