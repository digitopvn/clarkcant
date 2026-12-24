import { describe, expect, it } from "vitest";

import { APP_INTENT_KINDS, describeAppIntent, type AppIntentDecision, type AppIntentKind } from "@clarkcant/contracts";

import { runAppIntent, type AppIntentHost } from "../../src/app-intents.ts";
import type { CanvasIntent } from "../../src/canvas/canvas-intent.ts";
import { MESSAGES_CANVAS_VI } from "../../src/i18n/messages-canvas.ts";

const KINDS = APP_INTENT_KINDS.filter((kind) => kind.startsWith("canvas."));
const decision = (kind: AppIntentKind): AppIntentDecision => {
  const intent = { kind, ...(kind === "canvas.select" ? { canvasQuery: "2 đến 5" } : {}) };
  return { kind: "intent", intent, requiresConfirmation: false, readBack: describeAppIntent(intent, "vi") };
};
const host = (extra: Partial<AppIntentHost>) => extra as AppIntentHost;

describe("the canvas's actions on a screen", () => {
  it("all go to one place, which is told the action and may say what it did", async () => {
    const asked: CanvasIntent[] = [];
    const canvas = (intent: CanvasIntent) => {
      asked.push(intent);
      return Promise.resolve("Đã xếp gọn.");
    };
    for (const kind of KINDS) expect(await runAppIntent(decision(kind), host({ canvas }))).toMatchObject({ ran: true });
    expect(asked.map((intent) => intent.kind)).toEqual(KINDS);
    expect(KINDS).toHaveLength(11);
    expect(asked.find((intent) => intent.kind === "canvas.select")?.canvasQuery).toBe("2 đến 5");
  });

  it("are refused by a screen that has no canvas, and by a canvas that could not do them", async () => {
    for (const kind of KINDS) expect(await runAppIntent(decision(kind), host({}))).toEqual({ ran: false, say: MESSAGES_CANVAS_VI["shell.intent.notCanvas"] });
    const canvas = () => Promise.reject(new Error("Chưa có gì để hoàn tác."));
    expect(await runAppIntent(decision("canvas.undo-layout"), host({ canvas }))).toEqual({ ran: false, say: "Chưa có gì để hoàn tác." });
  });
});
