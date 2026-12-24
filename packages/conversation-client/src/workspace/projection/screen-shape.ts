import { useSyncExternalStore } from "react";

import type { ScreenShape } from "@clarkcant/contracts";

/** What is asked of the browser to tell a phone, a tablet and a desktop apart. */
export interface ScreenTraits {
  /** The main way of pointing at it is a finger. */
  coarse: boolean;
  /** The device's own screen, in CSS pixels, whichever way it is held. */
  width: number;
  height: number;
  /** The part of it the page has: narrower than the screen when two apps share it. */
  pageWidth: number;
}

/** The shorter side of the largest phones is under this, and of the smallest tablets over it. */
const PHONE_SHORT_SIDE = 600;

/**
 * What kind of screen this is.
 *
 * Read from the device's own screen rather than from the page, so turning a phone on its side does not make it a tablet
 * and its keyboard, which takes half the page's height, changes nothing. A narrow window on a desktop stays a desktop:
 * it has a mouse, and everything the desktop does works there. A tablet that gives the page a phone's width is laid out
 * as a phone, because that is the room there is.
 */
export function shapeOf({ coarse, width, height, pageWidth }: ScreenTraits): ScreenShape {
  if (!coarse) return "desktop";
  return Math.min(width, height) < PHONE_SHORT_SIDE || pageWidth < PHONE_SHORT_SIDE ? "phone" : "tablet";
}

const COARSE = "(pointer: coarse)";

export function readScreenShape(): ScreenShape {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "desktop";
  const { screen } = window;
  return shapeOf({ coarse: window.matchMedia(COARSE).matches, width: screen.width, height: screen.height, pageWidth: window.innerWidth });
}

function subscribe(listener: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => undefined;
  const pointer = window.matchMedia(COARSE);
  window.addEventListener("resize", listener);
  pointer.addEventListener("change", listener);
  return () => {
    window.removeEventListener("resize", listener);
    pointer.removeEventListener("change", listener);
  };
}

/** The kind of screen this page is on, followed when a mouse is plugged in or two apps start to share the screen. */
export const useScreenShape = (): ScreenShape => useSyncExternalStore(subscribe, readScreenShape, () => "desktop");
