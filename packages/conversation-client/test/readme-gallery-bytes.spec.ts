import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { isPersonOnlyRoute, readmeGalleryResponseSchema } from "@clarkcant/contracts";
import { expect, it } from "vitest";

import { verifiedPreviewPng } from "../src/website-preview-bytes.ts";

const bytes = readFileSync(new URL("../../../apps/desktop/assets/icon.png", import.meta.url));
const digest = "sha256:" + createHash("sha256").update(bytes).digest("hex");
const image = { path: "images/icon.png", alt: "Ảnh đại diện", attachmentId: "att_icon", sha256: digest, sizeBytes: bytes.length };
const gallery = { version: 1, status: "current", digest, images: [image] };

it("keeps a draft gallery private and rejects ambiguous or executable references", () => {
  expect(isPersonOnlyRoute("POST", "/tasks/task_draft/readme-preview")).toBe(true);
  expect(isPersonOnlyRoute("post", "//tasks//task_draft/readme-preview/?read")).toBe(true);
  expect(readmeGalleryResponseSchema.parse(gallery)).toEqual(gallery);
  for (const invalid of [
    { ...gallery, version: 2 }, { ...gallery, status: "unavailable" }, { ...gallery, images: [] },
    { ...gallery, images: [image, image] },
    ...[
      { path: "../icon.png" }, { path: "https://example.org/icon.png" }, { path: "file:///icon.png" },
      { path: "images/hidden.svg" }, { url: "https://example.org" }, { alt: "<img>" }, { sizeBytes: 8 * 1024 * 1024 + 1 },
    ].map((change) => ({ ...gallery, images: [{ ...image, ...change }] })),
  ]) expect(readmeGalleryResponseSchema.safeParse(invalid).success).toBe(false);
});

it("accepts only the reviewed length, type, and bytes of a gallery PNG", async () => {
  const response = (mime = "image/png") => new Response(bytes, { headers: { "content-type": mime } });
  const expected = { sizeBytes: bytes.length, digest };
  const result = await verifiedPreviewPng(response(), expected);
  expect(Buffer.from(await result.arrayBuffer()).equals(bytes)).toBe(true);
  await expect(verifiedPreviewPng(response("image/svg+xml"), expected)).rejects.toThrow();
  await expect(verifiedPreviewPng(response(), { ...expected, sizeBytes: bytes.length - 1 })).rejects.toThrow();
  await expect(verifiedPreviewPng(response(), { ...expected, sizeBytes: bytes.length + 1 })).rejects.toThrow();
  const changed = new Uint8Array(bytes);
  changed[changed.length - 1] = changed[changed.length - 1]! ^ 1;
  await expect(verifiedPreviewPng(new Response(changed, { headers: { "content-type": "image/png" } }), expected))
    .rejects.toThrow("Screenshot digest changed");
});
