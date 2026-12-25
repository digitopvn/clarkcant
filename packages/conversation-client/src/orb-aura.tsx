import { ORB_BASE_PALETTE, type OrbColor } from "@clarkcant/design-tokens";
import type { ReactElement, ReactNode } from "react";

import { OrbStillContext } from "./Orb.tsx";

/** What the Orb is doing, shown only around it: the Orb's own silhouette and glass never change. */
export type OrbAuraState = "idle" | "listening" | "working" | "speaking" | "muted" | "off";

/** One running piece of work orbiting the Orb; `color` is any CSS colour. */
export interface OrbSatellite {
  readonly id: string;
  readonly color: string;
}

export interface OrbAuraProps {
  readonly state: OrbAuraState;
  readonly satellites?: readonly OrbSatellite[];
  /** The Orb this surrounds. */
  readonly children: ReactNode;
}

const SPOKES = 32;
/** How long each orbit takes, one per tier, in seconds; the stylesheet sets the same durations. */
const ORBIT_SECONDS = [5, 9, 13] as const;

const mix = (from: OrbColor, to: OrbColor, amount: number): string =>
  `rgb(${from.map((part, index) => Math.round((part + ((to[index] ?? part) - part) * amount) * 255)).join(" ")})`;

/** The voice ring: the Orb's four interior colours once round the circle, cyan at the top. */
const VOICE_SPOKES = Array.from({ length: SPOKES }, (_, index) => {
  const { colorA, colorB, colorC, colorD } = ORB_BASE_PALETTE;
  const stops: readonly OrbColor[] = [colorB, colorD, colorC, colorA, colorB];
  const at = (index / SPOKES) * (stops.length - 1);
  const from = Math.floor(at);
  return {
    turn: (index * 360) / SPOKES,
    color: mix(stops[from] ?? colorB, stops[from + 1] ?? colorB, at - from),
    // Uneven on purpose, and fixed: a resting ring still reads as a voice rather than as a dial.
    length: 0.4 + 0.6 * Math.abs(Math.sin(index * 1.9 + 0.4)),
    delay: -((index * 0.137) % 0.9),
  };
});

/**
 * The Orb with what it is doing drawn around it.
 *
 * Everything here is decoration on top of words the surface already says, so all of it is hidden from a screen reader
 * and takes no pointer. The satellites count the work that is really running: the caller passes one entry per piece.
 * They stay in orbit whatever else the Orb is doing, except while the node cannot be reached and nothing is known.
 * With reduced motion each state keeps its shape, at rest.
 */
export function OrbAura({ state, satellites = [], children }: OrbAuraProps): ReactElement {
  return (
    <div className="cc-orb-aura" data-orb-aura={state}>
      <span className="cc-orb-aura-field" data-orb-aura-layer="behind" aria-hidden="true">
        {state !== "off" && <span className="cc-orb-aura-glow" />}
        {state === "listening" && [0, 1, 2].map((ring) => <span key={ring} className="cc-orb-aura-ripple" data-orb-aura-ring={ring} />)}
        {state !== "off" &&
          satellites.map((satellite, index) => {
            const tier = index % ORBIT_SECONDS.length;
            // The golden angle keeps any number of them apart. The same turn places a satellite at rest and in motion.
            const turn = (40 + index * 137.5) % 360;
            return (
              <span
                key={satellite.id}
                className="cc-orb-aura-orbit"
                data-orb-aura-tier={tier}
                style={{ transform: `rotate(${String(turn)}deg)`, animationDelay: `${String(-(turn / 360) * (ORBIT_SECONDS[tier] ?? 5))}s` }}
              >
                <span
                  className="cc-orb-aura-satellite"
                  data-orb-satellite={satellite.id}
                  style={{ background: satellite.color, boxShadow: `0 0 10px ${satellite.color}` }}
                />
              </span>
            );
          })}
        {state === "speaking" &&
          VOICE_SPOKES.map((spoke) => (
            <span key={spoke.turn} className="cc-orb-aura-spoke" style={{ transform: `rotate(${String(spoke.turn)}deg)` }}>
              <span
                className="cc-orb-aura-bar"
                style={{ height: `${(spoke.length * 14).toFixed(1)}%`, background: spoke.color, animationDelay: `${spoke.delay.toFixed(3)}s` }}
              />
            </span>
          ))}
      </span>
      <div className="cc-orb-aura-orb">
        <OrbStillContext.Provider value={state === "off"}>{children}</OrbStillContext.Provider>
      </div>
      {(state === "muted" || state === "off") && (
        <span className="cc-orb-aura-field" data-orb-aura-layer="front" aria-hidden="true">
          {state === "muted" && (
            <span className="cc-orb-aura-badge">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M15 9.5V6a3 3 0 0 0-5.7-1.3M9 9v2a3 3 0 0 0 4.6 2.5M5 11a7 7 0 0 0 11.4 5.4M19 11a7 7 0 0 1-.6 2.8M12 18v3M3 3l18 18" />
              </svg>
            </span>
          )}
          {state === "off" && (
            <>
              <span className="cc-orb-aura-veil" />
              <span className="cc-orb-aura-gap" />
            </>
          )}
        </span>
      )}
    </div>
  );
}
