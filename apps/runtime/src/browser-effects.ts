import { createHash } from "node:crypto";

import type { ActResult } from "@clarkcant/browser-playwright";
import { type AutomationAction, type CapabilityRef, type EffectRecord, advanceEffect } from "@clarkcant/contracts";
import { type BrowserPress, browserPressIntent, markEffectUnknown, prepareEffect } from "@clarkcant/core";
import { effectsForTask, transaction, upsertEffect } from "@clarkcant/storage";

import { unknownEffectsNotice } from "./effect-notices.ts";
import { ownerLocale } from "./host-text.ts";
import { tryRecordNodeNotice } from "./notices.ts";
import type { NodeServices } from "./services.ts";

/**
 * A consequential browser action, written into the task's effect ledger around the driver's own report.
 *
 * A submit, a payment, a send: the driver marks these `consequential`, and a click that timed out on one may have landed
 * (the driver says `unknown`, never `failed`, for exactly that reason). The driver alone keeps that answer in memory for
 * as long as its page lives; the ledger keeps it for the task. So the effect is written down as handed off before the
 * driver acts, and settled on what the driver reported:
 *
 *   - `applied` confirms it, `failed` and `refused` say it did not happen;
 *   - `unknown` (a timeout or interrupted input) moves the task to `uncertain` in the same write, and leaves one
 *     notice in the inbox under the task's own key — the same notice, with the same "It took effect" / "It did not take
 *     effect" answer, a command that timed out leaves.
 *
 * Once a task has an unknown effect, no later consequential action or click of it is handed to the driver: whether the
 * first one landed decides whether the second would do it twice. A click or fill that unexpectedly sent something,
 * or lost control before the driver could tell, is recorded after the fact. An uncertain fill also blocks more
 * typing until reconciled. Reading and navigating remain available to check the outcome.
 *
 * The task broker (`task-browser.ts`) is the production caller: every click and fill a task's worker asks for goes
 * through here.
 */
export interface BrowserActor {
  act(action: AutomationAction, options: { approvalGranted: boolean }): Promise<ActResult>;
}

export interface BrowserEffectLedger {
  services: Pick<NodeServices, "runtime" | "conductor">;
  taskId: string;
  runId?: string;
}

/** The capability a browser action is carried out under, which is how the effect ledger names it. */
export const BROWSER_CAPABILITY = "browser.playwright@1" as CapabilityRef;

/** The action as a person recognises it in a notice: what it did, to what, where. Never the typed value. */
function browserIntent(action: AutomationAction): string {
  const target = typeof action.arguments.elementRef === "string" ? ` ${action.arguments.elementRef}` : "";
  const url = typeof action.arguments.url === "string" ? ` ${action.arguments.url}` : "";
  return `browser ${action.operation}${target}${url} — ${action.targetId}`.slice(0, 2000);
}

/** The exact operation, so the ledger can tell this action from another one; the typed value is hashed, not stored. */
export function browserDigest(action: AutomationAction): string {
  const hash = createHash("sha256")
    .update(JSON.stringify({ targetId: action.targetId, operation: action.operation, arguments: action.arguments }))
    .digest("hex");
  return `sha256:${hash}`;
}

function refused(message: string): ActResult {
  return { status: "refused", verification: "not-applicable", message, requiresReobservation: false };
}

function openBrowserEffect(ledger: BrowserEffectLedger, action: AutomationAction, press?: BrowserPress): EffectRecord {
  const deps = ledger.services.conductor;
  return transaction(deps.db, () => {
    const prepared = prepareEffect(deps, {
      taskId: ledger.taskId,
      ...(ledger.runId === undefined ? {} : { runId: ledger.runId }),
      executorNodeId: deps.nodeId,
      category: "external-write",
      capabilityRef: BROWSER_CAPABILITY,
      intent: press === undefined ? browserIntent(action) : browserPressIntent(press, action.targetId),
      operationDigest: browserDigest(action),
      externalSupportsDedup: false,
    });
    const submitted = advanceEffect(prepared, { to: "submitted", at: deps.now() });
    if (!submitted.ok) throw new Error(submitted.message);
    upsertEffect(deps.db, submitted.effect);
    return submitted.effect;
  });
}

/**
 * Settle the effect on the driver's report. An unknown one is marked through the task machine (the task turns
 * `uncertain` with it); when the task cannot take that event — it is already uncertain — the row is still moved, and
 * the notice is recorded either way: deduplicated by the task's key, so a second unknown effect of the same task is
 * counted in that one notice rather than announced again.
 */
function settleBrowserEffect(ledger: BrowserEffectLedger, effect: EffectRecord, result: ActResult | undefined): void {
  const deps = ledger.services.conductor;
  try {
    const at = deps.now();
    if (result === undefined || result.status === "unknown") {
      const reason =
        result === undefined ? "the browser driver failed before it reported an outcome" : result.message.slice(0, 1000);
      if (!markEffectUnknown(deps, effect.effectId, reason).ok) {
        const moved = advanceEffect(effect, { to: "unknown", at, reason });
        if (moved.ok) upsertEffect(deps.db, moved.effect);
      }
      const notice = unknownEffectsNotice(deps.db, ledger.taskId, at, { language: ownerLocale(ledger.services.runtime) });
      if (notice !== undefined) tryRecordNodeNotice(ledger.services, notice);
      return;
    }
    /*
     * Applied is not confirmed when the press sent nothing: a submission that never left did not happen, and the
     * ledger must not hold it as done. It failed, and says why.
     */
    const moved = advanceEffect(
      effect,
      result.status === "applied" && result.sentEffect === false
        ? { to: "failed", at, evidence: `nothing was sent: ${result.message}`.slice(0, 1000) }
        : result.status === "applied"
          ? { to: "confirmed", at, evidence: `the browser reported it applied (${result.verification})` }
          : { to: "failed", at, evidence: `the browser reported it ${result.status}: ${result.message}`.slice(0, 1000) },
    );
    if (moved.ok) upsertEffect(deps.db, moved.effect);
  } catch (cause) {
    process.stderr.write(
      `effect ledger: could not settle ${effect.effectId} (${cause instanceof Error ? cause.message : String(cause)})\n`,
    );
  }
}

/** An interrupted browser may lose observation before the first outbound request can be classified. */
export function possibleBrowserEffect(result: ActResult): boolean {
  return result.sentEffect === true || (result.status === "unknown" && result.sentEffect === undefined);
}

export async function actWithLedger(
  ledger: BrowserEffectLedger,
  driver: BrowserActor,
  action: AutomationAction,
  options: {
    approvalGranted: boolean;
    /** The press as data — what was pressed, on which page — which each notice and answer words in its own language. */
    press?: BrowserPress;
  },
): Promise<ActResult> {
  const act = { approvalGranted: options.approvalGranted };
  const canSubmit = action.consequential || action.operation === "click";
  if (canSubmit || action.operation === "fill") {
    // Re-observing assigns new element refs. Comparing digests would let a page auto-submit the same field twice.
    const unknown = effectsForTask(ledger.services.conductor.db, ledger.taskId).find(
      (earlier) => earlier.state === "unknown" &&
        (canSubmit || (earlier.capabilityRef === BROWSER_CAPABILITY && earlier.intent.startsWith("browser fill "))),
    );
    if (unknown !== undefined) {
      const earlier = unknown.intent.split(" — ")[0] ?? unknown.intent;
      return refused(
        `not run: an earlier action of this task (${earlier}) may or may not have taken effect, and nothing on this ` +
          `node can tell which; another action that sends something could do the same thing twice`,
      );
    }
  }
  if (!action.consequential) {
    const result = await driver.act(action, act);
    if ((action.operation === "click" || action.operation === "fill") && possibleBrowserEffect(result)) {
      // Input reached the browser. Loss of control cannot establish that a page sent nothing.
      try {
        settleBrowserEffect(ledger, openBrowserEffect(ledger, action, options.press), result);
      } catch (cause) {
        process.stderr.write(
          `effect ledger: could not record a browser action of task ${ledger.taskId} after the fact (${cause instanceof Error ? cause.message : String(cause)})\n`,
        );
      }
    }
    return result;
  }

  const effect = openBrowserEffect(ledger, action, options.press);
  let result: ActResult | undefined;
  try {
    result = await driver.act(action, act);
    return result;
  } finally {
    settleBrowserEffect(ledger, effect, result);
  }
}
