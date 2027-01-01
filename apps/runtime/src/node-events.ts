import { randomUUID } from "node:crypto";

import { NODE_EVENTS_VERSION, type NodeEvent, type NodeEventType } from "@clarkcant/contracts";
import { inTransaction, type Database } from "@clarkcant/storage";

import { listRunningCommands } from "./run-command.ts";
import type { NodeServices } from "./services.ts";

/**
 * The node's one stream of "this changed", for every surface that used to ask every few seconds.
 *
 * Three ways of noticing, each for what the others cannot see:
 *
 * - **Writes.** `TEMP` triggers on this connection note a row in a temporary table whenever a record a surface shows is
 *   written, whichever route, tool or channel wrote it. No migration: temporary objects are never stored, and a write
 *   that rolls back takes its note with it.
 * - **Memory.** Running turns, commands, terminals, background work and package services are not rows; they are compared
 *   on the same short tick.
 * - **Time.** A snooze that ends and an approval that expires change what the inbox and the work list say with no write
 *   at all, so those two are read and compared every few seconds, once for the node rather than once per open page.
 *   Pi sessions on this machine are files other programs write, so they are looked at the same way.
 *
 * An event carries a type and at most a conversation id (`nodeEventSchema`).
 */

/** How long changes are gathered before they are told. */
const TICK_MS = 300;
/** How often what only time changes is read. */
const DERIVED_MS = 5_000;
/** Events kept for a client that reconnects with a cursor. A client further behind reads everything again. */
const KEPT = 512;
/** Streams one node holds at once. */
export const MAX_NODE_EVENT_STREAMS = 64;

/** What a write to a table means. Every table is either here or in `UNWATCHED_TABLES`; a test holds that. */
export const TABLES: Readonly<Record<string, readonly NodeEventType[]>> = {
  messages: ["conversation.updated"],
  conversations: ["conversation.updated"],
  widget_instances: ["conversation.updated"],
  widget_state: ["conversation.updated"],
  widget_snapshots: ["conversation.updated"],
  pins: ["conversation.updated"],
  action_invocations: ["conversation.updated"],
  datasets: ["conversation.updated"],
  calendar_events: ["conversation.updated"],
  surface_compositions: ["conversation.updated"],
  presentation_bundles: ["conversation.updated"],
  mcp_app_views: ["conversation.updated"],
  attachments: ["conversation.updated"],
  artifacts: ["conversation.updated"],
  local_images: ["conversation.updated"],
  image_edits: ["conversation.updated"],
  workspaces: ["workspace.changed"],
  workspace_scenes: ["workspace.changed"],
  scene_items: ["workspace.changed"],
  scene_groups: ["workspace.changed"],
  scene_conflicts: ["workspace.changed"],
  notifications: ["inbox.changed"],
  notification_suppressions: ["inbox.changed"],
  skipped_versions: ["inbox.changed"],
  approvals: ["inbox.changed", "work.changed", "conversation.updated"],
  tasks: ["work.changed"],
  runs: ["work.changed"],
  work_runs: ["work.changed"],
  jobs: ["work.changed"],
  effects: ["work.changed", "inbox.changed"],
  persistent_intents: ["work.changed"],
  intent_runs: ["work.changed"],
  coding_agent_runs: ["work.changed"],
  coding_agent_activity: ["work.changed"],
  coding_agent_progress: ["work.changed"],
  coding_agent_amendments: ["work.changed"],
  task_artifacts: ["work.changed"],
  task_follow_ups: ["work.changed"],
  task_routes: ["work.changed"],
  evidence: ["work.changed"],
  install_plans: ["inbox.changed"],
  reach_consents: ["inbox.changed"],
  preferences: ["model.changed", "readiness.changed", "inbox.changed"],
  credentials: ["readiness.changed", "model.changed"],
  secrets: ["readiness.changed", "model.changed"],
  connections: ["readiness.changed"],
  package_connections: ["readiness.changed"],
  package_generations: ["readiness.changed", "inbox.changed"],
  package_uninstall_lifecycles: ["readiness.changed"],
  package_instance_sources: ["readiness.changed"],
  package_secret_sources: ["readiness.changed"],
  package_kept_secrets: ["readiness.changed"],
  package_kept_connections: ["readiness.changed"],
  capabilities: ["readiness.changed"],
  external_connections: ["readiness.changed"],
  external_channel_bindings: ["readiness.changed"],
  emergency_stops: ["emergency-stop.changed", "work.changed"],
};

/**
 * Tables no surface that follows the stream draws from. A new table goes here or in `TABLES`, with the reason it has:
 * a heartbeat or a read's own bookkeeping here would have every open page reading without end.
 */
export const UNWATCHED_TABLES: ReadonlySet<string> = new Set([
  // Identity, pairing, sign-in and credentials' own bookkeeping; their lists are read when opened.
  "principals", "nodes", "peers", "peer_cursors", "peer_allowances", "pair_invites", "web_sessions", "web_session_seals",
  "web_sign_in_codes", "auth_transactions", "package_connection_tokens", "package_git_addresses", "external_identities",
  "grants", "artifact_grants", "permission_grants", "permission_grant_offers", "approval_intents", "conversation_authority",
  // Leases, budgets and heartbeats, written while nothing a person sees moves.
  "leases", "leases_epochs", "widget_live_owners", "usage_counters", "signal_poll_state", "voice_sessions",
  // Delivery, dedup and audit trails behind records that are watched themselves.
  "commands", "events", "outbox", "outbox_unanswered", "inbox", "audit_log", "signal_deliveries", "channel_inputs",
  "channel_delivery_receipts", "external_message_links", "conversation_file_cleanup", "conversation_delete_permissions",
  "conditional_documents", "action_bindings", "scene_commands", "scene_revisions",
  // Where one screen is looking, and what Clark is told of a widget: nothing another surface draws.
  "scene_view_states", "widget_semantic_state",
  // Lists read when their own view is opened: memory, search, saved tools, kept references, targets, setup and feedback.
  "memory_records", "memory_revisions", "memory_versions", "memory_version_notes", "memory_state", "memory_passes",
  "memory_left_out", "memory_forgotten", "memory_given", "memory_pauses", "heard_names", "learned_names",
  // Skill revisions: read when `/skills` or the list is asked for; an undone revision also raises a notice.
  "skill_revisions", "skill_evaluations", "skill_generations", "skill_canaries", "skill_outcomes", "skill_evaluation_costs",
  "session_files", "project_index", "history_embeddings_meta", "saved_tools", "saved_tool_versions",
  "kept_resource_references", "automation_targets", "onboarding_checkpoints", "feedback_reports",
]);

export interface NodeEventRecord {
  cursor: string;
  event: NodeEvent;
}

export interface NodeEventsSubscription {
  /** The cursor the stream starts after. */
  cursor: string;
  /** Whether everything since the cursor presented is in `missed`. False: read everything again. */
  resumed: boolean;
  missed: readonly NodeEventRecord[];
  unsubscribe: () => void;
}

export interface NodeEventHub {
  /** `undefined` when the node already holds as many streams as it will. `onClosed` runs if the hub closes first. */
  subscribe(listener: (record: NodeEventRecord) => void, after: string | undefined, onClosed: () => void): NodeEventsSubscription | undefined;
  publish(type: NodeEventType, conversationId?: string): void;
  /** Look for changes now rather than on the next tick. */
  flush(): void;
  /** Read what only time changes now. */
  checkDerived(): Promise<void>;
  close(): void;
}

export interface NodeEventSources {
  services: NodeServices;
  /** What the person's own `GET` of a path answers now, or `undefined` when it cannot be read. */
  read: (path: string) => Promise<unknown>;
}

/** Stop noting writes, and drop what was noted: with nobody reading, the temporary table would only grow. */
function unwatchTables(db: Database): void {
  const triggers = db.prepare("SELECT name FROM temp.sqlite_schema WHERE type = 'trigger' AND name LIKE 'node_events_%'").all() as {
    name: string;
  }[];
  for (const { name } of triggers) db.exec(`DROP TRIGGER temp.${name}`);
  db.exec("DELETE FROM temp.node_changes");
}

function watchTables(db: Database): void {
  db.exec("CREATE TEMP TABLE IF NOT EXISTS node_changes (topic TEXT NOT NULL, ref TEXT)");
  const existing = new Set(
    (db.prepare("SELECT name FROM main.sqlite_schema WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name),
  );
  for (const [table, topics] of Object.entries(TABLES)) {
    if (!existing.has(table)) continue;
    const scoped = (db.prepare(`PRAGMA main.table_info(${table})`).all() as { name: string }[]).some((column) => column.name === "conversation_id");
    for (const [verb, row] of [["INSERT", "NEW"], ["UPDATE", "NEW"], ["DELETE", "OLD"]] as const) {
      const notes = topics.map((topic) =>
        `INSERT INTO node_changes (topic, ref) VALUES ('${topic}', ${scoped && topic === "conversation.updated" ? `${row}.conversation_id` : "NULL"});`,
      );
      db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS node_events_${table}_${verb.toLowerCase()}
        AFTER ${verb} ON main.${table} BEGIN ${notes.join(" ")} END`);
    }
  }
}

export function createNodeEventHub(sources: NodeEventSources): NodeEventHub {
  const { services } = sources;
  const { db } = services.runtime;
  const boot = randomUUID().slice(0, 8);
  const kept: NodeEventRecord[] = [];
  const listeners = new Map<(record: NodeEventRecord) => void, () => void>();
  const seen = new Map<string, string>();
  let sequence = 0;
  let closed = false;
  let derivedRunning = false;

  // Writes are noted only while the hub looks (`wake`); the table itself is there for any `flush`.
  db.exec("CREATE TEMP TABLE IF NOT EXISTS node_changes (topic TEXT NOT NULL, ref TEXT)");
  const cursorAt = (at: number): string => `${boot}-${String(at)}`;

  const publish = (type: NodeEventType, conversationId?: string): void => {
    if (closed) return;
    sequence += 1;
    const record: NodeEventRecord = {
      cursor: cursorAt(sequence),
      event: { v: NODE_EVENTS_VERSION, type, ...(conversationId === undefined ? {} : { conversationId }) },
    };
    kept.push(record);
    if (kept.length > KEPT) kept.shift();
    for (const listener of listeners.keys()) listener(record);
  };

  /** Whether a value differs from the one last seen under a name. The first look only remembers it. */
  const moved = (name: string, value: unknown): boolean => {
    const next = JSON.stringify(value) ?? "";
    const before = seen.get(name);
    seen.set(name, next);
    return before !== undefined && before !== next;
  };

  const inMemory = (): void => {
    const running = [...(services.turnControl?.running() ?? [])].sort();
    const before = JSON.parse(seen.get("turns") ?? "null") as string[] | null;
    if (moved("turns", running)) {
      const then = new Set(before ?? []);
      const now = new Set(running);
      for (const id of [...running.filter((id) => !then.has(id)), ...(before ?? []).filter((id) => !now.has(id))]) {
        publish("conversation.updated", id);
      }
    }
    const work = {
      commands: listRunningCommands().map((command) => command.workId),
      terminals: services.terminals.list().map(({ driver: _driver, ...info }) => info),
    };
    if (moved("processes", work)) publish("work.changed");
    if (moved("model", services.model)) {
      publish("model.changed");
      publish("readiness.changed");
    }
    if (moved("services", services.serviceHost?.status().map((entry) => [entry.key, entry.state]))) publish("readiness.changed");
  };

  const flush = (): void => {
    if (closed || inTransaction(db)) return;
    const changes = db.prepare("SELECT DISTINCT topic, ref FROM temp.node_changes").all() as { topic: NodeEventType; ref: string | null }[];
    if (changes.length > 0) db.exec("DELETE FROM temp.node_changes");
    // A change that may concern any conversation makes naming the others pointless.
    const anyConversation = changes.some((change) => change.topic === "conversation.updated" && change.ref === null);
    for (const { topic, ref } of changes) {
      if (topic === "conversation.updated" && anyConversation && ref !== null) continue;
      publish(topic, ref ?? undefined);
    }
    inMemory();
  };

  const checkDerived = async (): Promise<void> => {
    if (closed || derivedRunning) return;
    derivedRunning = true;
    try {
      const [inbox, work, background] = await Promise.all([sources.read("/inbox"), sources.read("/work"), sources.read("/background-sessions")]);
      if (closed) return;
      // `readAt` is when it was read, which always moves.
      if (inbox !== undefined && moved("inbox", { ...(inbox as Record<string, unknown>), readAt: undefined })) publish("inbox.changed");
      const workMoved = work !== undefined && moved("work", work);
      const backgroundMoved = background !== undefined && moved("background", background);
      // Not `updatedAt`: a session being written to would otherwise count as a change every time.
      const sessions = services.piSessions.list().map(({ ref, title, active }) => [ref, title, active]);
      const sessionsMoved = moved("pi-sessions", sessions);
      if (workMoved || backgroundMoved || sessionsMoved) publish("work.changed");
    } finally {
      derivedRunning = false;
    }
  };

  // Both look only while somebody listens. A change made with no listener is caught up by the reconnecting client,
  // which is told to read everything again (`resumed: false`).
  let tick: ReturnType<typeof setInterval> | undefined;
  let slow: ReturnType<typeof setInterval> | undefined;
  const sleep = (): void => {
    if (tick === undefined) return;
    unwatchTables(db);
    clearInterval(tick);
    clearInterval(slow);
    tick = undefined;
    slow = undefined;
  };
  const guarded = (look: () => void | Promise<void>): (() => void) => () => {
    void Promise.resolve()
      .then(look)
      .catch((cause: unknown) => {
        process.stderr.write(`node events could not be read: ${cause instanceof Error ? cause.message : String(cause)}\n`);
      });
  };
  /** Whether a cursor from before the hub last slept can still be trusted: nothing was published unseen. */
  let oldestTrusted = 0;
  const wake = (): void => {
    if (tick !== undefined) return;
    // What changed while nothing listened was not numbered, so no earlier cursor covers it.
    watchTables(db);
    seen.clear();
    sequence += 1;
    oldestTrusted = sequence;
    kept.length = 0;
    inMemory();
    tick = setInterval(guarded(flush), TICK_MS);
    slow = setInterval(guarded(checkDerived), DERIVED_MS);
    tick.unref?.();
    slow.unref?.();
    guarded(checkDerived)();
  };

  /** How long the hub keeps looking after the last stream left, so a reconnect can be told exactly what it missed. */
  let linger: ReturnType<typeof setTimeout> | undefined;

  return {
    subscribe(listener, after, onClosed) {
      if (closed || listeners.size >= MAX_NODE_EVENT_STREAMS) return undefined;
      clearTimeout(linger);
      wake();
      flush();
      const [from, number] = (after ?? "").split("-");
      const at = Number(number);
      const oldest = kept[0] === undefined ? sequence : Number(kept[0].cursor.split("-")[1]) - 1;
      const resumed = from === boot && Number.isInteger(at) && at >= oldestTrusted && at >= oldest && at <= sequence;
      const missed = resumed ? kept.filter((record) => Number(record.cursor.split("-")[1]) > at) : [];
      listeners.set(listener, onClosed);
      return {
        cursor: resumed ? (after ?? cursorAt(sequence)) : cursorAt(sequence),
        resumed,
        missed,
        unsubscribe: () => {
          if (!listeners.delete(listener) || listeners.size > 0 || closed) return;
          linger = setTimeout(sleep, LINGER_MS);
          linger.unref?.();
        },
      };
    },
    publish,
    flush,
    checkDerived,
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(linger);
      sleep();
      for (const onClosed of [...listeners.values()]) onClosed();
      listeners.clear();
    },
  };
}

const LINGER_MS = 60_000;

// Keyed by the runtime, which every narrower view of the services shares.
const HUBS = new WeakMap<NodeServices["runtime"], NodeEventHub>();

/** The node's hub, made the first time a stream asks for it. */
export function nodeEventHub(sources: NodeEventSources): NodeEventHub {
  let hub = HUBS.get(sources.services.runtime);
  if (hub === undefined) {
    hub = createNodeEventHub(sources);
    HUBS.set(sources.services.runtime, hub);
  }
  return hub;
}

/** Tell open streams of a change no write or comparison would show. Nothing when no stream was ever opened. */
export function publishNodeEvent(services: Pick<NodeServices, "runtime">, type: NodeEventType): void {
  HUBS.get(services.runtime)?.publish(type);
}

/** End every stream, so the server can close. */
export function closeNodeEvents(services: Pick<NodeServices, "runtime">): void {
  HUBS.get(services.runtime)?.close();
}
