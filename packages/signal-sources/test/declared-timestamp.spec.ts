import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { signalSourceDocumentSchema } from "@clarkcant/contracts";

import { createDeclaredAdapter } from "../src/declared.ts";

/** A source that signs when it sent: the time is part of what is signed, and an old one is refused. */

const SECRET = "shared with the sender";
const NOW = "2026-09-29T08:00:00.000Z";
const AT = Date.parse(NOW) / 1000;
const BODY = JSON.stringify({ kind: "alert_raised", uid: "a-1" });

const adapter = createDeclaredAdapter(
  {
    packageId: "com.example.alerts",
    facetId: "monitor",
    document: signalSourceDocumentSchema.parse({
      schemaVersion: 1,
      verify: {
        scheme: "hmac-sha256",
        header: "X-Signature",
        prefix: "v0=",
        timestamp: { header: "X-Timestamp", separator: ":", signedPrefix: "v0:" },
      },
      event: { id: "uid", name: "kind", events: ["alert_raised"], payload: {} },
    }),
  },
  () => NOW,
);

function verify(sentAt: number | string | undefined, signed: string, secret = SECRET): { ok: boolean; reason?: string } {
  return adapter.verify(
    {
      rawBody: Buffer.from(BODY),
      headers: {
        "x-signature": `v0=${createHmac("sha256", secret).update(signed).digest("hex")}`,
        ...(sentAt === undefined ? {} : { "x-timestamp": String(sentAt) }),
      },
    },
    SECRET,
  );
}

describe("a declared source that signs its time", () => {
  it("accepts a signature over the time and the body within five minutes either way", () => {
    for (const sentAt of [AT, AT - 300, AT + 300]) expect(verify(sentAt, `v0:${String(sentAt)}:${BODY}`)).toEqual({ ok: true });
  });

  it("refuses an old or future delivery, so a captured one cannot be replayed", () => {
    for (const sentAt of [AT - 301, AT + 301]) {
      expect(verify(sentAt, `v0:${String(sentAt)}:${BODY}`).reason).toContain("too far");
    }
  });

  it("refuses a changed or missing time, a signature over the body alone and another secret", () => {
    expect(verify(AT, `v0:${String(AT - 10)}:${BODY}`).ok).toBe(false);
    expect(verify(undefined, `v0:${String(AT)}:${BODY}`).ok).toBe(false);
    expect(verify("soon", `v0:soon:${BODY}`).ok).toBe(false);
    expect(verify(AT, BODY).ok).toBe(false);
    expect(verify(AT, `v0:${String(AT)}:${BODY}`, "a guess").ok).toBe(false);
  });
});
