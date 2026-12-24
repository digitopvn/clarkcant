import { useCallback, useEffect, useState, type ReactElement } from "react";

import { listedImageEditPrice, usesCopiesOrParts, type ImageEditSetup, type ImageEditView } from "@clarkcant/contracts";

import { formatFileSize } from "./attachments.ts";
import { fillMessage } from "./i18n/fill-message.ts";
import { useLocale, useT } from "./i18n/locale-context.tsx";
import type { MessageKey } from "./i18n/messages.ts";
import type { PhotoRevision } from "./local-photo-removal.ts";
import { sameArea, type LocalPhoto, type PhotoRegion } from "./local-photo.ts";
import { partToSend, usePhotoCopy, wholeOf, type PhotoCopy } from "./photo-service-copy.ts";
import { transformationsOf } from "./photo-service-edit.ts";
import type { PhotoServiceClient, PhotoServiceState } from "./photo-service-job.ts";

/**
 * What the photo editor says about its image service: what a send would hand over, and where one stands.
 *
 * Host-owned text only. The company, the address and the price come from the node's own adapter, never from a widget, a
 * message or the service's answer, and the button that allows a send is pressed by the person looking at them.
 */

export function usdLabel(locale: string, usd: number): string {
  return new Intl.NumberFormat(locale, { style: "currency", currency: "USD", maximumFractionDigits: 3 }).format(usd);
}

export function dayLabel(locale: string, day: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
}

/** The node's answer about its image service, read when it is about to matter and again on request. */
export function usePhotoServiceSetup(client: PhotoServiceClient | undefined, wanted: boolean) {
  const [setup, setSetup] = useState<ImageEditSetup>();
  const [failed, setFailed] = useState(false);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (!client || !wanted) return;
    let live = true;
    setFailed(false);
    client.imageEditSetup().then(
      (answer) => { if (live) setSetup(answer); },
      () => { if (live) { setSetup(undefined); setFailed(true); } },
    );
    return () => { live = false; };
  }, [client, wanted, asked]);
  const reload = useCallback(() => setAsked((count) => count + 1), []);
  return { setup, failed, reload };
}

export interface PhotoServiceOfferProps {
  client: PhotoServiceClient;
  service: ReturnType<typeof usePhotoServiceSetup>;
  filename: string;
  photo: LocalPhoto;
  /** The version on screen, which is the one a press sends, and what it is called. */
  edit: PhotoRevision;
  version: string;
  mark: PhotoRegion;
  /** The mark cannot be sent as it stands. */
  blocked: boolean;
  /** Given the copy whose size was on screen when the button was pressed. */
  onSend: (copy: PhotoCopy) => void;
  onOpenSettings: () => void;
}

/** Beside the fill this device can do: what an image service would do, what it would be given, and what it costs. */
export function PhotoServiceOffer(props: PhotoServiceOfferProps): ReactElement {
  const { client, service: { setup, failed, reload }, filename, photo, edit, version, mark, blocked, onSend, onOpenSettings } = props;
  const t = useT();
  const locale = useLocale();
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState(false);
  const whole = wholeOf(photo.source);
  const view = edit.crop ?? whole;
  const part = setup?.keySaved && !setup.refused ? partToSend(view, mark, setup.offer.maxPixels) : undefined;
  const { copy, failed: unprepared } = usePhotoCopy(photo, edit, part);
  const shell = (state: string, content: ReactElement): ReactElement => (
    <section className="cc-photo-service" data-photo-service={state} aria-label={t("photo.service.heading")}>
      <strong>{t("photo.service.heading")}</strong>
      {content}
    </section>
  );
  if (failed) {
    return shell("unread", <>
      <p role="alert">{t("photo.service.unread")}</p>
      <button type="button" className="cc-action" onClick={reload}>{t("photo.service.again")}</button>
    </>);
  }
  if (!setup) return shell("reading", <p role="status">{t("photo.service.reading")}</p>);
  const { offer, keySaved, allowed } = setup;
  const { name, company, host, price } = offer;
  if (!keySaved) {
    return shell("no-key", <>
      <p>{fillMessage(t("photo.service.noKey"), { company })}</p>
      <button type="button" className="cc-action" data-photo-service-settings onClick={onOpenSettings}>{t("photo.service.openSettings")}</button>
    </>);
  }
  if (setup.refused) return shell("policy", <p>{t("photo.service.policy")}</p>);
  const tooLarge = () => shell("too-large", <p>{fillMessage(t("photo.service.tooLarge"), { name, limit: Math.floor(offer.maxPixels / 1_000_000) })}</p>);
  // A computer that has not been updated yet takes only a plain PNG, all of it.
  if (!setup.copies) {
    if (usesCopiesOrParts({ source: { ...(photo.converted && { copy: { from: photo.converted } }) }, transformations: transformationsOf(edit) })) {
      return shell("copy-first", <p>{t("photo.service.copyFirst")}</p>);
    }
    if (!part || !sameArea(part, whole)) return tooLarge();
  }
  if (!part) {
    // Until something is marked, a photo too large to be sent whole has no part to name.
    if (!sameArea(mark, view)) return tooLarge();
    return shell("mark-first", <p>{fillMessage(t("photo.service.markFirst"), { name, limit: Math.floor(offer.maxPixels / 1_000_000) })}</p>);
  }
  const { width, height } = part;
  const what = fillMessage(t(!sameArea(part, view) ? "photo.service.whatPart" : photo.converted ? "photo.service.whatCopy" : "photo.service.whatWhole"), {
    version, width, height, size: copy ? formatFileSize(copy.png.length) : t("photo.service.preparing"),
  });
  const ready = copy !== undefined && !blocked;
  const listed = listedImageEditPrice(price, width, height);
  const cost = price.kind === "unknown" || listed === undefined
    ? fillMessage(t("photo.service.priceUnknown"), { company })
    : fillMessage(t("photo.service.priceListed"), { price: usdLabel(locale, listed), date: dayLabel(locale, price.asOf), company });
  if (allowed) {
    return shell("allowed", <>
      <p>{fillMessage(t(offer.sends.includes("instruction") ? "photo.service.allowedWords" : "photo.service.allowed"), { company, host, what })} {cost}</p>
      <button type="button" className="cc-action" data-photo-service-send disabled={!ready} onClick={() => { if (copy) onSend(copy); }}>
        {fillMessage(t("photo.service.send"), { name })}
      </button>
      {unprepared && <p role="alert">{t("photo.service.unprepared")}</p>}
    </>);
  }
  const allow = () => {
    if (saving || !copy) return;
    setSaving(true);
    setRefused(false);
    client.allowImageEdits(offer).then(() => {
      // The agreement stands even when this photo is not sent after all, so it is not asked for again.
      reload();
      onSend(copy);
    }, () => setRefused(true)).finally(() => setSaving(false));
  };
  return shell("offer", <>
    <p>{fillMessage(t("photo.service.intro"), { name, company })}</p>
    <ul className="cc-photo-facts" data-photo-service-boundary={offer.boundary}>
      <li>{fillMessage(t("photo.service.picture"), { name: filename, what })}</li>
      <li>{fillMessage(t(offer.sends.includes("instruction") ? "photo.service.sendsWords" : "photo.service.sends"), { host })}</li>
      <li>{cost}</li>
      <li>{fillMessage(t("photo.service.once"), { tab: t("settings.tab.ai") })}</li>
    </ul>
    {/* Kept focusable while the choice is being saved, so a keyboard press does not lose its place. */}
    <button type="button" className="cc-action" data-photo-service-allow disabled={!ready} aria-disabled={saving} onClick={allow}>
      {t("photo.service.allow")}
    </button>
    {unprepared && <p role="alert">{t("photo.service.unprepared")}</p>}
    {refused && <p role="alert">{t("photo.service.allowFailed")}</p>}
  </>);
}

/** What the service says it charged, or what can be said without its answer. */
export function ServiceCharge({ view }: { view: ImageEditView }): ReactElement {
  const t = useT();
  const locale = useLocale();
  const { charge } = view;
  return (
    <p data-photo-service-charge={charge.kind}>
      {charge.kind === "reported"
        ? fillMessage(t("photo.service.chargeReported"), { credits: charge.credits, price: usdLabel(locale, charge.usd) })
        : t(charge.kind === "none" ? "photo.service.chargeNone" : "photo.service.chargePossible")}
    </p>
  );
}

const REFUSED: Readonly<Record<string, MessageKey>> = {
  IMAGE_EDIT_BUSY: "photo.service.refused.busy",
  IMAGE_EDIT_OUTCOME_UNKNOWN: "photo.service.refused.unknown",
  IMAGE_EDIT_NO_KEY: "photo.service.refused.setup",
  IMAGE_EDIT_NOT_ALLOWED: "photo.service.refused.setup",
  IMAGE_EDIT_PROVIDER_CHANGED: "photo.service.refused.setup",
  POLICY_REFUSED: "photo.service.refused.setup",
  IMAGE_EDIT_SOURCE_MISMATCH: "photo.service.refused.mismatch",
  NOT_PREPARED: "photo.service.unprepared",
};

export interface PhotoServiceStatusProps {
  state: Exclude<PhotoServiceState, { phase: "idle" | "ready" }>;
  version: string;
  /** The service's name before the node has said which one a request went to. */
  name: string;
  onStop: () => void;
  onCheck: () => void;
  onSendAgain: () => void;
  onMarkAgain: () => void;
  onDismiss: () => void;
}

/** One request that has no result to look at: on its way, being worked on, refused, failed, or of unknown outcome. */
export function PhotoServiceStatus({ state, version, onStop, onCheck, onSendAgain, onMarkAgain, onDismiss, ...props }: PhotoServiceStatusProps): ReactElement {
  const t = useT();
  if (state.phase === "refused") {
    return (
      <div className="cc-photo-tools" data-photo-service-phase="refused" data-photo-service-code={state.code}>
        <p role="alert">{t(state.sent ? "photo.service.refused.sent" : REFUSED[state.code] ?? "photo.service.refused.other")}</p>
        <div className="cc-photo-actions">
          {!state.sent && <button type="button" className="cc-action" data-photo-service-mark onClick={onMarkAgain}>{t("photo.service.markAgain")}</button>}
          <button type="button" className="cc-action" data-photo-service-dismiss onClick={onDismiss}>{t("photo.dismiss")}</button>
        </div>
      </div>
    );
  }
  const name = state.view?.provider.name ?? props.name;
  if (state.phase === "working") {
    return (
      <div className="cc-photo-tools" data-photo-service-phase="working" data-photo-service-request={state.requestId}
        data-photo-input={state.input.edit.id}>
        <p role="status">
          {fillMessage(t(state.offline ? "photo.service.offline" : state.view ? "photo.service.working" : "photo.service.sending"), { name, version })}
        </p>
        <button type="button" className="cc-action" data-photo-service-stop aria-describedby="cc-photo-service-stop" onClick={onStop}>
          {t("photo.service.stop")}
        </button>
        <p id="cc-photo-service-stop">{t("photo.service.stopNote")}</p>
      </div>
    );
  }
  const { phase, reason, view } = state;
  const said = phase === "failed" ? `photo.service.failed.${reason}` : `photo.service.unknown.${reason}`;
  const free = view.charge.kind === "none";
  return (
    <div className="cc-photo-tools" data-photo-service-phase={phase} data-photo-service-reason={reason}
      data-photo-service-request={state.requestId} data-photo-input={state.input.edit.id}>
      <p role="alert">
        {fillMessage(t(said as MessageKey), { name })} {t(phase === "unknown" ? "photo.service.notResent" : "photo.service.intact")}
      </p>
      <ServiceCharge view={view} />
      <div className="cc-photo-actions">
        {view.canCheck && phase === "unknown" && (
          <button type="button" className="cc-action" data-photo-service-check onClick={onCheck}>{t("photo.service.check")}</button>
        )}
        <button type="button" className="cc-action" data-photo-service-again onClick={onSendAgain}>
          {t(free ? "photo.service.again" : "photo.service.sendAgain")}
        </button>
        <button type="button" className="cc-action" data-photo-service-dismiss onClick={onDismiss}>{t("photo.dismiss")}</button>
      </div>
    </div>
  );
}
