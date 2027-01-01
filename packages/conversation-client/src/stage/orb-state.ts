/** What the stage draws around the Orb, decided from what is really happening. */
import type { WorkEntry } from "@clarkcant/contracts";

import { agentKind, agentTint } from "../agents/agent-model.ts";
import type { OrbAuraState, OrbSatellite } from "../orb-aura.tsx";
import type { StageVoice } from "./stage-presence.ts";

/**
 * The state around the Orb: the voice first, since it is what the person is doing, then the work. The work is this
 * conversation's own and anything else running on the node.
 */
export function auraState(input: {
  offline: boolean;
  voice: StageVoice | undefined;
  listening: boolean;
  /** This conversation has a reply or an action under way. */
  working: boolean;
  /** Pieces of work running on the node, in any conversation or in none. */
  running: number;
}): OrbAuraState {
  const { voice } = input;
  if (input.offline) return "off";
  const live = voice !== undefined && voice.state !== "idle" && voice.state !== "ended" && voice.state !== "failed";
  if (live && voice.muted) return "muted";
  if (live && voice.state === "speaking") return "speaking";
  if (live ? voice.state === "listening" : input.listening) return "listening";
  return input.working || input.running > 0 || (live && voice.state === "thinking") ? "working" : "idle";
}

/**
 * One satellite for each piece of work the node lists as running: background requests, agent runs, commands, jobs and
 * terminals with a command in them. A queued or finished piece is not running, and a shell waiting at its prompt is not
 * work.
 */
export function runningSatellites(work: readonly WorkEntry[]): OrbSatellite[] {
  return work
    .filter((entry) => entry.state === "running" && entry.idle !== true)
    .map((entry) => ({ id: entry.workId, color: entry.agent === undefined ? "var(--cc-accent)" : agentTint(agentKind(entry.agent)) }));
}
