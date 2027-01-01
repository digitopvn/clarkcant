import { describe, expect, it } from "vitest";

import { describeGrantSubject } from "../src/approval-remember.tsx";
import { CATALOGS } from "../src/i18n/messages.ts";

describe("what remembering a tool says it covers", () => {
  it.each([
    ["en", "any recipient or content"],
    ["vi", "bất kỳ người nhận hay nội dung nào"],
  ] as const)("says in %s that arguments are not part of it", (locale, words) => {
    const said = describeGrantSubject({ kind: "capability", capabilityRef: "mail.send", generation: "g1" }, (key) => CATALOGS[locale][key]);
    expect(said).toContain("mail.send");
    expect(said).toContain(words);
  });
});
