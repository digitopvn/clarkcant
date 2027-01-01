import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { WaitingItem } from "@clarkcant/contracts";

import { MESSAGES_VI, type MessageKey } from "../src/i18n/messages.ts";
import { GapChoices, installTitle, shownFacts } from "../src/inbox/gap-choices.tsx";

type InstallItem = Extract<WaitingItem, { kind: "install-approval" }>;
type Option = NonNullable<InstallItem["gapRequest"]>["options"][number];

const option = (id: string, riskTier: Option["riskTier"], scopes: Option["scopes"]): Option => ({
  candidateId: id as Option["candidateId"],
  packageId: `com.example.${id}`,
  version: "1.0.0",
  displayName: id,
  riskTier,
  permissions: [`${id} permission`],
  scopes,
  steps: [{ kind: "install", items: [] }],
});

const item = {
  kind: "install-approval",
  displayName: "confined",
  version: "1.0.0",
  permissions: ["confined permission"],
  riskTier: "isolated-ui",
  gapRequest: {
    goal: "Show next week",
    scopes: ["once", "standing"],
    options: [option("confined", "isolated-ui", ["once", "standing"]), option("native", "trusted-native", ["once"])],
  },
} as unknown as InstallItem;

const drawn = (candidate: string): string =>
  renderToStaticMarkup(
    createElement(GapChoices, {
      approvalId: "a1",
      gap: item.gapRequest!,
      choice: { candidateId: candidate, scope: "standing" },
      disabled: false,
      onChoose: () => undefined,
      t: (key: MessageKey) => MESSAGES_VI[key],
    }),
  );

describe("a gap question with two choices", () => {
  it("says the lane, permissions and reach of the selected one", () => {
    expect(shownFacts(item, undefined)).toMatchObject({ riskTier: "isolated-ui", permissions: ["confined permission"] });
    expect(shownFacts(item, { candidateId: "native" })).toMatchObject({ riskTier: "trusted-native", permissions: ["native permission"] });
  });

  it("names the selected one in its title", () => {
    const t = (key: MessageKey): string => MESSAGES_VI[key];
    expect(installTitle(t, shownFacts(item, { candidateId: "native" }))).toContain("native");
    expect(installTitle(t, shownFacts(item, undefined))).toContain("confined");
  });

  it("offers a lasting yes only for the choice that may have one", () => {
    expect(drawn("confined")).toContain("data-inbox-gap-scope");
    expect(drawn("native")).not.toContain("data-inbox-gap-scope");
  });
});
