import type { ImageEditCharge } from "@clarkcant/contracts";
import { z } from "zod";

import { readBounded } from "../service-egress.ts";
import { maskPng } from "./mask.ts";
import type { ImageEditProvider, LookupOutcome, SubmitOutcome } from "./provider.ts";

/**
 * Object removal through FLUX Erase, by Black Forest Labs.
 *
 * Written against the provider's own documentation as read on 2026-12-23:
 *   https://docs.bfl.ml/flux_tools/flux_erase.md
 *   https://docs.bfl.ml/api-reference/models/erase-an-object-from-an-image.md
 *   https://docs.bfl.ml/api-reference/utility/get-result.md
 *   https://docs.bfl.ml/api_integration/integration_guidelines.md and errors.md
 *   https://bfl.ai/pricing
 *
 * `POST /v1/flux-tools/erase-v1` takes the picture and a black and white mask and answers with an `id` and a
 * `polling_url`; the result is read there, and downloaded from a signed address that lapses after ten minutes. The
 * service takes no text: "the server applies a fixed erase instruction internally". It documents no idempotency key, so a
 * submission whose answer was lost cannot be found again, and one that was answered is found only by that `id`.
 */

export const BFL_ERASE_ID = "bfl-flux-erase";
const API_ORIGIN = "https://api.bfl.ai";
const SUBMIT_PATH = "/v1/flux-tools/erase-v1";
const RESULT_PATH = "/v1/get_result";
const JSON_LIMIT = 256 * 1024;
const RESULT_LIMIT = 25 * 1024 * 1024;

const submitted = z.object({ id: z.string().min(1).max(200), polling_url: z.string().max(2_000).optional(), cost: z.number().nonnegative().nullish() });
const looked = z.object({
  status: z.string().max(80),
  result: z.object({ sample: z.string().max(4_000).optional() }).nullish(),
  cost: z.number().nonnegative().nullish(),
});

/** One credit is one US cent (https://docs.bfl.ml/quick_start/pricing.md). */
function chargeOf(cost: number | null | undefined): { charge?: ImageEditCharge } {
  return typeof cost === "number" ? { charge: { credits: cost, usd: Math.round(cost) === cost ? cost / 100 : Number((cost / 100).toFixed(4)) } } : {};
}

/** Failures that happen before a connection exists, so the provider cannot have received anything. */
const NEVER_CONNECTED: ReadonlySet<string> = new Set([
  "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT",
]);

function codeOf(cause: unknown): string | undefined {
  for (let error = cause, depth = 0; error instanceof Error && depth < 4; error = error.cause, depth++) {
    if ("code" in error && typeof error.code === "string") return error.code;
  }
  return undefined;
}

/** What a failed call is reported as: a system code or a type, never a message, which could quote an address or a key. */
function failureName(cause: unknown): string {
  return codeOf(cause) ?? (cause instanceof Error ? cause.name : "unknown failure");
}

export interface BflEraseOptions {
  fetch?: typeof fetch;
  /** Another origin that plays the provider's part. Set only by a test or a node started with a fixture provider. */
  standInOrigin?: string;
}

export function createBflErase(options: BflEraseOptions = {}): ImageEditProvider {
  const doFetch = options.fetch ?? fetch;
  const origin = options.standInOrigin ?? API_ORIGIN;

  /** The key goes only to the provider's own API hosts, over TLS; `standInOrigin` is the one exception, for a stand-in. */
  const mayAsk = (url: URL): boolean => options.standInOrigin === undefined
    ? url.protocol === "https:" && url.port === "" && /^api(?:\.[a-z0-9-]+)*\.bfl\.ai$/u.test(url.hostname)
    : url.origin === options.standInOrigin;
  /** A result is read, without the key, only from the provider's own hosts. */
  const mayDownload = (url: URL): boolean => options.standInOrigin === undefined
    ? url.protocol === "https:" && url.port === "" && /^[a-z0-9.-]+\.bfl\.ai$/u.test(url.hostname)
    : url.origin === options.standInOrigin;

  const parse = (text: string | undefined): URL | undefined => {
    const url = text === undefined || !URL.canParse(text) ? undefined : new URL(text);
    return url === undefined || url.username !== "" || url.password !== "" ? undefined : url;
  };

  const readJson = async (response: Response, signal: AbortSignal): Promise<unknown> => {
    const body = await readBounded(response, JSON_LIMIT, signal);
    if (body === "too-large") return undefined;
    try {
      return JSON.parse(body.toString("utf8"));
    } catch {
      return undefined;
    }
  };

  const refusal = (status: number): Extract<SubmitOutcome, { kind: "refused" }> => {
    const detail = `the service answered ${String(status)}`;
    if (status === 401 || status === 403) return { kind: "refused", reason: "key-refused", detail };
    if (status === 402) return { kind: "refused", reason: "no-credit", detail };
    if (status === 429) return { kind: "refused", reason: "rate-limited", detail };
    return { kind: "refused", reason: "rejected", detail };
  };

  const download = async (sample: string | undefined, signal: AbortSignal): Promise<Uint8Array | "unreachable" | "unreadable"> => {
    const url = parse(sample);
    if (url === undefined || !mayDownload(url)) return "unreadable";
    const response = await doFetch(url, { redirect: "manual", signal });
    if (response.status >= 500 || response.status === 429) return "unreachable";
    if (!response.ok) return "unreadable";
    const bytes = await readBounded(response, RESULT_LIMIT, signal);
    return bytes === "too-large" || bytes.byteLength === 0 ? "unreadable" : bytes;
  };

  return {
    offer: {
      id: BFL_ERASE_ID,
      name: "FLUX Erase",
      company: "Black Forest Labs",
      host: new URL(origin).host,
      boundary: "bfl-flux-erase/2026-12-23",
      sends: ["edited-image", "mask"],
      price: { kind: "listed", currency: "USD", firstMegapixel: 0.03, nextMegapixel: 0.004, asOf: "2026-12-23" },
      // "Images exceeding 4 MP are resized to 4 MP" (https://bfl.ai/pricing): a larger one would come back another size.
      maxPixels: 4_000_000,
    },

    async submit(job, { key, signal }): Promise<SubmitOutcome> {
      let response: Response;
      try {
        response = await doFetch(`${origin}${SUBMIT_PATH}`, {
          method: "POST",
          redirect: "manual",
          signal,
          headers: { "content-type": "application/json", accept: "application/json", "x-key": key },
          body: JSON.stringify({
            image: Buffer.from(job.image).toString("base64"),
            mask: Buffer.from(maskPng(job.output, job.region)).toString("base64"),
            // The person drew the area. Growing it would change pixels they did not mark.
            dilate_pixels: 0,
            output_format: "png",
          }),
        });
      } catch (cause) {
        const name = failureName(cause);
        return NEVER_CONNECTED.has(name)
          ? { kind: "refused", reason: "unreachable", detail: `no connection to the service (${name})` }
          : { kind: "unknown", detail: `the service's answer never arrived (${name})` };
      }
      // A server error can follow an accepted request, so only an answer that says no is taken as one.
      if (response.status >= 500) {
        await response.body?.cancel().catch(() => undefined);
        return { kind: "unknown", detail: `the service answered ${String(response.status)} after taking the request` };
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return refusal(response.status);
      }
      let answer: z.infer<typeof submitted> | undefined;
      try {
        answer = submitted.safeParse(await readJson(response, signal)).data;
      } catch (cause) {
        return { kind: "unknown", detail: `the service's answer was cut off (${failureName(cause)})` };
      }
      if (answer === undefined) return { kind: "unknown", detail: "the service accepted the request without a usable id" };
      const named = parse(answer.polling_url);
      const pollUrl = named !== undefined && mayAsk(named) ? named.href : `${origin}${RESULT_PATH}?id=${encodeURIComponent(answer.id)}`;
      return { kind: "accepted", providerRequestId: answer.id, pollUrl, ...chargeOf(answer.cost) };
    },

    async lookup({ pollUrl }, { key, signal }): Promise<LookupOutcome> {
      const url = parse(pollUrl);
      if (url === undefined || !mayAsk(url)) return { kind: "unreachable", detail: "the address to ask at is not the service's own" };
      try {
        const response = await doFetch(url, { redirect: "manual", signal, headers: { accept: "application/json", "x-key": key } });
        if (response.status === 404) return { kind: "not-found" };
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          return { kind: "unreachable", detail: `the service answered ${String(response.status)}` };
        }
        const answer = looked.safeParse(await readJson(response, signal)).data;
        if (answer === undefined) return { kind: "unreachable", detail: "the service's answer could not be read" };
        const charge = chargeOf(answer.cost);
        switch (answer.status) {
          case "Pending":
          case "Reasoning":
          case "Generating":
            return { kind: "pending" };
          case "Task not found":
            return { kind: "not-found" };
          case "Request Moderated":
          case "Content Moderated":
          case "No Card Generated":
            return { kind: "failed", reason: "moderated", detail: answer.status, ...charge };
          case "Ready": {
            const bytes = await download(answer.result?.sample, signal);
            if (bytes === "unreachable") return { kind: "unreachable", detail: "the finished picture could not be downloaded" };
            if (bytes === "unreadable") return { kind: "failed", reason: "unreadable-result", detail: "the finished picture could not be read", ...charge };
            return { kind: "ready", bytes, ...charge };
          }
          case "Error":
            return { kind: "failed", reason: "provider-error", detail: answer.status, ...charge };
          default:
            // A status this build does not know says nothing about how the request ended.
            return { kind: "unreachable", detail: "the service answered with a status this version does not know" };
        }
      } catch (cause) {
        return { kind: "unreachable", detail: `the service could not be asked (${failureName(cause)})` };
      }
    },
  };
}
