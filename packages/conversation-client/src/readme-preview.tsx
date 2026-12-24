import { useEffect, useRef, useState, type ReactElement } from "react";

import type { ReadmeReviewResponse } from "@clarkcant/contracts";
import type { GatewayClient } from "./api.ts";
import type { MessageKey } from "./i18n/messages.ts";
import { LiveNote } from "./surface-status.tsx";
import { useObjectUrls } from "./use-object-urls.ts";

type CurrentReview = Extract<ReadmeReviewResponse, { status: "current" }>;
type Preview = Awaited<ReturnType<GatewayClient["previewReadme"]>>;
export type ReadmePreviewReader = (signal: AbortSignal) => Promise<Preview>;

/**
 * The reviewed diff lists the changed READMEs first, then the PNGs it adds in document order. Never show a subset. The
 * preview may also hold pictures the repository had already, which the diff only names in the README's own lines.
 */
export function reviewedImages(review: CurrentReview, preview: Preview) {
  const { files, truncated } = review.card;
  const readmes = files.filter(({ path }) => /(?:^|\/)readme[\w.-]*\.md$/i.test(path)).length;
  if (!preview || preview.digest !== review.digest || truncated || !readmes || !preview.images.length) return;
  const added = files.slice(readmes).map(({ path }) => path);
  // A picture the repository had already may be new to the second README only.
  const written = files.slice(0, readmes).flatMap(({ hunks }) => hunks)
    .flatMap(({ lines }) => lines.filter(({ kind }) => kind === "add").map(({ text }) => text));
  const shown = preview.images.filter(({ path }) => added.includes(path)).map(({ path }) => path);
  if (shown.length !== added.length || shown.some((path, index) => path !== added[index]) ||
    preview.images.some(({ path }) => !added.includes(path) && !written.some((line) => line.includes(path.slice(path.lastIndexOf("/") + 1))))) return;
  return preview.images;
}

const PHASE = {
  closed: undefined, loading: "pending", ready: "success", failed: "error",
} as const;
type State = "closed" | "loading" | "failed" |
  { images: NonNullable<Preview>["images"]; loaded: ReadonlySet<string> };

/** Mounted only alongside a current diff. Rechecking or undoing retires the entire reader. */
export function ReadmePreview({ review, read, onUnavailable, t }: {
  review: CurrentReview;
  read: ReadmePreviewReader;
  onUnavailable: (focused: boolean) => void;
  t: (key: MessageKey) => string;
}): ReactElement {
  const trigger = useRef<HTMLButtonElement>(null);
  const [state, setState] = useState<State>("closed");
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    function hide() {
      if (!document.hidden) return;
      request.current?.abort();
      setState("closed");
    }
    document.addEventListener("visibilitychange", hide);
    return () => {
      request.current?.abort();
      document.removeEventListener("visibilitychange", hide);
    };
  }, []);

  const images = typeof state === "string" ? [] : state.images;
  const status = typeof state === "string" ? state : state.loaded.size === images.length ? "ready" : "loading";
  const open = status === "loading" || status === "ready";
  const url = useObjectUrls(async (index, signal) => {
    try {
      return URL.createObjectURL(images[Number(index)]!.blob);
    } catch (error) {
      if (!signal.aborted) setState("failed");
      throw error;
    }
  }, images.map((_, index) => String(index)));

  async function toggle(): Promise<void> {
    if (open) {
      request.current?.abort();
      setState("closed");
      return;
    }
    const invalidate = () => onUnavailable(document.activeElement === trigger.current);
    const controller = new AbortController();
    request.current = controller;
    setState("loading");
    try {
      const result = await read(controller.signal);
      if (controller.signal.aborted) return;
      const checked = reviewedImages(review, result);
      // A missing manifest may also mean this diff is stale or access was lost.
      if (!checked) return invalidate();
      setState({ images: checked, loaded: new Set() });
    } catch {
      if (!controller.signal.aborted) invalidate();
    }
  }

  return (
    <>
      <button ref={trigger} type="button" className="cc-action" data-readme-preview={status} aria-expanded={open} onClick={() => void toggle()}>
        {t(open ? "blocks.readmePreview.hide" : "blocks.readmePreview.open")}
      </button>
      <LiveNote phase={PHASE[status]} data-readme-preview-status={status}>
        {status === "closed" ? null : t(`blocks.readmePreview.${status}`)}
      </LiveNote>
      {images.length > 0 && (
        <ol className="cc-readme-preview" aria-label={t("blocks.readmePreview.ready")} hidden={status !== "ready"}>
          {images.map(({ path, alt }, index) => {
            const src = url(String(index));
            return (
              <li key={path}>
                {src && (
                  <img
                    src={src}
                    alt={alt}
                    onLoad={() => setState((previous) =>
                      typeof previous === "object" && previous.images === images
                        ? { images, loaded: new Set(previous.loaded).add(path) } : previous)}
                    onError={() => setState("failed")}
                  />
                )}
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}
