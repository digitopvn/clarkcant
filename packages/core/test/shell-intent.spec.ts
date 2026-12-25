import { describe, expect, it } from "vitest";

import { appIntentSchema, describeAppIntent } from "@clarkcant/contracts";

import { matchAppIntent, slashCommandAppIntent } from "../src/app-intents.ts";

const intentOf = (text: string) => {
  const match = matchAppIntent(text);
  return match?.kind === "intent" ? match.intent : undefined;
};

describe("choosing a layout by sentence", () => {
  it.each([
    ["chuyển sang bố cục sân khấu", "stage"],
    ["đổi giao diện sang sân khấu", "stage"],
    ["bật chế độ sân khấu giúp tôi", "stage"],
    ["dùng bố cục sân khấu", "stage"],
    ["switch to the stage layout", "stage"],
    ["switch to orb stage", "stage"],
    ["chuyển về bố cục cổ điển", "classic"],
    ["switch back to the classic layout", "classic"],
  ])("%s", (sentence, shell) => {
    expect(intentOf(sentence)).toEqual({ kind: "shell.select", shell });
  });

  it.each([
    "mở phim sân khấu",
    "đổi giao diện trang web sang cổ điển",
    "switch the website to a classic layout",
    "dừng chế độ sân khấu",
    "chế độ sân khấu là gì",
    "chuyển bố cục sân khấu hay cổ điển",
    // "Classic" is also a look the Orb can have, so a sentence about the Orb is not about the layout.
    "đổi orb sang kiểu classic",
    "đổi orb sang kiểu cổ điển",
    "chuyển orb về chế độ cổ điển",
    "switch orb to classic mode",
    "change the orb to classic view",
    "switch the orb to the stage view",
  ])("leaves %s to the rest of the matcher", (sentence) => {
    expect(intentOf(sentence)?.kind).not.toBe("shell.select");
  });

  it("is read back in both languages", () => {
    expect(describeAppIntent({ kind: "shell.select", shell: "stage" }, "vi")).toContain("Sân khấu");
    expect(describeAppIntent({ kind: "shell.select", shell: "classic" }, "en")).toContain("Classic");
  });

  it("must name a layout, and only a layout command may", () => {
    expect(appIntentSchema.safeParse({ kind: "shell.select" }).success).toBe(false);
    expect(appIntentSchema.safeParse({ kind: "nav.home", shell: "stage" }).success).toBe(false);
  });
});

describe("/layout", () => {
  const run = (argument: string) => slashCommandAppIntent({ command: "layout", argument }, "en");

  it("changes the layout it names, and opens Settings without one", () => {
    expect(run("stage")).toEqual({ kind: "intent", intent: { kind: "shell.select", shell: "stage" } });
    expect(run("sân khấu")).toEqual({ kind: "intent", intent: { kind: "shell.select", shell: "stage" } });
    expect(run("cổ điển")).toEqual({ kind: "intent", intent: { kind: "shell.select", shell: "classic" } });
    expect(run("")).toEqual({ kind: "intent", intent: { kind: "settings.tab", tab: "experience" } });
  });

  it("refuses a layout that does not exist, naming the ones that do", () => {
    const answer = run("grid");
    expect(answer?.kind).toBe("refused");
    if (answer?.kind === "refused") expect(answer.say).toContain("/layout stage");
  });
});
