import { expect, it } from "vitest";

import { detachedImageReader } from "../src/detached-image-reader.ts";

it("leaves host slots free for actions and a refresh, even when a gallery has missing pictures", async () => {
  let active = 0;
  let maximum = 0;
  const asked: string[] = [];
  const read = detachedImageReader({
    async imageRead(ref) {
      asked.push(ref);
      maximum = Math.max(maximum, ++active);
      await Promise.resolve();
      active -= 1;
      return { ok: false, code: "IMAGE_UNAVAILABLE" };
    },
  });
  const refs = Array.from({ length: 48 }, (_, i) => `img_${String(i)}`);
  const signal = new AbortController().signal;
  const results = await Promise.allSettled(refs.map((ref) => read(ref, signal)));
  expect(maximum).toBe(4);
  expect(asked).toEqual(refs);
  expect(results.every((result) => result.status === "rejected")).toBe(true);
});

it("stops queued reads and discards in-flight bytes when the detached view goes away", async () => {
  const asked: string[] = [];
  const read = detachedImageReader({
    async imageRead(ref) {
      asked.push(ref);
      return { ok: true, bytes: new Uint8Array(), mimeType: "image/png" };
    },
  });
  const controller = new AbortController();
  const pending = ["a", "b", "c", "d", "e", "f"].map((ref) => read(ref, controller.signal));
  controller.abort();
  const results = await Promise.allSettled(pending);
  expect(asked).toEqual(["a", "b", "c", "d"]);
  expect(results.every((result) => result.status === "rejected" && result.reason === controller.signal.reason)).toBe(true);
});
