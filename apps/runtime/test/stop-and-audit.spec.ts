import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";

import { afterEach, describe, expect, it } from "vitest";

import type { ConversationId, Instant, Principal } from "@clarkcant/contracts";
import { FakePiAdapter } from "@clarkcant/pi-adapter";
import {
  type Database,
  closeDatabase,
  getSecretMetadata,
  listAuditEvents,
  migrate,
  nodeStoreSecretBackend,
  openDatabase,
  putSecretMetadata,
} from "@clarkcant/storage";

import { createModelTurn } from "../src/model-turn.ts";
import { createSecretBroker } from "../src/secret-broker.ts";
import { describeCommandOutcome, runCommand, stopRunningCommands } from "../src/run-command.ts";
import { performEmergencyStop } from "../src/application/emergency-stop.ts";
import { createWorkSupervisor, WorkAbort } from "../src/work-supervisor.ts";

/**
 * Stopping work, and writing down what happened.
 *
 * The two are one feature: a stop is only trustworthy if there is a record that it happened, and an audit trail is
 * only useful if the work it describes can actually be stopped. The stop kills rather than asks — nothing here
 * waits for a child process to be polite about it.
 */
const ENV = { CC_MODEL_PROVIDER: "test-provider", CC_MODEL_ID: "test-model" } satisfies NodeJS.ProcessEnv;
const AT = "2026-09-19T10:00:00.000Z" as Instant;
const SECRET_VALUE = "value-that-must-not-be-audited";

class WorkerAdapter extends FakePiAdapter {
  readonly aborted: { sessionId: string; reason: string }[] = [];
  readonly disposed: string[] = [];
  holdAbort?: Promise<void>;

  override async abort(sessionId: string, reason: string): Promise<void> {
    this.aborted.push({ sessionId, reason });
    await super.abort(sessionId, reason);
    await this.holdAbort;
  }

  override async dispose(sessionId: string): Promise<void> {
    this.disposed.push(sessionId);
    await super.dispose(sessionId);
  }
}

afterEach(() => {
  // Nothing may leak between tests: a live command from one would be stopped by the next test's call.
  stopRunningCommands();
});

describe("stopping a command that is running", () => {
  it("kills it, settles the promise, and does not report success", async () => {
    const running = runCommand({ command: `node -e "setTimeout(() => {}, 60000)"`, cwd: process.cwd(), scope: "unconfined" }, { timeoutMs: 60_000 });
    // Long enough for the child to exist: this is the state a person hits the stop in.
    await new Promise((resolve) => setTimeout(resolve, 250));

    expect(stopRunningCommands()).toBe(1);
    const outcome = await running;

    expect(outcome.stopped).toBe(true);
    expect(outcome.timedOut).toBe(false);
    expect(outcome.exitCode === 0).toBe(false);
    // And the receipt says a person stopped it, rather than that it failed on its own.
    expect(describeCommandOutcome("node -e …", outcome)).toContain("bị dừng theo yêu cầu");
  });

  it("answers nothing to stop when nothing is running", () => {
    expect(stopRunningCommands()).toBe(0);
  });
});

describe("stopping a background worker", () => {
  const sessionId = "fake-session-1";
  const backstopReason = "người dùng đã dừng công việc đang chạy";

  async function startWorker(signal?: AbortSignal) {
    const adapter = new WorkerAdapter({ script: ["ok"] });
    const turn = await createModelTurn({ env: ENV, cwd: process.cwd(), adapter });
    if (turn === undefined) throw new Error("the model turn was not built");
    const principal: Principal = {
      principalId: "p_owner" as Principal["principalId"],
      kind: "user",
      nodeId: "n1" as Principal["nodeId"],
    };
    const prompt = adapter.holdAfterLastCheck(sessionId);
    const running = turn.runInBackground({
      conversationId: "c1" as ConversationId, principal, text: "việc dài",
      ...(signal === undefined ? {} : { signal }),
    });
    await prompt.reached;
    return { turn, adapter, prompt, running };
  }

  it("stops an unsupervised worker once even if its prompt settles later", async () => {
    const { turn, adapter, prompt, running } = await startWorker();
    expect(await turn.stopBackgroundSessions()).toBe(1);
    expect(adapter.disposed).toEqual([sessionId]);
    expect(await turn.stopBackgroundSessions()).toBe(0);
    prompt.release();
    await expect(running).rejects.toMatchObject({ name: "AbortError" });
    await turn.dispose();
    expect(adapter.aborted).toEqual([{ sessionId, reason: backstopReason }]);
    expect(adapter.disposed).toEqual([sessionId]);
  });

  it.each(["supervisor", "backstop"] as const)("drains one cancellation through shutdown with the %s first", async (first) => {
    const supervisor = new AbortController();
    const { turn, adapter, prompt, running } = await startWorker(supervisor.signal);
    let finishAbort!: () => void;
    adapter.holdAbort = new Promise<void>((resolve) => { finishAbort = resolve; });
    const reason = new WorkAbort("stopped", "người dùng đã dừng việc này");
    const stopped = expect(running).rejects.toBe(reason);

    // Emergency stop signals the supervisor and immediately sweeps all sessions. A stop can also already be in flight.
    if (first === "supervisor") supervisor.abort(reason);
    const backstop = turn.stopBackgroundSessions();
    if (first === "backstop") supervisor.abort(reason);
    let shutdownFinished = false;
    const shutdown = turn.dispose().then(() => { shutdownFinished = true; });
    prompt.release();
    // Let the prompt unwind while the provider still owns the cancellation.
    await setImmediate();
    const repeated = turn.stopBackgroundSessions();
    const beforeDrain = { shutdownFinished, disposals: adapter.disposed.length };
    finishAbort();
    await Promise.all([stopped, backstop, shutdown]);
    expect(await repeated).toBe(0);

    expect(adapter.aborted).toEqual([{ sessionId, reason: first === "supervisor" ? reason.message : backstopReason }]);
    expect(beforeDrain).toEqual({ shutdownFinished: false, disposals: 0 });
    expect(adapter.disposed).toEqual([sessionId]);
    expect(await turn.stopBackgroundSessions()).toBe(0);
  });

  it.each(["stop", "shutdown"] as const)("counts supervised and independent workers once during %s", async (reason) => {
    const db = openDatabase({ path: ":memory:" });
    migrate(db);
    const work = createWorkSupervisor();
    const { turn, adapter, prompt, running } = await startWorker();
    let finishAbort!: () => void;
    adapter.holdAbort = new Promise<void>((resolve) => { finishAbort = resolve; });
    const deps = {
      db, work, reason, turnControl: turn, nodeId: "n1", ownerPrincipalId: "p_owner", newId: () => "audit_stop",
    };
    try {
      work.submitBackground({
        conversationId: "c1", title: "supervised", requestText: "test",
        run: (signal) => new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true })),
      });
      const first = performEmergencyStop(deps);
      const repeat = performEmergencyStop(deps);
      finishAbort();
      const results = await Promise.all([first, repeat]);
      expect(results.map(({ background }) => background)).toEqual([2, 0]);
      expect(adapter.aborted).toEqual([{ sessionId, reason: reason === "shutdown" ? "Clark đang tắt" : backstopReason }]);
      expect(listAuditEvents(db, "p_owner").map(({ kind }) => kind)).toEqual(["stop"]);
    } finally {
      finishAbort();
      prompt.release();
      await running.catch(() => undefined);
      await turn.dispose();
      await work.drain(1000);
      closeDatabase(db);
    }
  });

  it("leaves a completed worker alone on stop and shutdown", async () => {
    const { turn, adapter, prompt, running } = await startWorker();
    prompt.release();
    expect(await running).toBe("ok");
    expect(await turn.stopBackgroundSessions()).toBe(0);
    await turn.dispose();
    expect(adapter.aborted).toEqual([]);
    expect(adapter.disposed).toEqual([sessionId]);
  });
});

describe("what a use writes down", () => {
  function seededBroker(): { db: Database; close: () => void; events: { summary: string; ref: string }[] } {
    const dir = mkdtempSync(join(tmpdir(), "clarkcant-audit-use-"));
    const db = openDatabase({ path: join(dir, "node.sqlite") });
    migrate(db);
    putSecretMetadata(db, {
      secretId: "secret_github_token",
      principalId: "owner_1",
      name: "github_token",
      description: "GitHub PAT",
      kind: "token",
      backend: "node-store",
      backendRef: "github_token",
      allowedConsumers: ["command:git"],
      injectionPolicy: "process-env",
      at: AT,
    });
    nodeStoreSecretBackend(db, "owner_1").write("github_token", SECRET_VALUE, AT);
    return {
      db,
      close: () => {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      },
      events: [],
    };
  }

  it("records the name and the consumer, and never the value", () => {
    const seeded = seededBroker();
    try {
      const broker = createSecretBroker({
        db: seeded.db,
        principalId: "owner_1",
        now: () => AT,
        audit: (event) => seeded.events.push(event),
      });
      broker.environmentFor({ name: "github_token", consumer: "command:git" }, "GITHUB_TOKEN");

      expect(seeded.events).toHaveLength(1);
      expect(seeded.events[0]?.ref).toBe("github_token");
      expect(seeded.events[0]?.summary).toContain("command:git");
      // The trail is not a second copy of the secret: nothing in it could carry the value.
      expect(JSON.stringify(seeded.events)).not.toContain(SECRET_VALUE);
      expect(getSecretMetadata(seeded.db, "owner_1", "github_token")?.lastUsedAt).toBe(AT);
    } finally {
      seeded.close();
    }
  });

  it("writes nothing when the use was refused", () => {
    const seeded = seededBroker();
    try {
      const broker = createSecretBroker({
        db: seeded.db,
        principalId: "owner_1",
        now: () => AT,
        audit: (event) => seeded.events.push(event),
      });
      // A consumer the allowlist does not name: refused before the value is read, so there is nothing to record.
      expect(broker.environmentFor({ name: "github_token", consumer: "command:curl" }, "GITHUB_TOKEN").ok).toBe(false);
      expect(seeded.events).toEqual([]);
    } finally {
      seeded.close();
    }
  });
});
