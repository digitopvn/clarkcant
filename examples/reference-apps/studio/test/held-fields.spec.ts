import { describe, expect, it } from "vitest";

import { createHeldFields } from "../widgets/shared/held-fields.js";

describe("what was typed and not yet saved", () => {
  it("shows the typed text until it is released, then the saved one", () => {
    const held = createHeldFields();
    expect(held.value("slide_1:title", "Saved")).toBe("Saved");
    held.hold("slide_1:title", "Typed");
    expect(held.value("slide_1:title", "Saved")).toBe("Typed");
    expect(held.value("slide_2:title", "Other")).toBe("Other");
    held.release("slide_1:title");
    expect(held.value("slide_1:title", "Saved")).toBe("Saved");
  });
});
