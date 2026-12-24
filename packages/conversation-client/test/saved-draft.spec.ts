import { describe, expect, it } from "vitest";

import type { AttachmentChip } from "../src/attachments.ts";
import { readSavedDraft, rememberedChips, saveDraft } from "../src/saved-draft.ts";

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
