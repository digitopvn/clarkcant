import { type KeyboardEvent, type PointerEvent, type ReactElement, useRef, useState } from "react";

import { readCrop, writeCrop } from "@clarkcant/contracts";

import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";

/**
 * A picture with the part of it that will be used.
 *
 * The whole picture stays visible and what is left out is dimmed, so a person sees what the crop costs. With `onKeep`
 * the frame moves by drag or arrow keys and changes size by its corner or Shift with the arrows.
 */

type Crop = { left: number; top: number; width: number; height: number };
const WHOLE: Crop = { left: 0, top: 0, width: 1, height: 1 };
const STEP = 0.01;
const LEAST = 0.05;

/** The frame after it was moved or resized by these fractions, still inside the picture. */
export function shiftedCrop(crop: Crop, by: { x: number; y: number }, resize: boolean): Crop {
  const clamp = (value: number, least: number, most: number) => Math.min(Math.max(value, least), most);
  return resize
    ? { ...crop, width: clamp(crop.width + by.x, LEAST, 1 - crop.left), height: clamp(crop.height + by.y, LEAST, 1 - crop.top) }
    : { ...crop, left: clamp(crop.left + by.x, 0, 1 - crop.width), top: clamp(crop.top + by.y, 0, 1 - crop.height) };
}

export function CropFrame({ url, alt, crop, name, onDraft, onKeep }: {
  url: string;
  alt: string;
  crop: string | undefined;
  name: string;
  onDraft?: ((crop: string | undefined) => void) | undefined;
  onKeep?: ((crop: string) => void) | undefined;
}): ReactElement {
  const t = useT();
  const box = useRef<HTMLSpanElement>(null);
  const stored = readCrop(crop);
  const [drag, setDrag] = useState<{ pointerId: number; x: number; y: number; from: Crop; resize: boolean } | undefined>(undefined);
  const next = useRef<Crop | undefined>(undefined);
  const shown = stored ?? WHOLE;
  const percent = (value: number) => `${String(Math.round(value * 100))}%`;
  const move = (value: Crop) => { next.current = value; onDraft?.(writeCrop(value)); };
  const keep = () => {
    const value = next.current;
    next.current = undefined;
    if (value !== undefined) onKeep?.(writeCrop(value));
  };
  const cancel = () => { next.current = undefined; setDrag(undefined); onDraft?.(undefined); };

  return (
    <span className="cc-crop" ref={box} data-crop={crop ?? ""}>
      <img src={url} alt={alt} loading="lazy" decoding="async" draggable={false} />
      {(stored !== undefined || onKeep !== undefined) && (
        <span className="cc-crop-window" data-crop-window="true" style={{ left: percent(shown.left), top: percent(shown.top), width: percent(shown.width), height: percent(shown.height) }}>
          {onKeep !== undefined && (
            <button
              type="button"
              className="cc-crop-handle"
              data-crop-handle="true"
              aria-label={fillMessage(t("composition.crop.frame"), { name, left: percent(shown.left), top: percent(shown.top), width: percent(shown.width), height: percent(shown.height) })}
              onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
                if (event.button !== 0 || !event.isPrimary) return;
                event.currentTarget.focus();
                event.currentTarget.setPointerCapture(event.pointerId);
                setDrag({ pointerId: event.pointerId, x: event.clientX, y: event.clientY, from: shown, resize: (event.target as HTMLElement).closest("[data-crop-corner]") !== null });
              }}
              onPointerMove={(event) => {
                const size = box.current?.getBoundingClientRect();
                if (drag === undefined || drag.pointerId !== event.pointerId || size === undefined || size.width === 0 || size.height === 0) return;
                const by = { x: (event.clientX - drag.x) / size.width, y: (event.clientY - drag.y) / size.height };
                if (Math.abs(by.x) + Math.abs(by.y) > 0.004) move(shiftedCrop(drag.from, by, drag.resize));
              }}
              onPointerUp={() => { setDrag(undefined); keep(); }}
              onPointerCancel={cancel}
              onBlur={keep}
              onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
                if (event.key === "Escape" && next.current !== undefined) {
                  event.preventDefault();
                  event.stopPropagation();
                  return cancel();
                }
                const x = event.key === "ArrowRight" ? STEP : event.key === "ArrowLeft" ? -STEP : 0;
                const y = event.key === "ArrowDown" ? STEP : event.key === "ArrowUp" ? -STEP : 0;
                if (x === 0 && y === 0) return;
                event.preventDefault();
                move(shiftedCrop(next.current ?? shown, { x, y }, event.shiftKey));
              }}
              onKeyUp={(event) => { if (event.key.startsWith("Arrow")) keep(); }}
            >
              <span className="cc-crop-corner" data-crop-corner="true" aria-hidden="true" />
            </button>
          )}
        </span>
      )}
    </span>
  );
}
