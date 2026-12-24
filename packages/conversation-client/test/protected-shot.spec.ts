import { createHash } from "node:crypto";

import { desktopContextRefSchema, desktopShotRequestSchema, taskSummaryCardSchema } from "@clarkcant/contracts";
import { describe, expect, it } from "vitest";

import { GatewayError } from "../src/api.ts";
import type { DesktopContextClient } from "../src/desktop-context.ts";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";
import { captureForShot, shotOutcomeText } from "../src/protected-shot.tsx";
import type { TakeShot } from "../src/website-preview-shots.ts";

const bytes = Buffer.from("a picture of a chart");
const digest = "sha256:" + createHash("sha256").update(bytes).digest("hex");
const shotId = "shot_" + "0f".repeat(16);
const shot = taskSummaryCardSchema.shape.protectedShot.unwrap().parse({
  shotId, conversationId: "conv_one", target: "dashboard", reason: "own-sign-in", headless: true,
  ways: ["desktop-capture", "operator-handback"], expiresAt: new Date(Date.now() + 600_000).toISOString(),
});
const ref = desktopContextRefSchema.parse({
  version: 1, clientId: "desktop-1", handle: "dc_" + "ab".repeat(16), kind: "region", label: "8 × 8", shotId,
  source: { via: "region-capture", displayId: "1" }, mimeType: "image/png", sizeBytes: bytes.length, revision: "region:" + digest,
  observedAt: new Date().toISOString(), ttlMs: 600_000, sensitivity: "confidential", allowedOperations: ["preview", "attach"],
  region: { rect: { x: 0, y: 0, width: 8, height: 8 }, unit: "px", origin: "top-left", scale: 1, width: 8, height: 8, digest, displaysRead: 1,
    display: { displayId: "1", bounds: { x: 0, y: 0, width: 100, height: 100 }, scaleFactor: 1, rotation: 0 } },
});
const en = (key: MessageKey) => CATALOGS.en[key];

/** The shell as this window meets it, with what it was asked and what it was told to forget. */
function shell(over: Partial<Pick<DesktopContextClient, "pickRegion" | "attach">> = {}) {
  const asked: (string | undefined)[] = [];
  const released: string[] = [];
  const client = {
    pickRegion: async (id?: string) => { asked.push(id); return { ok: true as const, collection: { items: [ref], skipped: [], incomplete: false } }; },
    attach: async () => ({ ok: true as const, file: new File([bytes], "region.png", { type: "image/png" }) }),
    release: async (handle: string) => { released.push(handle); return { ok: true as const }; },
    ...over,
  };
  return { client, asked, released };
}

describe("capturing one waiting shot from the desktop app", () => {
  it("draws the frame for that shot, hands over exactly that picture and forgets it", async () => {
    const { client, asked, released } = shell();
    const sent: Parameters<TakeShot>[] = [];
    expect(await captureForShot(client, "task_one", shot, async (...input) => void sent.push(input))).toEqual({ kind: "taken" });
    expect(asked).toEqual([shotId]);
    expect(sent).toEqual([["task_one", { version: 1, conversationId: "conv_one", shotId, ref, remainingMs: expect.any(Number), contentBase64: bytes.toString("base64") }]]);
    expect(desktopShotRequestSchema.safeParse(sent[0]![1]).success).toBe(true);
    expect(released).toEqual([ref.handle]);
  });

  it("says how long the picture still has, by the clock it was taken on", async () => {
    const left = async (takenAgoMs: number): Promise<number> => {
      const old = { ...ref, observedAt: new Date(Date.now() - takenAgoMs).toISOString() as typeof ref.observedAt };
      const { client } = shell({ pickRegion: async () => ({ ok: true, collection: { items: [old], skipped: [], incomplete: false } }) });
      let sent = -1;
      await captureForShot(client, "task_one", shot, async (_task, request) => { sent = request.remainingMs; });
      return sent;
    };
    const most = await left(60_000);
    expect(most).toBeLessThanOrEqual(540_000);
    expect(most).toBeGreaterThan(500_000);
    expect(await left(700_000)).toBe(0);
  });

  it("sends nothing when the desktop refuses, or cannot say what the picture was for", async () => {
    const never: TakeShot = async () => { throw new Error("nothing may be sent"); };
    const refusals = [
      shell({ pickRegion: async () => ({ ok: false, refused: "GRANT_MISSING", grant: "capture" }) }),
      shell({ pickRegion: async () => ({ ok: false, refused: "GEOMETRY_CHANGED" }) }),
      shell({ attach: async () => ({ ok: false, refused: "HANDLE_EXPIRED" }) }),
      shell({ pickRegion: async () => ({ ok: true, collection: { items: [{ ...ref, shotId: undefined }], skipped: [], incomplete: false } }) }),
      shell({ pickRegion: async () => ({ ok: true, collection: { items: [], skipped: [], incomplete: false } }) }),
    ];
    const outcomes = [];
    for (const { client } of refusals) outcomes.push(await captureForShot(client, "task_one", shot, never));
    expect(outcomes.map((outcome) => outcome.kind === "desktop" && outcome.refusal.refused)).toEqual([
      "GRANT_MISSING", "GEOMETRY_CHANGED", "HANDLE_EXPIRED", "NO_ANSWER", "NO_ANSWER",
    ]);
    for (const outcome of outcomes) expect(shotOutcomeText(en, outcome)).toBeTruthy();
    // Letting go of the frame is the person's own choice, and nothing to report.
    const stopped = await captureForShot(shell({ pickRegion: async () => ({ ok: false, refused: "STOPPED" }) }).client, "task_one", shot, never);
    expect([stopped, shotOutcomeText(en, stopped)]).toEqual([{ kind: "stopped" }, undefined]);
  });

  it("sends the same picture once more when the answer got lost, and does not call it refused when that is lost too", async () => {
    const sent: unknown[] = [];
    const lost = (times: number): TakeShot => async (_taskId, request) => {
      sent.push(request);
      if (sent.length <= times) throw new TypeError("Failed to fetch");
    };
    expect(await captureForShot(shell().client, "task_one", shot, lost(1))).toEqual({ kind: "taken" });
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    sent.length = 0;
    const { client, released } = shell();
    const outcome = await captureForShot(client, "task_one", shot, lost(9));
    expect(sent).toHaveLength(2);
    expect(shotOutcomeText(en, outcome)).toBe("It is not known whether the machine running Clark got this picture. Look at the conversation before capturing it again.");
    expect(released).toEqual([ref.handle]);
  });

  it("says why the node did not take it and still forgets the picture", async () => {
    for (const [code, words] of [
      ["SHOT_NOT_WAITING", "shot.expired"], ["CAPTURE_REFUSED", "shot.refused.CAPTURE_REFUSED"], ["SHOT_TAKEN", "shot.refused.SHOT_TAKEN"],
      ["PERSON_ONLY", "shot.refused.other"], ["constructor", "shot.refused.other"],
    ] as const) {
      const { client, released } = shell();
      const outcome = await captureForShot(client, "task_one", shot, async () => { throw new GatewayError(409, code, "no"); });
      expect(shotOutcomeText(en, outcome), code).toBe(CATALOGS.en[words]);
      expect(released).toEqual([ref.handle]);
    }
  });
});
