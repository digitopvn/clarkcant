import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

/**
 * A backup remembers the browsers that were signed in when it was made. Putting one back must not let in a browser
 * the owner has signed out since.
 */
let root: string;
let live: string;
let backup: string;
let running: NodeServices | undefined;

const boot = (): NodeServices => (running = bootNodeServices({ dataDir: live, label: "home server" }));
const stop = (): void => {
  running?.webAccess.stop();
  running?.runtime.close();
  running = undefined;
};
const signIn = (services: NodeServices): string => {
  const outcome = services.webAccess.signIn({ typed: services.webAccess.mintCode({}).code, client: "test" });
  if (!outcome.ok) throw new Error(`could not sign in: ${outcome.reason}`);
  return outcome.session.sessionId;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "clarkcant-restore-"));
  live = join(root, "data");
  backup = join(root, "backup");
});
afterEach(async () => {
  stop();
  await removeTestDirectory(root);
});

describe("a restored backup", () => {
  it("does not let back in a browser that was signed out after it was made", () => {
    const sessionId = signIn(boot());
    stop();
    cpSync(live, backup, { recursive: true, preserveTimestamps: true });

    expect(boot().webAccess.end(sessionId, "revoked")).toBe(true);
    stop();
    rmSync(live, { recursive: true });
    cpSync(backup, live, { recursive: true, preserveTimestamps: true });

    const restored = boot();
    expect(restored.webAccess.whyOver(sessionId)).toBe("revoked");
    expect(restored.webAccess.list(undefined)).toEqual([]);
    // And the restored node goes on as any other: a browser let in now is still in after a restart.
    const next = signIn(restored);
    stop();
    expect(boot().webAccess.whyOver(next)).toBeUndefined();
  });

  it("is noticed when only the database was put back", () => {
    const sessionId = signIn(boot());
    stop();
    cpSync(join(live, "node.sqlite"), backup);
    boot().webAccess.end(sessionId, "signed-out");
    stop();
    for (const suffix of ["-wal", "-shm"]) rmSync(join(live, `node.sqlite${suffix}`), { force: true });
    cpSync(backup, join(live, "node.sqlite"));

    expect(boot().webAccess.whyOver(sessionId)).toBe("revoked");
  });

  it("is told apart from a restart, which signs nobody out", () => {
    const kept = signIn(boot());
    const gone = signIn(running ?? boot());
    running?.webAccess.end(gone, "revoked");
    stop();
    expect(boot().webAccess.whyOver(kept)).toBeUndefined();
    stop();
    expect(boot().webAccess.whyOver(kept)).toBeUndefined();
  });
});
