import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Instant } from "@clarkcant/contracts";

import { appendAuditEvent, listAuditEvents } from "../src/audit.ts";
import { openDatabase, type Database } from "../src/db.ts";
import { currentSchemaVersion, migrate } from "../src/migrate.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

/**
 * The audit trail.
 *
 * Two properties make it worth having: it survives the process that wrote it, and it says what happened without
 * becoming a second copy of everything else. The durability test reopens the same file rather than trusting the
 * connection that wrote the row — a trail that only exists in the process that produced it is not a trail.
 */
let dir: string;
let path: string;
let db: Database;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-audit-"));
  path = join(dir, "node.sqlite");
  db = openDatabase({ path });
  migrate(db);
});

afterEach(async () => {
  db.close();
  await removeTestDirectory(dir);
});

function append(overrides: Partial<Parameters<typeof appendAuditEvent>[1]> = {}): void {
  appendAuditEvent(db, {
    auditId: `audit_${Math.random().toString(36).slice(2, 8)}`,
    principalId: "owner_1",
    kind: "command",
    summary: "chạy `pnpm build` trong /work",
    outcome: "done",
    at: "2026-09-19T10:00:00.000Z" as Instant,
    ...overrides,
  });
}

describe("what is written down", () => {
  it("applies the migration that adds the table", () => {
    // 22: this branch's two migrations were renumbered when main took 18, and main's pairing migration then took
    // 21 rather than the 19 this branch already uses; migration 22 (backfilling `grantedCapabilities` onto a
    // pre-existing package generation) is the next one after that, and 23 records the lifecycle an uninstall
    // replaced; 24 and 25 are main's work journal and outbox backoff, and 26 adds the inbox's notices; 27 keeps what each widget a person changed means now; 28 records why a task exists and what it may touch; 29 keeps signals, standing requests and the runs that answered them; 30 records what a paired node allows; 31 records what each notice is about; 32 keeps where polling each source got to; 33 records snoozed notices and the kinds a person
    // asked not to be notified about; 34 records what a paired node says it takes and what it calls itself; 35 records
    // the work a person started again from its notice and the versions they skipped; 36 carries the stored theme choice
    // into the colour-scheme preference; 37 records the files a task handed to a paired node brought back; 38 holds the files a widget holds by reference;
    // 39 lets a person delete a conversation; 40 keeps package jobs; 41 keeps the accounts package services connect to;
    // 42 lets a finished install plan whose generation no longer runs leave the live set.
    // 43 records which surface asked for each audited action; 44 keeps external messaging channels; 45 keeps product
    // reports until GitHub holds them; 46 records whose token sent each report.
    // 47 records the checkout that owns the project's aliases; 48 keeps workspaces, scenes and kept references; 49
    // keeps the browsers signed in to this node; 50 keeps edits of a picture by an image service; 51 keeps the
    // coding agent runs; 52 keeps which history a scene's revision belongs to; 53 lets a coding agent run freely in
    // its own copy; 54 keeps saved tools and their versions; 55 keeps where routed work went and why; 56 keeps
    // memory revisions and corrected names; 57 keeps the number two machines compare while they are paired, when
    // remembering was paused, and which notes each model session was given; 58 keeps work that waits for other work;
    // 59 keeps what coding agent runs report while they work; 60 keeps which source each package's widgets, secrets
    // and account connection belong to; 61 counts the changes to a widget's unsaved draft; 62 keeps when a pinned view
    // was last refreshed.
    // The schema version is the count of migrations that have run.
    expect(currentSchemaVersion(db)).toBe(63);
  });

  it("reads back newest first, with the fields it was given", () => {
    append({ auditId: "audit_old", at: "2026-09-19T10:00:00.000Z" as Instant, outcome: "done" });
    append({ auditId: "audit_new", at: "2026-09-19T10:05:00.000Z" as Instant, outcome: "failed", ref: "run_9" });

    const events = listAuditEvents(db, "owner_1");
    expect(events.map((event) => event.auditId)).toEqual(["audit_new", "audit_old"]);
    expect(events[0]).toMatchObject({ outcome: "failed", ref: "run_9", kind: "command" });
  });

  it("keeps who asked for the turn, and leaves out a value that is not an origin", () => {
    append({ auditId: "audit_mcp", at: "2026-09-19T10:00:00.000Z" as Instant, origin: "mcp" });
    append({ auditId: "audit_none", at: "2026-09-19T10:01:00.000Z" as Instant });
    db.prepare("UPDATE audit_log SET origin = 'admin' WHERE audit_id = 'audit_none'").run();

    const [none, mcp] = listAuditEvents(db, "owner_1");
    expect(mcp?.origin).toBe("mcp");
    expect(none).not.toHaveProperty("origin");
  });

  it("survives the process that wrote it", () => {
    append({ auditId: "audit_1" });
    db.close();

    // The same file, a new connection: a trail that only lives in memory is not one.
    db = openDatabase({ path });
    migrate(db);
    expect(listAuditEvents(db, "owner_1").map((event) => event.auditId)).toEqual(["audit_1"]);
  });

  it("keeps principals apart", () => {
    append();
    expect(listAuditEvents(db, "someone_else")).toEqual([]);
  });

  it("bounds a summary rather than storing a document", () => {
    append({ summary: "x".repeat(900) });
    expect(listAuditEvents(db, "owner_1")[0]?.summary.length).toBe(500);
  });

  it("bounds the read as well, so a long trail cannot be asked for by accident", () => {
    for (let index = 0; index < 5; index += 1) append({ auditId: `audit_${index}` });
    expect(listAuditEvents(db, "owner_1", { limit: 2 })).toHaveLength(2);
    expect(listAuditEvents(db, "owner_1", { limit: 10_000 })).toHaveLength(5);
  });

  it("records every kind of effect the contract names", () => {
    for (const kind of ["command", "secret-use", "approval", "stop", "interaction"] as const) {
      append({ auditId: `audit_${kind}`, kind });
    }
    const kinds = listAuditEvents(db, "owner_1").map((event) => event.kind);
    expect(new Set(kinds)).toEqual(new Set(["command", "secret-use", "approval", "stop", "interaction"]));
  });
});
