import { SIGNAL_SOURCE_VALUE_MAX, signalInputSchema, type SignalInput, type SignalSourceDocument } from "@clarkcant/contracts";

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

/** A plain value a signal may carry, or nothing: objects and lists stay in the delivery. */
function scalar(value: unknown): string | number | boolean | undefined {
  if (typeof value === "string") return value.slice(0, SIGNAL_SOURCE_VALUE_MAX);
  return typeof value === "number" || typeof value === "boolean" ? value : undefined;
}

function scalars(body: unknown, fields: Record<string, string>, asText: boolean): Record<string, string | number | boolean> {
  const found: [string, string | number | boolean][] = [];
  for (const [name, path] of Object.entries(fields)) {
    const value = scalar(at(body, path));
    if (value !== undefined) found.push([name, asText ? String(value).slice(0, 500) : value]);
  }
  return Object.fromEntries(found);
}

export function createDeclaredAdapter(source: DeclaredSource): SignalSourceAdapter {
  const { verify, event } = source.document;
  return {
    provider: PACKAGE_PROVIDER,
    verify(delivery, secret) {
      return verifySha256Signature(delivery.rawBody, headerValue(delivery.headers, verify.header), secret, verify.header, verify.prefix);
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
      const id = scalar(at(body, event.id));
      const ownId = id === undefined ? "" : String(id).trim();
      if (ownId === "" || ownId.length > 200) return { kind: "invalid", reason: `${event.id} is the event's id, 1 to 200 characters` };
      const occurred = event.occurredAt === undefined ? undefined : at(body, event.occurredAt);
      const occurredAt = occurred === undefined ? context.now() : occurred;
      if (typeof occurredAt !== "string" || Number.isNaN(Date.parse(occurredAt))) {
        return { kind: "invalid", reason: `${event.occurredAt ?? "occurredAt"}, when sent, is an ISO time` };
      }
      const subjectId = event.subject?.id === undefined ? undefined : scalar(at(body, event.subject.id));
      const refs = event.subject?.refs === undefined ? undefined : scalars(body, event.subject.refs, true);
      const subject = {
        ...(event.subject?.type === undefined ? {} : { type: event.subject.type }),
        ...(subjectId === undefined || String(subjectId) === "" ? {} : { id: String(subjectId).slice(0, 200) }),
        ...(refs === undefined ? {} : { refs: refs as Record<string, string> }),
      };
      const own = event.selfGenerated;
      const selfValue = own === undefined ? undefined : scalar(at(body, own.path));
      const candidate: SignalInput = {
        source: { kind: "external", provider: PACKAGE_PROVIDER, sourceId: declaredSourceId(source.packageId, source.facetId) },
        topic: `${declaredTopicPrefix(source.packageId, source.facetId)}.${name}`,
        ...(event.subject === undefined ? {} : { subject }),
        payload: scalars(body, event.payload, false),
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
