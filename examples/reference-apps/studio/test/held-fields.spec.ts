import { describe, expect, it } from "vitest";

import { createHeldFields } from "../widgets/shared/held-fields.js";

describe("what was typed and not saved", () => {
  it("stands over the value it was refused against", () => {
    const held = createHeldFields();
    held.typed("slide_1:title", "Typed")("Saved");
    expect(held.value("slide_1:title", "Saved")).toBe("Typed");
    expect(held.value("slide_2:title", "Other")).toBe("Other");
  });

  it("gives way for good once something else sets the field", () => {
    const held = createHeldFields();
    held.typed("slide_1:title", "Typed")("Saved");
    expect(held.value("slide_1:title", "From another view")).toBe("From another view");
    expect(held.value("slide_1:title", "Saved")).toBe("Saved");
  });

  it("does not let an older refusal cover newer typing", () => {
    const held = createHeldFields();
    const first = held.typed("slide_1:title", "First");
    held.typed("slide_1:title", "Second");
    first("Saved");
    expect(held.value("slide_1:title", "Second")).toBe("Second");
  });

  it("is forgotten when the person steps through versions", () => {
    const held = createHeldFields();
    const refused = held.typed("slide_1:title", "Typed");
    held.clear();
    refused("Saved");
    expect(held.value("slide_1:title", "Saved")).toBe("Saved");
  });
});
