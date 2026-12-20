import { createHash } from "node:crypto";

import { attachmentRefSchema } from "@clarkcant/contracts";
import { expect, it, vi } from "vitest";

import { VoiceAttachmentPicks } from "../src/voice-attachment-picks.ts";
import { png } from "./fixtures/selected-images.ts";

function image(id: string, shade: number) {
  const bytes = png(shade);
  const hash = createHash("sha256").update(bytes).digest("hex");
  return attachmentRefSchema.parse({
    attachmentId: `att_${id}`, filename: `${id}.png`, mime: "image/png", kind: "image", sizeBytes: bytes.length,
    sha256: `sha256:${hash}`, blobRef: `${hash.slice(0, 32)}.png`,
  });
}

const a = image("a", 30);
const b = image("b", 80);
const first = {
  type: "attachment-pick", version: 1, sequence: 1, attachmentId: a.attachmentId, selected: true, since: 0, through: 0,
};
const second = { ...first, sequence: 2, attachmentId: b.attachmentId, since: 2048, through: 4096 };

it("rejects a correction older than the previous press even with consecutive sequence numbers", () => {
  const picks = new VoiceAttachmentPicks([a, b]);
  expect(picks.pick(first)).toBe(true);
  expect(picks.audio(4096 * 2)).toBe(true);
  expect(picks.pick(second)).toBe(true);
  expect(picks.pick({ ...first, sequence: 3, selected: false, since: 1024, through: 4096 })).toBe(false);
});

it.each(["elapsed time", "audio", "at the limit"])("keeps the first press's deadline through confirmation (%s)", async (reason) => {
  const now = vi.spyOn(performance, "now").mockReturnValue(100);
  const picks = new VoiceAttachmentPicks([a, b]);
  expect(picks.pick(first)).toBe(true);
  expect(picks.audio(4096 * 2)).toBe(true);
  now.mockReturnValue(14_000);
  expect(picks.pick(second)).toBe(true);
  // Multiple presses can share the same lower bound while waiting for the audio worklet.
  expect(picks.pick({ ...second, sequence: 3, attachmentId: a.attachmentId, selected: false })).toBe(true);
  expect(picks.audio(2048 * 2)).toBe(true);
  expect(picks.activity({ kind: "start", sample: 0 })).toBe(true);
  expect(picks.activity({ kind: "end", sample: 6144 })).toBe(true);
  const frames: unknown[] = [];
  const result = picks.freeze((frame) => { frames.push(frame); return true; });
  const selection = { version: 1, sequence: 3, attachmentIds: [b.attachmentId] };
  const confirmation = { ...selection, type: "attachment-picks-frozen" };
  try {
    expect(frames).toEqual([{ ...selection, type: "freeze-attachment-picks" }]);
    now.mockReturnValue(reason === "elapsed time" ? 15_101 : 15_100);
    if (reason === "audio") expect(picks.audio((240_001 - 6144) * 2)).toBe(false);
    expect(picks.confirm(confirmation)).toBe(reason === "at the limit");
  } finally {
    picks.cancel();
  }
  expect(await result).toEqual(reason === "at the limit" ? [b] : undefined);
  expect(picks.confirm(confirmation)).toBe(false);
});

it.each(["endpoint", "confirmation", "each within budget"])("enforces each wait even when the timer cannot run (%s)", async (phase) => {
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  const picks = new VoiceAttachmentPicks([a]);
  const frames: unknown[] = [];
  try {
    expect(picks.pick(first)).toBe(true);
    expect(picks.audio(4096 * 2)).toBe(true);
    expect(picks.activity({ kind: "start", sample: 0 })).toBe(true);
    const result = picks.freeze((frame) => { frames.push(frame); return true; });
    now.mockReturnValue(phase === "endpoint" ? 4001 : 3900);
    const ended = picks.activity({ kind: "end", sample: 4096 });
    now.mockReturnValue(phase === "confirmation" ? 7901 : 7800);
    const accepted = picks.confirm({
      type: "attachment-picks-frozen", version: 1, sequence: 1, attachmentIds: [a.attachmentId],
    });
    picks.cancel();
    expect(ended).toBe(phase !== "endpoint");
    expect(frames).toHaveLength(phase === "endpoint" ? 0 : 1);
    expect(accepted).toBe(phase === "each within budget");
    expect(await result).toEqual(accepted ? [a] : undefined);
  } finally {
    picks.cancel();
    now.mockRestore();
  }
});
