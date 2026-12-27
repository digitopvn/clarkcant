import { expect, it } from "vitest";

import { change, totals } from "../widgets/main/ledger.js";

const add = { kind: "add", name: "Gốm", capacity: 4, booked: 3 };

function changed(state: object, action: object) {
  const result = change(state, action);
  if (!result.patch) throw new Error(`Unexpected refusal: ${result.problem}`);
  return result.patch;
}

it("counts only entered classes, rejects invalid seats and reverses the last committed change once", () => {
  expect(totals([])).toEqual({ capacity: 0, booked: 0, remaining: 0 });
  const first = changed({}, add);
  expect(change(first, { ...add, name: " gốm " }).problem).toBe("duplicate");
  const both = changed(first, { ...add, name: "Drawing", capacity: 5, booked: 0 });
  expect(change(both, { kind: "minus", name: "Drawing" }).problem).toBe("invalidBooked");
  const full = changed(both, { kind: "plus", name: "Gốm" });
  expect(change(full, { kind: "plus", name: "Gốm" }).problem).toBe("invalidBooked");
  expect(totals(full.classes)).toEqual({ capacity: 9, booked: 4, remaining: 5 });
  const reopened = JSON.parse(JSON.stringify(full));
  const undo = changed(reopened, { kind: "undo" });
  expect(undo.classes).toEqual(both.classes);
  expect(change(undo, { kind: "undo" }).problem).toBe("unavailable");
  const removed = changed(undo, { kind: "remove", name: "Gốm" });
  expect(totals(removed.classes)).toEqual({ capacity: 5, booked: 0, remaining: 5 });
  expect(changed(removed, { kind: "undo" }).classes).toEqual(both.classes);
});

it("handles invalid form input and keeps the undo state within the widget limit", () => {
  for (const capacity of [0, -2, 1.5, NaN, 10000]) expect(change({}, { ...add, capacity }).problem).toBe("invalidCapacity");
  for (const booked of [-2, 1.5, NaN, 5]) expect(change({}, { ...add, booked }).problem).toBe("invalidBooked");
  expect(change({}, { ...add, name: "  " }).problem).toBe("invalidName");
  let state: { classes: { name: string }[] } = { classes: [] };
  for (let index = 0; index < 30; index += 1) {
    state = changed(state, { ...add, capacity: 9999, booked: 9998, name: "ạ".repeat(54) + index });
  }
  expect(change(state, add).problem).toBe("limit");
  const last = changed(state, { kind: "plus", name: state.classes[0]!.name });
  expect(Buffer.byteLength(JSON.stringify(last))).toBeLessThanOrEqual(16 * 1024);
});

it("never redirects a missing, stale or ambiguous class to another row", () => {
  const first = changed({}, add);
  const both = changed(first, { ...add, name: "Gốm 2" });
  const removed = changed(both, { kind: "remove", name: add.name });
  const before = structuredClone(removed);
  for (const kind of ["plus", "minus", "remove"]) {
    for (const name of [add.name, "Gom 2", "gốm 2", " Gốm 2", undefined, 1, null]) {
      expect(change(removed, { kind, name })).toStrictEqual({ problem: "unavailable" });
    }
    const ambiguous = { classes: [...first.classes, ...first.classes] };
    expect(change(ambiguous, { kind, name: add.name })).toStrictEqual({ problem: "unavailable" });
  }
  expect(removed).toStrictEqual(before);
  expect(changed(removed, { kind: "undo" }).classes).toEqual(both.classes);
});

it("preserves state and the undo step on malformed additions and unsupported operations", () => {
  const state = changed({}, add);
  const before = structuredClone(state);
  for (const name of [undefined, null, 42, "", "a".repeat(57), "x\u0000y"]) {
    expect(change(state, { ...add, name })).toStrictEqual({ problem: "invalidName" });
  }
  expect(change(state, { ...add, name: "New", capacity: "4" })).toStrictEqual({ problem: "invalidCapacity" });
  expect(change(state, { ...add, name: "New", booked: undefined })).toStrictEqual({ problem: "invalidBooked" });
  expect(change(state, { kind: "clear", name: add.name })).toStrictEqual({ problem: "unavailable" });
  expect(state).toStrictEqual(before);
});
