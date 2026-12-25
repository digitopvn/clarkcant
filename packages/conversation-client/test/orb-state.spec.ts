import type { WorkEntry } from "@clarkcant/contracts";
import { describe, expect, it } from "vitest";

import { auraState, runningSatellites } from "../src/stage/orb-state.ts";
import type { StageVoice } from "../src/stage/stage-presence.ts";

/** What the stage draws around the Orb: the voice, then work anywhere on the node. */

const entry = (workId: string, over: Partial<WorkEntry> = {}): WorkEntry => ({
  workId,
  kind: "background",
  title: workId,
  state: "running",
  startedAt: "2026-12-24T10:00:00.000Z",
  ...over,
});

const voice = (over: Partial<StageVoice> = {}): StageVoice => ({
  state: "listening",
  muted: false,
  collapsed: true,
  hearing: undefined,
  expand: () => undefined,
  ...over,
});

const quiet = { offline: false, voice: undefined, listening: false, working: false, running: 0 };

describe("the work that orbits the Orb", () => {
  it("is every running piece of work, from any conversation or none", () => {
    const work = [
      entry("bg-1", { conversationId: "another" }),
      entry("agent-run", { kind: "task", agent: "Claude Code" }),
      entry("job", { kind: "job" }),
      entry("command", { kind: "command" }),
      entry("build", { kind: "terminal" }),
    ];

    expect(runningSatellites(work).map((satellite) => satellite.id)).toEqual(["bg-1", "agent-run", "job", "command", "build"]);
  });

  it("is not what waits, has ended, or is a shell at its prompt", () => {
    const work = [
      entry("queued", { state: "queued" }),
      entry("done", { state: "done" }),
      entry("failed", { state: "failed" }),
      entry("shell", { kind: "terminal", idle: true }),
    ];

    expect(runningSatellites(work)).toEqual([]);
  });

  it("carries the colour of the coding agent doing it", () => {
    const work = [entry("a", { kind: "task", agent: "Claude Code" }), entry("b", { kind: "task", agent: "Codex" }), entry("c")];

    const colours = runningSatellites(work).map((satellite) => satellite.color);
    expect(new Set(colours).size).toBe(3);
    expect(colours[2]).toBe("var(--cc-accent)");
  });
});

describe("the state around the Orb", () => {
  it("is working while anything runs, though this conversation is idle", () => {
    expect(auraState({ ...quiet, running: 2 })).toBe("working");
    expect(auraState({ ...quiet, working: true })).toBe("working");
    expect(auraState(quiet)).toBe("idle");
  });

  it("puts the voice first, and offline before everything", () => {
    expect(auraState({ ...quiet, running: 1, voice: voice() })).toBe("listening");
    expect(auraState({ ...quiet, running: 1, voice: voice({ state: "speaking" }) })).toBe("speaking");
    expect(auraState({ ...quiet, running: 1, voice: voice({ muted: true }) })).toBe("muted");
    expect(auraState({ ...quiet, running: 1, voice: voice({ state: "thinking" }) })).toBe("working");
    expect(auraState({ ...quiet, running: 1, offline: true })).toBe("off");
    // A voice session that has ended says nothing about the Orb.
    expect(auraState({ ...quiet, voice: voice({ state: "ended", muted: true }) })).toBe("idle");
  });
});
