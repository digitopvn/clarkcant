import type { TaskSettledReason } from "./task-settled-text.ts";

/**
 * Why the host made no README draft, as the task's record says it in English.
 *
 * Each is a known sentence rather than one put together where it happens, so the owner can be told the same thing with
 * its next step in their own language (`draftFailed` in the host's words).
 */
export const README_DRAFT_FAILURES = {
  changed: "Check the selected files and repository again. No draft edit was confirmed.",
  gone: "The selected files are unavailable or changed. Please attach them again.",
  source: "Check the selected images, project access and README revision.",
  limits: "Choose one to eight static PNG images totaling at most 8 MiB.",
  pictures: "Choose distinct, nonblank static PNG images that decode successfully.",
  decoder: "The local image decoder is unavailable. Check the Chromium installation.",
  preview: "Chromium could not open the offline README preview. No edit was applied.",
  layout: "The selected images could not be verified in this README layout. No edit was applied.",
  unconfirmed: "The requested README change was not confirmed. Check the separate checkout before trying again.",
} as const;

/** What the owner is told apart: the ones with the same next step are one. */
export type ReadmeDraftFailure = "changed" | "pictures" | "browser" | "layout" | "unconfirmed";

const TOLD_AS: Record<keyof typeof README_DRAFT_FAILURES, ReadmeDraftFailure> = {
  changed: "changed", gone: "changed", source: "changed",
  limits: "pictures", pictures: "pictures",
  decoder: "browser", preview: "browser",
  layout: "layout",
  unconfirmed: "unconfirmed",
};

/** Which of them a settled task's reason is. A reason of another kind has its own words already. */
export function readmeDraftFailureOf(reason: TaskSettledReason | undefined): ReadmeDraftFailure | undefined {
  const recorded = reason?.code === "not-accepted" ? reason.runSummary : reason?.code === "worker-failed" ? reason.detail : undefined;
  const found = (Object.keys(TOLD_AS) as (keyof typeof TOLD_AS)[]).find((code) => README_DRAFT_FAILURES[code] === recorded);
  return found === undefined ? undefined : TOLD_AS[found];
}
