import { useId, useLayoutEffect, useRef, useState, type ReactElement } from "react";

import { ATTACHMENT_LIMITS, taskIdSchema, taskSummaryCardSchema, type SurfacePhase } from "@clarkcant/contracts";
import { GatewayError, type GatewayClient } from "./api.ts";
import { fillMessage } from "./i18n/fill-message.ts";
import type { MessageKey } from "./i18n/messages.ts";
import { LiveNote } from "./surface-status.tsx";
import type { AttachmentComposerState } from "./use-attachment-composer.ts";
import { useObjectUrls } from "./use-object-urls.ts";
import type { WebsitePreviewBinding } from "./website-preview-bytes.ts";

export interface WebsitePreviewActions {
  conversationId: string;
  read: GatewayClient["websitePreview"];
  addFiles: AttachmentComposerState["addFiles"];
  chips: AttachmentComposerState["chips"];
}

interface PreviewProps {
  actions: WebsitePreviewActions;
  t: (key: MessageKey) => string;
  locale: string;
}

export function WebsitePreview({ block, actions, t, locale }: PreviewProps & {
  block: Record<string, unknown>;
}): ReactElement | null {
  const card = taskSummaryCardSchema.safeParse(block).data;
  if (!card?.websitePreview || card.websitePreview.conversationId !== actions.conversationId ||
    !taskIdSchema.safeParse(card.taskId).success) return null;
  return (
    <Screenshot
      key={JSON.stringify([card.cardId, card.taskId, card.websitePreview])}
      taskId={card.taskId}
      binding={card.websitePreview}
      actions={actions}
      t={t}
      locale={locale}
    />
  );
}

/** The preview URL is never a source of attachment bytes. Recheck permission, expiry and identity at the press. */
export async function attachWebsitePreview(
  taskId: string, binding: WebsitePreviewBinding, current: () => WebsitePreviewActions, signal: AbortSignal,
): Promise<File | undefined> {
  const owner = () => {
    signal.throwIfAborted();
    const actions = current();
    if (actions.conversationId !== binding.conversationId || Date.parse(binding.expiresAt) <= Date.now()) {
      throw new GatewayError(410, "PREVIEW_UNAVAILABLE", "Screenshot unavailable");
    }
    return actions;
  };
  const start = owner();
  if (start.chips.length >= ATTACHMENT_LIMITS.maxPerMessage) return;
  const png = await start.read(taskId, binding, signal);
  const composer = owner();
  if (composer.chips.length >= ATTACHMENT_LIMITS.maxPerMessage) return;
  const file = new File([png], "website-screenshot.png", { type: "image/png" });
  await composer.addFiles([file]);
  return file;
}

/** A resolved upload may have been refused or removed. Only the chip for this exact File can confirm it. */
export function websiteAttachmentState(chips: WebsitePreviewActions["chips"], file: File): "attaching" | "draft" | "declined" {
  const chip = chips.find((entry) => entry.localImage === file);
  if (chip?.state === "checking") return "attaching";
  return chip?.state === "ready" && chip.attachmentId ? "draft" : "declined";
}

const PHASE = {
  closed: undefined, loading: "pending", ready: "success", attaching: "pending", draft: "needs-action",
  expired: "unavailable", unavailable: "unavailable", failed: "error", declined: "error", full: "needs-action",
} satisfies Record<string, SurfacePhase | undefined>;
type State = keyof typeof PHASE;

function failure(cause: unknown): State {
  return cause instanceof GatewayError && (cause.status === 403 || cause.status === 410) ? "unavailable" : "failed";
}

function Screenshot({ taskId, binding, actions, t, locale }: PreviewProps & {
  taskId: string;
  binding: WebsitePreviewBinding;
}): ReactElement {
  const expires = Date.parse(binding.expiresAt);
  const [state, setState] = useState<State>(() => expires <= Date.now() ? "expired" : "closed");
  const [submitted, setSubmitted] = useState<File>();
  const receipt = submitted && websiteAttachmentState(actions.chips, submitted);
  const attaching = useRef<AbortController | undefined>(undefined);
  const current = useRef(actions);
  const explanation = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const attachButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (state === "attaching" && receipt && receipt !== "attaching") {
      if (receipt === "draft" && document.activeElement === attachButton.current) toggle.current?.focus();
      setState(receipt);
    }
    if (receipt === "declined") {
      setSubmitted(undefined);
      if (state === "draft") setState("closed");
    }
  }, [state, receipt]);
  useLayoutEffect(() => { current.current = actions; }, [actions]);
  useLayoutEffect(() => {
    const timer = setTimeout(() => {
      attaching.current?.abort();
      setState("expired");
    }, Math.max(0, expires - Date.now()));
    return () => {
      clearTimeout(timer);
      attaching.current?.abort();
    };
  }, [expires]);

  const canAttach = state === "ready" || state === "declined" || state === "full";
  const open = state === "loading" || canAttach || state === "attaching";
  const imageUrl = useObjectUrls(async (_, signal) => {
    try {
      const png = await actions.read(taskId, binding, signal);
      signal.throwIfAborted();
      return URL.createObjectURL(png);
    } catch (cause) {
      if (!signal.aborted) setState((previous) => previous === "loading" ? failure(cause) : previous);
      throw cause;
    }
  }, open ? [binding.digest] : []);
  const url = open ? imageUrl(binding.digest) : undefined;

  async function attach(): Promise<void> {
    if (!canAttach || attaching.current || receipt === "draft") return;
    const controller = new AbortController();
    attaching.current = controller;
    setState("attaching");
    try {
      const file = await attachWebsitePreview(taskId, binding, () => current.current, controller.signal);
      if (controller.signal.aborted) return;
      if (file) setSubmitted(file);
      else setState("full");
    } catch (cause) {
      if (!controller.signal.aborted) setState(failure(cause));
    } finally {
      attaching.current = undefined;
    }
  }

  return (
    <>
      <div className="cc-card-actions">
        {state !== "expired" && state !== "unavailable" && (
          <button
            ref={toggle}
            type="button"
            className="cc-action"
            data-website-preview={state}
            aria-expanded={open}
            aria-disabled={state === "attaching"}
            onClick={() => {
              if (state !== "attaching") setState(open ? "closed" : "loading");
            }}
          >
            {open ? t("blocks.website.hide") : t("blocks.website.open")}
          </button>
        )}
        <LiveNote phase={PHASE[state]} data-website-status={state}>
          {state === "closed" ? null : <span id={explanation}>{t(`blocks.website.${state}`)}</span>}
        </LiveNote>
      </div>
      {url && (
        <figure className="cc-card-preview">
          <img
            data-website-preview-image="true"
            src={url}
            width={binding.width}
            height={binding.height}
            alt={t("blocks.website.alt")}
            onLoad={({ currentTarget }) => {
              const matches = currentTarget.naturalWidth === binding.width && currentTarget.naturalHeight === binding.height;
              setState((previous) => previous === "loading" ? (matches ? "ready" : "failed") : previous);
            }}
            onError={() => setState("failed")}
          />
          <figcaption>
            {fillMessage(t("blocks.website.caption"), {
              width: binding.width, height: binding.height,
              time: new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(expires),
            })}
          </figcaption>
        </figure>
      )}
      {((canAttach && receipt !== "draft") || state === "attaching") && (
        <div className="cc-card-actions">
          <button
            ref={attachButton}
            type="button"
            className="cc-action"
            data-website-attach={state}
            aria-describedby={explanation}
            aria-disabled={state === "attaching"}
            onClick={() => void attach()}
          >
            {t("blocks.website.attach")}
          </button>
        </div>
      )}
    </>
  );
}
