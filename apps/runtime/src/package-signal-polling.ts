import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { Readable } from "node:stream";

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
import { isPrivateAddress, type SiteLookup } from "./task-browser.ts";

/**
 * The polled signal sources of installed packages.
 *
 * The node asks, with its own code and the package's data; nothing of the package runs, and the only thing that comes out
 * is a Signal for the one durable intake. A source is asked only while an active standing request listens for one of its
 * topics, only at the origin its facet declared, never following a redirect, and with the person's key when it needs one.
 *
 * The first answer is the baseline: what it already lists is not news. Each source keeps the ids it has seen, so a
 * restart goes on from there, and the intake records an event once however often it is listed. A source nothing listens
 * to starts from a new baseline when it is listened to again.
 *
 * One pass records only so many of a source's new events. The others are kept and recorded in the passes that follow,
 * before the source is asked again, so none is lost when it stops listing them.
 *
 * Why a try failed is said in the node's own words only: an error from the network or the HTTP client can repeat the
 * request, and the request carries the person's key.
 */

const MAX_ANSWER_BYTES = 1024 * 1024;
/** Ids kept beyond those of the last answer, so an answer that shrinks and grows again replays nothing. */
const REMEMBERED_IDS = 5_000;
/** The most new signals one pass records for a source. The rest wait their turn, kept with the ids. */
const SIGNALS_PER_PASS = 20;
/** How soon a source with signals still waiting is looked at again. Nothing is asked of it then. */
const BACKLOG_PAUSE_MS = 60_000;
/** What an HTTP header value may hold. */
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/u;
const TIMEOUT_MS = 30_000;
const MAX_BACKOFF_MS = 6 * 60 * 60_000;
const NOTICE_AFTER_FAILURES = 3;

export type PollFailure =
  | { kind: "private-address" | "network" | "too-large" | "not-json" | "no-list" | "bad-key" | "internal" }
  | { kind: "status"; status: number };

class PollError extends Error {
  readonly failure: PollFailure;
  constructor(failure: PollFailure) {
    super(failure.kind);
    this.failure = failure;
  }
}

interface PinnedAddress {
  address: string;
  family: number;
}

const connecting = { autoSelectFamily: true };

/**
 * A GET whose connection goes to one of the checked addresses, whatever the name says by then, trying the next when one
 * does not answer. Follows no redirect and shares no connection with other code.
 */
export function pinnedFetch(pinned: readonly PinnedAddress[]): typeof globalThis.fetch {
  const lookup: LookupFunction = (_hostname, options, callback) => {
    if (options.all === true) callback(null, [...pinned]);
    else callback(null, pinned[0]!.address, pinned[0]!.family);
  };
  return (input, init) =>
    new Promise<Response>((resolve, reject) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const send = url.protocol === "https:" ? httpsRequest : httpRequest;
      const request = send(
        url,
        {
          headers: init?.headers as Record<string, string>,
          lookup,
          // Tries each address in turn. A socket option the request passes on, which its type does not list.
          ...connecting,
          // A pool keyed by host alone could hand back a connection opened without this check.
          agent: false,
          ...(init?.signal ? { signal: init.signal } : {}),
        },
        (response) => {
          const status = response.statusCode ?? 502;
          if (status >= 300) {
            response.resume();
            resolve(new Response(null, { status: status >= 600 || status < 200 ? 502 : status }));
            return;
          }
          resolve(new Response(Readable.toWeb(response) as ReadableStream<Uint8Array>, { status: status === 204 || status === 205 ? 200 : status }));
        },
      );
      request.once("error", reject);
      request.end();
    });
}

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
  options: { fetch?: typeof globalThis.fetch; lookup?: SiteLookup; now?: () => Instant; env?: Readonly<Record<string, string | undefined>> } = {},
): SignalPolling {
  const now = options.now ?? ((): Instant => new Date().toISOString() as Instant);
  const lookup = options.lookup ?? ((hostname: string) => dnsLookup(hostname, { all: true, verbatim: true }));
  const env = options.env ?? process.env;
  const { db, identity, dataDir } = services.runtime;
  const principalId = identity.ownerPrincipalId;
  const later = (at: Instant, ms: number): Instant => new Date(Date.parse(at) + ms).toISOString() as Instant;

  /**
   * The addresses to connect to: looked up once, every answer checked, and the connection made to one of those, so a name
   * cannot point at this machine or a private network, or be moved there between the check and the request.
   */
  async function allowedAddresses(url: URL): Promise<readonly PinnedAddress[] | undefined> {
    if (egressAllowsPrivateNetwork(env)) return undefined;
    const host = url.hostname.replace(/^\[|\]$/gu, "").replace(/\.$/u, "");
    if (isPrivateNetworkHost(url) || isPrivateAddress(host)) throw new PollError({ kind: "private-address" });
    const literal = isIP(host);
    const addresses = literal === 0 ? await lookup(host).catch(() => []) : [{ address: host, family: literal }];
    if (addresses.length === 0) throw new PollError({ kind: "network" });
    if (addresses.some((entry) => isPrivateAddress(entry.address))) throw new PollError({ kind: "private-address" });
    return addresses;
  }

  /** Where to ask and with what, or nothing while a key it needs is not there. Throws only `PollError`. */
  async function ask(source: PackageSignalSource): Promise<unknown> {
    const poll = source.document.poll!;
    const url = new URL(poll.url);
    const addresses = await allowedAddresses(url);
    const doFetch = options.fetch ?? (addresses === undefined ? globalThis.fetch : pinnedFetch(addresses));
    const get = async (headers: Record<string, string>): Promise<unknown> => {
      if (Object.values(headers).some((value) => !HEADER_VALUE.test(value))) throw new PollError({ kind: "bad-key" });
      const signal = AbortSignal.timeout(TIMEOUT_MS);
      let response: Response;
      let body: Buffer | "too-large";
      try {
        response = await doFetch(url, { headers: { accept: "application/json", ...headers }, redirect: "error", signal });
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          throw new PollError({ kind: "status", status: response.status });
        }
        body = await readBounded(response, MAX_ANSWER_BYTES, signal);
      } catch (cause) {
        throw cause instanceof PollError ? cause : new PollError({ kind: "network" });
      }
      if (body === "too-large") throw new PollError({ kind: "too-large" });
      try {
        return JSON.parse(body.toString("utf8")) as unknown;
      } catch {
        throw new PollError({ kind: "not-json" });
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
    if (!Array.isArray(value)) throw new PollError({ kind: "no-list" });
    // The whole list: the answer is already bounded, and a source may list its newest last.
    return value;
  }

  type Found = Parameters<typeof ingestSignal>[1];
  /** What is kept between passes: the ids seen, the new events not recorded yet, and when the source is next asked. */
  interface Cursor {
    ids: string[];
    waiting: Found[];
    askAt: Instant;
  }

  const cursorIn = (state: SignalPollState | undefined): Cursor | undefined =>
    state?.cursor === undefined ? undefined : (JSON.parse(state.cursor) as Cursor);

  /** Every id of this answer, then the newest of those seen before, up to the bound. */
  function remembered(seen: ReadonlySet<string>, before: ReadonlySet<string> | undefined): string[] {
    const older = [...(before ?? [])].filter((id) => !seen.has(id));
    return [...seen, ...older.slice(0, Math.max(0, REMEMBERED_IDS - seen.size))];
  }

  /** Record as many as one pass may, then keep the rest. */
  function record(sourceKey: string, { ids, waiting, askAt }: Cursor): number {
    const intake = { db, nodeId: identity.nodeId, now, newId: services.conductor.newId };
    let recorded = 0;
    for (const signal of waiting.slice(0, SIGNALS_PER_PASS)) {
      const ingested = ingestSignal(intake, signal);
      if (ingested.ok && ingested.created) recorded += 1;
    }
    const left = waiting.slice(SIGNALS_PER_PASS);
    // After the signals: a node that stops in between records the same ones again, and each is already recorded.
    const at = now();
    const soon = later(at, BACKLOG_PAUSE_MS);
    putSignalPollState(db, {
      sourceKey,
      cursor: JSON.stringify({ ids, waiting: left, askAt } satisfies Cursor),
      nextPollAt: left.length > 0 ? soon : askAt > at ? askAt : at,
      failures: 0,
      updatedAt: at,
    });
    return recorded;
  }

  async function pollOne(source: PackageSignalSource, sourceKey: string, state: SignalPollState | undefined): Promise<number> {
    const held = cursorIn(state);
    // What an earlier answer listed is recorded before the source is asked for more.
    if (held !== undefined && held.waiting.length > 0) return record(sourceKey, held);
    const answer = await ask(source);
    if (answer === undefined) return 0;
    const items = listed(answer, source.document.poll?.items);
    const adapter = createDeclaredAdapter(source, now);
    const before = held === undefined ? undefined : new Set(held.ids);
    const seen = new Set<string>();
    const fresh: Found[] = [];
    // Oldest first when the source lists newest first makes no difference to the intake: each is its own signal.
    for (const item of items) {
      const normalized = adapter.normalize({ headers: {}, rawBody: Buffer.from(JSON.stringify(item), "utf8") }, { selfLogins: [], now });
      if (normalized.kind !== "signal") continue;
      const id = normalized.signal.dedupeKey;
      if (id === undefined) continue;
      const again = seen.has(id);
      seen.add(id);
      if (again || before === undefined || before.has(id)) continue;
      fresh.push(normalized.signal);
    }
    const askAt = later(now(), (source.document.poll?.intervalSeconds ?? 300) * 1000);
    return record(sourceKey, { ids: remembered(seen, before), waiting: fresh, askAt });
  }

  function failed(source: PackageSignalSource, sourceKey: string, state: SignalPollState | undefined, cause: unknown, conversationId: string): void {
    const at = now();
    // Only a fixed reason is kept or said; any other error may quote the request.
    const failure: PollFailure = cause instanceof PollError ? cause.failure : { kind: "internal" };
    const failures = (state?.failures ?? 0) + 1;
    const failingSince = state?.failingSince ?? at;
    const interval = (source.document.poll?.intervalSeconds ?? 300) * 1000;
    putSignalPollState(db, {
      sourceKey,
      ...(state?.cursor === undefined ? {} : { cursor: state.cursor }),
      nextPollAt: later(at, Math.min(interval * 2 ** (failures - 1), Math.max(interval, MAX_BACKOFF_MS))),
      failures,
      failingSince,
      lastError: failure.kind === "status" ? `status ${String(failure.status)}` : failure.kind,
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
      body: say.keepsFailing(name, failures, failure),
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
        // The secret's name is bound to where the package came from, so another source's package starts afresh.
        const sourceKey = `package-poll:${source.secretName}:${source.document.poll.url}`;
        const state = getSignalPollState(db, sourceKey);
        if (listening === undefined) {
          // What happens while nothing listens is not news later: drop the baseline, so the next one starts over.
          if (state?.cursor !== undefined) putSignalPollState(db, { sourceKey, nextPollAt: now(), failures: 0, updatedAt: now() });
          continue;
        }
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
