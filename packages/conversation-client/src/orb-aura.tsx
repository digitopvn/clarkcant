import type { ReactNode } from "react";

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

export function OrbAura({ state, children }: OrbAuraProps) {
  return (
    <div className="cc-orb-aura" data-orb-aura={state}>
      {children}
    </div>
  );
}
