import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { instantSchema, type Instant } from "@clarkcant/contracts";
import { createAutomation, updateAutomation } from "@clarkcant/core";
import { createConversation, dueTimerIntents, getPersistentIntent, getSignalDelivery, nextTimerFireAfter, recentIntentRuns } from "@clarkcant/storage";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { startAutomationService, type AutomationService } from "../src/automation-service.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

const conversationId = "conv_deadlines";
let dataDir: string;
let services: NodeServices;
let automation: AutomationService;
let polls: number;

function boot(): void {
  services = bootNodeServices({ dataDir, label: "Timer deadlines" });
  polls = 0;
  automation = startAutomationService(services, {
    pollSignals: () => {
      polls += 1;
      return Promise.resolve(0);
    },
  });
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "cc-deadlines-"));
  boot();
  const { db, identity } = services.runtime;
  createConversation(db, { conversationId, homeNodeId: identity.nodeId, at: services.conductor.now() });
});

afterEach(async () => {
  automation.stop();
  services.runtime.close();
  await removeTestDirectory(dataDir);
});

function after(ms: number): Instant {
  return instantSchema.parse(new Date(Date.now() + ms).toISOString());
}

function remind(at: Instant): string {
  const created = createAutomation(services.conductor, {
    principalId: services.runtime.identity.ownerPrincipalId,
    conversationId,
    summary: "Tea",
    do: { kind: "remind", message: "Take the tea out" },
    schedule: { at },
  });
  if (!created.ok) throw new Error(created.message);
  return created.intent.intentId;
}

function expectDelivery(intentId: string, at: Instant): void {
  const { db } = services.runtime;
  const runs = recentIntentRuns(db, intentId);
  expect(runs).toMatchObject([{ state: "reminded" }]);
  const signal = getSignalDelivery(db, runs[0]!.signalId)!.signal;
  expect(signal.occurredAt).toBe(at);
  expect(Date.parse(signal.receivedAt)).toBeGreaterThanOrEqual(Date.parse(at));
  expect(getPersistentIntent(db, intentId)?.nextFireAt).toBeUndefined();
}

it("compares existing UTC slots by time without changing the original slot keys", () => {
  const { db } = services.runtime;
  const base = Math.ceil((Date.now() + 60_000) / 60_000) * 60_000;
  const prefix = new Date(base).toISOString().slice(0, 16);
  const start = instantSchema.parse(prefix + ":00.000Z");
  const before = instantSchema.parse(new Date(base - 1).toISOString());
  const next = instantSchema.parse(prefix + ":00.1Z");
  const later = instantSchema.parse(prefix + ":00.129Z");
  const whole = instantSchema.parse(prefix + ":00Z");
  for (const at of [later, whole, next]) remind(at);

  expect(dueTimerIntents(db, before)).toHaveLength(0);
  expect(Date.parse(nextTimerFireAfter(db, before, 30_000)!)).toBe(base);
  expect(dueTimerIntents(db, start).map((slot) => slot.nextFireAt)).toEqual([whole]);
  expect(nextTimerFireAfter(db, start, 30_000)).toBe(next);
  expect(nextTimerFireAfter(db, instantSchema.parse(prefix + ":00.100Z"), 30_000)).toBe(later);
  expect(nextTimerFireAfter(db, later, 30_000)).toBeUndefined();
});

it("wakes for successive slots between polls without polling sources or replaying a consumed slot", async () => {
  const first = after(300);
  const next = after(600);
  const a = remind(first);
  const b = remind(next);
  automation.kick();
  await vi.waitFor(() => expectDelivery(b, next), { timeout: 4_000 });
  expectDelivery(a, first);
  expect(polls).toBe(1);
  automation.tick();
  expectDelivery(a, first);
  expectDelivery(b, next);
});

it("replaces a paused deadline with the new time of an edited reminder", async () => {
  const principalId = services.runtime.identity.ownerPrincipalId;
  const paused = remind(after(300));
  const moved = remind(after(60_000));
  automation.tick();
  const at = after(600);
  expect(updateAutomation(services.conductor, {
    principalId, intentId: paused, change: { state: "paused" },
  }).ok).toBe(true);
  expect(updateAutomation(services.conductor, {
    principalId, intentId: moved, change: { schedule: { at } },
  }).ok).toBe(true);
  automation.kick();
  await vi.waitFor(() => expectDelivery(moved, at), { timeout: 4_000 });
  expect(recentIntentRuns(services.runtime.db, paused)).toHaveLength(0);
  expect(polls).toBe(2);
});

it("stays stopped across a deadline and restores missed and future slots on the first recovery kick", async () => {
  const missedAt = after(300);
  const missed = remind(missedAt);
  automation.tick();
  automation.stop();
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(Date.parse(missedAt)));
  expect(recentIntentRuns(services.runtime.db, missed)).toHaveLength(0);

  const futureAt = after(600);
  const future = remind(futureAt);
  services.runtime.close();
  boot();
  automation.kick();
  await vi.waitFor(() => expectDelivery(future, futureAt), { timeout: 4_000 });
  expectDelivery(missed, missedAt);
  expect(polls).toBe(1);
});

it("checks wall time again if the clock moves back while the timeout is running", async () => {
  automation.stop();
  let correctionMs = 0;
  automation = startAutomationService(services, { now: () => after(correctionMs) });
  const at = after(300);
  const id = remind(at);
  automation.tick();
  correctionMs = -500;
  await vi.waitFor(() => expectDelivery(id, at), { timeout: 4_000 });
});

it("recovers a distant slot on the regular interval after a forward clock correction", async () => {
  automation.stop();
  let correctionMs = 0;
  automation = startAutomationService(services, { intervalMs: 200, now: () => after(correctionMs) });
  const month = 31 * 24 * 60 * 60_000;
  const at = after(month);
  const id = remind(at);
  automation.tick();
  correctionMs = month;
  await vi.waitFor(() => expectDelivery(id, at), { timeout: 4_000 });
});
