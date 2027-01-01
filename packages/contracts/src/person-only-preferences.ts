import { DECISION_PROVIDER_PREFERENCE } from "./decision-provider.ts";
import { IMAGE_EDIT_ALLOWANCE_PREFERENCE } from "./image-edits.ts";
import { MAP_TILE_POLICY_PREFERENCE } from "./map-view.ts";
import { MEMORY_LEARNING_PREFERENCE } from "./memory-learning.ts";
import { PACKAGE_INSTRUCTIONS_PREFERENCE } from "./package-instructions.ts";

/**
 * Every preference whose name starts with this says what Clark may do, how much of it at once, or what still asks
 * first. The whole prefix is the person's, so a new `execution.` setting is theirs before anyone remembers to list it.
 */
const EXECUTION_PREFIX = "execution.";

/**
 * The preferences outside `execution.` that widen what Clark, a package or an outside service may do or read.
 *
 * A machine surface that could write one would be giving itself, or whoever it speaks for, a power the person did not:
 * - `maps.tilePolicy`: which host every map on the node may fetch tiles from, and so tell what it shows;
 * - `ai.decisionProvider`: which third party a redacted intent is sent to for a decision;
 * - `ai.personalInstructions`: words every turn reads as the person's own;
 * - `images.editProvider`: which company may receive the person's photos and charge for it;
 * - `memory.learning`: whether what the person says is read in the background and kept;
 * - `instructions.packages`: which projects a package's instructions apply in;
 * - `voice.wake`: whether the microphone listens before anybody presses anything;
 * - `signals.github.selfLogins`: which activity is Clark's own and so starts no automation;
 * - `improvements.dismissed`: which findings about Clark's own weaknesses the person is no longer shown.
 */
const PERSON_ONLY_PREFERENCES: ReadonlySet<string> = new Set([
  MAP_TILE_POLICY_PREFERENCE,
  DECISION_PROVIDER_PREFERENCE,
  "ai.personalInstructions",
  IMAGE_EDIT_ALLOWANCE_PREFERENCE,
  MEMORY_LEARNING_PREFERENCE,
  PACKAGE_INSTRUCTIONS_PREFERENCE,
  "voice.wake",
  "signals.github.selfLogins",
  "improvements.dismissed",
]);

/** Whether only the person may write or undo this preference. Reading one stays reachable from every surface. */
export function isPersonOnlyPreference(key: string): boolean {
  return key.startsWith(EXECUTION_PREFIX) || PERSON_ONLY_PREFERENCES.has(key);
}
