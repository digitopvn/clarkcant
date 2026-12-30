import { describe, expect, it } from "vitest";

import { ATTACHMENT_LIMITS } from "@clarkcant/contracts";

import {
  carriesMessage,
  attachmentReducer,
  chipsAfterAnswer,
  clientAccepts,
  formatFileSize,
  nameForPastedFile,
  readyAttachmentIds,
  readyChipIds,
  splitRefused,
  toBase64,
  voiceAttachments,
  type AttachmentChip,
} from "../src/attachments.ts";

/**
 * The composer's attachment rules, without a browser.
 *
 * The chip list is a small state machine and these are its edges: an upload that lands after its chip was
 * removed must not bring it back, and a message must carry only the ids whose bytes are actually stored.
 * The rest is the contract's own rules, reached from the client side so a person finds out in a millisecond
 * what the node would have told them after a 25 MB upload.
 */

function chip(overrides: Partial<AttachmentChip> = {}): AttachmentChip {
  return {
    id: "chip_1",
    filename: "ghi-chu.md",
    mime: "text/markdown",
    sizeBytes: 2048,
    state: "checking",
    ...overrides,
  };
}

describe("a size a person can read", () => {
  it("formats a file size in the units a person reads", () => {
    expect(formatFileSize(1536)).toBe("1.5 KB");
    expect(formatFileSize(0)).toBe("0 B");
    expect(formatFileSize(1023)).toBe("1023 B");
    expect(formatFileSize(1024)).toBe("1 KB");
    expect(formatFileSize(12 * 1024)).toBe("12 KB");
    expect(formatFileSize(25 * 1024 * 1024)).toBe("25 MB");
    // A negative size is not a size, and a dash says so without inventing a unit for it.
    expect(formatFileSize(-1)).toBe("—");
  });
});

describe("what the composer refuses before any upload", () => {
  it("mirrors the server's acceptance rules before an upload is attempted", () => {
    expect(clientAccepts({ filename: "ghi-chu.md", mime: "text/markdown", sizeBytes: 100 })).toEqual({ ok: true });

    const oversized = clientAccepts({
      filename: "to.txt",
      mime: "text/plain",
      sizeBytes: ATTACHMENT_LIMITS.maxBytes + 1,
    });
    expect(oversized).toMatchObject({ ok: false, code: "ATTACHMENT_TOO_LARGE" });

    const unsupported = clientAccepts({ filename: "chay.exe", mime: "application/x-msdownload", sizeBytes: 10 });
    expect(unsupported).toMatchObject({ ok: false, code: "ATTACHMENT_TYPE_UNSUPPORTED" });

    // A phone's own format has a way on; a program has none.
    for (const picture of [{ filename: "IMG_1.HEIC", mime: "" }, { filename: "anh.avif", mime: "image/avif" }]) {
      expect(clientAccepts({ ...picture, sizeBytes: 10 })).toMatchObject({ ok: false, code: "PICTURE_TYPE_UNSUPPORTED" });
    }

    const path = clientAccepts({ filename: "/etc/passwd", mime: "text/plain", sizeBytes: 10 });
    expect(path).toMatchObject({ ok: false, code: "ATTACHMENT_NAME_NOT_ALLOWED" });

    const nameless = clientAccepts({ filename: "   ", mime: "text/plain", sizeBytes: 10 });
    expect(nameless).toMatchObject({ ok: false, code: "ATTACHMENT_NAME_NOT_ALLOWED" });
  });

  it("says why in a sentence that names the number involved", () => {
    const refusal = clientAccepts({
      filename: "to.txt",
      mime: "text/plain",
      sizeBytes: ATTACHMENT_LIMITS.maxBytes + 1,
    });
    expect(refusal.ok).toBe(false);
    if (!refusal.ok) expect(refusal.message).toContain(String(ATTACHMENT_LIMITS.maxBytes));
  });
});

describe("the chip list", () => {
  it("keeps the chosen order through late uploads and takes independent typed and spoken snapshots", () => {
    const first = chip({ state: "ready", attachmentId: "att_z" });
    const second = chip({ id: "chip_2" });
    const third = chip({ id: "chip_3", state: "ready", attachmentId: "att_b" });
    const original = [first, second, third];
    const pending = attachmentReducer(original, { type: "move", id: second.id, by: -1 });
    expect(voiceAttachments(pending)).toBeUndefined();
    expect(original).toEqual([first, second, third]);
    const stored = attachmentReducer(pending, { type: "stored", id: second.id, attachmentId: "att_a" });
    const spoken = voiceAttachments(stored);
    const typed = readyAttachmentIds(stored);
    const changed = attachmentReducer(stored, { type: "move", id: first.id, by: 1 });
    expect(readyAttachmentIds(changed)).toEqual(["att_a", "att_b", "att_z"]);
    expect(typed).toEqual(["att_a", "att_z", "att_b"]);
    expect(spoken?.attachmentIds).toEqual(typed);
    expect(spoken?.chipIds).toEqual([second.id, first.id, third.id]);
  });

  it("ignores moves of removed files and moves beyond either end", () => {
    const pair = [chip(), chip({ id: "chip_2" })];
    expect(attachmentReducer(pair, { type: "move", id: "chip_1", by: -1 })).toBe(pair);
    expect(attachmentReducer(pair, { type: "move", id: "chip_2", by: 1 })).toBe(pair);
    expect(attachmentReducer(pair, { type: "move", id: "removed", by: 1 })).toBe(pair);
  });

  it("offers a voice request only when every visible file is ready", () => {
    const ready = chip({ state: "ready", attachmentId: "att_1" });
    expect(voiceAttachments([])).toBeUndefined();
    for (const state of ["checking", "failed", "ready"] as const) {
      expect(voiceAttachments([ready, chip({ id: "chip_2", state })])).toBeUndefined();
    }
  });

  it("selects files in chip order and clears only the submitted chips, even with duplicate names and stored files", () => {
    const first = chip({ state: "ready", attachmentId: "att_z" });
    const second = { ...first, id: "chip_2", attachmentId: "att_a" };
    const duplicate = { ...first, id: "chip_3" };
    const chips = [first, second, duplicate];
    const selection = voiceAttachments(chips)!;
    expect(selection.attachmentIds).toEqual(["att_z", "att_a"]);
    expect(selection.filenames).toEqual(["ghi-chu.md", "ghi-chu.md"]);
    const later = { ...first, id: "chip_4" };
    expect(attachmentReducer([...chips, later], { type: "sent", chipIds: selection.chipIds })).toEqual([later]);
  });

  it("clears only original copies of the files on a spoken receipt", () => {
    const first = chip({ state: "ready", attachmentId: "att_z" });
    const other = { ...first, id: "chip_2", attachmentId: "att_a" };
    const duplicate = { ...first, id: "chip_3" };
    const untouched = { ...other, id: "chip_4" };
    const picked = { ...first, id: "chip_5", attachmentId: "att_b" };
    const original = [first, other, duplicate, untouched, picked];
    const { chipIds } = voiceAttachments(original)!;
    const later = { ...first, id: "chip_6" };
    const current = [...original, later];
    expect(attachmentReducer(current, { type: "sent", chipIds, attachmentIds: [] })).toEqual(current);
    expect(attachmentReducer(current, { type: "sent", chipIds, attachmentIds: ["att_b", "att_z"] }))
      .toEqual([other, untouched, later]);
  });

  it("a chip can be removed before the message is sent", () => {
    const added = attachmentReducer([], { type: "add", chips: [chip(), chip({ id: "chip_2", filename: "b.txt" })] });
    expect(added).toHaveLength(2);
    expect(attachmentReducer(added, { type: "remove", id: "chip_1" }).map((entry) => entry.id)).toEqual(["chip_2"]);
  });

  it("a failed upload keeps the chip and its reason", () => {
    const added = attachmentReducer([], { type: "add", chips: [chip()] });
    const failed = attachmentReducer(added, {
      type: "failed",
      id: "chip_1",
      reason: "đó là tệp 30 MB, quá trần 25 MB",
    });
    expect(failed[0]).toMatchObject({ state: "failed", reason: "đó là tệp 30 MB, quá trần 25 MB" });
    // Kept across a send, because nothing was sent for it and its reason is the only explanation there is.
    expect(attachmentReducer(failed, { type: "sent", chipIds: [] })).toHaveLength(1);
  });

  it("an upload that finishes after its chip was removed does not bring it back", () => {
    const added = attachmentReducer([], { type: "add", chips: [chip()] });
    const removed = attachmentReducer(added, { type: "remove", id: "chip_1" });
    const late = attachmentReducer(removed, { type: "stored", id: "chip_1", attachmentId: "att_1" });
    expect(late).toEqual([]);
  });

  it("carries only the ids whose bytes are stored, in the order they were added", () => {
    let state = attachmentReducer([], {
      type: "add",
      chips: [chip(), chip({ id: "chip_2", filename: "b.txt" }), chip({ id: "chip_3", filename: "c.txt" })],
    });
    state = attachmentReducer(state, { type: "stored", id: "chip_1", attachmentId: "att_1" });
    state = attachmentReducer(state, { type: "failed", id: "chip_2", reason: "bị từ chối" });
    state = attachmentReducer(state, { type: "stored", id: "chip_3", attachmentId: "att_3" });
    expect(readyAttachmentIds(state)).toEqual(["att_1", "att_3"]);
  });

  it("clearing after a send removes the stored chips and leaves the failed ones", () => {
    let state = attachmentReducer([], { type: "add", chips: [chip(), chip({ id: "chip_2", filename: "b.txt" })] });
    state = attachmentReducer(state, { type: "stored", id: "chip_1", attachmentId: "att_1" });
    state = attachmentReducer(state, { type: "failed", id: "chip_2", reason: "bị từ chối" });
    expect(attachmentReducer(state, { type: "sent", chipIds: readyChipIds(state) }).map((entry) => entry.id)).toEqual(["chip_2"]);
  });

  it("a send removes only the chips it carried, so a file attached while the reply ran stays", () => {
    let state = attachmentReducer([], { type: "add", chips: [chip()] });
    state = attachmentReducer(state, { type: "stored", id: "chip_1", attachmentId: "att_1" });
    const carried = readyChipIds(state);
    expect(carried).toEqual(["chip_1"]);
    // Attached and stored while the reply to the first message was still being written.
    state = attachmentReducer(state, { type: "add", chips: [chip({ id: "chip_2", filename: "b.txt" })] });
    state = attachmentReducer(state, { type: "stored", id: "chip_2", attachmentId: "att_2" });
    // And one still uploading when the reply ended.
    state = attachmentReducer(state, { type: "add", chips: [chip({ id: "chip_3", filename: "c.txt" })] });
    const after = attachmentReducer(state, { type: "sent", chipIds: carried });
    expect(after.map((entry) => entry.id)).toEqual(["chip_2", "chip_3"]);
    expect(readyAttachmentIds(after)).toEqual(["att_2"]);
  });

  it("the same stored file attached again while the reply ran stays, though it shares the attachment id", () => {
    let state = attachmentReducer([], { type: "add", chips: [chip()] });
    state = attachmentReducer(state, { type: "stored", id: "chip_1", attachmentId: "att_1" });
    const carried = readyChipIds(state);
    // A widget artifact attached a second time reuses the stored id rather than uploading the bytes again.
    state = attachmentReducer(state, { type: "add", chips: [chip({ id: "chip_2" })] });
    state = attachmentReducer(state, { type: "stored", id: "chip_2", attachmentId: "att_1" });
    const after = attachmentReducer(state, { type: "sent", chipIds: carried });
    expect(after.map((entry) => entry.id)).toEqual(["chip_2"]);
    expect(readyAttachmentIds(after)).toEqual(["att_1"]);
  });

  it("a send that carried no files leaves every chip where it was", () => {
    let state = attachmentReducer([], { type: "add", chips: [chip()] });
    state = attachmentReducer(state, { type: "stored", id: "chip_1", attachmentId: "att_1" });
    expect(attachmentReducer(state, { type: "sent", chipIds: [] })).toEqual(state);
  });

  it("leaving the conversation clears every chip, failed ones included", () => {
    let state = attachmentReducer([], { type: "add", chips: [chip(), chip({ id: "chip_2", filename: "b.txt" })] });
    state = attachmentReducer(state, { type: "failed", id: "chip_2", reason: "bị từ chối" });
    expect(attachmentReducer(state, { type: "cleared" })).toEqual([]);
    // An upload that lands after the conversation was left does not bring its chip back.
    expect(attachmentReducer([], { type: "stored", id: "chip_1", attachmentId: "att_1" })).toEqual([]);
  });
});

describe("many files refused at once", () => {
  const refused = (id: string, reason: string) => chip({ id, filename: `${id}.exe`, state: "failed", reason });

  it("keeps a few in the list, each with its reason, and takes more out of it together", () => {
    const few = [chip({ id: "a", state: "ready" }), refused("b", "type"), refused("c", "type"), refused("d", "size")];
    expect(splitRefused(few)).toEqual({ listed: few, refused: [] });
    const many = [...few, refused("e", "size")];
    expect(splitRefused(many)).toEqual({ listed: many.slice(0, 1), refused: many.slice(1) });
  });

  it("moves a file past the ones that are not in the list", () => {
    const state = [chip({ id: "a", state: "ready" }), ...["b", "c", "d", "e"].map((id) => refused(id, "type")), chip({ id: "f", state: "ready" })];
    const order = (by: -1 | 1, id: string) => splitRefused(attachmentReducer(state, { type: "move", id, by })).listed.map((one) => one.id);
    expect(order(1, "a")).toEqual(["f", "a"]);
    expect(order(-1, "f")).toEqual(["f", "a"]);
    expect(order(-1, "a")).toEqual(["a", "f"]);
  });
});

describe("the chips after the node answered", () => {
  it("a stored message carries its files, so they leave the composer", () => {
    expect(chipsAfterAnswer({ resolution: "model" })).toBe("sent");
    // `/background` with files, and a command-like sentence that names no command, are both stored as a turn.
    expect(chipsAfterAnswer({ resolution: "model-failed" })).toBe("sent");
  });

  it("any command the host answered carries no files, so they are kept for the next message", () => {
    // Whatever the command: one that leaves the conversation drops them in `restartSession` when it actually runs, and
    // one that does not run (a declined delete, a Stop with nothing to stop) leaves them where they were.
    expect(chipsAfterAnswer({ resolution: "app-intent" })).toBe("kept");
  });
});
describe("a file with no name", () => {
  it("a pasted file without a name gets one derived from its type", () => {
    const at = new Date("2026-09-19T05:30:00.000Z");
    expect(nameForPastedFile("image/png", at)).toBe("pasted-2026-09-19T05-30-00.png");
    expect(nameForPastedFile("image/jpeg", at)).toBe("pasted-2026-09-19T05-30-00.jpg");
    expect(nameForPastedFile("text/plain", at)).toBe("pasted-2026-09-19T05-30-00.txt");
    expect(nameForPastedFile("image/png; charset=binary", at)).toBe("pasted-2026-09-19T05-30-00.png");
    // Whatever it is, the name the node will see is one it accepts.
    expect(clientAccepts({ filename: nameForPastedFile("image/png", at), mime: "image/png", sizeBytes: 10 })).toEqual({
      ok: true,
    });
  });
});

describe("encoding the bytes", () => {
  it("encodes a file larger than the argument limit without overflowing the stack", () => {
    // The failure this exists for is a stack overflow, which reads as nothing to do with the file, so the
    // size is chosen to be well past the spread limit rather than near it.
    const bytes = new Uint8Array(200_000).fill(65);
    const encoded = toBase64(bytes);
    expect(Buffer.from(encoded, "base64")).toEqual(Buffer.from(bytes));
  });

  it("encodes a multi-byte file exactly", () => {
    const bytes = new TextEncoder().encode("nội dung tiếng Việt");
    expect(Buffer.from(toBase64(bytes), "base64").toString("utf8")).toBe("nội dung tiếng Việt");
  });
});

describe("whether the files alone are something to send", () => {
  const chip = (state: AttachmentChip["state"], pinned?: boolean): AttachmentChip => ({ id: state, filename: "a.txt", mime: "text/plain", sizeBytes: 1, state, pinned });

  it("counts a ready or local file, not one kept for every message, uploading, refused or to pick again", () => {
    expect(carriesMessage([chip("ready")])).toBe(true);
    expect(carriesMessage([chip("local")])).toBe(true);
    expect(carriesMessage([chip("ready", true), chip("local", true), chip("checking"), chip("failed"), chip("again")])).toBe(false);
  });
});
