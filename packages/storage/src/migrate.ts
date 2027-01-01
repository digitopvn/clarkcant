import type { Database } from "./db.ts";
import { transaction } from "./db.ts";

/**
 * Schema migrations.
 *
 * Migrations are numbered, forward-only, and applied inside a transaction each.
 * The schema version lives in SQLite's own `user_version` pragma rather than a
 * metadata table, so a half-created metadata table can never be the reason a
 * database cannot be opened.
 *
 * Irreversibility is tracked explicitly: `reversible: false` migrations are the
 * ones that cannot be undone by restoring an older binary, and the operations
 * guide requires that distinction before an upgrade is attempted
 * (docs/distributed-runtime.md §11). The last such step a database has been
 * through is written into the database itself (`oldestBuildFor`), because the
 * older build that opens it later cannot know what a newer one did.
 */

export interface Migration {
  version: number;
  name: string;
  /**
   * Whether a build that has never heard of this step may still open the database after it, use it, and hand it back to
   * a newer build with nothing lost or untrue. A step that only adds what such a build never reads is reversible, as is a
   * table made again that still takes every row it writes. A step is not when the older build would write what the
   * new table refuses, or would change something the new tables also have to follow.
   */
  reversible: boolean;
  up: (db: Database) => void;
}

/**
 * Ordering matters and is asserted at load time: a duplicate or out-of-order
 * version would otherwise apply migrations in an arbitrary sequence.
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "principals-nodes-grants",
    reversible: true,
    up: (db) => {
      db.exec(`
        CREATE TABLE nodes (
          node_id           TEXT PRIMARY KEY,
          label             TEXT NOT NULL,
          public_key        TEXT,
          fingerprint       TEXT,
          created_at        TEXT NOT NULL,
          revoked_at        TEXT
        );

        CREATE TABLE principals (
          principal_id      TEXT PRIMARY KEY,
          kind              TEXT NOT NULL,
          node_id           TEXT NOT NULL REFERENCES nodes(node_id),
          display_name      TEXT,
          created_at        TEXT NOT NULL
        );

        -- Grants are stored as validated JSON documents: the shape is owned by
        -- packages/contracts and validating here would duplicate it. What the
        -- database enforces is identity and the fields looked up on every call.
        CREATE TABLE grants (
          grant_id          TEXT PRIMARY KEY,
          owner_principal_id TEXT NOT NULL,
          sender_node_id    TEXT NOT NULL,
          receiver_node_id  TEXT NOT NULL,
          document          TEXT NOT NULL,
          expires_at        TEXT NOT NULL,
          revoked_at        TEXT,
          created_at        TEXT NOT NULL
        );
        CREATE INDEX idx_grants_pair ON grants(sender_node_id, receiver_node_id);
        CREATE INDEX idx_grants_expiry ON grants(expires_at);
      `);
    },
  },
  {
    version: 2,
    name: "commands-events-outbox-inbox",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- Durable idempotency. A resent command with the same key returns the
        -- outcome already recorded here instead of creating a second task (T01).
        CREATE TABLE commands (
          command_id        TEXT PRIMARY KEY,
          idempotency_key   TEXT NOT NULL,
          payload_digest    TEXT NOT NULL,
          kind              TEXT NOT NULL,
          conversation_id   TEXT,
          task_id           TEXT,
          accepted_sequence INTEGER NOT NULL,
          ack               TEXT NOT NULL,
          received_at       TEXT NOT NULL
        );
        CREATE UNIQUE INDEX idx_commands_idempotency ON commands(idempotency_key);

        -- The node's own event log. source_sequence is monotonic per stream and
        -- is what a reconnecting client replays from (envelope.ts cursor).
        CREATE TABLE events (
          event_id          TEXT PRIMARY KEY,
          source_node_id    TEXT NOT NULL,
          stream            TEXT NOT NULL,
          source_sequence   INTEGER NOT NULL,
          kind              TEXT NOT NULL,
          conversation_id   TEXT,
          task_id           TEXT,
          run_id            TEXT,
          document          TEXT NOT NULL,
          occurred_at       TEXT NOT NULL
        );
        CREATE UNIQUE INDEX idx_events_stream_sequence
          ON events(source_node_id, stream, source_sequence);
        CREATE INDEX idx_events_conversation ON events(conversation_id, source_sequence);
        CREATE INDEX idx_events_task ON events(task_id, source_sequence);

        -- Intent recorded before transmission. A row leaving this table means the
        -- peer acknowledged; it is not deleted on send, because a lost
        -- acknowledgement must not erase the fact that we tried.
        CREATE TABLE outbox (
          message_id        TEXT PRIMARY KEY,
          peer_node_id      TEXT NOT NULL,
          correlation_id    TEXT NOT NULL,
          document          TEXT NOT NULL,
          attempts          INTEGER NOT NULL DEFAULT 0,
          last_attempt_at   TEXT,
          acknowledged_at   TEXT,
          created_at        TEXT NOT NULL
        );
        CREATE INDEX idx_outbox_pending ON outbox(peer_node_id, acknowledged_at);

        -- At-least-once delivery means replays are normal. The primary key is the
        -- dedup identity, so a replay is an insert conflict rather than a second
        -- accepted instruction.
        CREATE TABLE inbox (
          dedup_key         TEXT PRIMARY KEY,
          peer_node_id      TEXT NOT NULL,
          source_sequence   INTEGER NOT NULL,
          message_id        TEXT NOT NULL,
          kind              TEXT NOT NULL,
          document          TEXT NOT NULL,
          response          TEXT,
          received_at       TEXT NOT NULL
        );
        CREATE INDEX idx_inbox_peer_sequence ON inbox(peer_node_id, source_sequence);

        -- Highest contiguous sequence seen per peer, for gap detection (T03).
        CREATE TABLE peer_cursors (
          peer_node_id      TEXT PRIMARY KEY,
          last_sequence     INTEGER NOT NULL,
          updated_at        TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 3,
    name: "tasks-runs-effects",
    reversible: true,
    up: (db) => {
      db.exec(`
        CREATE TABLE conversations (
          conversation_id   TEXT PRIMARY KEY,
          title             TEXT,
          home_node_id      TEXT NOT NULL,
          created_at        TEXT NOT NULL,
          updated_at        TEXT NOT NULL
        );

        -- One home authority per conversation. The unique index on
        -- (conversation_id) in conversation_authority is what makes a second
        -- authority a database error rather than a race (T04).
        CREATE TABLE conversation_authority (
          conversation_id   TEXT PRIMARY KEY REFERENCES conversations(conversation_id),
          home_node_id      TEXT NOT NULL,
          claimed_at        TEXT NOT NULL
        );

        CREATE TABLE tasks (
          task_id           TEXT PRIMARY KEY,
          conversation_id   TEXT NOT NULL REFERENCES conversations(conversation_id),
          home_node_id      TEXT NOT NULL,
          execution_node_id TEXT,
          state             TEXT NOT NULL,
          disposition       TEXT NOT NULL,
          revision          INTEGER NOT NULL,
          goal              TEXT NOT NULL,
          parked_reason     TEXT,
          waiting_capability_ref TEXT,
          waiting_install_plan_id TEXT,
          active_run_id     TEXT,
          budget            TEXT,
          created_at        TEXT NOT NULL,
          updated_at        TEXT NOT NULL
        );
        CREATE INDEX idx_tasks_conversation ON tasks(conversation_id, updated_at);
        CREATE INDEX idx_tasks_state ON tasks(state);

        CREATE TABLE runs (
          run_id            TEXT PRIMARY KEY,
          task_id           TEXT NOT NULL REFERENCES tasks(task_id),
          task_revision     INTEGER NOT NULL,
          execution_node_id TEXT NOT NULL,
          lease_epoch       INTEGER NOT NULL,
          replaces_run_id   TEXT,
          started_at        TEXT NOT NULL,
          ended_at          TEXT,
          document          TEXT NOT NULL
        );
        CREATE INDEX idx_runs_task ON runs(task_id, started_at);

        CREATE TABLE evidence (
          evidence_id       TEXT PRIMARY KEY,
          -- Nullable: evidence can be recorded for a task whose run has not been
          -- assigned yet, and forcing a placeholder run id would violate the FK.
          run_id            TEXT REFERENCES runs(run_id),
          kind              TEXT NOT NULL,
          verdict           TEXT NOT NULL,
          summary           TEXT NOT NULL,
          ref               TEXT,
          digest            TEXT,
          observed_at       TEXT NOT NULL
        );
        CREATE INDEX idx_evidence_run ON evidence(run_id);

        -- The effect ledger. 'unknown' is a resting state: a submit whose outcome
        -- was never observed stays here until reconciliation resolves it, and
        -- mayRetrySubmit() refuses to re-send it (T05).
        CREATE TABLE effects (
          effect_id         TEXT PRIMARY KEY,
          task_id           TEXT NOT NULL REFERENCES tasks(task_id),
          run_id            TEXT,
          executor_node_id  TEXT NOT NULL,
          category          TEXT NOT NULL,
          capability_ref    TEXT NOT NULL,
          external_idempotency_key TEXT,
          external_supports_dedup INTEGER NOT NULL,
          state             TEXT NOT NULL,
          intent            TEXT NOT NULL,
          operation_digest  TEXT NOT NULL,
          prepared_at       TEXT NOT NULL,
          submitted_at      TEXT,
          settled_at        TEXT,
          resolution        TEXT,
          reconciliation_evidence TEXT,
          submit_attempts   INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX idx_effects_task ON effects(task_id);
        CREATE INDEX idx_effects_unsettled ON effects(state)
          WHERE state IN ('prepared','submitted','unknown');

        CREATE TABLE approvals (
          approval_id       TEXT PRIMARY KEY,
          task_id           TEXT,
          effect_id         TEXT,
          operation_digest  TEXT NOT NULL,
          operation_description TEXT NOT NULL,
          effect_category   TEXT NOT NULL,
          target_node_id    TEXT,
          account           TEXT,
          decider           TEXT NOT NULL,
          decision          TEXT NOT NULL,
          requested_at      TEXT NOT NULL,
          expires_at        TEXT NOT NULL,
          decided_at        TEXT
        );
        CREATE INDEX idx_approvals_pending ON approvals(decision, expires_at);

        CREATE TABLE leases (
          lease_id          TEXT PRIMARY KEY,
          resource_node_id  TEXT NOT NULL,
          resource_id       TEXT NOT NULL,
          resource_kind     TEXT NOT NULL,
          holder_run_id     TEXT,
          holder_task_id    TEXT,
          epoch             INTEGER NOT NULL,
          acquired_at       TEXT NOT NULL,
          expires_at        TEXT NOT NULL,
          released_at       TEXT
        );
        -- A resource has at most one live lease. Partial unique index on the
        -- unreleased rows is what actually enforces one writer per resource (T14).
        CREATE UNIQUE INDEX idx_leases_live
          ON leases(resource_node_id, resource_id, resource_kind)
          WHERE released_at IS NULL;
      `);
    },
  },
  {
    version: 4,
    name: "packages-connections-widgets",
    reversible: true,
    up: (db) => {
      db.exec(`
        CREATE TABLE install_plans (
          plan_id           TEXT PRIMARY KEY,
          requirement_key   TEXT NOT NULL,
          owner_principal_id TEXT NOT NULL,
          target_node_id    TEXT NOT NULL,
          candidate         TEXT NOT NULL,
          plan_digest       TEXT NOT NULL,
          document          TEXT NOT NULL,
          state             TEXT NOT NULL,
          consented_digest  TEXT,
          consented_at      TEXT,
          created_at        TEXT NOT NULL,
          expires_at        TEXT NOT NULL
        );
        -- One live plan per (requirement, node): two tasks needing the same pack
        -- join one plan instead of racing to install it twice (T20).
        CREATE UNIQUE INDEX idx_install_plans_active_requirement
          ON install_plans(requirement_key, target_node_id)
          WHERE state NOT IN ('declined','failed','cancelled');

        CREATE TABLE package_generations (
          generation_id     TEXT PRIMARY KEY,
          package_id        TEXT NOT NULL,
          version           TEXT NOT NULL,
          digest            TEXT NOT NULL,
          node_id           TEXT NOT NULL,
          code_generation   TEXT NOT NULL,
          activated_at      TEXT NOT NULL,
          superseded_at     TEXT,
          document          TEXT NOT NULL
        );
        CREATE UNIQUE INDEX idx_generation_active
          ON package_generations(package_id, node_id)
          WHERE superseded_at IS NULL;

        CREATE TABLE capabilities (
          capability_ref    TEXT NOT NULL,
          execution_node_id TEXT NOT NULL,
          package_generation TEXT,
          readiness         TEXT NOT NULL,
          effect_category   TEXT NOT NULL,
          summary           TEXT NOT NULL,
          document          TEXT NOT NULL,
          updated_at        TEXT NOT NULL,
          PRIMARY KEY (capability_ref, execution_node_id)
        );

        -- Connections own credentials on exactly one node. credential_node_id is
        -- part of the row so a remote task can be routed to the right place
        -- rather than the token being copied (T71).
        CREATE TABLE connections (
          connection_id     TEXT PRIMARY KEY,
          provider          TEXT NOT NULL,
          credential_node_id TEXT NOT NULL,
          account_id        TEXT,
          status            TEXT NOT NULL,
          granted_scopes    TEXT NOT NULL,
          missing_scopes    TEXT NOT NULL,
          last_probe_at     TEXT,
          last_probe_result TEXT,
          document          TEXT NOT NULL,
          created_at        TEXT NOT NULL,
          updated_at        TEXT NOT NULL
        );
        CREATE INDEX idx_connections_provider ON connections(provider, credential_node_id);

        CREATE TABLE auth_transactions (
          transaction_id    TEXT PRIMARY KEY,
          connection_id     TEXT NOT NULL,
          flow              TEXT NOT NULL,
          state_nonce       TEXT NOT NULL,
          code_verifier     TEXT NOT NULL,
          redirect_uri      TEXT NOT NULL,
          state             TEXT NOT NULL,
          created_at        TEXT NOT NULL,
          expires_at        TEXT NOT NULL,
          completed_at      TEXT
        );

        CREATE TABLE widget_instances (
          instance_id       TEXT PRIMARY KEY,
          definition_id     TEXT NOT NULL,
          definition_version TEXT NOT NULL,
          package_digest    TEXT NOT NULL,
          owner_node_id     TEXT NOT NULL,
          owner_principal_id TEXT NOT NULL,
          revision          INTEGER NOT NULL,
          presentation_revision INTEGER NOT NULL,
          data_revision     INTEGER NOT NULL,
          action_binding_revision INTEGER NOT NULL,
          lifecycle         TEXT NOT NULL,
          document          TEXT NOT NULL,
          updated_at        TEXT NOT NULL
        );

        CREATE TABLE widget_snapshots (
          snapshot_id       TEXT PRIMARY KEY,
          instance_id       TEXT,
          message_id        TEXT NOT NULL,
          captured_revision INTEGER NOT NULL,
          captured_at       TEXT NOT NULL,
          stale             INTEGER NOT NULL,
          document          TEXT NOT NULL
        );
        CREATE INDEX idx_snapshots_message ON widget_snapshots(message_id);

        -- Pin points at the logical instance. Pin and inline view share it, so
        -- there is one live media owner rather than two (T47, T48).
        CREATE TABLE pins (
          pin_id            TEXT PRIMARY KEY,
          conversation_id   TEXT NOT NULL REFERENCES conversations(conversation_id),
          instance_id       TEXT NOT NULL REFERENCES widget_instances(instance_id),
          display_mode      TEXT NOT NULL,
          position          INTEGER NOT NULL,
          refresh_policy    TEXT NOT NULL,
          background_grant_id TEXT,
          created_at        TEXT NOT NULL
        );
        CREATE INDEX idx_pins_conversation ON pins(conversation_id, position);

        CREATE TABLE action_bindings (
          action_binding_id TEXT PRIMARY KEY,
          instance_id       TEXT NOT NULL REFERENCES widget_instances(instance_id),
          definition_id     TEXT NOT NULL,
          package_generation TEXT NOT NULL,
          binding_digest    TEXT NOT NULL,
          effect_category   TEXT NOT NULL,
          requires_approval INTEGER NOT NULL,
          document          TEXT NOT NULL,
          created_at        TEXT NOT NULL
        );
        CREATE INDEX idx_bindings_instance ON action_bindings(instance_id);

        -- Client-supplied invocation ids: a double click inserts once, so the
        -- second attempt sees the recorded outcome (T43).
        CREATE TABLE action_invocations (
          invocation_id     TEXT PRIMARY KEY,
          action_binding_id TEXT NOT NULL,
          instance_id       TEXT NOT NULL,
          outcome           TEXT NOT NULL,
          recorded_at       TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 5,
    name: "messages-artifacts-preferences",
    reversible: true,
    up: (db) => {
      db.exec(`
        CREATE TABLE messages (
          message_id        TEXT PRIMARY KEY,
          conversation_id   TEXT NOT NULL REFERENCES conversations(conversation_id),
          role              TEXT NOT NULL,
          author_node_id    TEXT NOT NULL,
          task_id           TEXT,
          delivery          TEXT NOT NULL,
          document          TEXT NOT NULL,
          sequence          INTEGER NOT NULL,
          created_at        TEXT NOT NULL
        );
        CREATE INDEX idx_messages_conversation ON messages(conversation_id, sequence);

        CREATE TABLE artifacts (
          artifact_id       TEXT PRIMARY KEY,
          digest            TEXT NOT NULL,
          size_bytes        INTEGER NOT NULL,
          mime_type         TEXT NOT NULL,
          classification    TEXT NOT NULL,
          origin_node_id    TEXT NOT NULL,
          blob_path         TEXT,
          created_at        TEXT NOT NULL,
          expires_at        TEXT
        );
        CREATE INDEX idx_artifacts_expiry ON artifacts(expires_at);

        CREATE TABLE datasets (
          dataset_id        TEXT PRIMARY KEY,
          origin_node_id    TEXT NOT NULL,
          row_count         INTEGER NOT NULL,
          freshness         TEXT NOT NULL,
          updated_at        TEXT NOT NULL,
          document          TEXT NOT NULL
        );

        CREATE TABLE leases_epochs (
          resource_node_id  TEXT NOT NULL,
          resource_id       TEXT NOT NULL,
          current_epoch     INTEGER NOT NULL,
          updated_at        TEXT NOT NULL,
          PRIMARY KEY (resource_node_id, resource_id)
        );

        CREATE TABLE preferences (
          principal_id      TEXT NOT NULL,
          key               TEXT NOT NULL,
          value             TEXT NOT NULL,
          scope             TEXT NOT NULL,
          source            TEXT NOT NULL,
          revision          INTEGER NOT NULL,
          previous_value    TEXT,
          created_at        TEXT NOT NULL,
          PRIMARY KEY (principal_id, key, scope)
        );

        CREATE TABLE onboarding_checkpoints (
          principal_id      TEXT NOT NULL,
          node_id           TEXT NOT NULL,
          recipe_id         TEXT NOT NULL,
          step_id           TEXT NOT NULL,
          status            TEXT NOT NULL,
          context           TEXT,
          updated_at        TEXT NOT NULL,
          PRIMARY KEY (principal_id, node_id, recipe_id, step_id)
        );

        CREATE TABLE automation_targets (
          target_id         TEXT PRIMARY KEY,
          node_id           TEXT NOT NULL,
          kind              TEXT NOT NULL,
          resource_version  TEXT NOT NULL,
          session_id        TEXT NOT NULL,
          lease_id          TEXT,
          document          TEXT NOT NULL,
          updated_at        TEXT NOT NULL
        );

        CREATE TABLE usage_counters (
          node_id           TEXT NOT NULL,
          scope_key         TEXT NOT NULL,
          window_start      TEXT NOT NULL,
          runs              INTEGER NOT NULL DEFAULT 0,
          tokens            INTEGER NOT NULL DEFAULT 0,
          artifact_bytes    INTEGER NOT NULL DEFAULT 0,
          wall_clock_ms     INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (node_id, scope_key, window_start)
        );

        CREATE TABLE emergency_stops (
          node_id           TEXT PRIMARY KEY,
          scope             TEXT NOT NULL,
          requested_at      TEXT NOT NULL,
          reason            TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 6,
    name: "voice-sessions",
    reversible: true,
    up: (db) => {
      db.exec(`
        CREATE TABLE voice_sessions (
          voice_session_id  TEXT PRIMARY KEY,
          node_id           TEXT NOT NULL,
          principal_id      TEXT NOT NULL,
          state             TEXT NOT NULL,
          provider          TEXT NOT NULL,
          media_focus       TEXT NOT NULL,
          started_at        TEXT NOT NULL,
          ended_at          TEXT,
          document          TEXT NOT NULL
        );
        CREATE INDEX idx_voice_sessions_node ON voice_sessions(node_id, started_at);
      `);
    },
  },
  {
    version: 7,
    name: "widget-live-owners",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- One live owner per widget instance. Mounting an instance inline and
        -- pinned at once must not create two live owners, because that would mean
        -- two audio elements or two call sessions for one logical widget (T47).
        CREATE TABLE widget_live_owners (
          instance_id       TEXT PRIMARY KEY REFERENCES widget_instances(instance_id),
          owner_token       TEXT NOT NULL,
          owner_surface     TEXT NOT NULL,
          claimed_at        TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 8,
    name: "widget-state",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- Per-instance widget state, which is also where an unsaved draft lives.
        --
        -- state_revision is the value the editor last read, so an autosave that
        -- was composed against older content is refused rather than overwriting
        -- newer content (T46). Keeping the draft in the same row as the committed
        -- state is what lets a refused save preserve the draft instead of losing
        -- it: a conflict clears nothing.
        CREATE TABLE widget_state (
          instance_id       TEXT PRIMARY KEY REFERENCES widget_instances(instance_id),
          state_version     INTEGER NOT NULL,
          state_revision    INTEGER NOT NULL,
          document          TEXT NOT NULL,
          draft             TEXT,
          draft_revision    INTEGER,
          draft_editor      TEXT,
          draft_saved_at    TEXT,
          updated_at        TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 9,
    name: "conditional-documents",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- A document read from somewhere else, held with the version marker the source gave
        -- us. The draft column is the same idea as widget_state's: a write composed against a
        -- version that has since moved is refused, and the caller's text is kept so the refusal
        -- is recoverable rather than destructive (T37).
        CREATE TABLE conditional_documents (
          document_id       TEXT PRIMARY KEY,
          etag              TEXT NOT NULL,
          revision          INTEGER NOT NULL,
          body              TEXT NOT NULL,
          draft             TEXT
        );
      `);
    },
  },
  {
    version: 10,
    name: "composed-surfaces-bundles-calendar",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- The compiled layout document for a composed surface. Held separately from
        -- widget_instances.props because it is a document with its own lifecycle: it is written
        -- once by the pure compiler and read back verbatim, never patched in place.
        CREATE TABLE surface_compositions (
          composition_id     TEXT PRIMARY KEY,
          instance_id        TEXT NOT NULL REFERENCES widget_instances(instance_id),
          owner_principal_id TEXT NOT NULL,
          message_id         TEXT NOT NULL,
          conversation_id    TEXT NOT NULL,
          template_id        TEXT NOT NULL,
          template_version   TEXT NOT NULL,
          catalog_digest     TEXT NOT NULL,
          section_count      INTEGER NOT NULL,
          document           TEXT NOT NULL,
          created_at         TEXT NOT NULL
        );
        CREATE INDEX idx_compositions_instance ON surface_compositions(instance_id);
        CREATE INDEX idx_compositions_owner ON surface_compositions(owner_principal_id, created_at);

        -- The materialised snapshot. Immutable: nothing updates the document column, and the
        -- only mutation the schema permits is recording that the data was deleted, which turns
        -- the bundle into a tombstone instead of quietly resurrecting deleted values through
        -- the live source.
        CREATE TABLE presentation_bundles (
          bundle_id          TEXT PRIMARY KEY,
          snapshot_id        TEXT NOT NULL REFERENCES widget_snapshots(snapshot_id),
          message_id         TEXT NOT NULL,
          instance_id        TEXT NOT NULL,
          owner_principal_id TEXT NOT NULL,
          byte_size          INTEGER NOT NULL,
          deleted_at         TEXT,
          tombstone_reason   TEXT,
          document           TEXT NOT NULL,
          created_at         TEXT NOT NULL
        );
        CREATE INDEX idx_bundles_snapshot ON presentation_bundles(snapshot_id);
        CREATE INDEX idx_bundles_message ON presentation_bundles(message_id);
        CREATE INDEX idx_bundles_owner ON presentation_bundles(owner_principal_id, created_at);

        -- Local calendar events. User-entered only: nothing here is synced from a provider, and
        -- there is no producer column that would let a task invent a due date and have it look
        -- like something the user wrote.
        CREATE TABLE calendar_events (
          event_id           TEXT PRIMARY KEY,
          owner_principal_id TEXT NOT NULL,
          node_id            TEXT NOT NULL,
          title              TEXT NOT NULL,
          starts_at          TEXT NOT NULL,
          ends_at            TEXT NOT NULL,
          timezone           TEXT NOT NULL,
          local_date         TEXT NOT NULL,
          document           TEXT NOT NULL,
          created_at         TEXT NOT NULL,
          updated_at         TEXT NOT NULL,
          deleted_at         TEXT
        );
        CREATE INDEX idx_calendar_owner_range
          ON calendar_events(owner_principal_id, starts_at) WHERE deleted_at IS NULL;

        -- Imported images. The bytes live in the blob store; this row is the authorization and
        -- validation record, which is why the principal is on it rather than inferred from the
        -- artifact id.
        CREATE TABLE local_images (
          image_id           TEXT PRIMARY KEY,
          owner_principal_id TEXT NOT NULL,
          node_id            TEXT NOT NULL,
          artifact_id        TEXT NOT NULL,
          mime_type          TEXT NOT NULL,
          byte_size          INTEGER NOT NULL,
          width              INTEGER,
          height             INTEGER,
          digest             TEXT NOT NULL,
          alt_text           TEXT NOT NULL,
          blob_path          TEXT NOT NULL,
          created_at         TEXT NOT NULL,
          deleted_at         TEXT
        );
        CREATE INDEX idx_images_owner ON local_images(owner_principal_id, created_at);

        -- A live-owner claim without an expiry is an orphan waiting to happen: a tab that is
        -- killed never sends its release, and the instance would then be locked forever. The
        -- column is nullable so rows written before it exist stay readable, and a claim with no
        -- expiry is treated as stale once it is older than the lease window.
        ALTER TABLE widget_live_owners ADD COLUMN lease_expires_at TEXT;
      `);
    },
  },
  {
    version: 11,
    name: "dataset-principal-scope",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- Datasets the node registered for itself (the sample) are node-scoped and leave this NULL.
        -- A dataset derived for one person's composed surface names them, so a reference that leaks
        -- into another principal's page resolves to nothing rather than to someone else's rows.
        ALTER TABLE datasets ADD COLUMN owner_principal_id TEXT;
        CREATE INDEX idx_datasets_owner ON datasets(owner_principal_id, updated_at);
      `);
    },
  },
  {
    version: 12,
    name: "session-files",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- The worker's own JSONL transcript, indexed so it can be read back after a restart and
        -- ingested into the history index in bounded batches.
        --
        -- Two sources of history are deliberate: the messages table is what the conversation
        -- showed, and this is what the worker actually did — tool calls, reasoning, summaries.
        -- Neither is derived from the other, and there is no synchronisation between them.
        CREATE TABLE session_files (
          session_id        TEXT PRIMARY KEY,
          node_id           TEXT NOT NULL,
          principal_id      TEXT NOT NULL,
          task_id           TEXT,
          conversation_id   TEXT,
          path              TEXT NOT NULL,
          byte_size         INTEGER NOT NULL DEFAULT 0,
          -- Byte offset already ingested, so a restart resumes rather than reindexing the file.
          ingest_cursor     INTEGER NOT NULL DEFAULT 0,
          last_ingested_at  TEXT,
          created_at        TEXT NOT NULL,
          updated_at        TEXT NOT NULL
        );
        CREATE INDEX idx_session_files_principal ON session_files(principal_id, created_at);
        CREATE INDEX idx_session_files_task ON session_files(task_id);
      `);
    },
  },
  {
    version: 13,
    name: "history-fts",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- Lexical retrieval over everything the node can search: what the conversation showed, and
        -- what a worker actually did.
        --
        -- One table with a source column rather than two indexes, because the two are ranked
        -- against each other and merged; keeping them apart would mean merging after ranking, which
        -- is not the same result.
        --
        -- remove_diacritics 2 is what makes Vietnamese searchable at all: a query typed without
        -- tone marks matches text written with them, in both directions.
        CREATE VIRTUAL TABLE history_fts USING fts5(
          text,
          source UNINDEXED,
          ref UNINDEXED,
          conversation_id UNINDEXED,
          task_id UNINDEXED,
          principal_id UNINDEXED,
          created_at UNINDEXED,
          tokenize = 'unicode61 remove_diacritics 2'
        );

        -- Deletion is a trigger because a deleted message must not stay searchable, and the write
        -- path that removes a message is not the one that indexes it. Insertion is explicit: the
        -- text is extracted from a JSON document in TypeScript, where it is testable.
        CREATE TRIGGER messages_history_delete AFTER DELETE ON messages BEGIN
          DELETE FROM history_fts WHERE source = 'message' AND ref = OLD.message_id;
        END;
      `);
    },
  },
  {
    version: 14,
    name: "project-index",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- What is on this machine and where, so "add a skill for the agentkit project" can find the
        -- directory without the user typing a path.
        --
        -- Metadata only: the scan records markers, a name and a modification time. Nothing here is
        -- file content, which is what makes an index over a home directory defensible.
        CREATE TABLE project_index (
          project_id    TEXT PRIMARY KEY,
          node_id       TEXT NOT NULL,
          path          TEXT NOT NULL,
          name          TEXT NOT NULL,
          -- Names the user or an agent has used for it. A JSON array of strings.
          aliases       TEXT NOT NULL DEFAULT '[]',
          git_remote    TEXT,
          -- Markers that made this a project, as a JSON array: .git, package.json, .obsidian, …
          markers       TEXT NOT NULL DEFAULT '[]',
          kind          TEXT NOT NULL,
          -- Directory mtime, which is what incremental refresh compares.
          mtime         INTEGER NOT NULL,
          last_used_at  TEXT,
          indexed_at    TEXT NOT NULL
        );
        CREATE UNIQUE INDEX idx_project_path ON project_index(node_id, path);
        CREATE INDEX idx_project_kind ON project_index(node_id, kind);
        CREATE INDEX idx_project_used ON project_index(last_used_at);

        -- Matching by name is a search, not a scan: a home directory holds hundreds of
        -- directories, and a substring scan on every keystroke is the wrong shape for it.
        CREATE VIRTUAL TABLE project_fts USING fts5(
          name,
          aliases,
          path,
          kind UNINDEXED,
          project_id UNINDEXED,
          tokenize = 'unicode61 remove_diacritics 2'
        );
      `);
    },
  },
  {
    version: 15,
    name: "history-embeddings",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- Which history rows have a vector, and which model produced it.
        --
        -- Separate from the vector table itself because the vector table cannot exist without a
        -- loadable extension, and a migration runs whether or not sqlite-vec is installed on this
        -- machine. This half is plain SQL: it always applies, so an upgrade never depends on an
        -- optional dependency being present.
        CREATE TABLE history_embeddings_meta (
          source        TEXT NOT NULL,
          ref           TEXT NOT NULL,
          principal_id  TEXT NOT NULL,
          model         TEXT NOT NULL,
          dims          INTEGER NOT NULL,
          -- Digest of the model artifact, so a silent model swap is detectable.
          digest        TEXT NOT NULL,
          -- The rowid in the vec0 table. Recorded here because vec0 assigns it, and a mapping kept
          -- only inside the extension is a mapping that cannot be rebuilt or audited.
          vec_rowid     INTEGER NOT NULL,
          created_at    TEXT NOT NULL,
          PRIMARY KEY (source, ref)
        );
        CREATE INDEX idx_embedding_model ON history_embeddings_meta(model, dims);
        CREATE INDEX idx_embedding_vec ON history_embeddings_meta(vec_rowid);
      `);
    },
  },
  {
    version: 16,
    name: "credentials",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- Secrets a person typed into the host, by name.
        --
        -- Named after what a credential is *for* rather than after a provider, because one provider can need
        -- two: a key for the assistant and a key for voice. The value is stored as given and is read only by
        -- the host when it calls that provider; no route returns it, no listing includes it, and no log line
        -- carries it.
        --
        -- At-rest encryption is not claimed here. The database sits in the node's own data directory, and
        -- encrypting with a key stored beside the ciphertext would be a promise this code cannot keep.
        CREATE TABLE credentials (
          principal_id  TEXT NOT NULL,
          name          TEXT NOT NULL,
          value         TEXT NOT NULL,
          updated_at    TEXT NOT NULL,
          PRIMARY KEY (principal_id, name)
        );
      `);
    },
  },
  {
    version: 17,
    name: "attachments",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- Files a person attached to a message.
        --
        -- The bytes live in the node's blob directory under a content-addressed name; this table is the
        -- record of which principal attached which file to which conversation, and it is what the quota
        -- is summed from. A row is a reference, never an authority: reading the bytes checks containment
        -- against the blob root first.
        --
        -- No ON DELETE CASCADE, deliberately. conversations has no cascade either and foreign_keys is ON,
        -- so deleting a conversation is a change that needs its own policy (what happens to a running
        -- task?) rather than something an attachments migration decides quietly. Removal is explicit,
        -- through releaseConversationAttachments.
        CREATE TABLE attachments (
          attachment_id   TEXT PRIMARY KEY,
          principal_id    TEXT NOT NULL,
          conversation_id TEXT NOT NULL,
          filename        TEXT NOT NULL,
          mime            TEXT NOT NULL,
          kind            TEXT NOT NULL,
          size_bytes      INTEGER NOT NULL,
          sha256          TEXT NOT NULL,
          blob_path       TEXT NOT NULL,
          created_at      TEXT NOT NULL
        );
        CREATE INDEX attachments_conversation ON attachments(conversation_id);
        CREATE INDEX attachments_principal ON attachments(principal_id);
      `);
    },
  },
  {
    version: 18,
    name: "memory-records",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- One thing the node remembered, and the conversation it was learned in.
        --
        -- Deleted for real rather than flagged: the Memory tab removes a row, and a soft-delete column
        -- would make every read remember to filter it out - which is one forgotten filter away from
        -- showing somebody something they had removed.
        --
        -- A row is a sentence the agent chose to keep, not a copy of the conversation, and the
        -- conversation it came from is kept by id so a person reading the list can tell what it was for.
        CREATE TABLE memory_records (
          memory_id TEXT PRIMARY KEY,
          principal_id TEXT NOT NULL,
          conversation_id TEXT NOT NULL,
          source_message_id TEXT,
          kind TEXT NOT NULL,
          scope TEXT NOT NULL,
          text TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX memory_records_principal ON memory_records(principal_id, created_at DESC);
      `);
    },
  },
  {
    version: 19,
    name: "secrets",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- What a secret is for, who may use it, and where the value actually lives.
        --
        -- Metadata only. The value stays in a backend — the node's own store today, a keychain or an external
        -- vault later — and this table is what lets the agent and the interface talk about a secret without ever
        -- holding one. That split is the whole point: the model may learn that "github_token" exists, what it is
        -- for, and which consumers are allowed to use it, and still has no way to read it.
        --
        -- backend_ref is opaque to callers: the node-store backend reads it as a credential name, a keychain
        -- backend would read it as a service path. Keeping it opaque here is what lets the backend change without
        -- a migration that rewrites rows.
        --
        -- allowed_consumers and injection_policy are JSON and text rather than joined tables because they are
        -- read whole, written whole, and small: a secret's consumer list is not something to query across.
        CREATE TABLE secrets (
          secret_id         TEXT PRIMARY KEY,
          principal_id      TEXT NOT NULL,
          node_id           TEXT,
          name              TEXT NOT NULL,
          description       TEXT NOT NULL DEFAULT '',
          kind              TEXT NOT NULL DEFAULT 'api-key',
          backend           TEXT NOT NULL DEFAULT 'node-store',
          backend_ref       TEXT NOT NULL,
          allowed_consumers TEXT NOT NULL DEFAULT '[]',
          injection_policy  TEXT NOT NULL DEFAULT 'tool-only',
          created_at        TEXT NOT NULL,
          updated_at        TEXT NOT NULL,
          last_used_at      TEXT,
          UNIQUE (principal_id, name)
        );
        CREATE INDEX idx_secrets_principal ON secrets(principal_id);
      `);
    },
  },
  {
    version: 20,
    name: "audit_log",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- What this node did, in order, in words.
        --
        -- Append-only by convention rather than by trigger: nothing in the codebase updates or deletes a row here,
        -- and the reason to keep it is the question asked after something surprising happened. A row says what was
        -- done and how it ended; it never holds a secret value, an argument dump or a transcript, because an audit
        -- trail that leaked is worse than the failure it was kept for.
        --
        -- Separate from the effect ledger, which tracks how far an external effect got. This is the human-readable
        -- record of what a person or an agent asked this node to do and what came of it.
        CREATE TABLE audit_log (
          audit_id     TEXT PRIMARY KEY,
          principal_id TEXT NOT NULL,
          node_id      TEXT,
          at           TEXT NOT NULL,
          kind         TEXT NOT NULL,
          summary      TEXT NOT NULL,
          outcome      TEXT NOT NULL,
          ref          TEXT
        );
        CREATE INDEX idx_audit_principal_at ON audit_log(principal_id, at);
      `);
    },
  },
  {
    // 21, not 19: main added this migration at the version this branch already uses for `secrets`, and the two are
    // kept — a schema version is the count of migrations, so the next free number is the honest one.
    version: 21,
    name: "peers-and-pairing",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- A single-use introduction between two nodes.
        --
        -- The invite is an introduction, not a credential: claiming it establishes only that two
        -- nodes know each other's identity. Nothing becomes reachable and no grant is created until
        -- a person confirms the pairing, which is a separate act on each side.
        --
        -- A claimed invite is kept rather than deleted, because "this invite was already used" and
        -- "this invite never existed" are different answers to a replay, and collapsing them would
        -- hide a stolen invite behind an ordinary 404.
        CREATE TABLE pair_invites (
          invite_id       TEXT PRIMARY KEY,
          issuer_node_id  TEXT NOT NULL,
          endpoint        TEXT NOT NULL,
          fingerprint     TEXT NOT NULL,
          created_at      TEXT NOT NULL,
          expires_at      TEXT NOT NULL,
          claimed_at      TEXT,
          claimed_by      TEXT
        );

        -- A node this one knows.
        --
        -- Recorded when a claim arrives, trusted only after a person confirms it: trusted_at null
        -- means the pairing is pending, and a pending peer is refused an envelope rather than having
        -- one queued for later.
        --
        -- token_hash is the sha256 of the token the peer presents to this node, so the credential
        -- itself is never stored and a copy of this database cannot be replayed at the peer.
        CREATE TABLE peers (
          peer_node_id    TEXT PRIMARY KEY,
          endpoint        TEXT NOT NULL,
          public_key      TEXT NOT NULL,
          fingerprint     TEXT NOT NULL,
          token_hash      TEXT NOT NULL,
          paired_at       TEXT NOT NULL,
          trusted_at      TEXT,
          revoked_at      TEXT
        );

        -- Inbound peer requests are authenticated by looking the presented token's hash up here, so
        -- the lookup has to be direct. Unique as well: two peers sharing a token would make the hash
        -- ambiguous about which node a request came from, and that identity is what every envelope is
        -- validated against.
        CREATE UNIQUE INDEX idx_peers_token_hash ON peers(token_hash);
      `);
    },
  },
  {
    version: 22,
    name: "mark_generation_granted_capabilities_unresolved",
    reversible: false,
    up: (db) => {
      /*
       * Before `grantedCapabilities` existed on `package_generations`, an install granted whatever the package's
       * manifest requested outright — there was no narrower "derived from policy" set at all. A generation
       * activated under that old code has no `grantedCapabilities` key in its stored `document` JSON at all, and
       * reading it back now (the schema requires the field) would silently produce `undefined` at runtime.
       *
       * This migration never shipped a release (N4, controller decision on re-review): backfilling from
       * `install_plans.requestedCapabilityRefs` reached for a row this generation might not still have (a plan is
       * prunable, and a superseded one is not this generation's own consent record either) and risked writing a
       * wrong answer once, permanently. Instead this marks each such row `null` — an explicit "not yet resolved"
       * rather than a guess — and `resolveGenerationGrantedCapabilities`
       * (`apps/runtime/src/application/package-install.ts`) resolves it lazily the next time the generation is
       * actually read: from the package's own manifest, the same `requestedCapabilities` source and
       * `capabilityRefSchema` filter the install path itself uses, persisted back once resolved so the lazy path
       * runs at most once per legacy generation rather than on every read.
       */
      const generations = readAll<{ generation_id: string; document: string }>(
        db,
        "SELECT generation_id, document FROM package_generations",
      );

      for (const row of generations) {
        let parsedDocument: Record<string, unknown>;
        try {
          parsedDocument = JSON.parse(row.document) as Record<string, unknown>;
        } catch {
          // A document that does not even parse as JSON is a corruption this migration is not the place to fix;
          // leave it untouched rather than overwrite it with a guess.
          continue;
        }
        if (Array.isArray(parsedDocument["grantedCapabilities"])) continue;
        if ("grantedCapabilities" in parsedDocument && parsedDocument["grantedCapabilities"] === null) continue;

        parsedDocument["grantedCapabilities"] = null;
        db.prepare("UPDATE package_generations SET document = ? WHERE generation_id = ?").run(
          JSON.stringify(parsedDocument),
          row.generation_id,
        );
      }
    },
  },
  {
    version: 23,
    name: "package_uninstall_lifecycles",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- The lifecycle each widget instance had when an uninstall took it offline, so Restore returns
        -- exactly those instances to exactly those lifecycles. Kept beside the instance rather than in
        -- its document, which is a strict contract shape that is also served to clients.
        CREATE TABLE package_uninstall_lifecycles (
          instance_id       TEXT PRIMARY KEY,
          package_id        TEXT NOT NULL,
          lifecycle_before  TEXT NOT NULL,
          recorded_at       TEXT NOT NULL
        );
        CREATE INDEX idx_package_uninstall_lifecycles_package ON package_uninstall_lifecycles(package_id);
      `);
    },
  },
  {
    version: 24,
    name: "work_runs",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- The work a node started on the person's behalf, written while it runs so the next boot can tell what an
        -- earlier process left unfinished: a background request whose result never arrived, or a command whose
        -- process group may still be alive. A process's pid is only acted on when the start time the kernel reports
        -- for it now matches the one recorded here, on the same machine boot.
        CREATE TABLE work_runs (
          work_id           TEXT PRIMARY KEY,
          node_id           TEXT NOT NULL,
          kind              TEXT NOT NULL,
          conversation_id   TEXT,
          title             TEXT NOT NULL,
          request_text      TEXT,
          pid               INTEGER,
          pgid              INTEGER,
          proc_start_time   TEXT,
          machine_boot_id   TEXT,
          node_boot_id      TEXT NOT NULL,
          state             TEXT NOT NULL,
          effectful         INTEGER NOT NULL DEFAULT 0,
          attempt           INTEGER NOT NULL DEFAULT 0,
          started_at        TEXT NOT NULL,
          ended_at          TEXT
        );
        CREATE INDEX idx_work_runs_open ON work_runs(node_id, state);
      `);
    },
  },
  {
    version: 25,
    name: "outbox_backoff",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- A peer that is unreachable must not be retried on every pass at the same rate a healthy one
        -- is: next_attempt_at is when a failed message becomes eligible again, so a down peer's queue
        -- is retried on a widening schedule instead of hammering it once a pass. Nullable because an
        -- unattempted row (and every row from before this migration) is due immediately, the same as
        -- today.
        --
        -- dead_lettered_at marks a message this node has given up retrying automatically: the attempt
        -- count crossed the ceiling, so it is held for an operator to see rather than resent forever
        -- for a peer or a message that will never succeed. last_error is the most recent reason, kept
        -- so that "why is this stuck" does not require reproducing the failure.
        ALTER TABLE outbox ADD COLUMN next_attempt_at TEXT;
        ALTER TABLE outbox ADD COLUMN dead_lettered_at TEXT;
        ALTER TABLE outbox ADD COLUMN last_error TEXT;
      `);
    },
  },
  {
    version: 26,
    name: "notifications",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- The notices in the person's inbox: work that finished while they were elsewhere, and later updates
        -- and messages from other nodes. Not called "inbox", which is already the NodeLink dedup table.
        -- What is *waiting* for the person (approvals, questions) is not stored here: it is derived from the
        -- approvals table and the transcript on every read, so it cannot disagree with either.
        CREATE TABLE notifications (
          notification_id   TEXT PRIMARY KEY,
          principal_id      TEXT NOT NULL,
          source_kind       TEXT NOT NULL,
          category          TEXT NOT NULL,
          severity          TEXT NOT NULL,
          title             TEXT NOT NULL,
          body              TEXT,
          conversation_id   TEXT,
          origin_node_id    TEXT,
          -- Chosen by the producer, so a producer that delivers at least once (a peer resending, an update
          -- check running again) writes one notice rather than one per attempt.
          dedup_key         TEXT NOT NULL,
          created_at        TEXT NOT NULL,
          read_at           TEXT,
          dismissed_at      TEXT
        );
        CREATE UNIQUE INDEX idx_notifications_dedup ON notifications(principal_id, dedup_key);
        CREATE INDEX idx_notifications_recent ON notifications(principal_id, created_at);
      `);
    },
  },
  {
    version: 27,
    name: "widget_semantic_state",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- What a live widget means now, for the next model turn and for voice. One row per widget a person touched,
        -- in the conversation they touched it from, so the turn reads the few widgets that matter instead of scanning
        -- every instance the node holds.
        --
        -- semantic_revision moves only when source_digest does: the digest is of the normalised document, so a
        -- rerender, a saved view or a value set to what it already was is not a change. Ten edits between two turns
        -- are one revision, read when the turn starts.
        --
        -- proposal is what a widget in its own frame published about itself, already bounded and cleaned. It is kept
        -- apart from document because the host rebuilds document from it and from the instance's bindings; the frame
        -- never writes the document, and never its actions.
        CREATE TABLE widget_semantic_state (
          instance_id        TEXT PRIMARY KEY,
          conversation_id    TEXT NOT NULL,
          schema_version     INTEGER NOT NULL,
          semantic_revision  INTEGER NOT NULL DEFAULT 0,
          source_digest      TEXT,
          document           TEXT,
          proposal           TEXT,
          touched_at         TEXT NOT NULL,
          updated_at         TEXT NOT NULL
        );
        CREATE INDEX idx_widget_semantic_recent ON widget_semantic_state(conversation_id, touched_at);
      `);
    },
  },
  {
    version: 28,
    name: "task_origin_and_resources",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- Why a task exists and what it may touch. A task stored before this has neither: it came from a person in
        -- the conversation and used the node's roots, which is how it is still read. origin is written once, when the
        -- task is created; a later update never rewrites why the task was started.
        ALTER TABLE tasks ADD COLUMN origin TEXT;
        ALTER TABLE tasks ADD COLUMN resources TEXT;
      `);
    },
  },
  {
    version: 29,
    name: "signals_and_persistent_intents",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- Something that happened, recorded before anything is done about it. The same fact delivered twice has the
        -- same (source, dedupe key) and is one row; a delivery is retried with backoff and ends processed or dead.
        CREATE TABLE signal_deliveries (
          signal_id        TEXT PRIMARY KEY,
          source_id        TEXT NOT NULL,
          dedupe_key       TEXT NOT NULL,
          topic            TEXT NOT NULL,
          document         TEXT NOT NULL,
          state            TEXT NOT NULL CHECK (state IN ('pending', 'processed', 'dead')),
          attempts         INTEGER NOT NULL DEFAULT 0,
          next_attempt_at  TEXT NOT NULL,
          last_error       TEXT,
          received_at      TEXT NOT NULL,
          settled_at       TEXT,
          UNIQUE (source_id, dedupe_key)
        );
        CREATE INDEX idx_signal_deliveries_due ON signal_deliveries(state, next_attempt_at);

        -- A person's standing request, as data a deterministic matcher reads.
        CREATE TABLE persistent_intents (
          intent_id        TEXT PRIMARY KEY,
          principal_id     TEXT NOT NULL,
          conversation_id  TEXT NOT NULL,
          topic            TEXT NOT NULL,
          state            TEXT NOT NULL CHECK (state IN ('active', 'paused', 'removed')),
          document         TEXT NOT NULL,
          revision         INTEGER NOT NULL,
          next_fire_at     TEXT,
          created_at       TEXT NOT NULL,
          updated_at       TEXT NOT NULL
        );
        CREATE INDEX idx_persistent_intents_topic ON persistent_intents(state, topic);
        CREATE INDEX idx_persistent_intents_due ON persistent_intents(state, next_fire_at);

        -- One intent answering one signal, never twice. The task id is chosen when the run is recorded, so a crash
        -- between recording it and creating the task finds the same task again instead of making a second.
        CREATE TABLE intent_runs (
          run_id      TEXT PRIMARY KEY,
          intent_id   TEXT NOT NULL REFERENCES persistent_intents(intent_id),
          signal_id   TEXT NOT NULL REFERENCES signal_deliveries(signal_id),
          task_id     TEXT NOT NULL,
          state       TEXT NOT NULL CHECK (state IN ('pending', 'started', 'reminded', 'failed')),
          reason      TEXT,
          created_at  TEXT NOT NULL,
          updated_at  TEXT NOT NULL,
          UNIQUE (intent_id, signal_id)
        );
        CREATE INDEX idx_intent_runs_intent ON intent_runs(intent_id, created_at);
      `);
    },
  },
  {
    version: 30,
    name: "peer_allowances",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- What this node's owner lets a paired node run here, in the owner's own words: one row per peer, written only
        -- from this node and never from an envelope. A peer's grant is intersected with it before anything runs, so a
        -- grant a peer wrote can narrow what runs here but never widen it. Kept apart from grants, which peers write,
        -- so nothing a peer sends can overwrite it.
        CREATE TABLE peer_allowances (
          peer_node_id        TEXT PRIMARY KEY,
          owner_principal_id  TEXT NOT NULL,
          conversation_id     TEXT NOT NULL,
          document            TEXT NOT NULL,
          expires_at          TEXT NOT NULL,
          revoked_at          TEXT,
          created_at          TEXT NOT NULL,
          updated_at          TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 31,
    name: "notification_subjects",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- What a notice is about, as the JSON of a typed pointer (a task, a piece of background work, a package). What
        -- the inbox offers for it is worked out from this and the thing's current state when the inbox is read, never
        -- stored, so a producer cannot store a button. A notice written before this has none and is read as being
        -- about its conversation, if it has one.
        ALTER TABLE notifications ADD COLUMN subject TEXT;
      `);
    },
  },
  {
    version: 32,
    name: "signal_poll_state",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- Where polling a source that cannot deliver to this node got to: one row per polled source, such as a GitHub
        -- repository. The cursor is the newest event already turned into signals, so a restart goes on from there
        -- instead of from "now" or from the beginning; the entity tag lets the provider answer "nothing new" cheaply.
        -- failing_since marks a run of failures, so the person is told about it once rather than on every attempt.
        CREATE TABLE signal_poll_state (
          source_key     TEXT PRIMARY KEY,
          cursor         TEXT,
          etag           TEXT,
          next_poll_at   TEXT NOT NULL,
          failures       INTEGER NOT NULL DEFAULT 0,
          failing_since  TEXT,
          last_error     TEXT,
          updated_at     TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 33,
    name: "notification_snooze_and_suppressions",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- When a snoozed notice comes back. While it is ahead, the notice is out of the list and out of the unread
        -- count; once it has passed, the notice is read back on its own, with no timer, sorted by this time rather than
        -- by when it was first written, so it returns at the top.
        ALTER TABLE notifications ADD COLUMN snoozed_until TEXT;

        -- "Stop notifying me about this kind", per principal. A notice matching one is still written and listed, but
        -- arrives read, so it raises no count and no notification outside the app. scope is '' rather than NULL where
        -- the kind has no narrower thing to name, so the UNIQUE constraint holds for it too. scope_label is the words
        -- for that scope (which automation, repository, package or node), so the list can say what it quiets.
        CREATE TABLE notification_suppressions (
          suppression_id  TEXT PRIMARY KEY,
          principal_id    TEXT NOT NULL,
          source_kind     TEXT NOT NULL,
          category        TEXT NOT NULL,
          severity        TEXT NOT NULL,
          scope           TEXT NOT NULL DEFAULT '',
          scope_label     TEXT,
          example_title   TEXT NOT NULL,
          created_at      TEXT NOT NULL,
          UNIQUE (principal_id, source_kind, category, severity, scope)
        );
      `);
    },
  },
  {
    version: 34,
    name: "peer_features",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- What a peer said it takes and what it calls itself, as it last said so in a pairing message or an answer to
        -- something this node sent it. features is a JSON array of known values only; NULL means the peer advertised
        -- nothing, which is how a build from before this answers, and such a peer is sent no newer kind of envelope.
        -- label is shown to the person and never trusted: it is cleaned and bounded before it is stored.
        ALTER TABLE peers ADD COLUMN features TEXT;
        ALTER TABLE peers ADD COLUMN label TEXT;
      `);
    },
  },
  {
    version: 35,
    name: "notice_operations",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- The work a person started again from its notice. Set once, in the same statement that checks it is still
        -- unset, so two presses of "Try again" (or two surfaces) start one new run between them, not two.
        ALTER TABLE work_runs ADD COLUMN retried_as TEXT;

        -- "Don't tell me about this version", per principal. subject_kind is 'package' or 'pi'; name is the package id
        -- or the npm package name. An update check reports nothing at or below a version skipped here, and still
        -- reports anything newer.
        CREATE TABLE skipped_versions (
          principal_id  TEXT NOT NULL,
          subject_kind  TEXT NOT NULL,
          name          TEXT NOT NULL,
          version       TEXT NOT NULL,
          skipped_at    TEXT NOT NULL,
          PRIMARY KEY (principal_id, subject_kind, name, version)
        );
      `);
    },
  },
  {
    version: 36,
    name: "split_theme_preference_into_color_scheme",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- experience.theme held system, light or dark, which is a colour scheme and not a theme. The registry now has
        -- two keys, experience.themeRef and experience.colorScheme, and this carries every stored experience.theme row
        -- into experience.colorScheme exactly as it is: the same value, scope and source, and the same revision,
        -- previous value and time, so the choice reads back unchanged and one undo still returns to what it replaced.
        -- The value is not reinterpreted, and no experience.themeRef row is written: nobody has chosen a theme yet, so
        -- the theme is Clark Default by default rather than by a row that claims someone picked it.
        --
        -- Only the three values the old key could hold are carried. A row holding anything else ("blue", a number,
        -- unreadable JSON) was never a choice any build could draw, so it is not turned into a colour-scheme row that
        -- claims one; the scheme stays at its default, and the legacy row is kept as it is like every other.
        --
        -- OR IGNORE keeps a colour-scheme row that already exists, which only a build newer than this migration can
        -- have written. The experience.theme row is left where it is: this build never reads a key it has not
        -- registered, and a binary from before this migration still finds its own row, which is what makes the step
        -- reversible.
        INSERT OR IGNORE INTO preferences (principal_id, key, value, scope, source, revision, previous_value, created_at)
          SELECT principal_id, 'experience.colorScheme', value, scope, source, revision, previous_value, created_at
            FROM preferences
           WHERE key = 'experience.theme'
             AND value IN ('"system"', '"light"', '"dark"');
        `);
      },
    },
    {
    version: 37,
    name: "task_artifacts",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- The files a task handed between two nodes brought back, one row per file and side. On the node that ran the
        -- task, direction 'offered': what it offered the node that handed the task over, which is also the only thing
        -- that node may fetch from here. On the node that handed it over, direction 'received': what it was offered,
        -- whether its owner's grant let it in (state 'accepted' or 'refused', with the reason), and once the bytes
        -- arrived and matched their digest, 'received' with the local artifact they became. peer_artifact_id is the
        -- id the offering node gave the file, which is what makes an offer delivered twice one row.
        CREATE TABLE task_artifacts (
          task_id           TEXT NOT NULL,
          direction         TEXT NOT NULL CHECK (direction IN ('offered', 'received')),
          peer_artifact_id  TEXT NOT NULL,
          peer_node_id      TEXT NOT NULL,
          artifact_id       TEXT,
          name              TEXT NOT NULL,
          digest            TEXT NOT NULL,
          size_bytes        INTEGER NOT NULL,
          mime_type         TEXT NOT NULL,
          state             TEXT NOT NULL CHECK (state IN ('offered', 'accepted', 'refused', 'received', 'failed')),
          reason            TEXT,
          created_at        TEXT NOT NULL,
          updated_at        TEXT NOT NULL,
          PRIMARY KEY (task_id, direction, peer_artifact_id)
        );
        CREATE INDEX idx_task_artifacts_peer_digest ON task_artifacts(peer_node_id, digest);
      `);
    },
  },
  {
    version: 38,
    name: "artifact_refs_and_grants",
    reversible: true,
    up: (db) => {
      db.exec(`
        -- The artifacts table from migration 5 becomes the one artifact store: a peer's received file (NodeLink) and a
        -- widget's file (the ArtifactRef broker) are rows in the same table, read through the same repository, with their
        -- bytes in the same blob store. Every column added here is NULL for a row written before it, which is how a
        -- peer artifact reads: no owner, no kind, and so never reachable through a widget's ref.
        --
        -- kind is attachment | working | finalized | external; state is writable | sealed. A working artifact's
        -- digest is '' and blob_path is NULL until it is finalized: its bytes are in the staging file named by
        -- staging_ref, which is a file name inside the blob store's staging directory and never a path.
        -- display_name is a file name the person or the widget chose, checked not to be a path. conversation_id is what
        -- the artifact's lifetime follows; instance_id is the widget instance that created or received it.
        ALTER TABLE artifacts ADD COLUMN owner_principal_id TEXT;
        ALTER TABLE artifacts ADD COLUMN kind TEXT;
        ALTER TABLE artifacts ADD COLUMN state TEXT;
        ALTER TABLE artifacts ADD COLUMN conversation_id TEXT;
        ALTER TABLE artifacts ADD COLUMN instance_id TEXT;
        ALTER TABLE artifacts ADD COLUMN display_name TEXT;
        ALTER TABLE artifacts ADD COLUMN staging_ref TEXT;
        CREATE INDEX idx_artifacts_conversation ON artifacts(conversation_id);
        CREATE INDEX idx_artifacts_owner ON artifacts(owner_principal_id);
        -- A widget instance's own usage is read against its share of the quota on every create, write and pick, and
        -- a widget route checks its instance belongs to the conversation in its path through the snapshots that
        -- placed it there.
        CREATE INDEX idx_artifacts_instance ON artifacts(instance_id);
        CREATE INDEX idx_snapshots_instance ON widget_snapshots(instance_id);

        -- An attachment a widget made from one of its files names that file and that widget. The file is attached once
        -- however often the widget asks (the lookup by source_artifact_id), and the attachment's bytes count against
        -- the widget's share of the quota for as long as the conversation keeps them (the sum by source_instance_id),
        -- even after the widget discards the file itself. NULL for an attachment the person made.
        ALTER TABLE attachments ADD COLUMN source_artifact_id TEXT;
        ALTER TABLE attachments ADD COLUMN source_instance_id TEXT;
        CREATE INDEX idx_attachments_source_artifact ON attachments(source_artifact_id);
        CREATE INDEX idx_attachments_source_instance ON attachments(source_instance_id);

        -- One widget instance's permission to use one artifact. A ref is a pointer; this row is the permission, and
        -- the host re-reads it on every use. access is read | write. revoked_at is kept rather than the row deleted,
        -- so a revoked widget is told "revoked" and not "never granted".
        CREATE TABLE artifact_grants (
          artifact_id   TEXT NOT NULL REFERENCES artifacts(artifact_id) ON DELETE CASCADE,
          instance_id   TEXT NOT NULL,
          principal_id  TEXT NOT NULL,
          access        TEXT NOT NULL,
          created_at    TEXT NOT NULL,
          expires_at    TEXT NOT NULL,
          revoked_at    TEXT,
          PRIMARY KEY (artifact_id, instance_id)
        );
        CREATE INDEX idx_artifact_grants_expiry ON artifact_grants(expires_at);
      `);
    },
  },
  {
    version: 39,
    name: "conversation_deletion_permissions_and_cleanup",
    reversible: false,
    up(db) {
      db.exec(`
        CREATE TABLE conversation_delete_permissions (
          permit_id TEXT PRIMARY KEY,
          principal_id TEXT NOT NULL,
          conversation_id TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          consumed_at TEXT
        );
        CREATE TABLE conversation_file_cleanup (
          kind TEXT NOT NULL CHECK (kind IN ('blob', 'staging')),
          path TEXT NOT NULL,
          conversation_id TEXT NOT NULL,
          PRIMARY KEY (kind, path)
        );
        CREATE INDEX idx_tasks_conversation_deletion ON tasks(conversation_id, state);
      `);
    },
  },
  {
    version: 40,
    name: "package_jobs",
    reversible: true,
    up(db) {
      db.exec(`
        CREATE TABLE jobs (
          job_id TEXT PRIMARY KEY,
          node_id TEXT NOT NULL,
          owner_principal_id TEXT NOT NULL,
          conversation_id TEXT,
          instance_id TEXT NOT NULL,
          action_binding_id TEXT NOT NULL,
          package_id TEXT NOT NULL,
          package_generation TEXT NOT NULL,
          capability_ref TEXT NOT NULL,
          effect_category TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'waiting', 'completed', 'failed', 'cancelled')),
          progress_current REAL,
          progress_total REAL,
          progress_message TEXT,
          result_refs TEXT NOT NULL DEFAULT '[]',
          output TEXT,
          error TEXT,
          node_boot_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          started_at TEXT,
          ended_at TEXT
        );
        CREATE INDEX idx_jobs_node_status ON jobs(node_id, status, created_at);
        CREATE INDEX idx_jobs_owner ON jobs(owner_principal_id, instance_id, action_binding_id, package_generation, created_at);
        CREATE INDEX idx_jobs_conversation ON jobs(conversation_id, status);
      `);
    },
  },
  {
    /*
     * The accounts a package's service works on, connected by the host. The status row is what any surface may read;
     * the tokens live in a table of their own that no route lists, apart from the credential store a person sees in
     * Settings, so a connection's token never shows up as a credential anybody can name or copy. `declaration_digest`
     * fingerprints where the package said the account's tokens may go when it was connected, so a later version that
     * points them elsewhere cannot inherit them.
     */
    version: 41,
    name: "package_connections",
    reversible: true,
    up(db) {
      db.exec(`
        CREATE TABLE package_connections (
          connection_ref TEXT PRIMARY KEY,
          principal_id TEXT NOT NULL,
          package_id TEXT NOT NULL,
          provider TEXT NOT NULL,
          declaration_digest TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('connected', 'partial', 'expired', 'revoked')),
          granted_scopes TEXT NOT NULL DEFAULT '[]',
          access_expires_at TEXT,
          reason TEXT,
          connected_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (principal_id, package_id)
        );
        CREATE TABLE package_connection_tokens (
          connection_ref TEXT NOT NULL REFERENCES package_connections(connection_ref) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
          value TEXT NOT NULL,
          PRIMARY KEY (connection_ref, kind)
        );
      `);
    },
  },
  {
    /*
     * A finished install plan whose generation no longer runs — uninstalled, or replaced by another version — is
     * `retired`, and leaves the one-live-plan-per-requirement index like the other ended states. Without that, installing
     * the same version again joined the old plan and activated nothing.
     */
    version: 42,
    name: "retired_install_plans",
    reversible: true,
    up(db) {
      db.exec(`
        DROP INDEX idx_install_plans_active_requirement;
        CREATE UNIQUE INDEX idx_install_plans_active_requirement
          ON install_plans(requirement_key, target_node_id)
          WHERE state NOT IN ('declined','failed','cancelled','retired');
      `);
    },
  },
  {
    /*
     * Who asked for the turn an audited act came from: person, mcp, relay, cli-api, automation or peer. NULL for an
     * event no turn caused and for every event written before it was recorded.
     */
    version: 43,
    name: "audit_turn_origin",
    reversible: true,
    up(db) {
      db.exec(`
        ALTER TABLE audit_log ADD COLUMN origin TEXT;
      `);
    },
  },
  {
    /*
     * External messaging channels: the accounts Clark speaks as on a provider, the provider accounts mapped to Clark
     * principals, the spaces bound to conversations, provider message ids linked to Clark messages, the channel-input
     * branch's own record of each message the shared signal intake recorded, and one receipt per outbound operation.
     * Provider ids live only here, never in a message. An empty `external_thread_id` means the whole space, so the
     * unique keys hold without NULLs comparing unequal.
     */
    version: 44,
    name: "external_channels",
    reversible: true,
    up(db) {
      db.exec(`
        CREATE TABLE external_connections (
          connection_ref       TEXT PRIMARY KEY,
          principal_id         TEXT NOT NULL,
          provider             TEXT NOT NULL,
          provider_account_id  TEXT NOT NULL,
          state                TEXT NOT NULL CHECK (state IN ('connected', 'degraded', 'revoked')),
          document             TEXT NOT NULL,
          created_at           TEXT NOT NULL,
          updated_at           TEXT NOT NULL,
          UNIQUE (principal_id, provider, provider_account_id)
        );

        CREATE TABLE external_identities (
          connection_ref     TEXT NOT NULL REFERENCES external_connections(connection_ref),
          external_actor_id  TEXT NOT NULL,
          principal_id       TEXT NOT NULL,
          document           TEXT NOT NULL,
          linked_at          TEXT NOT NULL,
          PRIMARY KEY (connection_ref, external_actor_id)
        );
        CREATE INDEX idx_external_identities_principal ON external_identities(principal_id);

        CREATE TABLE external_channel_bindings (
          binding_id          TEXT PRIMARY KEY,
          connection_ref      TEXT NOT NULL REFERENCES external_connections(connection_ref),
          external_space_id   TEXT NOT NULL,
          external_thread_id  TEXT NOT NULL DEFAULT '',
          conversation_id     TEXT NOT NULL,
          state               TEXT NOT NULL CHECK (state IN ('active', 'paused')),
          document            TEXT NOT NULL,
          created_at          TEXT NOT NULL,
          updated_at          TEXT NOT NULL,
          UNIQUE (connection_ref, external_space_id, external_thread_id)
        );
        CREATE INDEX idx_external_channel_bindings_conversation ON external_channel_bindings(conversation_id);

        CREATE TABLE external_message_links (
          connection_ref       TEXT NOT NULL,
          external_space_id    TEXT NOT NULL,
          external_thread_id   TEXT NOT NULL DEFAULT '',
          external_message_id  TEXT NOT NULL,
          direction            TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
          provider             TEXT NOT NULL,
          conversation_id      TEXT NOT NULL,
          message_id           TEXT NOT NULL,
          created_at           TEXT NOT NULL,
          PRIMARY KEY (connection_ref, external_space_id, external_message_id, direction)
        );
        CREATE INDEX idx_external_message_links_message ON external_message_links(message_id);
        CREATE INDEX idx_external_message_links_thread
          ON external_message_links(connection_ref, external_space_id, external_thread_id, direction);

        -- What the channel-input branch did with one channel message the shared intake recorded: the event itself
        -- stays the signal's document, so there is one copy of it and one dedupe.
        CREATE TABLE channel_inputs (
          signal_id       TEXT PRIMARY KEY REFERENCES signal_deliveries(signal_id),
          connection_ref  TEXT NOT NULL,
          binding_id      TEXT,
          thread_key      TEXT NOT NULL,
          state           TEXT NOT NULL CHECK (state IN ('pending', 'queued', 'started', 'answered', 'coalesced',
                            'context', 'context-expired', 'ignored', 'interrupted', 'dropped', 'failed')),
          reason          TEXT,
          lead_signal_id  TEXT,
          message_id      TEXT,
          received_at     TEXT NOT NULL,
          updated_at      TEXT NOT NULL
        );
        CREATE INDEX idx_channel_inputs_state ON channel_inputs(state, received_at);
        CREATE INDEX idx_channel_inputs_binding ON channel_inputs(binding_id, state, received_at);

        CREATE TABLE channel_delivery_receipts (
          receipt_id       TEXT PRIMARY KEY,
          idempotency_key  TEXT NOT NULL UNIQUE,
          connection_ref   TEXT NOT NULL,
          conversation_id  TEXT NOT NULL,
          message_id       TEXT,
          state            TEXT NOT NULL CHECK (state IN ('pending', 'sent', 'failed', 'unknown', 'held', 'refused')),
          document         TEXT NOT NULL,
          created_at       TEXT NOT NULL,
          updated_at       TEXT NOT NULL
        );
        CREATE INDEX idx_channel_delivery_receipts_message ON channel_delivery_receipts(message_id);
      `);
    },
  },
  {
    /*
     * A bug report or feature request filed from the conversation, kept until GitHub is known to hold it. `draft` is the
     * redacted issue exactly as it will be sent; `publication` is what a publish came to. `effect_id` names the ledger
     * row of the one GitHub write in flight, so a restart finds it and reconciles by the report's marker rather than
     * sending it again.
     */
    version: 45,
    name: "feedback_reports",
    reversible: true,
    up(db) {
      db.exec(`
        CREATE TABLE feedback_reports (
          report_id       TEXT PRIMARY KEY,
          principal_id    TEXT NOT NULL,
          conversation_id TEXT,
          kind            TEXT NOT NULL CHECK (kind IN ('bug', 'feature')),
          source          TEXT NOT NULL,
          status          TEXT NOT NULL CHECK (status IN ('draft', 'publishing', 'unknown', 'published', 'failed')),
          repository      TEXT NOT NULL,
          draft           TEXT NOT NULL,
          publication     TEXT,
          effect_id       TEXT,
          created_at      TEXT NOT NULL,
          updated_at      TEXT NOT NULL
        );
        CREATE INDEX idx_feedback_reports_status ON feedback_reports(status, updated_at);
        CREATE INDEX idx_feedback_reports_conversation ON feedback_reports(conversation_id);
      `);
    },
  },
  {
    /*
     * The GitHub login the token belonged to when a report's write was sent, so finding that write again by its marker
     * looks among that account's issues even after the stored token changes hands. NULL when GitHub would not say, and
     * for every attempt made before it was recorded.
     */
    version: 46,
    name: "feedback_attempt_login",
    reversible: true,
    up(db) {
      db.exec(`
        ALTER TABLE feedback_reports ADD COLUMN attempt_login TEXT;
      `);
    },
  },
  {
    version: 47,
    name: "project_alias_repository",
    reversible: true,
    up(db) {
      // A path can be reused by a different checkout. Older aliases have no recorded repository identity.
      db.exec("ALTER TABLE project_index ADD COLUMN alias_repository_id TEXT");
    },
  },
  {
    /*
     * Workspaces, their scenes and the references a person kept.
     *
     * New tables only. Nothing that exists is altered, and no new table refers to an old one by foreign key, so the
     * previous build opens this database, reads and deletes everything it did before, and leaves these rows alone.
     *
     * A scene's revision orders its changes. An item, group or conflict that has left the scene stays as a row with
     * the revision that ended it until the command log no longer reaches back that far, which is what lets a client
     * that was away be told what is gone. `scene_commands` is that log: it makes a command id answer the same way twice
     * and is pruned, unlike `events`, which is the append-only audit sequence and is not used here.
     *
     * `scene_view_states` is where one screen is looking. It is kept apart so it can never be read with a scene.
     */
    version: 48,
    name: "workspace_scenes",
    reversible: true,
    up(db) {
      db.exec(`
        CREATE TABLE workspaces (
          workspace_id TEXT PRIMARY KEY,
          home_node_id TEXT NOT NULL,
          owner_principal_id TEXT NOT NULL,
          is_default INTEGER NOT NULL CHECK (is_default IN (0, 1)),
          default_scene_id TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX idx_workspaces_default ON workspaces(home_node_id, owner_principal_id) WHERE is_default = 1;

        CREATE TABLE workspace_scenes (
          scene_id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
          revision INTEGER NOT NULL DEFAULT 0,
          -- Changes after this revision can still be replayed.
          retained_from INTEGER NOT NULL DEFAULT 0,
          last_layout TEXT,
          last_layout_revision INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX idx_workspace_scenes_workspace ON workspace_scenes(workspace_id);

        CREATE TABLE scene_items (
          scene_id TEXT NOT NULL REFERENCES workspace_scenes(scene_id) ON DELETE CASCADE,
          item_id TEXT NOT NULL,
          document TEXT NOT NULL,
          revision INTEGER NOT NULL,
          removed_revision INTEGER,
          PRIMARY KEY (scene_id, item_id)
        );
        CREATE INDEX idx_scene_items_removed ON scene_items(scene_id, removed_revision) WHERE removed_revision IS NOT NULL;

        CREATE TABLE scene_groups (
          scene_id TEXT NOT NULL REFERENCES workspace_scenes(scene_id) ON DELETE CASCADE,
          group_id TEXT NOT NULL,
          -- NULL once the group has ended.
          document TEXT,
          revision INTEGER NOT NULL,
          PRIMARY KEY (scene_id, group_id)
        );

        CREATE TABLE scene_conflicts (
          scene_id TEXT NOT NULL REFERENCES workspace_scenes(scene_id) ON DELETE CASCADE,
          conflict_id TEXT NOT NULL,
          subject_id TEXT NOT NULL,
          field TEXT NOT NULL,
          -- Every draft, kept after the conflict closes for as long as its closing can be replayed.
          document TEXT NOT NULL,
          revision INTEGER NOT NULL,
          closed_revision INTEGER,
          PRIMARY KEY (scene_id, conflict_id)
        );
        CREATE UNIQUE INDEX idx_scene_conflicts_open ON scene_conflicts(scene_id, subject_id, field) WHERE closed_revision IS NULL;

        CREATE TABLE scene_commands (
          sequence INTEGER PRIMARY KEY AUTOINCREMENT,
          scene_id TEXT NOT NULL REFERENCES workspace_scenes(scene_id) ON DELETE CASCADE,
          command_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          client_id TEXT NOT NULL,
          payload_digest TEXT NOT NULL,
          outcome TEXT NOT NULL,
          -- The scene's revision once the command was dealt with.
          revision INTEGER NOT NULL,
          applied_at TEXT NOT NULL,
          UNIQUE (scene_id, command_id)
        );
        CREATE INDEX idx_scene_commands_scene ON scene_commands(scene_id, sequence);

        CREATE TABLE scene_view_states (
          scene_id TEXT NOT NULL REFERENCES workspace_scenes(scene_id) ON DELETE CASCADE,
          client_id TEXT NOT NULL,
          document TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (scene_id, client_id)
        );

        -- Only references a person chose to keep. One nobody kept lives in memory and expires there.
        CREATE TABLE kept_resource_references (
          handle TEXT PRIMARY KEY,
          owner_principal_id TEXT NOT NULL,
          resource_id TEXT NOT NULL,
          -- The conversation it came from, which takes it along when it is deleted.
          conversation_id TEXT,
          document TEXT NOT NULL,
          kept_at TEXT NOT NULL,
          revoked_at TEXT
        );
        CREATE INDEX idx_kept_resource_references_owner ON kept_resource_references(owner_principal_id, kept_at);
        CREATE INDEX idx_kept_resource_references_conversation ON kept_resource_references(conversation_id) WHERE conversation_id IS NOT NULL;
      `);
    },
  },
  {
    /*
     * Browsers signed in to this node, and the codes that let one in.
     *
     * Only hashes are kept: a copy of this database cannot be used to sign in, and a code or a cookie cannot be read
     * back out of it. A session that ended keeps its row and its reason for a while, so the browser that comes back
     * with it is told it was revoked rather than that it never existed.
     *
     * The seal is what the node last wrote beside this database (`web-session-seal.ts` in the runtime). When the two
     * disagree this is a copy, and the sessions in it may have been ended since.
     */
    version: 49,
    name: "web_sessions",
    reversible: true,
    up(db) {
      db.exec(`
        CREATE TABLE web_sign_in_codes (
          code_hash TEXT PRIMARY KEY,
          principal_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          label TEXT,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          used_at TEXT
        );
        CREATE TABLE web_sessions (
          session_id TEXT PRIMARY KEY,
          secret_hash TEXT NOT NULL UNIQUE,
          principal_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          label TEXT NOT NULL,
          created_at TEXT NOT NULL,
          last_seen_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          ended_at TEXT,
          ended_reason TEXT
        );
        CREATE INDEX web_sessions_open ON web_sessions (principal_id, ended_at, last_seen_at);
        CREATE TABLE web_session_seals (
          principal_id TEXT PRIMARY KEY,
          seal TEXT NOT NULL
        );
      `);
    },
  },
  {
    /*
     * Photo edits sent to an image service. The row is written before the request leaves, keyed by an id the asking
     * surface made, so no restart or repeated request submits one twice. A provider's own id is unique per provider: an
     * answer that reuses one cannot be taken for a second request's result.
     */
    version: 50,
    name: "image_edits",
    reversible: true,
    up(db) {
      db.exec(`
        CREATE TABLE image_edits (
          request_id TEXT PRIMARY KEY,
          principal_id TEXT NOT NULL,
          conversation_id TEXT NOT NULL,
          attachment_id TEXT NOT NULL,
          provider TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('submitting', 'running', 'ready', 'failed', 'unknown')),
          decision TEXT NOT NULL CHECK (decision IN ('open', 'adopted', 'discarded', 'exported')),
          request_digest TEXT NOT NULL,
          input_digest TEXT NOT NULL,
          document TEXT NOT NULL,
          effect_id TEXT NOT NULL,
          provider_request_id TEXT,
          poll_url TEXT,
          reason TEXT,
          charge TEXT,
          result_digest TEXT,
          result_size INTEGER,
          blob_path TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (provider, provider_request_id)
        );
        CREATE INDEX idx_image_edits_conversation ON image_edits(conversation_id, created_at);
        CREATE INDEX idx_image_edits_attachment ON image_edits(attachment_id, created_at);
        CREATE INDEX idx_image_edits_state ON image_edits(state);
      `);
    },
  },
  {
    version: 51,
    name: "coding_agent_runs",
    reversible: true,
    up(db) {
      db.exec(`
        -- Which installed coding agent owns a run, what it was let touch, and its own session id, written before the
        -- agent starts. The partial index is what keeps two open runs out of one working copy, whoever asks.
        CREATE TABLE coding_agent_runs (
          run_id             TEXT PRIMARY KEY,
          task_id            TEXT NOT NULL,
          node_id            TEXT NOT NULL,
          conversation_id    TEXT NOT NULL,
          runtime_id         TEXT NOT NULL,
          runtime_name       TEXT NOT NULL,
          runtime_version    TEXT,
          posture            TEXT NOT NULL CHECK (posture IN ('restricted','full-access')),
          checkout_task_id   TEXT NOT NULL,
          native_session_id  TEXT,
          state              TEXT NOT NULL,
          started_at         TEXT NOT NULL,
          ended_at           TEXT
        );
        CREATE UNIQUE INDEX idx_coding_agent_checkout ON coding_agent_runs(node_id, checkout_task_id) WHERE ended_at IS NULL;
        CREATE INDEX idx_coding_agent_task ON coding_agent_runs(task_id);
        CREATE INDEX idx_coding_agent_conversation ON coding_agent_runs(conversation_id, started_at);
      `);
    },
  },
  {
    version: 52,
    name: "scene_revision_histories",
    reversible: true,
    up(db) {
      db.exec(`
        -- What led to each revision a scene still keeps, as a digest: after a node is restored from a copy, the same
        -- number stands for something else. It is pruned with the scene's commands. What led to a revision made before
        -- this table is not known, so each scene starts a history of its own and a screen that was open reads it again.
        CREATE TABLE scene_revisions (
          scene_id TEXT NOT NULL REFERENCES workspace_scenes(scene_id) ON DELETE CASCADE,
          revision INTEGER NOT NULL,
          stamp TEXT NOT NULL,
          PRIMARY KEY (scene_id, revision)
        ) WITHOUT ROWID;
        INSERT INTO scene_revisions (scene_id, revision, stamp)
          SELECT scene_id, revision, lower(hex(randomblob(16))) FROM workspace_scenes WHERE revision > 0;
      `);
    },
  },
  {
    version: 53,
    name: "coding_agent_runs_in_their_own_copy",
    // An older build writes only the values that were there, and takes the one it does not know for the narrow one.
    reversible: true,
    up(db) {
      db.exec(`
        -- An agent can also be let run commands freely while the system keeps it in its copy, which the check on what a
        -- run was let touch did not know. SQLite cannot change a check, so the table is made again with its rows.
        CREATE TABLE coding_agent_runs_next (
          run_id             TEXT PRIMARY KEY,
          task_id            TEXT NOT NULL,
          node_id            TEXT NOT NULL,
          conversation_id    TEXT NOT NULL,
          runtime_id         TEXT NOT NULL,
          runtime_name       TEXT NOT NULL,
          runtime_version    TEXT,
          posture            TEXT NOT NULL CHECK (posture IN ('restricted','own-copy','full-access')),
          checkout_task_id   TEXT NOT NULL,
          native_session_id  TEXT,
          state              TEXT NOT NULL,
          started_at         TEXT NOT NULL,
          ended_at           TEXT
        );
        INSERT INTO coding_agent_runs_next (run_id, task_id, node_id, conversation_id, runtime_id, runtime_name, runtime_version,
            posture, checkout_task_id, native_session_id, state, started_at, ended_at)
          SELECT run_id, task_id, node_id, conversation_id, runtime_id, runtime_name, runtime_version,
            posture, checkout_task_id, native_session_id, state, started_at, ended_at FROM coding_agent_runs ORDER BY rowid;
        DROP TABLE coding_agent_runs;
        ALTER TABLE coding_agent_runs_next RENAME TO coding_agent_runs;
        CREATE UNIQUE INDEX idx_coding_agent_checkout ON coding_agent_runs(node_id, checkout_task_id) WHERE ended_at IS NULL;
        CREATE INDEX idx_coding_agent_task ON coding_agent_runs(task_id);
        CREATE INDEX idx_coding_agent_conversation ON coding_agent_runs(conversation_id, started_at);
      `);
    },
  },
  {
    version: 54,
    name: "saved_tools",
    reversible: true,
    up(db) {
      db.exec(`
        -- A mini-app a person kept to use again, and every version of it. A version is written once and never changed:
        -- editing, restoring and undoing each add one. No conversation, message, dataset or grant is named here, because
        -- a tool belongs to none of them.
        CREATE TABLE saved_tools (
          tool_id            TEXT PRIMARY KEY,
          owner_principal_id TEXT NOT NULL,
          current_version    INTEGER NOT NULL CHECK (current_version >= 1),
          variant_of         TEXT,
          created_at         TEXT NOT NULL,
          updated_at         TEXT NOT NULL,
          deleted_at         TEXT
        );
        CREATE INDEX idx_saved_tools_owner ON saved_tools(owner_principal_id, updated_at);

        CREATE TABLE saved_tool_versions (
          tool_id        TEXT NOT NULL REFERENCES saved_tools(tool_id) ON DELETE CASCADE,
          version        INTEGER NOT NULL CHECK (version >= 1),
          origin         TEXT NOT NULL,
          from_version   INTEGER,
          name           TEXT NOT NULL,
          schema_version INTEGER NOT NULL,
          document       TEXT NOT NULL,
          created_at     TEXT NOT NULL,
          PRIMARY KEY (tool_id, version)
        );
        CREATE TRIGGER saved_tool_versions_are_final BEFORE UPDATE ON saved_tool_versions
        BEGIN SELECT RAISE(ABORT, 'a saved version is never changed'); END;
      `);
    },
  },
  {
    version: 55,
    name: "task_routes",
    // An older build sends messages without writing down that nothing came back, and this one would then say of such a
    // message that it never arrived.
    reversible: false,
    up(db) {
      db.exec(`
        -- Which of the person's nodes a task was placed on. On the node it was asked for on, role 'home': what was
        -- decided and why, the grant it went under and the exact files approved to go with it, and the last thing the
        -- other node said about it with when, which is what is shown while that node does not answer. On the node that
        -- runs it, role 'executor': the terms it was chosen on. node_id is the other node, or this one for a task that
        -- stayed here. silent_since is set while the other node is known not to answer, so its owner is told once.
        CREATE TABLE task_routes (
          task_id        TEXT PRIMARY KEY,
          role           TEXT NOT NULL CHECK (role IN ('home','executor')),
          node_id        TEXT NOT NULL,
          grant_id       TEXT,
          document       TEXT NOT NULL,
          last_known     TEXT,
          last_known_at  TEXT,
          silent_since   TEXT,
          created_at     TEXT NOT NULL,
          updated_at     TEXT NOT NULL
        );
        CREATE INDEX idx_task_routes_node ON task_routes(role, node_id, created_at);
        -- Messages that went out and got nothing definite back. The peer may have taken one, whatever it answers to a
        -- later try, so giving up on it is then "not known" and never "it did not arrive".
        CREATE TABLE outbox_unanswered (
          message_id TEXT PRIMARY KEY,
          since      TEXT NOT NULL
        );
        INSERT INTO outbox_unanswered (message_id, since)
          SELECT message_id, last_attempt_at FROM outbox
          WHERE last_attempt_at IS NOT NULL AND acknowledged_at IS NULL
            AND (last_error IS NULL OR last_error NOT LIKE 'the peer answered 4__');
      `);
    },
  },
  {
    version: 56,
    name: "memory_versions_and_learned_names",
    // An older build removes a note, or a conversation, and leaves its words in the earlier versions kept here.
    reversible: false,
    up(db) {
      db.exec(`
        -- Who put a note there, when they last changed it, when its words were said, and the project it is about.
        ALTER TABLE memory_records ADD COLUMN origin TEXT NOT NULL DEFAULT 'asked'
          CHECK (origin IN ('asked','learned','written','imported'));
        ALTER TABLE memory_records ADD COLUMN edited_at TEXT;
        ALTER TABLE memory_records ADD COLUMN said_at TEXT;
        ALTER TABLE memory_records ADD COLUMN project_id TEXT;
        ALTER TABLE memory_records ADD COLUMN project_name TEXT;

        -- change_count moves with every write to a person's notes, whoever makes it, so a background pass that read
        -- them can tell whether anything moved underneath it. Counted by the table itself: a new caller cannot forget.
        CREATE TABLE memory_state (
          principal_id  TEXT PRIMARY KEY,
          change_count  INTEGER NOT NULL DEFAULT 0,
          version       INTEGER NOT NULL DEFAULT 0,
          read_at       TEXT NOT NULL DEFAULT '',
          read_id       TEXT NOT NULL DEFAULT ''
        );
        CREATE TRIGGER memory_records_added AFTER INSERT ON memory_records BEGIN
          INSERT INTO memory_state(principal_id, change_count) VALUES (new.principal_id, 1)
            ON CONFLICT(principal_id) DO UPDATE SET change_count = change_count + 1;
        END;
        CREATE TRIGGER memory_records_changed AFTER UPDATE ON memory_records BEGIN
          INSERT INTO memory_state(principal_id, change_count) VALUES (new.principal_id, 1)
            ON CONFLICT(principal_id) DO UPDATE SET change_count = change_count + 1;
        END;
        CREATE TRIGGER memory_records_removed AFTER DELETE ON memory_records BEGIN
          INSERT INTO memory_state(principal_id, change_count) VALUES (old.principal_id, 1)
            ON CONFLICT(principal_id) DO UPDATE SET change_count = change_count + 1;
        END;

        -- Earlier versions of the notes, so a pass can be taken back. A deleted note leaves every one of them.
        CREATE TABLE memory_versions (
          principal_id  TEXT NOT NULL,
          version       INTEGER NOT NULL,
          cause         TEXT NOT NULL CHECK (cause IN ('before','learned','restored','imported')),
          created_at    TEXT NOT NULL,
          PRIMARY KEY (principal_id, version)
        );
        CREATE TABLE memory_version_notes (
          principal_id       TEXT NOT NULL,
          version            INTEGER NOT NULL,
          memory_id          TEXT NOT NULL,
          conversation_id    TEXT NOT NULL,
          source_message_id  TEXT,
          kind               TEXT NOT NULL,
          scope              TEXT NOT NULL,
          text               TEXT NOT NULL,
          created_at         TEXT NOT NULL,
          origin             TEXT NOT NULL,
          edited_at          TEXT,
          said_at            TEXT,
          project_id         TEXT,
          project_name       TEXT,
          PRIMARY KEY (principal_id, version, memory_id),
          FOREIGN KEY (principal_id, version) REFERENCES memory_versions(principal_id, version) ON DELETE CASCADE
        );
        CREATE INDEX idx_memory_version_notes_memory ON memory_version_notes(memory_id);
        CREATE TRIGGER memory_versions_fixed BEFORE UPDATE ON memory_versions BEGIN
          SELECT RAISE(ABORT, 'an earlier version is never rewritten');
        END;
        CREATE TRIGGER memory_version_notes_fixed BEFORE UPDATE ON memory_version_notes BEGIN
          SELECT RAISE(ABORT, 'an earlier version is never rewritten');
        END;

        -- Every wording and reach one note or one corrected name has had. Rows are only added, and going back adds one
        -- too. They leave all together, when the owner removes the thing itself.
        CREATE TABLE memory_revisions (
          principal_id     TEXT NOT NULL,
          item_id          TEXT NOT NULL,
          revision         INTEGER NOT NULL,
          cause            TEXT NOT NULL CHECK (cause IN ('kept','changed','replaced','restored')),
          recorded_at      TEXT NOT NULL,
          conversation_id  TEXT NOT NULL,
          scope            TEXT NOT NULL,
          text             TEXT NOT NULL,
          document         TEXT NOT NULL,
          PRIMARY KEY (principal_id, item_id, revision)
        );
        CREATE INDEX idx_memory_revisions_conversation ON memory_revisions(conversation_id);
        CREATE TRIGGER memory_revisions_fixed BEFORE UPDATE ON memory_revisions BEGIN
          SELECT RAISE(ABORT, 'an earlier version is never rewritten');
        END;

        -- One background reading of what the owner said: what it cost, and how it ended.
        CREATE TABLE memory_passes (
          pass_id        TEXT PRIMARY KEY,
          principal_id   TEXT NOT NULL,
          state          TEXT NOT NULL CHECK (state IN ('running','applied','nothing','conflict','stopped','failed')),
          started_at     TEXT NOT NULL,
          ended_at       TEXT,
          sentences      INTEGER NOT NULL DEFAULT 0,
          kept           INTEGER NOT NULL DEFAULT 0,
          replaced       INTEGER NOT NULL DEFAULT 0,
          left_out       INTEGER NOT NULL DEFAULT 0,
          version        INTEGER,
          model          TEXT,
          tokens         INTEGER NOT NULL DEFAULT 0,
          cost_usd       REAL
        );
        CREATE UNIQUE INDEX idx_memory_passes_running ON memory_passes(principal_id) WHERE state = 'running';
        CREATE INDEX idx_memory_passes_recent ON memory_passes(principal_id, started_at);
        -- What a pass did not keep, and why. The words are absent when showing them would undo a deletion or repeat a secret.
        CREATE TABLE memory_left_out (
          pass_id       TEXT NOT NULL REFERENCES memory_passes(pass_id) ON DELETE CASCADE,
          position      INTEGER NOT NULL,
          principal_id  TEXT NOT NULL,
          reason        TEXT NOT NULL,
          text          TEXT,
          -- Where those words were said, so they go when that conversation does.
          conversation_id TEXT,
          PRIMARY KEY (pass_id, position)
        );
        -- What the owner removed, as digests only: enough to refuse it again, not enough to read it back.
        CREATE TABLE memory_forgotten (
          principal_id  TEXT NOT NULL,
          digest        TEXT NOT NULL,
          forgotten_at  TEXT NOT NULL,
          -- One for each thing the owner took away, so they can be told how many. The other digests of it say 0.
          counted       INTEGER NOT NULL DEFAULT 0 CHECK (counted IN (0, 1)),
          PRIMARY KEY (principal_id, digest)
        ) WITHOUT ROWID;

        -- The spelling a voice turn arrived with when its project was not found, kept only until expires_at.
        CREATE TABLE heard_names (
          message_id       TEXT PRIMARY KEY,
          principal_id     TEXT NOT NULL,
          conversation_id  TEXT NOT NULL,
          heard            TEXT NOT NULL,
          revision         INTEGER NOT NULL,
          heard_at         TEXT NOT NULL,
          expires_at       TEXT NOT NULL
        );
        CREATE INDEX idx_heard_names_conversation ON heard_names(conversation_id, heard_at);
        -- A heard spelling the owner corrected to one project. An offered one works only in its conversation and expires;
        -- a kept one stays until the owner removes it. One spelling means one project within one scope.
        CREATE TABLE learned_names (
          name_id            TEXT PRIMARY KEY,
          principal_id       TEXT NOT NULL,
          heard              TEXT NOT NULL,
          heard_key          TEXT NOT NULL,
          project_id         TEXT NOT NULL,
          project_name       TEXT NOT NULL,
          repository_id      TEXT NOT NULL,
          scope              TEXT NOT NULL CHECK (scope IN ('node','conversation')),
          conversation_id    TEXT NOT NULL,
          state              TEXT NOT NULL CHECK (state IN ('offered','kept')),
          origin             TEXT NOT NULL CHECK (origin IN ('voice','typed','imported')),
          source_message_id  TEXT,
          source_revision    INTEGER,
          created_at         TEXT NOT NULL,
          edited_at          TEXT,
          expires_at         TEXT,
          CHECK (state = 'kept' OR (scope = 'conversation' AND expires_at IS NOT NULL))
        );
        CREATE UNIQUE INDEX idx_learned_names_heard
          ON learned_names(principal_id, heard_key, CASE scope WHEN 'node' THEN '' ELSE conversation_id END);
        CREATE INDEX idx_learned_names_conversation ON learned_names(conversation_id);

        CREATE INDEX idx_messages_role_created ON messages(role, created_at, message_id);
      `);
    },
  },
  {
    version: 57,
    name: "pairing_comparison_and_forgetting",
    // An older build removes a note without marking the model sessions that hold it, and pairs a machine again beside the
    // number of the pairing before it.
    reversible: false,
    up(db) {
      db.exec(`
        -- The number both screens show while two nodes are paired. Null for a peer whose build has none.
        ALTER TABLE peers ADD COLUMN comparison TEXT;

        -- When keeping what the owner says was paused, and until when. What was said in between is never read. Written by
        -- the setting's own table, so no way of changing or undoing it can forget to, and a node that was not looking
        -- at the time still knows.
        CREATE TABLE memory_pauses (
          principal_id  TEXT NOT NULL,
          from_at       TEXT NOT NULL,
          to_at         TEXT
        );
        CREATE INDEX idx_memory_pauses_principal ON memory_pauses(principal_id, from_at);
        CREATE TRIGGER memory_learning_chosen AFTER INSERT ON preferences WHEN new.key = 'memory.learning' BEGIN
          INSERT INTO memory_pauses(principal_id, from_at) SELECT new.principal_id, new.created_at
            WHERE CASE WHEN json_valid(new.value) THEN json_extract(new.value, '$.mode') END = 'paused';
        END;
        CREATE TRIGGER memory_learning_changed AFTER UPDATE ON preferences WHEN new.key = 'memory.learning' BEGIN
          UPDATE memory_pauses SET to_at = new.created_at WHERE principal_id = new.principal_id AND to_at IS NULL
            AND CASE WHEN json_valid(new.value) THEN json_extract(new.value, '$.mode') END IS NOT 'paused';
          INSERT INTO memory_pauses(principal_id, from_at) SELECT new.principal_id, new.created_at
            WHERE CASE WHEN json_valid(new.value) THEN json_extract(new.value, '$.mode') END = 'paused'
              AND NOT EXISTS (SELECT 1 FROM memory_pauses WHERE principal_id = new.principal_id AND to_at IS NULL);
        END;
        CREATE TRIGGER memory_learning_unset AFTER DELETE ON preferences WHEN old.key = 'memory.learning' BEGIN
          UPDATE memory_pauses SET to_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE principal_id = old.principal_id AND to_at IS NULL;
        END;
        -- One that is paused already has been since its setting was last written, as far as anything here says.
        INSERT INTO memory_pauses(principal_id, from_at) SELECT principal_id, created_at FROM preferences
          WHERE key = 'memory.learning' AND CASE WHEN json_valid(value) THEN json_extract(value, '$.mode') END = 'paused';

        -- Which notes each model session was given, by id and never by their words. A session holds what it was given for
        -- as long as it lasts, so one that holds a note the owner has since removed or reworded is outdated and ends.
        CREATE TABLE memory_given (
          session_id  TEXT NOT NULL,
          memory_id   TEXT NOT NULL,
          outdated    INTEGER NOT NULL DEFAULT 0 CHECK (outdated IN (0, 1)),
          PRIMARY KEY (session_id, memory_id)
        ) WITHOUT ROWID;
        CREATE INDEX idx_memory_given_memory ON memory_given(memory_id);
      `);
    },
  },
  {
    version: 58,
    name: "task_follow_ups",
    // An older build never reads this table: work that waits simply does not start there. What it deletes takes these
    // rows along by itself, so nobody's words stay behind.
    reversible: true,
    up(db) {
      db.exec(`
        -- Work that starts once another piece of work has succeeded, under the id its task will have. The task itself is
        -- made only then, because what the first one made is part of it.
        CREATE TABLE task_follow_ups (
          task_id          TEXT PRIMARY KEY,
          after_task_id    TEXT NOT NULL CHECK (after_task_id <> task_id),
          node_id          TEXT NOT NULL,
          conversation_id  TEXT NOT NULL REFERENCES conversations(conversation_id) ON DELETE CASCADE,
          state            TEXT NOT NULL CHECK (state IN ('waiting', 'held', 'started', 'dropped')),
          -- Why the first one did not let it start, as a code. Only for one that is held.
          reason           TEXT,
          request          TEXT NOT NULL,
          created_at       TEXT NOT NULL,
          updated_at       TEXT NOT NULL
        );
        CREATE INDEX idx_task_follow_ups_after ON task_follow_ups(after_task_id);
        CREATE INDEX idx_task_follow_ups_conversation ON task_follow_ups(conversation_id);
      `);
    },
  },
  {
    version: 59,
    name: "coding_agent_activity",
    // An older build reads neither table, and what it deletes of a run goes with the run through the trigger.
    reversible: true,
    up(db) {
      db.exec(`
        -- What a coding agent's run reported as it went: its messages and tool calls, one row each, redacted and bounded
        -- before they are written. An entry that changes keeps its position and takes a new seq, which a reader's cursor
        -- follows.
        CREATE TABLE coding_agent_activity (
          run_id    TEXT NOT NULL,
          entry_id  TEXT NOT NULL,
          position  INTEGER NOT NULL,
          seq       INTEGER NOT NULL,
          kind      TEXT NOT NULL CHECK (kind IN ('message','tool')),
          document  TEXT NOT NULL,
          PRIMARY KEY (run_id, entry_id)
        ) WITHOUT ROWID;
        CREATE INDEX idx_coding_agent_activity_seq ON coding_agent_activity(run_id, seq);
        CREATE INDEX idx_coding_agent_activity_kind ON coding_agent_activity(run_id, kind, position);

        -- The counters of one run's activity, the agent's list of steps as last reported, and the changed files as the
        -- node last read them from the run's copy.
        CREATE TABLE coding_agent_progress (
          run_id    TEXT PRIMARY KEY,
          seq       INTEGER NOT NULL DEFAULT 0,
          position  INTEGER NOT NULL DEFAULT 0,
          dropped   INTEGER NOT NULL DEFAULT 0,
          plan      TEXT,
          changes   TEXT
        );

        -- Whatever removes a run, a deleted conversation included, removes what it reported. A later step that makes
        -- coding_agent_runs again has to make this trigger again with it.
        CREATE TRIGGER coding_agent_activity_goes_with_its_run AFTER DELETE ON coding_agent_runs BEGIN
          DELETE FROM coding_agent_activity WHERE run_id = old.run_id;
          DELETE FROM coding_agent_progress WHERE run_id = old.run_id;
        END;
      `);
    },
  },
  {
    version: 60,
    name: "package_data_sources",
    // Only additions an older build never reads.
    reversible: true,
    up(db) {
      db.exec(`
        -- Which npm package, git repository or folder each thing kept under a package id belongs to, so that another
        -- source listed under the same id is not given it. The source is the JSON of an installed source identity.
        CREATE TABLE package_instance_sources (
          instance_id  TEXT PRIMARY KEY,
          package_id   TEXT NOT NULL,
          source       TEXT NOT NULL,
          recorded_at  TEXT NOT NULL
        );

        -- value_updated_at names the stored value the record is about: a value written without one (by an older build)
        -- is placed again from the install history.
        CREATE TABLE package_secret_sources (
          principal_id      TEXT NOT NULL,
          name              TEXT NOT NULL,
          package_id        TEXT NOT NULL,
          source            TEXT NOT NULL,
          value_updated_at  TEXT NOT NULL,
          PRIMARY KEY (principal_id, name, package_id)
        );

        -- A value that another source's value replaced under the same name, kept for the source it was given to.
        -- Read only by the secret broker, like credentials; removing the name removes these with it.
        CREATE TABLE package_kept_secrets (
          principal_id      TEXT NOT NULL,
          name              TEXT NOT NULL,
          package_id        TEXT NOT NULL,
          source            TEXT NOT NULL,
          value             TEXT NOT NULL,
          injection_policy  TEXT NOT NULL,
          kept_at           TEXT NOT NULL,
          PRIMARY KEY (principal_id, name, package_id, source)
        );

        -- An older build removes a key without knowing the values kept beside it; they go with the name all the same.
        CREATE TRIGGER package_kept_secrets_go_with_the_name AFTER DELETE ON credentials
        BEGIN
          DELETE FROM package_kept_secrets WHERE principal_id = OLD.principal_id AND name = OLD.name;
        END;

        ALTER TABLE package_connections ADD COLUMN source TEXT;

        -- An account connection that another source's connection replaced, kept with its tokens for the source it was
        -- made for. package_connections stays one per package, which is all an older build knows how to read. Read only
        -- by the connection broker, like package_connection_tokens.
        CREATE TABLE package_kept_connections (
          principal_id        TEXT NOT NULL,
          package_id          TEXT NOT NULL,
          source              TEXT NOT NULL,
          connection_ref      TEXT NOT NULL,
          provider            TEXT NOT NULL,
          declaration_digest  TEXT NOT NULL,
          state               TEXT NOT NULL,
          granted_scopes      TEXT NOT NULL,
          access_expires_at   TEXT,
          reason              TEXT,
          connected_at        TEXT NOT NULL,
          updated_at          TEXT NOT NULL,
          access_token        TEXT,
          refresh_token       TEXT,
          PRIMARY KEY (principal_id, package_id, source)
        );

        -- A git address with credentials, as a listing named it: the fingerprint its fetched copy's folder starts with,
        -- and the address without the credentials. It is how an install known only by that folder is read as the same
        -- repository as one that recorded its source. Neither column holds a credential.
        CREATE TABLE package_git_addresses (
          copy_prefix  TEXT PRIMARY KEY,
          url          TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 61,
    name: "widget_draft_versions",
    // Only an added column with a default, which an older build never reads.
    reversible: true,
    up(db) {
      db.exec(`
        -- Counts the changes to a widget's unsaved draft, so a window that has not seen the newer words is told instead
        -- of writing over them.
        ALTER TABLE widget_state ADD COLUMN draft_version INTEGER NOT NULL DEFAULT 0;
      `);
    },
  },
  {
    version: 62,
    name: "pin_last_refresh",
    // Only an added nullable column, which an older build never reads.
    reversible: true,
    up(db) {
      db.exec(`
        -- When a pinned view the person asked to keep up to date was last let read again, so the bound holds across
        -- reloads and several windows.
        ALTER TABLE pins ADD COLUMN last_polled_at TEXT;
      `);
    },
  },
  {
    version: 63,
    name: "mcp_app_views",
    // Only a new table, which an older build never reads; its rows go with their instance through the foreign key.
    reversible: true,
    up(db) {
      db.exec(`
        -- A tool result drawn by the UI its MCP server names (MCP Apps). Only the node writes these rows.
        CREATE TABLE mcp_app_views (
          instance_id    TEXT PRIMARY KEY REFERENCES widget_instances(instance_id) ON DELETE CASCADE,
          package_id     TEXT NOT NULL,
          generation_id  TEXT NOT NULL,
          capability_ref TEXT NOT NULL,
          document       TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 64,
    name: "coding_agent_amendments",
    // Only a new table, which an older build never reads; its rows go with their run through the trigger.
    reversible: true,
    up(db) {
      db.exec(`
        -- What a person added to a coding agent's work while it ran, so that whoever reviews the work is told of it.
        -- Words are kept only of guidance that did or may have reached the agent: none of what was refused or held back
        -- as a secret.
        CREATE TABLE coding_agent_amendments (
          seq     INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id  TEXT NOT NULL,
          words   TEXT,
          status  TEXT NOT NULL CHECK (status IN ('accepted', 'unconfirmed', 'refused', 'secret')),
          at      TEXT NOT NULL,
          CHECK (words IS NULL OR status IN ('accepted', 'unconfirmed'))
        );
        CREATE INDEX idx_coding_agent_amendments_run ON coding_agent_amendments(run_id);

        -- Whatever removes a run, a deleted conversation included, removes what was added to it. A later step that makes
        -- coding_agent_runs again has to make this trigger again with it.
        CREATE TRIGGER coding_agent_amendments_go_with_their_run AFTER DELETE ON coding_agent_runs BEGIN
          DELETE FROM coding_agent_amendments WHERE run_id = old.run_id;
        END;
      `);
    },
  },
  {
    version: 65,
    name: "permission_memory",
    // Only new tables, which an older build never reads; it asks every time, as it always did.
    reversible: true,
    up(db) {
      db.exec(`
        -- What the person chose to have remembered. Only their own answer on a host card writes a row.
        CREATE TABLE permission_grants (
          grant_id      TEXT PRIMARY KEY,
          principal_id  TEXT NOT NULL,
          document      TEXT NOT NULL,
          created_at    TEXT NOT NULL,
          expires_at    TEXT,
          revoked_at    TEXT
        );
        CREATE INDEX idx_permission_grants_live ON permission_grants(principal_id) WHERE revoked_at IS NULL;

        -- What a card offered to remember, kept by the node so an answer can never widen it.
        CREATE TABLE permission_grant_offers (
          approval_id   TEXT PRIMARY KEY,
          principal_id  TEXT NOT NULL,
          document      TEXT NOT NULL
        );

        -- What a task was for when its approval was asked, so a yes is not carried to work that has since changed.
        CREATE TABLE approval_intents (
          approval_id   TEXT PRIMARY KEY,
          goal          TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 66,
    name: "standing_intent_envelopes",
    // No table changes: standing intents keep their record as a document, which may now carry a calendar schedule and
    // the envelope its runs are held to. An older build would read such a calendar as a one-time timer and start runs
    // without looking at the envelope, so it must not open the database again. Records already there are unchanged.
    reversible: false,
    up() {},
  },
  {
    version: 67,
    name: "skill_revisions",
    // Only new tables, which an older build never reads; its skills are the files on disk, as they were.
    reversible: true,
    up(db) {
      db.exec(`
        -- A revision and an evaluation are written once: what was evaluated is what may be activated.
        CREATE TABLE skill_revisions (
          node_id       TEXT NOT NULL,
          skill_name    TEXT NOT NULL,
          revision_id   TEXT NOT NULL,
          document      TEXT NOT NULL,
          created_at    TEXT NOT NULL,
          PRIMARY KEY (node_id, skill_name, revision_id)
        );
        CREATE TABLE skill_evaluations (
          evaluation_id         TEXT PRIMARY KEY,
          node_id               TEXT NOT NULL,
          skill_name            TEXT NOT NULL,
          candidate_revision_id TEXT NOT NULL,
          control_revision_id   TEXT NOT NULL,
          document              TEXT NOT NULL,
          evaluated_at          TEXT NOT NULL
        );
        CREATE INDEX idx_skill_evaluations_candidate ON skill_evaluations(node_id, skill_name, candidate_revision_id);
        CREATE TRIGGER skill_revisions_are_not_edited BEFORE UPDATE ON skill_revisions BEGIN
          SELECT RAISE(ABORT, 'a skill revision is never edited');
        END;
        CREATE TRIGGER skill_evaluations_are_not_edited BEFORE UPDATE ON skill_evaluations BEGIN
          SELECT RAISE(ABORT, 'a skill evaluation is never edited');
        END;
        CREATE TRIGGER skill_revisions_are_not_deleted BEFORE DELETE ON skill_revisions BEGIN
          SELECT RAISE(ABORT, 'a skill revision is never deleted');
        END;
        CREATE TRIGGER skill_evaluations_are_not_deleted BEFORE DELETE ON skill_evaluations BEGIN
          SELECT RAISE(ABORT, 'a skill evaluation is never deleted');
        END;
        -- REPLACE removes the old row without firing a delete trigger, so a second insert of a key is refused itself.
        CREATE TRIGGER skill_revisions_are_not_replaced BEFORE INSERT ON skill_revisions
        WHEN EXISTS (SELECT 1 FROM skill_revisions WHERE node_id = NEW.node_id AND skill_name = NEW.skill_name AND revision_id = NEW.revision_id)
        BEGIN
          SELECT RAISE(ABORT, 'a skill revision is never replaced');
        END;
        CREATE TRIGGER skill_evaluations_are_not_replaced BEFORE INSERT ON skill_evaluations
        WHEN EXISTS (SELECT 1 FROM skill_evaluations WHERE evaluation_id = NEW.evaluation_id)
        BEGIN
          SELECT RAISE(ABORT, 'a skill evaluation is never replaced');
        END;

        -- What evaluating cost, one row per model call.
        CREATE TABLE skill_evaluation_costs (
          cost_id       TEXT PRIMARY KEY,
          node_id       TEXT NOT NULL,
          skill_name    TEXT NOT NULL,
          revision_id   TEXT NOT NULL,
          model         TEXT NOT NULL,
          tokens        INTEGER NOT NULL,
          cost_usd      REAL,
          at            TEXT NOT NULL
        );

        -- Which revision is in use, and was: one active per skill, as for package generations.
        CREATE TABLE skill_generations (
          generation_id          TEXT PRIMARY KEY,
          node_id                TEXT NOT NULL,
          skill_name             TEXT NOT NULL,
          revision_id            TEXT NOT NULL,
          replaced_generation_id TEXT,
          reason                 TEXT NOT NULL,
          activated_by           TEXT NOT NULL,
          activated_at           TEXT NOT NULL,
          superseded_at          TEXT,
          regressed_at           TEXT,
          rejected_at            TEXT
        );
        CREATE UNIQUE INDEX idx_skill_generations_active ON skill_generations(node_id, skill_name) WHERE superseded_at IS NULL;

        CREATE TABLE skill_canaries (
          canary_id     TEXT PRIMARY KEY,
          node_id       TEXT NOT NULL,
          skill_name    TEXT NOT NULL,
          revision_id   TEXT NOT NULL,
          started_by    TEXT NOT NULL,
          started_at    TEXT NOT NULL,
          ended_at      TEXT,
          ending        TEXT
        );
        CREATE UNIQUE INDEX idx_skill_canaries_open ON skill_canaries(node_id, skill_name) WHERE ended_at IS NULL;

        -- How work that used a canary or an active generation went: a reference and whether it failed, no content.
        CREATE TABLE skill_outcomes (
          subject_id    TEXT NOT NULL,
          ref           TEXT NOT NULL,
          failed        INTEGER NOT NULL,
          recorded_at   TEXT NOT NULL,
          PRIMARY KEY (subject_id, ref)
        );
      `);
    },
  },
  {
    version: 68,
    name: "work_run_backend",
    // Two columns an older build never reads. It knows no other backend, so it treats an interrupted `pi-durable` run as
    // its own and may run the request again from the start on the Pi backend, with a real model (Autonomous mode, under
    // a day old, not yet re-run). That work is read-only, so the cost of a downgrade is the tokens.
    reversible: true,
    up(db) {
      db.exec(`
        -- Which execution backend owns a run. NULL is the Pi coding-agent backend, every run from before this included.
        ALTER TABLE work_runs ADD COLUMN backend TEXT;
        -- That backend's own id for the run's transcript.
        ALTER TABLE work_runs ADD COLUMN backend_ref TEXT;
      `);
    },
  },
  {
    version: 69,
    name: "reach_consents",
    // A new table an older build never reads: it asks again where this build would have gone on, which is the safe way round.
    reversible: true,
    up(db) {
      db.exec(`
        -- A person's standing or per-task yes to one reach-expansion option, until they take it back. A "once" yes is the
        -- approval itself and is not kept here.
        CREATE TABLE reach_consents (
          consent_id  TEXT PRIMARY KEY,
          node_id     TEXT NOT NULL,
          summary     TEXT NOT NULL,
          document    TEXT NOT NULL,
          granted_at  TEXT NOT NULL,
          revoked_at  TEXT
        );
      `);
    },
  },
  {
    version: 70,
    name: "work_run_max_tokens",
    // A column an older build never reads: it runs an interrupted request again under its own default budget.
    reversible: true,
    up(db) {
      db.exec(`
        -- The token limit a background request was given, so running it again after an interruption keeps it.
        ALTER TABLE work_runs ADD COLUMN max_tokens INTEGER;
      `);
    },
  },
  {
    version: 71,
    name: "intent_runs_skipped",
    // An older build has no word for a skipped run and cannot list one.
    reversible: false,
    up(db) {
      db.exec(`
        -- A run closed without being done because it had waited too long or a newer one replaced it. Not a failure.
        -- SQLite cannot widen a CHECK, so the table is rebuilt; nothing references it.
        CREATE TABLE intent_runs_next (
          run_id      TEXT PRIMARY KEY,
          intent_id   TEXT NOT NULL REFERENCES persistent_intents(intent_id),
          signal_id   TEXT NOT NULL REFERENCES signal_deliveries(signal_id),
          task_id     TEXT NOT NULL,
          state       TEXT NOT NULL CHECK (state IN ('pending', 'started', 'reminded', 'failed', 'skipped')),
          reason      TEXT,
          created_at  TEXT NOT NULL,
          updated_at  TEXT NOT NULL,
          UNIQUE (intent_id, signal_id)
        );
        INSERT INTO intent_runs_next SELECT run_id, intent_id, signal_id, task_id, state, reason, created_at, updated_at
          FROM intent_runs ORDER BY rowid;
        DROP TABLE intent_runs;
        ALTER TABLE intent_runs_next RENAME TO intent_runs;
        CREATE INDEX idx_intent_runs_intent ON intent_runs(intent_id, created_at);
      `);
    },
  },
];

function readAll<T>(db: Database, sql: string): T[] {
  return db.prepare(sql).all() as T[];
}

export interface MigrationResult {
  from: number;
  to: number;
  applied: number[];
}

export function currentSchemaVersion(db: Database): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
  return Number(row?.user_version ?? 0);
}

/**
 * The oldest build that may open a database at `version`, named by the last schema version that build knows: the last step
 * so far that an older build cannot live with.
 */
export function oldestBuildFor(version: number, migrations: readonly Migration[] = MIGRATIONS): number {
  return Math.max(0, ...migrations.filter((step) => step.version <= version && !step.reversible).map((step) => step.version));
}

/**
 * The oldest build the database itself says may open it, or undefined when no build has written that down.
 *
 * It sits beside `user_version` in the file's header, for the same reason: no table has to exist for it to be read, a
 * copy made with VACUUM INTO keeps it, and it changes in the same transaction as the step that raised it. It is stored one
 * higher than it is, so a database nobody wrote it into (0) is told apart from one any build may open.
 */
export function recordedOldestBuild(db: Database): number | undefined {
  const row = db.prepare("PRAGMA application_id").get() as { application_id?: number } | undefined;
  const stored = Number(row?.application_id ?? 0);
  return stored > 0 ? stored - 1 : undefined;
}

function recordOldestBuild(db: Database, oldest: number): void {
  // Like user_version, this accepts no bound parameter, and the value is an integer from our own migration list.
  db.exec(`PRAGMA application_id = ${String(oldest + 1)}`);
}

/** A database a newer version of Clark wrote, and changed in a way this version cannot follow. It is left alone. */
export class DatabaseIsNewerError extends Error {
  readonly found: number;
  readonly supported: number;

  constructor(found: number, supported: number) {
    super(
      `this data was written by a newer version of Clark (database version ${String(found)}, and this version knows up to ${String(supported)}). ` +
        "Nothing was changed. Update Clark, or restore a backup made with this version.",
    );
    this.name = "DatabaseIsNewerError";
    this.found = found;
    this.supported = supported;
  }
}

/**
 * Validate the migration list before touching a database.
 *
 * Versions must be unique, increasing and consecutive from the first one. `migrate()` records only the highest version
 * applied, so a gap would let a lower-numbered migration merged later be skipped for good on every database already
 * past it, without a word.
 */
export function assertMigrationListIsSane(
  migrations: readonly Migration[] = MIGRATIONS,
): void {
  const seen = new Set<number>();
  let previous = 0;
  for (const migration of migrations) {
    if (seen.has(migration.version)) {
      throw new Error(`duplicate migration version ${migration.version}`);
    }
    if (migration.version <= previous) {
      throw new Error(
        `migration ${migration.version} (${migration.name}) is out of order; expected a version greater than ${previous}`,
      );
    }
    if (seen.size > 0 && migration.version !== previous + 1) {
      throw new Error(
        `migration ${migration.version} (${migration.name}) leaves a gap; expected version ${previous + 1}`,
      );
    }
    seen.add(migration.version);
    previous = migration.version;
  }
}

/**
 * Apply every pending migration.
 *
 * Each migration runs in its own transaction so that a failure leaves the
 * database at the last fully-applied version. A partially applied migration is
 * worse than a stopped upgrade, because the next boot would then reason from a
 * version number that does not describe the actual schema.
 *
 * A database past the last migration this build knows is opened only when it says a build this old may
 * (`recordedOldestBuild`): every step since then only added what this build never reads. Any other, and one that does not
 * say, is refused as it is found (`DatabaseIsNewerError`): what a newer build stores may not mean the same here, and
 * running on it could leave it unreadable to the newer one.
 */
export function migrate(
  db: Database,
  migrations: readonly Migration[] = MIGRATIONS,
): MigrationResult {
  assertMigrationListIsSane(migrations);
  const from = currentSchemaVersion(db);
  const supported = migrations.at(-1)?.version ?? 0;
  if (from > supported) {
    const oldest = recordedOldestBuild(db);
    if (oldest === undefined || oldest > supported) throw new DatabaseIsNewerError(from, supported);
    // What the newer build wrote down stands: it knows its own steps, and this one does not.
    return { from, to: from, applied: [] };
  }
  const applied: number[] = [];

  for (const migration of migrations) {
    if (migration.version <= from) continue;
    transaction(db, () => {
      migration.up(db);
      // user_version does not accept a bound parameter, and the value is a
      // validated integer from our own migration list.
      db.exec(`PRAGMA user_version = ${migration.version}`);
      recordOldestBuild(db, oldestBuildFor(migration.version, migrations));
    });
    applied.push(migration.version);
  }

  // A database that needed no step may be from before this was written down.
  const oldest = oldestBuildFor(currentSchemaVersion(db), migrations);
  if (recordedOldestBuild(db) !== oldest) recordOldestBuild(db, oldest);

  return { from, to: currentSchemaVersion(db), applied };
}

/**
 * Report migrations that cannot be rolled back.
 *
 * An upgrade plan needs to know which steps a binary downgrade would not undo, so
 * the answer is computed rather than left to whoever reads the release notes.
 */
export function irreversibleUpgradeSteps(
  from: number,
  migrations: readonly Migration[] = MIGRATIONS,
): Migration[] {
  return migrations.filter((migration) => migration.version > from && !migration.reversible);
}
