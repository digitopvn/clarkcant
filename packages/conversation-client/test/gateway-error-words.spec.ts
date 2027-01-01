import { describe, expect, it } from "vitest";

import { GatewayError } from "../src/api.ts";
import { CATALOGS } from "../src/i18n/messages.ts";
import { sanitizeReason } from "../src/inbox/inbox-model.ts";
import { refusalReason } from "../src/node-view-refusal.ts";

describe("what a person reads when the gateway refuses", () => {
  const refused = new GatewayError(409, "REVISION_MISMATCH", "the instance revision is stale");

  it("keeps the node's own sentence in English", () => {
    expect(refusalReason(refused, "en")).toBe("the instance revision is stale");
  });

  it("says a known code in Vietnamese without the node's English", () => {
    const words = refusalReason(refused, "vi");
    expect(words).toContain("đã thay đổi trên node");
    expect(words).not.toContain("stale");
    expect(words).not.toContain("REVISION_MISMATCH");
  });

  it("sends a person stopped by the emergency stop to Resume, not to a switch Settings does not have", () => {
    const words = refusalReason(new GatewayError(409, "EMERGENCY_STOPPED", "resume first"), "vi");
    expect(words).toContain(CATALOGS.vi["stopLatch.resume"]);
    expect(words).not.toContain("Cài đặt");
  });

  it("keeps what the node explained for any other code, without the code", () => {
    const words = refusalReason(new GatewayError(409, "SOMETHING_NEW", "the name is already taken"), "vi");
    expect(words).toBe("the name is already taken");
  });

  it("leaves a sentence the node already wrote in Vietnamese alone", () => {
    expect(refusalReason(new GatewayError(409, "WORK_NOT_FOUND", "Không còn việc đó để chạy lại."), "vi")).toBe("Không còn việc đó để chạy lại.");
  });

  it("says in the reader's language that a request never arrived", () => {
    const lost = new TypeError("Failed to fetch");
    expect(refusalReason(lost, "en")).not.toContain("Failed to fetch");
    expect(refusalReason(lost, "vi")).not.toContain("Failed to fetch");
    expect(refusalReason(new TypeError("x is not a function"), "vi")).toBe("x is not a function");
  });

  it("words the inbox's reason the same way, in the default language", () => {
    expect(sanitizeReason(refused)).toContain("đã thay đổi trên node");
  });
});
