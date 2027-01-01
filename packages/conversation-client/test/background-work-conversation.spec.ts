import { describe, expect, it } from "vitest";

import { askedElsewhere } from "../src/background-sessions-mark.tsx";

describe("opening the conversation a piece of work was asked in", () => {
  it("is offered only when that is another conversation", () => {
    expect(askedElsewhere({ conversationId: "conv_other" }, "conv_here")).toBe("conv_other");
    expect(askedElsewhere({ conversationId: "conv_here" }, "conv_here")).toBeUndefined();
    expect(askedElsewhere({}, "conv_here")).toBeUndefined();
  });
});
