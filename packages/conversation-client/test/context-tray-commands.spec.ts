import { describe, expect, it, vi } from "vitest";

import type { AttachmentChip } from "../src/attachments.ts";
import { MESSAGES_EN } from "../src/i18n/messages.ts";

/**
 * A command to the tray from an executor that is older than the tray.
 *
 * An open microphone keeps the executor it was opened with, so "attach these" can come from a render that knew nothing of
 * the file the person has picked since. The hook runs against a small stand-in for React's hooks.
 */

const hooks = { refs: [] as { current: unknown }[], next: 0 };

vi.mock("react", () => ({
  useState: (initial: unknown) => [initial, () => undefined],
  useCallback: (fn: unknown) => fn,
  useMemo: (make: () => unknown) => make(),
  useEffect: () => undefined,
  useLayoutEffect: (run: () => void) => run(),
  useRef: (initial: unknown) => (hooks.refs[hooks.next++] ??= { current: initial }),
}));
vi.mock("../src/use-desktop-context.ts", () => ({ useDesktopContext: () => ({ client: undefined, status: undefined, accept: () => undefined }) }));

const { notWaiting, useContextTray } = await import("../src/orb-tray/use-context-tray.ts");

const PICKED: AttachmentChip = { id: "chip_1", filename: "rieng.txt", mime: "text/plain", sizeBytes: 5, state: "local" };

describe("a file picked after the microphone was opened", () => {
  it("is uploaded when the person says to attach it", async () => {
    const render = (chips: readonly AttachmentChip[]) => {
      hooks.next = 0;
      return useContextTray({
        chips,
        dispatchChips: () => undefined,
        addFiles: async () => [],
        // As the composer answers: a chip this render did not know of is not there to upload.
        uploadHeld: async (ids = []) => ids.map((id) => (chips.some((chip) => chip.id === id) ? { state: "added" } : { state: "removed" })),
        removeChip: () => undefined,
        conversationId: "conv_here",
        locale: "en",
        t: (key) => key,
      });
    };
    const { run } = render([]);
    render([PICKED]);
    await expect(run({ kind: "tray.attach" })).resolves.toContain("desk.attached");
  });
});

describe("attaching when nothing waits", () => {
  const say = (...states: AttachmentChip["state"][]) =>
    notWaiting(states.map((state, index) => ({ state: "attached", key: String(index), chip: { ...PICKED, state, reason: state === "failed" ? "too large" : undefined } })), (key) => MESSAGES_EN[key]);

  it("says that everything is attached only when it is", () => {
    expect(say("ready", "ready")).toBe("Everything in the tray is already attached.");
  });

  it("asks for a file the reopened page lost to be picked again", () => {
    expect(say("ready", "again")).toBe("“rieng.txt” is not with your message. Pick this file again: the page was reopened, and Clark can't read files on your device");
  });

  it("says that a file is still on its way, or why it did not come", () => {
    expect(say("checking")).toBe("A file is still being attached. Wait a moment, then try again.");
    expect(say("failed")).toBe("“rieng.txt” is not with your message. too large");
  });
});
