import type { CapabilityDescriptor, CapabilityRef } from "@clarkcant/contracts";

/*
 * What the node's own browsers are registered as.
 *
 * In a module of its own that loads nothing else, because the node registers these while it boots: the modules that
 * drive the browsers reach the node's services, so whichever of them was loaded first used to decide whether these were
 * there yet.
 */

/** The capability a browser action is carried out under, which is how the effect ledger names it. */
export const BROWSER_CAPABILITY = "browser.playwright@1" as CapabilityRef;

/** The capability a picture of a project's public homepage is taken under. */
export const WEBSITE_CAPTURE_CAPABILITY = "browser.public-homepage@1" as CapabilityRef;

/**
 * The browser as something a task is dispatched to: a worker given `use_browser`, whose every action this node carries
 * out in a managed profile limited to the sites the task names.
 *
 * `external-write`, because a click can submit, order or send: the dispatcher's policy gate decides from this whether a
 * task may be let onto those sites at all, and asks the person where their policy says to. Registered never usable,
 * so the conductor never routes a message into a browser on its own and an automation cannot start one; the only way
 * in is a browser task the person asked for (`browser-task-tool.ts`).
 */
export const BROWSER_TASK_CAPABILITY: Omit<CapabilityDescriptor, "executionNodeId" | "readiness"> = {
  ref: BROWSER_CAPABILITY,
  summary: "Act in a managed browser on the sites the person named, one observed step at a time",
  resourceKinds: ["browser-profile"],
  effectCategory: "external-write",
  supportsCancellation: true,
  requiresConnection: false,
  uiAffordances: ["shows-evidence"],
};

/** Why the capability is never picked on its own, as its readiness says to anyone listing capabilities. */
export const BROWSER_TASK_NOT_ROUTABLE =
  "runs only as a browser task the person asks for in the conversation; never chosen for a message on its own";

export const PUBLIC_HOMEPAGE: Omit<CapabilityDescriptor, "executionNodeId" | "readiness"> = {
  ref: WEBSITE_CAPTURE_CAPABILITY,
  summary: "Capture a public project homepage and optional guide in isolated browsers for local review",
  resourceKinds: ["browser-profile"],
  effectCategory: "media-capture",
  supportsCancellation: true,
  requiresConnection: false,
  uiAffordances: ["shows-evidence"],
};
