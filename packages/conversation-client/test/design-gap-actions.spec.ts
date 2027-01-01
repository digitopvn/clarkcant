import { describe, expect, it, vi } from "vitest";

import type { AppIntentDecision, AppIntentKind, RegisteredPreference } from "@clarkcant/contracts";

import { runAppIntent, type AppIntentHost } from "../src/app-intents.ts";
import { detachShownWidget } from "../src/detach-shown-widget.ts";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";
import { continuePrompt } from "../src/selection.ts";
import { narrowingText } from "../src/settings/ControlSettings.tsx";
import { watchEvery } from "../src/settings/PairedMachines.tsx";
import { undoableChanges } from "../src/settings/SafetyControls.tsx";
import { takeGalleryRequest } from "../src/settings/ThemeSettings.tsx";

const t = (key: MessageKey): string => CATALOGS.en[key];

const decision = (kind: AppIntentKind, controlId?: string): AppIntentDecision => ({
  kind: "intent", intent: { kind }, requiresConfirmation: false, readBack: "done", ...(controlId === undefined ? {} : { controlId }),
});

describe("orb, detach and stop-all", () => {
  it.each([["window.orb", "showOrbWindow"], ["widget.detach", "detachWidget"], ["work.stop-all", "stopAllWork"]] as const)(
    "%s reaches %s, and is refused by a page without it",
    async (kind, method) => {
      const call = vi.fn();
      expect(await runAppIntent(decision(kind), { [method]: call } as unknown as AppIntentHost)).toMatchObject({ ran: true });
      expect(call).toHaveBeenCalledOnce();
      expect(await runAppIntent(decision(kind), {} as AppIntentHost)).toMatchObject({ ran: false });
    },
  );

  it("never runs an emergency stop an agent asked for", async () => {
    const stopAllWork = vi.fn();
    const run = await runAppIntent(decision("work.stop-all", "ctl_1"), { stopAllWork } as unknown as AppIntentHost);
    expect(run.ran).toBe(false);
    expect(stopAllWork).not.toHaveBeenCalled();
  });
});

describe("popping a widget out by sentence", () => {
  const root = (buttons: object[]) => ({ querySelectorAll: () => buttons }) as unknown as ParentNode;

  it("says why when there is none, or more than one", async () => {
    await expect(detachShownWidget(t, root([]))).rejects.toThrow(t("intents.detach.none"));
    await expect(detachShownWidget(t, root([{}, {}]))).rejects.toThrow(t("intents.detach.several"));
  });

  it("is done only once the surface says the widget moved", async () => {
    const surface = { getAttribute: () => "elsewhere" };
    const click = vi.fn();
    await detachShownWidget(t, root([{ click, closest: () => surface }]));
    expect(click).toHaveBeenCalledOnce();
  });
});

describe("settings fixes", () => {
  it("shows the theme list once for each request, also after the list was closed with Settings", () => {
    const answered = { current: 0 };
    expect(takeGalleryRequest(1, answered)).toBe(true);
    expect(takeGalleryRequest(1, answered)).toBe(false);
    expect(takeGalleryRequest(2, answered)).toBe(true);
  });

  it("words a narrowing in the reader's language and keeps the node's words for one it does not know", () => {
    expect(narrowingText({ id: "output-2k", description: "chỉ giữ" }, t)).toBe("keep only 2000 bytes of output");
    expect(narrowingText({ id: "constructor", description: "as sent" }, t)).toBe("as sent");
  });

  it("keeps reading a settled pairing, so a computer that stopped it is noticed", () => {
    const list = (peers: object[]) => ({ kind: "known", list: { peers } }) as never;
    expect(watchEvery(undefined, list([{ trustedAt: "x", revokedAt: null }]))).toBe(5_000);
    expect(watchEvery(undefined, list([{ trustedAt: null, revokedAt: null }]))).toBe(3_000);
    expect(watchEvery(undefined, list([{ trustedAt: "x", revokedAt: "y" }]))).toBeUndefined();
  });

  it("offers only written settings that can be put back, newest first", () => {
    const entry = (key: string, revision: number, updatedAt: string): RegisteredPreference => ({
      key, scope: "node", applies: "next-turn", value: 1, isDefault: revision === 0, revision, updatedAt,
    }) as RegisteredPreference;
    expect(
      undoableChanges([
        entry("execution.backgroundLimit", 1, "2026-01-01"),
        entry("execution.policy", 3, "2026-03-01"),
        entry("inbox.notifications", 2, "2026-02-01"),
        entry("execution.machineTurns", 0, "2026-04-01"),
      ]).map((change) => change.key),
    ).toEqual(["inbox.notifications", "execution.backgroundLimit"]);
  });

  it("asks to continue from the passage as written", () => {
    expect(continuePrompt("costs $& more", t)).toContain("costs $& more");
  });
});
