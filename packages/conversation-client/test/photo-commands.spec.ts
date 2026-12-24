import type { AppIntent, PhotoEdits } from "@clarkcant/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { describeMissingCapability, runAppIntent, type AppIntentHost } from "../src/app-intents.ts";
import { lastSentPhotos, offerPhotoEdits, runPhotoEdits, type PhotoExecutor } from "../src/photo-commands.ts";

const brighter: PhotoEdits = [{ kind: "adjust", field: "brightness", delta: 10 }];

describe("a photo edit asked for through Clark", () => {
  const offered: (() => void)[] = [];
  const offer = (run: PhotoExecutor) => { offered.push(offerPhotoEdits(run)); };
  afterEach(() => { for (const stop of offered.splice(0)) stop(); });

  it("goes to the photo that was opened last, and only to one", async () => {
    const composer = vi.fn<PhotoExecutor>(() => ({ done: true, said: "composer" }));
    offer(composer);
    offer(() => ({ done: true, said: "editor" }));
    expect(await runPhotoEdits(brighter)).toEqual({ done: true, said: "editor" });
    expect(composer).not.toHaveBeenCalled();
    offered.pop()!();
    expect(await runPhotoEdits(brighter)).toEqual({ done: true, said: "composer" });
    expect(composer).toHaveBeenCalledExactlyOnceWith(brighter);
  });

  it("passes over a place with no photo, and answers nothing when there is none", async () => {
    offer(async () => ({ done: false, said: "several photos" }));
    offer(() => undefined);
    expect(await runPhotoEdits(brighter)).toEqual({ done: false, said: "several photos" });
    for (const stop of offered.splice(0)) stop();
    expect(await runPhotoEdits(brighter)).toBeUndefined();
  });

  it("reports what was done, and a refusal as a failure", async () => {
    const intent: AppIntent = { kind: "photo.edit", photoEdits: brighter };
    const decision = { kind: "intent", intent, requiresConfirmation: false, readBack: "x" } as const;
    const host = (editPhoto: AppIntentHost["editPhoto"]) => ({ editPhoto }) as unknown as AppIntentHost;
    const editPhoto = vi.fn(async () => "Độ sáng 10.");
    expect(await runAppIntent(decision, host(editPhoto))).toEqual({ ran: true, say: "Độ sáng 10." });
    expect(editPhoto).toHaveBeenCalledExactlyOnceWith(brighter);
    expect(await runAppIntent(decision, host(async () => { throw new Error("Có nhiều ảnh"); }))).toMatchObject({ ran: false, say: expect.stringContaining("Có nhiều ảnh") as unknown as string });
    expect(await runAppIntent(decision, {} as AppIntentHost)).toEqual({ ran: false, say: describeMissingCapability(intent) });
    expect(describeMissingCapability(intent)).toContain("ảnh");
  });
});

describe("the photo a message took along", () => {
  const ref = (name: string, kind = "image", mime = "image/jpeg") => ({
    type: "attachment", attachment: { attachmentId: `att_${name}`, filename: `${name}.jpg`, mime, kind, sizeBytes: 9, sha256: `sha256:${"0".repeat(64)}`, blobRef: `${"0".repeat(32)}.jpg` },
  });
  const text = { type: "text", content: "x" };
  const names = (messages: Parameters<typeof lastSentPhotos>[0]) => lastSentPhotos(messages).map(({ filename }) => filename);

  it("is the one of the newest message the person sent with files, never an older one", () => {
    expect(names([{ role: "user", blocks: [ref("old")] }, { role: "assistant", blocks: [ref("made")] }, { role: "user", blocks: [text, ref("new")] }, { role: "user", blocks: [text] }])).toEqual(["new.jpg"]);
    expect(names([{ role: "user", blocks: [ref("a"), ref("b")] }])).toEqual(["a.jpg", "b.jpg"]);
    expect(names([{ role: "user", blocks: [ref("photo")] }, { role: "user", blocks: [ref("table", "text", "text/csv")] }])).toEqual([]);
    expect(names([{ role: "user", blocks: [{ type: "attachment", attachment: { attachmentId: "att_x" } }] }])).toEqual([]);
    expect(names([])).toEqual([]);
  });
});
