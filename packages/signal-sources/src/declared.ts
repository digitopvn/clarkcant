import {
  SIGNAL_SOURCE_TIMESTAMP_TOLERANCE_SECONDS,
  SIGNAL_SOURCE_VALUE_MAX,
  signalInputSchema, type SignalInput,
  type SignalSourceDocument,
} from "@clarkcant/contracts";

import { type SignalSourceAdapter, headerValue, verifySha256Signature } from "./adapter.ts";

/**
 * The adapter for a signal source a package declares (`signal-source.ts`): the host's code reading the package's data.
 *
 * Everything that says where a signal came from is written here from the package and facet the delivery was addressed to,
 * never from the body: the source, the provider and the first segments of the topic. So a delivery cannot pass itself off
 * as GitHub's, a timer's or another package's.
 */

export const PACKAGE_PROVIDER = "package";
export const PACKAGE_TOPIC_PREFIX = "package";

export interface DeclaredSource {
  packageId: string;
  facetId: string;
  document: SignalSourceDocument;
}

export function declaredSourceId(packageId: string, facetId: string): string {
  return `package:${packageId}#${facetId}`;
}

export function declaredTopicPrefix(packageId: string, facetId: string): string {
  return `${PACKAGE_TOPIC_PREFIX}.${packageId}.${facetId}`;
}

/** The value at a dotted path, reading only what the body itself holds. */
function at(body: unknown, path: string): unknown {
  let value = body;
  for (const key of path.split(".")) {
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

/** Beyond this, two different numbers in a body can read as one. */
function unsafeInteger(value: unknown): boolean {
  return Number.isInteger(value) && !Number.isSafeInteger(value);
}

/**
 * A plain value a signal may carry, or nothing: objects and lists stay in the delivery, and so does a whole number too
 * large to have been read exactly.
 */
function scalar(value: unknown): string | number | boolean | undefined {
  if (typeof value === "string") return value.slice(0, SIGNAL_SOURCE_VALUE_MAX);
  if (typeof value === "number") return Number.isFinite(value) && !unsafeInteger(value) ? value : undefined;
  return typeof value === "boolean" ? value : undefined;
}

function scalars(body: unknown, fields: Record<string, string>): Record<string, string | number | boolean> {
  const found: [string, string | number | boolean][] = [];
  for (const [name, path] of Object.entries(fields)) {
    const value = scalar(at(body, path));
    if (value !== undefined) found.push([name, value]);
  }
  return Object.fromEntries(found);
}

/**
 * A name of something (an id, a reference), or nothing. The subject's words reach the worker that answers the signal, so
 * they are one token without spaces or line breaks: a title or a sentence is left out.
 */
const IDENTIFIER = /^[A-Za-z0-9#@][A-Za-z0-9._:/#@+=-]{0,199}$/;

function identifier(body: unknown, path: string): string | undefined {
  const value = scalar(at(body, path));
  return value !== undefined && IDENTIFIER.test(String(value)) ? String(value) : undefined;
}

export function createDeclaredAdapter(source: DeclaredSource, clock: () => string = () => new Date().toISOString()): SignalSourceAdapter {
  const { verify, event } = source.document;
  return {
    provider: PACKAGE_PROVIDER,
    verify(delivery, secret) {
      if (verify === undefined) return { ok: false, reason: "this source is polled, so nothing delivers to it" };
      const signature = headerValue(delivery.headers, verify.header);
      const { timestamp } = verify;
      if (timestamp === undefined) return verifySha256Signature(delivery.rawBody, signature, secret, verify.header, verify.prefix);
      const sentAt = headerValue(delivery.headers, timestamp.header)?.trim() ?? "";
      if (!/^\d{1,12}$/.test(sentAt)) return { ok: false, reason: `the delivery carries no ${timestamp.header} in Unix seconds` };
      const signed = verifySha256Signature(
        delivery.rawBody,
        signature,
        secret,
        verify.header,
        verify.prefix,
        `${timestamp.signedPrefix}${sentAt}${timestamp.separator}`,
      );
      // The time is judged only once it is known to be the sender's own.
      if (!signed.ok) return signed;
      return Math.abs(Date.parse(clock()) / 1000 - Number(sentAt)) <= SIGNAL_SOURCE_TIMESTAMP_TOLERANCE_SECONDS
        ? signed
        : { ok: false, reason: "the delivery's time is too far from this node's clock" };
    },
    normalize(delivery, context) {
      let body: unknown;
      try {
        body = JSON.parse(Buffer.from(delivery.rawBody).toString("utf8"));
      } catch {
        return { kind: "invalid", reason: "the body is not JSON" };
      }
      const name = at(body, event.name);
      if (typeof name !== "string") return { kind: "invalid", reason: `the body has no ${event.name}` };
      if (!event.events.includes(name)) return { kind: "ignored", reason: "this source does not yield that event" };
      if (unsafeInteger(at(body, event.id))) {
        return { kind: "invalid", reason: `${event.id} is too large a number to read exactly; send it as a string` };
      }
      const id = scalar(at(body, event.id));
      const ownId = id === undefined ? "" : String(id).trim();
      if (ownId === "" || ownId.length > 200) return { kind: "invalid", reason: `${event.id} is the event's id, 1 to 200 characters` };
      const occurred = event.occurredAt === undefined ? undefined : at(body, event.occurredAt);
      const occurredAt = occurred === undefined ? context.now() : occurred;
      if (typeof occurredAt !== "string" || Number.isNaN(Date.parse(occurredAt))) {
        return { kind: "invalid", reason: `${event.occurredAt ?? "occurredAt"}, when sent, is an ISO time` };
      }
      const subjectId = event.subject?.id === undefined ? undefined : identifier(body, event.subject.id);
      const refs: Record<string, string> = {};
      for (const [refName, path] of Object.entries(event.subject?.refs ?? {})) {
        const value = identifier(body, path);
        if (value !== undefined) refs[refName] = value;
      }
      const subject = {
        ...(event.subject?.type === undefined ? {} : { type: event.subject.type }),
        ...(subjectId === undefined ? {} : { id: subjectId }),
        ...(event.subject?.refs === undefined ? {} : { refs }),
      };
      const own = event.selfGenerated;
      const selfValue = own === undefined ? undefined : scalar(at(body, own.path));
      const candidate: SignalInput = {
        source: { kind: "external", provider: PACKAGE_PROVIDER, sourceId: declaredSourceId(source.packageId, source.facetId) },
        topic: `${declaredTopicPrefix(source.packageId, source.facetId)}.${name}`,
        ...(event.subject === undefined ? {} : { subject }),
        payload: scalars(body, event.payload),
        occurredAt: new Date(occurredAt).toISOString() as SignalInput["occurredAt"],
        dedupeKey: `event:${ownId}`,
        provenance: {
          via: "package signal source",
          ...(own !== undefined && selfValue !== undefined && own.equals.includes(String(selfValue)) ? { selfGenerated: true } : {}),
        },
      };
      const checked = signalInputSchema.safeParse(candidate);
      return checked.success
        ? { kind: "signal", signal: candidate }
        : { kind: "invalid", reason: checked.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ") };
    },
  };
}
