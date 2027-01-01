import { describe, expect, it } from "vitest";

import { MIGRATIONS, getPersistentIntent, migrate, oldestBuildFor, openDatabase } from "../src/index.ts";

describe("standing intents set up before calendar schedules and envelopes", () => {
  it("keeps their records as they were, and closes the database to builds that cannot hold a run to them", () => {
    const db = openDatabase({ path: ":memory:" });
    migrate(db, MIGRATIONS.filter((step) => step.version < 66));
    const insert = db.prepare(
      `INSERT INTO persistent_intents (intent_id, principal_id, conversation_id, topic, state, document, revision,
         next_fire_at, created_at, updated_at) VALUES (?, 'p', 'c', 'timer.fired', 'active', ?, 0, ?, ?, ?)`,
    );
    const at = "2027-01-01T00:00:00.000Z";
    const stored = [{ schedule: { everyMinutes: 5 } }, { schedule: { at } }].map((fields, index) => ({ intentId: `intent_${index}`, ...fields }));
    for (const document of stored) insert.run(document.intentId, JSON.stringify(document), at, at, at);

    expect(migrate(db).applied).toContain(66);
    for (const document of stored) expect(getPersistentIntent(db, document.intentId)).toEqual(document);
    expect(oldestBuildFor(66)).toBe(66);
    db.close();
  });
});
