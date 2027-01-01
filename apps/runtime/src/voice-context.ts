import {
  type RealtimeContextItem,
  type RealtimeContextUpdate,
  realtimeContextItemSchema,
  REALTIME_LIMITS,
  redactSecrets,
} from "@clarkcant/contracts";
import type { VoiceContextChannel } from "@clarkcant/voice-adapters";

/**
 * What a live voice provider is told about the person's workspace (#768).
 *
 * The host builds a whole snapshot from what it holds for this one socket, and sends it only to a provider that says it
 * can take one. It carries ids, revisions and counts. Records that hold titles are read to get them, and none
 * of a title, message text, tool output or widget contents is put in an item: the item schema cannot express them.
 */

/** What the host knows for one voice session. One socket is one client, so two clients' selections never merge. */
export interface VoiceHostState {
  /** False once this node no longer answers for the conversation. Nothing is stated then. */
  authorized: boolean;
  conversationId?: string;
  projectId?: string;
  focus?: { instanceId: string; revision: number; stateRevision: number; actions: number };
  miniAppInstanceId?: string;
  work: { running: number; queued: number };
  approvalPending: boolean;
}

export const VOICE_CONTEXT_BUDGET = { debounceMs: 150, refreshMs: 2_000, ttlMs: 30_000, ackTimeoutMs: 3_000, attempts: 3 } as const;

export function voiceContextItems(state: VoiceHostState): RealtimeContextItem[] {
  if (!state.authorized || state.conversationId === undefined) return [];
  const candidates: RealtimeContextItem[] = [
    { key: "conversation", source: "host", scope: "conversation", priority: 90, data: { id: state.conversationId } },
    { key: "approval", source: "host", scope: "conversation", priority: 80, data: { pending: state.approvalPending } },
    ...(state.focus ? [{ key: "focus", source: "host", scope: "client", priority: 70, data: state.focus } as const] : []),
    ...(state.projectId ? [{ key: "project", source: "host", scope: "session", priority: 60, data: { id: state.projectId } } as const] : []),
    { key: "work", source: "host", scope: "conversation", priority: 50, data: { ...state.work } },
    ...(state.miniAppInstanceId
      ? [{ key: "mini-app", source: "host", scope: "client", priority: 40, data: { instanceId: state.miniAppInstanceId } } as const] : []),
  ];
  // Highest priority first. An item that is not a plain token, looks like a secret or does not fit is left out.
  const items: RealtimeContextItem[] = [];
  for (const item of candidates.sort((a, b) => b.priority - a.priority)) {
    const secret = Object.values(item.data).some((value) => typeof value === "string" && redactSecrets(value) !== value);
    if (secret || !realtimeContextItemSchema.safeParse(item).success) continue;
    if (items.length === REALTIME_LIMITS.contextItems || Buffer.byteLength(JSON.stringify([...items, item])) > REALTIME_LIMITS.contextBytes) continue;
    items.push(item);
  }
  return items;
}

export interface VoiceContextDelivery {
  revision: number;
  items: number;
  bytes: number;
  /** From handing the update to the provider until it acknowledged it. */
  ms: number;
}

/** The conversation and project the provider has been told about. Losing either is more than a newer snapshot. */
const scopeOf = (items: readonly RealtimeContextItem[]): string[] =>
  items.flatMap((item) => (item.key === "conversation" || item.key === "project" ? [`${item.key}:${String(item.data["id"])}`] : []));

export function createVoiceContextBroker(options: {
  channel: VoiceContextChannel;
  read: () => VoiceHostState;
  /** The provider holds context it may no longer have and cannot drop. The session has to be closed. */
  reset: () => void;
  delivered?: (delivery: VoiceContextDelivery) => void;
  budget?: Partial<Record<keyof typeof VOICE_CONTEXT_BUDGET, number>>;
}) {
  const budget = { ...VOICE_CONTEXT_BUDGET, ...options.budget };
  let revision = 0;
  /** Every scope that has left the host for this provider session, acknowledged or not. */
  const disclosed = new Set<string>();
  /** The last acknowledged snapshot. Only an acknowledgement makes an update applied. */
  let applied: { revision: number; digest: string; at: number } | undefined;
  let failed: { digest: string; times: number; at: number } | undefined;
  let debounce: NodeJS.Timeout | undefined;
  let tick: NodeJS.Timeout | undefined;
  let sending = false;
  let stopped = false;

  function lost(): void {
    stop();
    options.reset();
  }

  async function flush(): Promise<void> {
    if (stopped) return;
    let state: VoiceHostState;
    // A host that cannot say what is allowed allows nothing.
    try { state = options.read(); } catch { return lost(); }
    const items = voiceContextItems(state);
    const scope = scopeOf(items);
    const withdrawn = [...disclosed].some((entry) => !scope.includes(entry));
    // Revoked access ends the session whatever the provider can replace. A change of scope does when it only appends.
    // Checked even while an update is in flight, so a revocation does not wait for an acknowledgement.
    if (withdrawn && (!state.authorized || options.channel.mode === "append")) return lost();
    if (sending) return;
    const digest = JSON.stringify(items);
    // Renewed at half its time to live in both modes, so what the provider holds does not lapse while it is still true.
    const current = applied?.digest === digest && performance.now() - applied.at < budget.ttlMs / 2;
    // After the last attempt, wait as long before one more. Never give up on a snapshot that is still true.
    const resting = failed?.digest === digest && failed.times >= budget.attempts && performance.now() - failed.at < budget.ttlMs / 2;
    if (current || resting || (items.length === 0 && disclosed.size === 0)) return;

    const update: RealtimeContextUpdate = { revision: ++revision, ttlMs: budget.ttlMs, items };
    for (const entry of scope) disclosed.add(entry);
    sending = true;
    const started = performance.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      const ack = await Promise.race([
        options.channel.apply(update),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("unacknowledged")), budget.ackTimeoutMs); }),
      ]);
      if (ack.revision !== update.revision) throw new Error("stale acknowledgement");
      if (stopped) return;
      applied = { revision: update.revision, digest, at: performance.now() };
      failed = undefined;
      for (const entry of [...disclosed]) if (!scope.includes(entry)) disclosed.delete(entry);
      options.delivered?.({ revision: update.revision, items: items.length, bytes: Buffer.byteLength(digest), ms: performance.now() - started });
    } catch {
      if (stopped) return;
      // The provider may still hold a scope this update was meant to replace.
      if ([...disclosed].some((entry) => !scope.includes(entry))) return lost();
      failed = { digest, times: failed?.digest === digest ? failed.times + 1 : 1, at: performance.now() };
    } finally {
      clearTimeout(timer);
      sending = false;
    }
    // The host may have changed while the provider was answering.
    refreshSoon();
  }

  function refreshSoon(): void {
    if (stopped) return;
    clearTimeout(debounce);
    debounce = setTimeout(() => void flush(), budget.debounceMs);
  }

  function stop(): void {
    stopped = true;
    clearTimeout(debounce);
    clearInterval(tick);
  }

  return {
    start(): void {
      // Nothing tells this socket that work finished or access ended, so it looks again on a timer.
      tick = setInterval(() => void flush(), budget.refreshMs);
      void flush();
    },
    refreshSoon,
    stop,
    appliedRevision: () => applied?.revision ?? 0,
  };
}
