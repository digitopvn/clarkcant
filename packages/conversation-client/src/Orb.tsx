import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactElement, type RefObject } from "react";

import {
  createOrbFrameScheduler,
  createOrbRenderer,
  orbFrameBudget,
  orbPointerFromClient,
  orbRendererKind,
  type OrbOptions,
  type OrbPointerRect,
  type OrbPointerSample,
  type OrbRendererKind,
} from "./orb.ts";
import { orbFallbackBackground, type ResolvedOrbProfile } from "./orb-profile.ts";
import { orbOptionsFromProfile } from "./orb-snapshot.ts";
import { readDocumentAppearance, subscribeToDocumentTheme } from "./theme.ts";
import { usePlatformReducedMotion } from "./typewriter.ts";

/**
 * Set by a surface around the orb that needs it held at one still frame, as while the node cannot be reached. It is not
 * the person's motion preference, so what the orb publishes about motion stays theirs.
 */
export const OrbStillContext = createContext(false);

/**
 * The orb.
 *
 * A canvas with the shader renderer attached, and the housekeeping that a canvas needs to be a
 * good citizen:
 *
 *   - it stops drawing when it is not on screen, because an animation nobody can see is a battery
 *     being spent for nothing;
 *   - it honours `prefers-reduced-motion` by drawing one frame and stopping, because an animated
 *     glow is exactly the kind of decoration that setting exists to turn off;
 *   - it renders a static fallback when WebGL is unavailable, rather than an empty box;
 *   - it draws less often, and at a lower resolution, when WebGL is drawn by the CPU rather than a GPU,
 *     because there an orb animated at the display's rate takes several cores of an idle machine.
 *
 * The fallback is a background on the element itself, set only when there is no WebGL: a still
 * picture of the chosen profile, drawn from the same colours as the shader.
 */

export interface OrbProps extends OrbOptions {
  /** A scoped production preview changes its own tokens without changing the document's appearance revision. */
  appearanceRevision?: string;
  /** Rendered size. The orb is round, so this is both width and height. */
  size: number;
  /** Scale applied by the enclosing stage as the orb moves between the hero and the composer. */
  layoutScale?: number;
  /** Class applied alongside the orb's own, for the fallback background and layout. */
  className?: string;
  /** Describes the orb for a screen reader, which otherwise reads an empty canvas. */
  label?: string;
  /**
   * Element whose pointer movement the orb answers to.
   *
   * A ref rather than the orb's own listeners because the orb is not always reachable: docked behind
   * the composer it is covered by the input, so the movement that should light it up happens over
   * the composer instead. Given the surface the whole orb lives in, the reaction is a function of
   * how close the pointer is rather than of which element it is over, and it is correct in both
   * placements.
   */
  pointerTarget?: RefObject<HTMLElement | null>;
  /**
   * The personalized orb, already resolved and clamped.
   *
   * A resolved profile rather than raw preferences, because this component must not read storage: a
   * renderer that went looking for its own settings would rebuild whenever anything unrelated re-rendered.
   * Explicit props still win over the profile, so a caller that sizes the hero orb keeps that sizing.
   */
  profile?: ResolvedOrbProfile;
  /**
   * Told whether the orb is being drawn by WebGL or shown as its static fallback.
   *
   * For a surface that has to say so in words — the settings preview, where a person choosing a style on
   * a machine without WebGL should learn why every choice looks still, rather than conclude the choice
   * did nothing.
   */
  onRenderMode?: (mode: "gl" | "fallback") => void;
}

/**
 * Parse a CSS colour into the 0..1 triple the shader expects.
 *
 * Handles the two forms the token sheet actually emits. Returning undefined for anything else is
 * deliberate: a colour the shader cannot read should fall back to the orb's own default rather
 * than to black, which would show as a dark square over a light page.
 */
function parseCssColor(value: string): readonly number[] | undefined {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (hex !== null) {
    const digits = hex[1] ?? "";
    const pairs =
      digits.length === 3
        ? [...digits].map((digit) => `${digit}${digit}`)
        : [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4, 6)];
    return pairs.map((pair) => Number.parseInt(pair, 16) / 255);
  }

  const fn = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(value);
  if (fn !== null) {
    return [fn[1], fn[2], fn[3]].map((part) => (Number.parseFloat(part ?? "0") || 0) / 255);
  }

  return undefined;
}

/**
 * The page's own background, so the orb's square canvas does not sit on top of it as a visible
 * rectangle. Read rather than hardcoded, and re-read whenever the theme changes, because a colour
 * captured at mount becomes the previous theme's colour the moment someone switches.
 */
export function readCanvasColor(element: Element): readonly number[] | undefined {
  if (typeof getComputedStyle !== "function") return undefined;
  const raw = getComputedStyle(element).getPropertyValue("--cc-canvas").trim();
  return raw === "" ? undefined : parseCssColor(raw);
}

export function Orb({
  size,
  layoutScale,
  className,
  label,
  pointerTarget,
  profile,
  onRenderMode,
  appearanceRevision,
  ...options
}: OrbProps): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [failed, setFailed] = useState<string | undefined>(undefined);
  // What draws the orb: a GPU, the CPU (the reduced frame budget), or nothing because there is no WebGL at all.
  const [rendererKind, setRendererKind] = useState<OrbRendererKind | undefined>(undefined);
  const platformReducedMotion = usePlatformReducedMotion();
  /*
   * Either switch is enough. The profile carries the stored preference; the live query covers the platform switch,
   * including a profile resolved by a caller that does not follow it. Both follow the switch back off again: the
   * shared hooks re-resolve the profile when the platform answer changes, so neither side holds a stale "reduced".
   */
  const reduceMotion = platformReducedMotion || profile?.reducedMotion === true;
  const held = useContext(OrbStillContext);
  const still = reduceMotion || held;

  // Held in a ref so a caller passing a fresh closure each render does not count as a change of mode.
  const onRenderModeRef = useRef(onRenderMode);
  onRenderModeRef.current = onRenderMode;
  useEffect(() => {
    onRenderModeRef.current?.(failed === undefined ? "gl" : "fallback");
  }, [failed]);
  /*
   * The orb's background is baked into the renderer when it is created, and the renderer has no
   * setter for it, so a theme change has to recreate it. This dependency is what makes that happen;
   * without it the canvas keeps painting the old background and its edges become visible.
   */
  const theme = useSyncExternalStore(subscribeToDocumentTheme, readDocumentAppearance, () => "dark");

  /*
   * The profile's values, under the caller's own props.
   *
   * A prop is a decision about this particular orb — the hero is drawn at its own radius — and a profile is
   * a preference about the orb in general, so the more specific one wins.
   */
  const effective: OrbOptions = { ...orbOptionsFromProfile(profile), ...options };

  // Both the setup card and docking can change the orb's scale. A CSS transform leaves the canvas's layout
  // box unchanged, so ResizeObserver cannot tell us when to match its buffer to the new size on screen.
  const resizeRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (layoutScale === undefined) return;
    const transition = canvasRef.current?.parentElement?.getAnimations().find(
      (animation) => animation instanceof CSSTransition && animation.transitionProperty === "transform",
    );
    if (transition === undefined) {
      // With reduced motion the stage changes size immediately.
      resizeRef.current?.();
      return;
    }
    let active = true;
    const settled = (): void => {
      if (active) resizeRef.current?.();
    };
    void transition.finished.then(settled, settled);
    return () => {
      active = false;
    };
  }, [layoutScale]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;

    const canvasColor = readCanvasColor(canvas);
    const created = createOrbRenderer(canvas, {
      ...effective,
      // The page background wins over the orb's own default, so the canvas edge is invisible.
      ...(canvasColor === undefined ? {} : { palette: { ...effective.palette, canvas: canvasColor } }),
    });
    if (!created.ok) {
      // Reported rather than swallowed: a caller that wants to know why there is no orb should be
      // able to find out, and the fallback is visible either way.
      setFailed(created.reason);
      setRendererKind(orbRendererKind(created));
      return;
    }
    // A rebuild that succeeds after one that failed — a restored context, a theme change — is drawn by
    // WebGL again, and the published state has to say so.
    setFailed(undefined);

    const renderer = created.renderer;
    setRendererKind(orbRendererKind(created));
    renderer.resize();

    let visible = true;

    /*
     * Pointer tracking.
     *
     * The sample is a plain value updated by the listener and consumed once per frame, so no React
     * state is involved: a mouse crossing the orb at 120 Hz would otherwise re-render the whole
     * conversation a hundred times a second to move a highlight.
     */
    const target = pointerTarget?.current ?? null;
    let sample: OrbPointerSample = { x: 0, y: 0, strength: 0 };
    let rect: OrbPointerRect = { left: 0, top: 0, width: 0, height: 0 };
    let rectStale = true;
    let rectReadAt = 0;

    const readRect = (): void => {
      const box = canvas.getBoundingClientRect();
      rect = { left: box.left, top: box.top, width: box.width, height: box.height };
      rectStale = false;
      rectReadAt = performance.now();
    };

    const onPointerMove = (event: PointerEvent): void => {
      // Re-read on a budget instead of on every event. A layout read per pointer event is how a
      // smooth interaction starts to stutter, and the orb can only move when the layout moves it.
      if (rectStale || performance.now() - rectReadAt > 120) readRect();
      sample = orbPointerFromClient({ ...rect, clientX: event.clientX, clientY: event.clientY });
    };
    // Leaving the surface is a sample at zero rather than the last position held: without it the
    // glow stays lit at wherever the pointer left, which reads as a stuck highlight.
    const onPointerLeave = (): void => {
      sample = { x: 0, y: 0, strength: 0 };
    };

    if (target !== null) {
      target.addEventListener("pointermove", onPointerMove);
      target.addEventListener("pointerleave", onPointerLeave);
    }

    const invalidateRect = (): void => {
      rectStale = true;
    };
    // Capture phase, because a scroll does not bubble: without it, scrolling the transcript would
    // leave the cached rect behind and the glow would answer a pointer position that has moved.
    window.addEventListener("scroll", invalidateRect, true);

    /*
     * Every animation frame on a GPU. Drawn by the CPU, the next frame waits out the budget's interval on a timer, so
     * the shader runs a fraction as often and the compositor is left idle in between.
     */
    const frames = createOrbFrameScheduler(window, orbFrameBudget(renderer.software).minFrameIntervalMs);
    const loop = (time: number): void => {
      renderer.setPointer(sample);
      renderer.frame(time);
      frames.request(loop, true);
    };

    const start = (): void => {
      // A hidden window is drawn for nobody. A frame timer goes on there, so the loop is stopped rather than left to slow.
      if (frames.pending || still || document.hidden) return;
      frames.request(loop, false);
    };
    const stop = (): void => {
      frames.cancel();
    };

    if (still) {
      // One frame, at rest, so the orb is present without moving.
      renderer.frame(0);
    } else {
      start();
    }

    const onResize = (): void => {
      renderer.resize();
      invalidateRect();
      // Redrawn at once: resizing the buffer clears it, and on the reduced budget the next frame can be 60 ms away,
      // which shows as the orb blinking out while the window is resized.
      renderer.frame(still ? 0 : performance.now());
    };
    resizeRef.current = onResize;
    window.addEventListener("resize", onResize);

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        visible = entry?.isIntersecting ?? true;
        if (visible) start();
        else stop();
      },
      { threshold: 0.01 },
    );
    observer.observe(canvas);
    const onVisibility = (): void => {
      if (document.hidden) stop();
      else if (visible) start();
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      stop();
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      resizeRef.current = null;
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", invalidateRect, true);
      if (target !== null) {
        target.removeEventListener("pointermove", onPointerMove);
        target.removeEventListener("pointerleave", onPointerLeave);
      }
      renderer.dispose();
    };
    // The options are read once, when the renderer is built: re-creating the context whenever a new options
    // object identity arrived would drop and rebuild the GPU program on every keystroke in the composer. The
    // profile key is the one exception, and it is a value rather than an object: it changes exactly when the
    // resolved profile changes, so a personalized orb rebuilds once per profile change and never per render.
    // Stillness is a dependency for the same reason: it decides whether the loop runs at all, so a switch
    // flipped while the orb is on screen stops (or restarts) it rather than waiting for a reload.
  }, [theme, appearanceRevision, pointerTarget, profile?.key, still]);

  /*
   * What the machine without WebGL shows.
   *
   * The fallback is this element's own background, so it carries the style and colours of the orb it stands in for:
   * an orb that reverts to one fixed picture on a machine without WebGL is a preference that silently did nothing
   * there.
   *
   * Applied only in the fallback state. A canvas with a working context is transparent so it can composite over any
   * surface, which means a background painted on the element shows *through* the orb rather than being covered by
   * it.
   */
  const fallback = failed === undefined ? undefined : orbFallbackBackground(effective.palette ?? {}, effective.style);

  return (
    <canvas
      ref={canvasRef}
      className={className}
      width={size}
      height={size}
      style={{
        width: size,
        height: size,
        ...(fallback === undefined ? {} : { background: fallback }),
      }}
      data-orb={failed === undefined ? "gl" : "fallback"}
      {...(failed === undefined ? {} : { "data-orb-reason": failed })}
      // Published for diagnostics, tests and the composer glow: whether this orb is drawn on the CPU's budget, or
      // whether the browser has no WebGL at all.
      {...(rendererKind === undefined ? {} : { "data-orb-renderer": rendererKind })}
      /*
       * The resolved profile, published as state rather than kept internal.
       *
       * Same reason the shell publishes the agent state: a reader — or a test — should be able to see which orb
       * is actually drawn without reaching into the renderer. `motion` is separate from the name because they
       * are separate facts, and the one that matters for accessibility is the resolved one rather than what
       * the profile asked for.
       */
      {...(profile === undefined
        ? {}
        : { "data-orb-profile": profile.name, "data-orb-motion": reduceMotion ? "reduced" : "full" })}
      // The app's own mark: not a region to number, or to describe to a model as part of what is on the screen.
      data-canvas-chrome="orb"
      role="img"
      aria-label={label ?? "Orb"}
    />
  );
}
