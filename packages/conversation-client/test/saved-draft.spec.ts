import { describe, expect, it, vi } from "vitest";

import type { AttachmentChip } from "../src/attachments.ts";
import { deviceDraftSlot, forgetConversationDraft, forgetDraft, readSavedDraft, rememberedChips, saveDraft } from "../src/saved-draft.ts";
import { forgetEverythingKept } from "../src/workspace/offline-cache.ts";

/** The message being written, through a reload or a sign-in. */

function tab() {
  const kept = new Map<string, string>();
  return {
    kept,
    storage: {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
    },
  };
}

const LOCAL: AttachmentChip = {
  id: "chip_1",
  filename: "ảnh chụp.png",
  mime: "image/png",
  sizeBytes: 2048,
  state: "local",
  localImage: new Blob(["bytes of the picture"]),
  localText: "the first lines",
};
const STORED: AttachmentChip = { id: "chip_2", filename: "ghi-chu.txt", mime: "text/plain", sizeBytes: 5, state: "ready", attachmentId: "att_1" };

describe("a message kept while it is written", () => {
  it("comes back with its text and with each file marked by who holds it", () => {
    const { storage } = tab();
    saveDraft({ conversationId: "conv_1", text: "xem giúp hai tệp này", chips: [LOCAL, STORED] }, storage);

    const saved = readSavedDraft("conv_1", storage);
    expect(saved?.text).toBe("xem giúp hai tệp này");
    expect(rememberedChips(saved)).toEqual([
      // Only its name survived: the page cannot read it again, and neither can the node.
      { id: "kept_1", filename: "ảnh chụp.png", mime: "image/png", sizeBytes: 2048, state: "again" },
      // The node had this one, and is asked before the page says so.
      { id: "kept_2", filename: "ghi-chu.txt", mime: "text/plain", sizeBytes: 5, state: "checking", attachmentId: "att_1" },
    ]);
  });

  it("keeps a pin, so a file kept for every message is still kept after the page reloads", () => {
    const { storage } = tab();
    saveDraft({ conversationId: "conv_1", text: "", chips: [{ ...STORED, pinned: true }, { ...LOCAL, pinned: false }] }, storage);
    expect(rememberedChips(readSavedDraft("conv_1", storage)).map(({ pinned }) => pinned)).toEqual([true, undefined]);
  });

  it("keeps none of a file's contents, and nothing that looks like where it was", () => {
    const { storage, kept } = tab();
    saveDraft({ conversationId: "conv_1", text: "x", chips: [LOCAL] }, storage);
    const written = [...kept.values()].join();
    expect(written).not.toContain("the first lines");
    expect(written).not.toContain("bytes of the picture");
    expect(Object.keys((JSON.parse(written) as { files: object[] }).files[0] ?? {}).sort()).toEqual(["filename", "mime", "sizeBytes"]);
  });

  it("belongs to the conversation it was written in", () => {
    const { storage } = tab();
    saveDraft({ conversationId: undefined, text: "chưa có cuộc trò chuyện", chips: [] }, storage);
    expect(readSavedDraft("conv_1", storage)).toBeUndefined();
    expect(readSavedDraft(undefined, storage)?.text).toBe("chưa có cuộc trò chuyện");
  });

  it("goes when the composer is empty", () => {
    const { storage, kept } = tab();
    saveDraft({ conversationId: "conv_1", text: "x", chips: [] }, storage);
    saveDraft({ conversationId: "conv_1", text: "", chips: [{ ...LOCAL, state: "failed", reason: "too large" }] }, storage);
    expect(kept.size).toBe(0);
  });

  it.each(["not json", "[]", '{"conversationId":"conv_1"}', '{"conversationId":"conv_1","text":"x","files":[{"filename":7}, null]}'])(
    "is not brought down by %s in storage",
    (value) => {
      const { storage, kept } = tab();
      kept.set("cc_draft", value);
      expect(rememberedChips(readSavedDraft("conv_1", storage))).toEqual([]);
    },
  );
});

/** The desktop's drafts, which outlive the app. */
describe("a draft kept in the desktop's profile", () => {
  function profile(): Storage {
    const kept = new Map<string, string>();
    return {
      getItem: (key) => kept.get(key) ?? null,
      setItem: (key, value) => void kept.set(key, value),
      removeItem: (key) => void kept.delete(key),
      key: (index) => [...kept.keys()][index] ?? null,
      clear: () => kept.clear(),
      get length() {
        return kept.size;
      },
    };
  }

  const write = (storage: Storage, homeId: string, conversationId: string | undefined, text: string): void => {
    const slot = deviceDraftSlot(homeId, conversationId, storage);
    saveDraft({ conversationId, text, chips: [] }, slot.storage, slot.key);
  };
  const read = (storage: Storage, homeId: string, conversationId: string | undefined): string | undefined => {
    const slot = deviceDraftSlot(homeId, conversationId, storage);
    return readSavedDraft(conversationId, slot.storage, slot.key)?.text;
  };

  it("is read back only on the home and conversation it was written in", () => {
    const storage = profile();
    write(storage, "node_a", "conv_1", "một");
    write(storage, "node_a", "conv_2", "hai");
    write(storage, "node_a", undefined, "lượt đầu chưa gửi");

    expect(read(storage, "node_a", "conv_1")).toBe("một");
    expect(read(storage, "node_a", "conv_2")).toBe("hai");
    expect(read(storage, "node_a", undefined)).toBe("lượt đầu chưa gửi");
    expect(read(storage, "node_b", "conv_1")).toBeUndefined();
    expect(read(storage, "node_b", undefined)).toBeUndefined();
  });

  it("is gone once the composer is emptied, and the others stay", () => {
    const storage = profile();
    write(storage, "node_a", "conv_1", "một");
    write(storage, "node_a", "conv_2", "hai");
    write(storage, "node_a", "conv_1", "");
    forgetDraft(deviceDraftSlot("node_a", "conv_3", storage));

    expect(read(storage, "node_a", "conv_1")).toBeUndefined();
    expect(read(storage, "node_a", "conv_2")).toBe("hai");
  });

  it("goes with its conversation when that is deleted, on every home, and the others stay", () => {
    const storage = profile();
    write(storage, "node_a", "conv_1", "một");
    write(storage, "node_b", "conv_1", "hai");
    write(storage, "node_a", "conv_11", "ba");
    write(storage, "node_a", undefined, "lượt đầu chưa gửi");
    const tab = profile();
    saveDraft({ conversationId: "conv_1", text: "trong tab", chips: [] }, tab);

    forgetConversationDraft("conv_1", storage, tab);

    expect(read(storage, "node_a", "conv_1")).toBeUndefined();
    expect(read(storage, "node_b", "conv_1")).toBeUndefined();
    expect(read(storage, "node_a", "conv_11")).toBe("ba");
    expect(read(storage, "node_a", undefined)).toBe("lượt đầu chưa gửi");
    expect(tab.length).toBe(0);
  });

  it("goes when this screen lets go of everything it kept", () => {
    const storage = profile();
    write(storage, "node_a", "conv_1", "một");
    forgetEverythingKept(storage);
    expect(storage.length).toBe(0);
  });

  it("keeps no more than the newest fifty", () => {
    const storage = profile();
    vi.useFakeTimers();
    for (let index = 0; index < 60; index += 1) {
      vi.setSystemTime(1_000 + index);
      write(storage, "node_a", `conv_${String(index)}`, "x");
    }
    vi.useRealTimers();
    expect(storage.length).toBe(50);
    expect(read(storage, "node_a", "conv_0")).toBeUndefined();
    expect(read(storage, "node_a", "conv_59")).toBe("x");
  });
});
