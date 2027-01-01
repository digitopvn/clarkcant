import type { Instant } from "@clarkcant/contracts";
import { ingestSignal } from "@clarkcant/core";
import { createDeclaredAdapter } from "@clarkcant/signal-sources";
import { activeIntentsForTopicFamily, getSignalPollState, putSignalPollState, type SignalPollState } from "@clarkcant/storage";

import { ownerLocale } from "./host-text.ts";
import { noticeText } from "./notice-text.ts";
import { tryRecordNodeNotice } from "./notices.ts";
import { type PackageSignalSource, packageSignalSources } from "./package-signal-sources.ts";
import { createSecretBroker } from "./secret-broker.ts";
import { egressAllowsPrivateNetwork, isPrivateNetworkHost, readBounded } from "./service-egress.ts";
import type { NodeServices } from "./services.ts";

/**
 * The polled signal sources of installed packages.
 *
 * The node asks, with its own code and the package's data; nothing of the package runs, and the only thing that comes out
 * is a Signal for the one durable intake. A source is asked only while an active standing request listens for one of its
 * topics, only at the origin its facet declared, never following a redirect, and with the person's key when it needs one.
 *
 * The first answer is the baseline: what it already lists is not news. Each source keeps the ids it has seen, so a
 * restart goes on from there, and the intake records an event once however often it is listed.
 */

const MAX_ANSWER_BYTES = 1024 * 1024;
const MAX_ITEMS = 100;
const TIMEOUT_MS = 30_000;
const MAX_BACKOFF_MS = 6 * 60 * 60_000;
const NOTICE_AFTER_FAILURES = 3;

export interface SignalPolling {
  /** Poll each source that is due. Answers how many new signals were recorded; never rejects. */
  pollDue(): Promise<number>;
}

/** One pass over every kind of polled source. */
export function pollAll(...sources: readonly SignalPolling[]): () => Promise<number> {
  return async () => {
    let recorded = 0;
    for (const source of sources) recorded += await source.pollDue();
    return recorded;
  };
}

export function createPackageSignalPolling(
  services: Pick<NodeServices, "runtime" | "conductor">,
  options: { fetch?: typeof globalThis.fetch; now?: () => Instant; env?: Readonly<Record<string, string | undefined>> } = {},
): SignalPolling {
  const now = options.now ?? ((): Instant => new Date().toISOString() as Instant);
  const doFetch = options.fetch ?? globalThis.fetch;
  const env = options.env ?? process.env;
  const { db, identity, dataDir } = services.runtime;
  const principalId = identity.ownerPrincipalId;
  const later = (at: Instant, ms: number): Instant => new Date(Date.parse(at) + ms).toISOString() as Instant;

  /** Where to ask and with what, or nothing while a key it needs is not there. Errors never carry the key. */
  async function ask(source: PackageSignalSource): Promise<unknown> {
    const poll = source.document.poll!;
    const url = new URL(poll.url);
    if (!egressAllowsPrivateNetwork(env) && isPrivateNetworkHost(url)) {
      throw new Error(`${url.origin} is a loopback or private address, which this node does not ask`);
    }
    const get = async (headers: Record<string, string>): Promise<unknown> => {
      const signal = AbortSignal.timeout(TIMEOUT_MS);
      const response = await doFetch(url, { headers: { accept: "application/json", ...headers }, redirect: "error", signal });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`HTTP ${String(response.status)}`);
      }
      const body = await readBounded(response, MAX_ANSWER_BYTES, signal);
      if (body === "too-large") throw new Error("the answer is too large");
      try {
        return JSON.parse(body.toString("utf8")) as unknown;
      } catch {
        throw new Error("the answer is not JSON");
      }
    };
    const { auth } = poll;
    if (auth === undefined) return get({});
    const withKey = createSecretBroker({ db, principalId, now }).withSecret(
      { name: source.secretName, consumer: source.consumer },
      (secret) => get({ [auth.header]: `${auth.prefix}${secret}` }),
    );
    if (!withKey.ok) return undefined;
    return withKey.result;
  }

  function listed(answer: unknown, path: string | undefined): unknown[] {
    let value = answer;
    for (const key of path?.split(".") ?? []) {
      value = typeof value === "object" && value !== null && Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
    }
    if (!Array.isArray(value)) throw new Error("the answer holds no list of events");
    return value.slice(0, MAX_ITEMS);
  }

  /** The ids of the last answer, as kept. Absent before the first one. */
  const seenIn = (state: SignalPollState | undefined): Set<string> | undefined => {
    if (state?.cursor === undefined) return undefined;
    return new Set(JSON.parse(state.cursor) as string[]);
  };

  async function pollOne(source: PackageSignalSource, sourceKey: string, state: SignalPollState | undefined): Promise<number> {
    const answer = await ask(source);
    if (answer === undefined) return 0;
    const items = listed(answer, source.document.poll?.items);
    const adapter = createDeclaredAdapter(source, now);
    const before = seenIn(state);
    const seen: string[] = [];
    let recorded = 0;
    const intake = { db, nodeId: identity.nodeId, now, newId: services.conductor.newId };
    // Oldest first when the source lists newest first makes no difference to the intake: each is its own signal.
    for (const item of items) {
      const normalized = adapter.normalize({ headers: {}, rawBody: Buffer.from(JSON.stringify(item), "utf8") }, { selfLogins: [], now });
      if (normalized.kind !== "signal") continue;
      const id = normalized.signal.dedupeKey;
      if (id === undefined) continue;
      seen.push(id);
      if (before === undefined || before.has(id)) continue;
      const ingested = ingestSignal(intake, normalized.signal);
      if (ingested.ok && ingested.created) recorded += 1;
    }
    // After the signals: a node that stops in between lists the same events again, and each is already recorded.
    const at = now();
    putSignalPollState(db, {
      sourceKey,
      cursor: JSON.stringify(seen),
      nextPollAt: later(at, (source.document.poll?.intervalSeconds ?? 300) * 1000),
      failures: 0,
      updatedAt: at,
    });
    return recorded;
  }

  function failed(source: PackageSignalSource, sourceKey: string, state: SignalPollState | undefined, cause: unknown, conversationId: string): void {
    const at = now();
    const reason = (cause instanceof Error ? cause.message : String(cause)).slice(0, 200);
    const failures = (state?.failures ?? 0) + 1;
    const failingSince = state?.failingSince ?? at;
    const interval = (source.document.poll?.intervalSeconds ?? 300) * 1000;
    putSignalPollState(db, {
      sourceKey,
      ...(state?.cursor === undefined ? {} : { cursor: state.cursor }),
      nextPollAt: later(at, Math.min(interval * 2 ** (failures - 1), Math.max(interval, MAX_BACKOFF_MS))),
      failures,
      failingSince,
      lastError: reason,
      updatedAt: at,
    });
    if (failures < NOTICE_AFTER_FAILURES) return;
    const name = `${source.packageId}/${source.facetId}`;
    const say = noticeText(ownerLocale(services.runtime)).signalPolling;
    tryRecordNodeNotice(services, {
      sourceKind: "automation",
      category: "alert",
      severity: "warning",
      title: say.title(name),
      body: say.keepsFailing(name, failures, reason),
      conversationId,
      subject: { kind: "signal-source", sourceKey, label: name, conversationId },
      dedupKey: `signal-poll:${sourceKey}:${failingSince}`,
      at,
    });
  }

  return {
    async pollDue() {
      let recorded = 0;
      let sources: PackageSignalSource[];
      try {
        sources = packageSignalSources({ db, nodeId: identity.nodeId, dataDir });
      } catch (cause) {
        process.stderr.write(`signal polling: sources could not be read (${cause instanceof Error ? cause.message : String(cause)})\n`);
        return 0;
      }
      for (const source of sources) {
        if (source.document.poll === undefined) continue;
        // Nothing listening means nothing is asked.
        const [listening] = activeIntentsForTopicFamily(db, `${source.topicPrefix}.`);
        if (listening === undefined) continue;
        // The secret's name is bound to where the package came from, so another source's package starts afresh.
        const sourceKey = `package-poll:${source.secretName}:${source.document.poll.url}`;
        const state = getSignalPollState(db, sourceKey);
        if (state !== undefined && state.nextPollAt > now()) continue;
        try {
          recorded += await pollOne(source, sourceKey, state);
        } catch (cause) {
          failed(source, sourceKey, state, cause, listening.conversationId);
        }
      }
      return recorded;
    },
  };
}
