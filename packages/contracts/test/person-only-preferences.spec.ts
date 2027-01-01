import { describe, expect, it } from "vitest";

import { isPersonOnlyRoute } from "../src/machine-surfaces.ts";
import { PREFERENCE_KEYS } from "../src/preferences.ts";

/**
 * Which settings a machine surface may write.
 *
 * Every registered preference is named in one of the two lists, so a new one fails here until somebody has decided
 * whether it widens what Clark may do. That is the point: `execution.unisolatedCommands`, the owner's standing answer
 * for commands, was once writable by any program because nothing asked the question.
 */
const PERSON_ONLY = [
  "execution.mode",
  "execution.rules",
  "execution.machineTurns",
  "execution.unisolatedCommands",
  "execution.policy",
  "execution.backgroundLimit",
  "execution.codingAgentPosture",
  "ai.decisionProvider",
  "ai.personalInstructions",
  "images.editProvider",
  "instructions.packages",
  "maps.tilePolicy",
  "memory.learning",
  "signals.github.selfLogins",
  "improvements.dismissed",
  "voice.wake",
];

/** How things look and sound, and which of the models already signed in to answers. None of these lets Clark do more. */
const OPEN = [
  "experience.themeRef",
  "experience.colorScheme",
  "experience.accent",
  "experience.recentThemes",
  "experience.motion",
  "experience.language",
  "experience.canvas",
  "experience.density",
  "experience.font",
  "experience.codeFont",
  "experience.shell",
  "orb.profile",
  "orb.custom",
  "ai.modelFavorites",
  "ai.backgroundRouting",
  "ai.thinkingLevel",
  "ai.turnTimeLimit",
  "voice.provider",
  "voice.voiceName",
  "desktop.startMode",
  "desktop.rememberBounds",
  "inbox.notifications",
];

describe("the settings a machine surface may write", () => {
  it("are decided for every registered preference, one by one", () => {
    expect([...PERSON_ONLY, ...OPEN].sort()).toEqual([...PREFERENCE_KEYS].sort());
  });

  it("never include one that widens what Clark may do, written or undone", () => {
    for (const key of PERSON_ONLY) {
      expect(isPersonOnlyRoute("PUT", `/preferences/${key}`), key).toBe(true);
      expect(isPersonOnlyRoute("POST", `/preferences/${key}/undo`), key).toBe(true);
      expect(isPersonOnlyRoute("GET", "/preferences"), key).toBe(false);
    }
    for (const key of OPEN) {
      expect(isPersonOnlyRoute("PUT", `/preferences/${key}`), key).toBe(false);
      expect(isPersonOnlyRoute("POST", `/preferences/${key}/undo`), key).toBe(false);
    }
  });

  it("keep an execution setting nobody has listed yet, and the older policy route, for the person", () => {
    expect(isPersonOnlyRoute("PUT", "/preferences/execution.somethingNew")).toBe(true);
    expect(isPersonOnlyRoute("POST", "/autonomy")).toBe(true);
    expect(isPersonOnlyRoute("GET", "/autonomy")).toBe(false);
  });

  it("keep putting an agent's work into the project for the person", () => {
    for (const path of ["/tasks/task_1/changes", "/tasks/task_1/changes/bring", "/tasks/task_1/changes/take-out"]) {
      expect(isPersonOnlyRoute("POST", path), path).toBe(true);
    }
    expect(isPersonOnlyRoute("POST", "/tasks/task_1/cancel")).toBe(false);
  });
});
