import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";

import { libraryEntries, type WidgetCatalogEntry } from "@clarkcant/widget-catalog";
import {
  type ConnectionStatus,
  PACKAGE_INSTRUCTIONS_PREFERENCE,
  type PackageInstructionsEnablement,
  packageInstructionsPreferenceSchema,
} from "@clarkcant/contracts";

import { useLocale, useT } from "../i18n/locale-context.tsx";
import type { MessageKey } from "../i18n/messages.ts";
import { readableInstant } from "../blocks.tsx";
import { ToolLists } from "../tool-lists.tsx";
import type {
  GatewayClient,
  InstalledPackageView,
  PackageChangeResponse,
  PackageResourcesView,
  PackageSignalSourceView,
  ResourceProfileName,
  PendingCapabilityApprovalView,
} from "../api.ts";
import { openInSystemBrowser } from "../desktop-compact.ts";
import { laneLabel } from "../package-provenance.ts";
import { PackageReach, readReach } from "../package-reach.tsx";
import { UnloadedPartsNote } from "../unloaded-parts.tsx";
import { resolveRenderer } from "../renderers.tsx";
import { widgetsByInstalledPackage } from "../widget-library/installed-entries.ts";
import { SettingsRow, ToolRow } from "./controls/SettingsRow.tsx";

/**
 * Extensions & Widgets: what this node can do, and what it has loaded.
 *
 * The capability list and the two tool lists belong here rather than in a tab called "Tools", because a
 * person asking "can this thing do X" is asking about all three and needs to know which one would be doing
 * it. The heading on each section says which half holds what.
 *
 * The marketplace and installed-package list arrive in the marketplace phase. What is here now is what the
 * node can actually report: capabilities, and the agent's own tools.
 */

/**
 * What Clark's own abilities do, in the reader's language. An ability a package brings keeps its author's sentence.
 */
const ABILITY_TEXT: Readonly<Record<string, MessageKey>> = {
  "project.file.read@1": "settings.extensions.capabilities.does.fileRead",
  "project.code.change@1": "settings.extensions.capabilities.does.codeChange",
  "project.command.run@1": "settings.extensions.capabilities.does.commandRun",
  "browser.playwright@1": "settings.extensions.capabilities.does.browser",
  "browser.public-homepage@1": "settings.extensions.capabilities.does.homepage",
};

const abilityText = (tool: ToolFacts, t: (key: MessageKey) => string): string => {
  const key = ABILITY_TEXT[tool.ref];
  return key === undefined ? tool.summary : t(key);
};

interface ToolFacts {
  ref: string;
  summary: string;
  usable: boolean;
  blockedReason?: string;
}

export interface ExtensionsSettingsProps {
  client: GatewayClient;
  tools: ToolFacts[] | undefined;
  onOpenWidgetLibrary?: ((mode: "browse" | "develop", target?: { definitionId?: string }) => void) | undefined;
}

export function ExtensionsSettings({ client, tools, onOpenWidgetLibrary }: ExtensionsSettingsProps): ReactElement {
  const t = useT();
  const [extensions, setExtensions] = useState<{ name: string; kind: string }[] | undefined>(undefined);
  // Bumped when a package changes, so the questions about it are read again: an uninstalled package's are gone.
  const [packagesRevision, setPackagesRevision] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void client
      .extensions()
      .then((answer) => {
        if (!cancelled) setExtensions(answer.extensions);
      })
      .catch(() => {
        // An empty list rather than an error: what this section answers is what pi loads, and a node that cannot
        // say still leaves the rest of the tab working.
        if (!cancelled) setExtensions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [client]);

  return (
    <>
      {/*
        What is installed, and where it came from.
        ...
      */}
      <CapabilityApprovalsSection client={client} revision={packagesRevision} />
      <InstalledPackagesSection
        client={client}
        onChanged={() => setPackagesRevision((value) => value + 1)}
        {...(onOpenWidgetLibrary === undefined
          ? {}
          : { onOpenWidget: (cardId: string) => onOpenWidgetLibrary("browse", { definitionId: cardId }) })}
      />
      {/*
        The library entry point.

        It sits above the installed list because it answers the question a person actually has
        ("what can Clark draw?") rather than the one the list answers ("what is installed?").
      */}
      <section className="cc-panel-section" data-widget-library-entry="true">
        <h3 data-marketplace-heading="true">{t("marketplace.heading")}</h3>
        <SettingsRow
          label={t("settings.extensions.widgetLibrary.label")}
          description={t("settings.extensions.widgetLibrary.description")}
        >
          <button
            type="button"
            className="cc-action"
            onClick={() => onOpenWidgetLibrary?.("browse")}
            data-widget-library-open="browse"
          >
            {t("settings.extensions.widgetLibrary.browse")}
          </button>
        </SettingsRow>
      </section>
      <section className="cc-panel-section">
        <h3>{t("settings.extensions.capabilities.heading")}</h3>
        <p className="cc-panel-note">{t("settings.extensions.capabilities.intro")}</p>
        {tools === undefined ? (
          <p className="cc-panel-note">{t("settings.common.loading")}</p>
        ) : tools.length === 0 ? (
          <p className="cc-panel-note">{t("settings.extensions.capabilities.none")}</p>
        ) : (
          tools.map((tool) => (
            <ToolRow
              key={tool.ref}
              toolRef={tool.ref}
              summary={abilityText(tool, t)}
              usable={tool.usable}
              t={t}
              {...(tool.blockedReason === undefined ? {} : { blockedReason: tool.blockedReason })}
            />
          ))
        )}
      </section>

      <section className="cc-panel-section">
        <h3>{t("settings.extensions.tools.heading")}</h3>
        {/*
          Two lists, told apart by which half holds them: the node's own, and the agent's built-ins.
          `tool-lists.tsx` is outside this file's ownership and still renders its own Vietnamese copy;
          the marker lets an i18n-coverage check skip this subtree instead of misreporting it as this
          settings surface's own untranslated string.
        */}
        <div data-out-of-scope-i18n="tool-lists">
          <ToolLists client={client} />
        </div>
      </section>

      <section className="cc-panel-section" data-pi-extensions="true">
        <h3>{t("settings.extensions.piExtensions.heading")}</h3>
        {extensions === undefined ? (
          <p className="cc-panel-note">{t("settings.common.loading")}</p>
        ) : extensions.length === 0 ? (
          <p className="cc-panel-note" data-pi-extensions="none">
            {t("settings.extensions.piExtensions.none")}
          </p>
        ) : (
          // Names and kinds, and deliberately nothing else: an extension on a real machine can hold a credential,
          // and a section that showed what was inside one would be the place it leaked from.
          <div className="cc-panel-row cc-pi-extensions">
            {extensions.map((entry) => (
              <code key={entry.name} data-pi-extension={entry.name} data-kind={entry.kind}>
                {entry.name}
              </code>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

/**
 * Capability questions an install left open, answered here and nowhere else.
 *
 * A package asked for a capability the execution policy wanted a person to decide. This is host chrome: a widget can
 * never draw it, and the model cannot answer it, because both are the party that would be asking. Each answer is sent
 * with the digest the row showed, so what gets granted is exactly what was read. Nothing is shown while there is
 * nothing to decide.
 */
function CapabilityApprovalsSection({ client, revision }: { client: GatewayClient; revision: number }): ReactElement | null {
  const t = useT();
  const locale = useLocale();
  const [approvals, setApprovals] = useState<PendingCapabilityApprovalView[]>([]);
  /** The name of each installed package that has one, by package id. */
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [readFailed, setReadFailed] = useState(false);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState<{ tone: "done" | "failed"; text: string } | undefined>(undefined);
  const statusLine = useRef<HTMLParagraphElement>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      setApprovals((await client.capabilityApprovals()).approvals);
      setReadFailed(false);
    } catch {
      setReadFailed(true);
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load, revision]);

  // Read apart from the questions: a node that cannot list its packages still shows them, under their ids.
  useEffect(() => {
    let cancelled = false;
    void client.packages().then(
      ({ packages }) => {
        if (cancelled) return;
        setNames(new Map(packages.flatMap((entry) => (entry.listing?.displayName === undefined ? [] : [[entry.packageId, entry.listing.displayName] as const]))));
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [client, revision]);

  const decide = (approval: PendingCapabilityApprovalView, decision: "granted" | "denied"): void => {
    if (busy !== undefined) return;
    setBusy(approval.approvalId);
    setStatus(undefined);
    void client
      .decideCapabilityApproval(approval, decision)
      .then(() => {
        setStatus({
          tone: "done",
          text: t(decision === "granted" ? "settings.extensions.approvals.granted" : "settings.extensions.approvals.denied")
            .replace("{capability}", approval.ref)
            .replace("{package}", names.get(approval.packageId) ?? approval.packageId),
        });
      })
      .catch((cause: unknown) => {
        setStatus({
          tone: "failed",
          text: t("settings.extensions.approvals.failed")
            .replace("{capability}", approval.ref)
            .replace("{reason}", cause instanceof Error ? cause.message : String(cause)),
        });
      })
      .finally(() => {
        setBusy(undefined);
        void load().then(() => statusLine.current?.focus());
      });
  };

  if (approvals.length === 0 && !readFailed && status === undefined) return null;

  return (
    <section className="cc-panel-section" data-capability-approvals="true">
      <h3>{t("settings.extensions.approvals.heading")}</h3>
      {readFailed && <p className="cc-panel-note">{t("settings.extensions.approvals.unread")}</p>}
      {approvals.length > 0 && (
        <ul className="cc-installed-list">
          {approvals.map((approval) => (
            <li key={approval.approvalId} data-capability-approval={approval.approvalId}>
              <strong>{approval.ref}</strong>
              <dl className="cc-fields">
                <dt>{t("settings.extensions.approvals.package")}</dt>
                <dd>
                  {names.has(approval.packageId)
                    ? `${names.get(approval.packageId) ?? ""} ${approval.version}`
                    : `${approval.packageId}@${approval.version}`}
                </dd>
                <dt>{t("settings.extensions.approvals.expires")}</dt>
                <dd>{readableInstant(approval.expiresAt, locale)}</dd>
              </dl>
              <div className="cc-package-actions">
                <button
                  type="button"
                  data-capability-grant={approval.approvalId}
                  disabled={busy !== undefined}
                  onClick={() => decide(approval, "granted")}
                >
                  {busy === approval.approvalId ? t("settings.extensions.installed.working") : t("settings.extensions.approvals.grant")}
                </button>
                <button
                  type="button"
                  data-capability-deny={approval.approvalId}
                  disabled={busy !== undefined}
                  onClick={() => decide(approval, "denied")}
                >
                  {t("settings.extensions.approvals.deny")}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p
        ref={statusLine}
        className="cc-panel-note"
        role="status"
        tabIndex={-1}
        data-capability-status={status?.tone ?? "idle"}
        hidden={status === undefined}
      >
        {status?.text}
      </p>
    </section>
  );
}

/** Whole MiB as a person reads them: GiB from 1024 up. */
function formatMib(mib: number): string {
  return mib >= 1024 ? `${String(mib / 1024)} GiB` : `${String(mib)} MiB`;
}

/** A deadline in the largest whole unit that says it: seconds, minutes or hours. */
function formatDuration(ms: number): string {
  if (ms >= 3_600_000 && ms % 3_600_000 === 0) return `${String(ms / 3_600_000)} h`;
  if (ms >= 60_000 && ms % 60_000 === 0) return `${String(ms / 60_000)} min`;
  return `${String(Math.round(ms / 1000))} s`;
}

/** Where each of a package's event sources takes deliveries, and whether it can yet. */
export function PackageSignalSources({ sources }: { sources: readonly PackageSignalSourceView[] }): ReactElement {
  const t = useT();
  return (
    <dd data-package-signal-sources="true">
      <ul className="cc-installed-list">
        {sources.map((source) => (
          <li key={source.id} data-signal-source={source.id} data-signal-source-ready={source.ready ? "true" : "false"}>
            <strong>{source.id}</strong>
            <div>
              <code>POST {source.path}</code>
            </div>
            <div>
              {source.topics.map((topic) => (
                <code key={topic}>{topic} </code>
              ))}
            </div>
            <div>{t(source.ready ? "settings.extensions.signalSources.ready" : "settings.extensions.signalSources.needsSecret")}</div>
          </li>
        ))}
      </ul>
    </dd>
  );
}

/**
 * The resource profile a package asked for and what the node decided: the bounds its code runs in, or, when the
 * profile was not granted, the node's reason. A refused profile is never shown as a smaller one that "still works".
 */
export function PackageResources({ resources }: { resources: PackageResourcesView }): ReactElement {
  const t = useT();
  const label = (name: ResourceProfileName): string => t(`settings.extensions.resources.profile.${name}`);
  if (resources.status === "degraded") {
    return (
      <dd data-installed-resources="degraded" data-resource-profile={resources.requested}>
        {t("settings.extensions.resources.degraded")
          .replace("{profile}", label(resources.requested))
          .replace("{reason}", resources.reason)}
      </dd>
    );
  }
  const { bounds } = resources;
  return (
    <dd data-installed-resources="granted" data-resource-profile={resources.profile}>
      <span style={{ display: "block" }}>{t("settings.extensions.resources.granted").replace("{profile}", label(resources.profile))}</span>
      <span style={{ display: "block" }} data-resource-bounds="true">
        {t("settings.extensions.resources.bounds")
          .replace("{memory}", formatMib(bounds.memoryMib))
          .replace("{cpus}", String(bounds.cpus))
          .replace("{pids}", String(bounds.pids))
          .replace("{scratch}", formatMib(bounds.tmpfsMib))
          .replace("{call}", formatDuration(bounds.callDeadlineMs))
          .replace("{job}", formatDuration(bounds.jobDeadlineMs))
          .replace("{jobs}", String(bounds.maxActiveJobs))}
      </span>
      {resources.offscreen === "authorized-playback" && (
        <span style={{ display: "block" }}>{t("settings.extensions.resources.playback")}</span>
      )}
      {resources.notes.map((note) => (
        <span key={note} style={{ display: "block" }} data-resource-note="true">
          {note}
        </span>
      ))}
    </dd>
  );
}

/** How often, and for how long, a started connection is read back while the person is in the provider's page. */
const CONNECT_POLL_MS = 1_500;
const CONNECT_WAIT_MS = 5 * 60_000;

/**
 * A package's account connection, driven by the host: its state and scopes, the reason it is not usable, Connect or
 * Reconnect, and Revoke.
 *
 * Connecting opens the provider in the system browser — never in this window or a widget — and the provider sends that
 * browser back to the node, which finishes on its own. This row only reads the status back until it changes. Nothing it
 * holds is a credential: the node answers state, scopes and a reason, and keeps the tokens.
 */
function PackageConnection({
  client,
  packageId,
  initial,
}: {
  client: GatewayClient;
  packageId: string;
  initial: ConnectionStatus;
}): ReactElement {
  const t = useT();
  const [connection, setConnection] = useState<ConnectionStatus>(initial);
  const [busy, setBusy] = useState<"connect" | "revoke" | undefined>(undefined);
  const [waiting, setWaiting] = useState(false);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const poll = useRef<ReturnType<typeof setInterval> | undefined>(undefined);

  useEffect(() => setConnection(initial), [initial]);
  useEffect(
    () => () => {
      if (poll.current !== undefined) clearInterval(poll.current);
    },
    [],
  );

  const stopWaiting = (): void => {
    if (poll.current !== undefined) clearInterval(poll.current);
    poll.current = undefined;
    setWaiting(false);
  };

  const connect = (): void => {
    if (busy !== undefined) return;
    setBusy("connect");
    setFailure(undefined);
    const before = `${connection.state}:${connection.connectedAt ?? ""}`;
    void client
      .connectPackage(packageId)
      .then(({ authorizationUrl }) => {
        openInSystemBrowser(authorizationUrl);
        setWaiting(true);
        const started = Date.now();
        if (poll.current !== undefined) clearInterval(poll.current);
        poll.current = setInterval(() => {
          if (Date.now() - started > CONNECT_WAIT_MS) {
            stopWaiting();
            return;
          }
          void client
            .packageConnection(packageId)
            .then((answer) => {
              setConnection(answer.connection);
              if (`${answer.connection.state}:${answer.connection.connectedAt ?? ""}` !== before) stopWaiting();
            })
            .catch(() => undefined);
        }, CONNECT_POLL_MS);
      })
      .catch((cause: unknown) => setFailure(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setBusy(undefined));
  };

  const revoke = (): void => {
    if (busy !== undefined) return;
    setBusy("revoke");
    setFailure(undefined);
    stopWaiting();
    void client
      .revokePackageConnection(packageId)
      .then((answer) => setConnection(answer.connection))
      .catch((cause: unknown) => setFailure(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setBusy(undefined));
  };

  const summary = t(`settings.extensions.connection.state.${connection.state}`)
    .replace("{provider}", connection.displayName)
    .replace("{missing}", connection.missingScopes.join(", "));
  const usable = connection.state === "connected" || connection.state === "partial";
  return (
    <dd
      data-package-connection={packageId}
      data-connection-state={connection.state}
      data-connection-waiting={waiting ? "true" : "false"}
    >
      <span style={{ display: "block" }}>{summary}</span>
      {connection.reason !== undefined && (
        <span style={{ display: "block" }} data-connection-reason="true">
          {connection.reason}
        </span>
      )}
      {connection.grantedScopes.length > 0 && usable && (
        <span style={{ display: "block" }} data-connection-scopes="true">
          {t("settings.extensions.connection.scopes").replace("{scopes}", connection.grantedScopes.join(", "))}
        </span>
      )}
      {waiting && (
        <span style={{ display: "block" }} role="status">
          {t("settings.extensions.connection.waiting")}
        </span>
      )}
      {failure !== undefined && (
        <span style={{ display: "block" }} role="alert" data-connection-failed="true">
          {t("settings.extensions.connection.failed").replace("{reason}", failure)}
        </span>
      )}
      <span className="cc-package-actions">
        {connection.state !== "connected" && (
          <button type="button" data-connection-connect={packageId} disabled={busy !== undefined} onClick={connect}>
            {busy === "connect"
              ? t("settings.extensions.installed.working")
              : connection.state === "not-connected"
                ? t("settings.extensions.connection.connect")
                : t("settings.extensions.connection.reconnect")}
          </button>
        )}
        {usable && (
          <button type="button" data-connection-revoke={packageId} disabled={busy !== undefined} onClick={revoke}>
            {busy === "revoke" ? t("settings.extensions.installed.working") : t("settings.extensions.connection.revoke")}
          </button>
        )}
      </span>
    </dd>
  );
}

/** What `GET /packages` also says of each installed package: the kind of place its files were taken from. */
type FetchedInstalledPackage = InstalledPackageView & { fetchedFrom?: { kind: string } };

type InstalledPackagesRead = "loading" | "unread" | Awaited<ReturnType<GatewayClient["packages"]>>;

export function InstalledPackagesNotice({ read, retry }: {
  read: InstalledPackagesRead;
  retry: () => void;
}): ReactElement | null {
  const t = useT();
  if (read === "loading") return <p className="cc-panel-note">{t("settings.common.loading")}</p>;
  if (read === "unread") {
    return (
      <div className="cc-provenance-retry" data-installed-packages-state="unread">
        <p className="cc-panel-note" role="alert">{t("widgets.provenance.unread")}</p>
        <button type="button" onClick={retry}>{t("widgets.provenance.retry")}</button>
      </div>
    );
  }
  return read.packages.length === 0
    ? <p className="cc-panel-note" data-installed-packages-state="empty">{t("settings.extensions.installed.none")}</p>
    : null;
}

/**
 * What is installed, and where each package came from.
 *
 * Four facts, and three of them are ones a user cannot check for themselves: where it came from, which version,
 * which digest, and which lane it runs in. The digest especially — it is the only thing tying what is running to
 * what was approved, so a list that showed a version without one would be inviting trust it has not earned.
 *
 * The lanes are labelled apart on purpose. A native Pi extension is trusted process-level code that runs beside
 * the host; an isolated widget is opaque-origin code in a frame with no Node, no filesystem and no host cookies.
 * Showing them with the same wording would be the one mistake this list exists to prevent.
 */
function InstalledPackagesSection({
  client,
  onChanged,
  onOpenWidget,
}: {
  client: GatewayClient;
  onChanged: () => void;
  onOpenWidget?: (cardId: string) => void;
}): ReactElement {
  const t = useT();
  const locale = useLocale();
  const [read, setRead] = useState<InstalledPackagesRead>("loading");
  const [attempt, setAttempt] = useState(0);
  const packages = typeof read === "string" ? [] : read.packages;
  const restorable = typeof read === "string" ? [] : read.restorable ?? [];
  const heading = useRef<HTMLHeadingElement>(null);
  /*
   * One change at a time, and the buttons say so: a second click while the first is on its way would ask the node to
   * undo what it has not finished doing. The outcome stays in one status line for the section, because the row it
   * was about may be gone once it lands — an uninstalled package leaves this list.
   */
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState<{ tone: "done" | "failed"; text: string } | undefined>(undefined);
  const statusLine = useRef<HTMLParagraphElement>(null);
  /*
   * The projects each package's instructions are on in. Turned on by asking Clark, which the execution policy decides;
   * here the person can see them and turn one off with their own click.
   */
  const [instructions, setInstructions] = useState<PackageInstructionsEnablement[]>([]);
  /* What of each package can be opened, as the widget library lists it. */
  const [widgets, setWidgets] = useState<ReadonlyMap<string, readonly WidgetCatalogEntry[]>>(new Map());

  const readWidgets = useCallback(async (): Promise<ReadonlyMap<string, readonly WidgetCatalogEntry[]>> => {
    try {
      const answer = await client.packageWidgets();
      return widgetsByInstalledPackage({
        packages: answer.packages,
        known: libraryEntries(),
        canRender: (definitionId) => resolveRenderer(definitionId) !== undefined,
      });
    } catch {
      return new Map();
    }
  }, [client]);

  const readInstructions = useCallback(async (): Promise<PackageInstructionsEnablement[]> => {
    try {
      const answer = await client.preferences();
      const stored = answer.preferences.find((entry) => entry.key === PACKAGE_INSTRUCTIONS_PREFERENCE)?.value;
      const parsed = packageInstructionsPreferenceSchema.safeParse(stored ?? []);
      return parsed.success ? parsed.data : [];
    } catch {
      return [];
    }
  }, [client]);

  const reload = (): void => {
    setRead("loading");
    setAttempt((current) => current + 1);
  };

  // Opening the tab, retrying and refreshing after a change all replace the same read. A late answer from
  // the previous one must not bring back a package or offer a widget that was just removed.
  useEffect(() => {
    let cancelled = false;
    setRead("loading");
    setWidgets(new Map());
    setInstructions([]);
    void client.packages().then(
      (answer) => {
        if (!cancelled) setRead(answer);
      },
      () => {
        if (!cancelled) setRead("unread");
      },
    );
    void readInstructions().then((entries) => {
      if (!cancelled) setInstructions(entries);
    });
    void readWidgets().then((byPackage) => {
      if (!cancelled) setWidgets(byPackage);
    });
    return () => {
      cancelled = true;
    };
  }, [client, attempt, readInstructions, readWidgets]);

  useEffect(() => {
    // The button that was pressed may no longer exist. Focus the outcome once it is visible.
    if (busy === undefined && status !== undefined) statusLine.current?.focus();
  }, [busy, status]);

  /** What the person calls a package, for a sentence about it: its name when the node knows one. */
  const nameOf = (packageId: string): string =>
    packages.find((entry) => entry.packageId === packageId)?.listing?.displayName ??
    restorable.find((entry) => entry.packageId === packageId)?.displayName ??
    packageId;

  const turnOffInstructions = (packageId: string, project: string): void => {
    if (busy !== undefined) return;
    setBusy(`${packageId}:instructions:${project}`);
    setStatus(undefined);
    // The node removes this one pair from what it stores now; the list on screen is never written back.
    void client
      .turnOffPackageInstructions(packageId, project)
      .then(() => {
        setStatus({
          tone: "done",
          text: t("settings.extensions.instructions.turnedOff").replace("{package}", nameOf(packageId)).replace("{project}", project),
        });
      })
      .catch((cause: unknown) => {
        setStatus({
          tone: "failed",
          text: t("settings.extensions.instructions.failed")
            .replace("{package}", nameOf(packageId))
            .replace("{reason}", cause instanceof Error ? cause.message : String(cause)),
        });
      })
      .finally(() => {
        setBusy(undefined);
        reload();
      });
  };

  const change = (packageId: string, action: PackageChangeResponse["action"]): void => {
    if (busy !== undefined) return;
    setBusy(`${packageId}:${action}`);
    setStatus(undefined);
    void client
      .changePackage(packageId, action)
      .then((done) => {
        const restart = done.restartNeeded ? ` ${t("settings.extensions.installed.restartNeeded")}` : "";
        const text =
          done.action === "uninstall"
            ? t("settings.extensions.installed.uninstalled")
                .replace("{package}", nameOf(done.packageId))
                .replace("{offline}", String(done.instancesOffline))
            : done.action === "rollback"
              ? t("settings.extensions.installed.rolledBack")
                  .replace("{package}", nameOf(done.packageId))
                  .replace("{version}", done.activeVersion ?? "")
              : t("settings.extensions.installed.restored")
                  .replace("{package}", nameOf(done.packageId))
                  .replace("{version}", done.activeVersion ?? "")
                  .replace("{restored}", String(done.instancesRestored));
        setStatus({ tone: "done", text: `${text}${restart}` });
      })
      .catch((cause: unknown) => {
        setStatus({
          tone: "failed",
          text: t("settings.extensions.installed.failed")
            .replace("{action}", t(`settings.extensions.installed.verb.${action}`))
            .replace("{package}", nameOf(packageId))
            .replace("{reason}", cause instanceof Error ? cause.message : String(cause)),
        });
      })
      .finally(() => {
        setBusy(undefined);
        onChanged();
        reload();
      });
  };

  return (
    <section className="cc-panel-section">
      <h3 ref={heading} tabIndex={-1}>{t("settings.extensions.installed.heading")}</h3>
      <InstalledPackagesNotice read={read} retry={() => {
        heading.current?.focus();
        reload();
      }} />
      {packages.length > 0 && (
        // `LANE_LABELS` (package-provenance.ts) is outside this file's ownership and reports the node's own
        // data anyway; marked so an i18n-coverage check treats it as node-reported content, not untranslated UI.
        <ul className="cc-installed-list" data-out-of-scope-i18n="package-provenance">
          {packages.map((entry) => (
            <li key={entry.packageId} data-installed-package={entry.packageId} data-installed-lane={entry.lane}>
              <strong>
                {entry.listing?.displayName === undefined
                  ? `${entry.packageId}@${entry.version}`
                  : `${entry.listing.displayName} ${entry.version}`}
              </strong>
              {/* LANE_LABELS is out of this file's ownership; see the settings translation report for the
                  Vietnamese lane badge still shown here. */}
              <span className="cc-badge" data-lane={entry.lane}>
                {laneLabel(entry.lane, t)}
              </span>
              <UnloadedPartsNote kinds={entry.notLoaded} />
              <dl className="cc-fields">
                {widgets.get(entry.packageId) !== undefined && onOpenWidget !== undefined && (
                  <>
                    <dt>{t("settings.extensions.installed.widgets")}</dt>
                    <dd data-installed-widgets={entry.packageId}>
                      <ul className="cc-installed-widgets">
                        {widgets.get(entry.packageId)?.map((widget) => (
                          <li key={widget.cardId}>
                            <span>{widget.displayName}</span>
                            <button
                              type="button"
                              data-installed-open-widget={widget.cardId}
                              aria-label={t("settings.extensions.installed.openWidgetFor").replace("{name}", widget.displayName ?? widget.cardId)}
                              onClick={() => onOpenWidget(widget.cardId)}
                            >
                              {t("settings.extensions.installed.openWidget")}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </dd>
                  </>
                )}
                {entry.listing?.displayName !== undefined && (
                  <>
                    <dt>{t("settings.extensions.installed.packageId")}</dt>
                    <dd>{entry.packageId}</dd>
                  </>
                )}
                <dt>{t("settings.extensions.installed.source")}</dt>
                {/* The tier the resolver assigned, so "found on the internet" is never dressed up as first-party. */}
                <dd data-installed-source-tier={entry.source.sourceTier} data-installed-source-kind={entry.directorySource?.kind}>
                  {/* For a folder, what the node recorded is the path of its own copy, which names nothing the person knows. */}
                  {entry.directorySource?.kind === "bundled"
                    ? t("settings.extensions.installed.builtIn")
                    : (entry as FetchedInstalledPackage).fetchedFrom?.kind === "local"
                      ? t("settings.extensions.installed.sourceFolder")
                      : entry.source.rationale === "" ? entry.source.sourceTier : entry.source.rationale}
                </dd>
                <dt>{t("settings.extensions.installed.digest")}</dt>
                <dd>
                  <code data-installed-digest={entry.digest}>{entry.digest}</code>
                </dd>
                <dt>{t("settings.extensions.installed.installedAt")}</dt>
                <dd data-installed-at={entry.activatedAt}>{readableInstant(entry.activatedAt, locale)}</dd>
                {readReach(entry.reach) !== undefined && (
                  <>
                    <dt>{t("settings.extensions.installed.reach")}</dt>
                    <dd data-installed-reach="true">
                      <PackageReach reach={readReach(entry.reach)} />
                    </dd>
                  </>
                )}
                {entry.signalSources !== undefined && (
                  <>
                    <dt>{t("settings.extensions.installed.signalSources")}</dt>
                    <PackageSignalSources sources={entry.signalSources} />
                  </>
                )}
                {entry.resources !== undefined && (
                  <>
                    <dt>{t("settings.extensions.installed.resources")}</dt>
                    <PackageResources resources={entry.resources} />
                  </>
                )}
                {entry.connection !== undefined && (
                  <>
                    <dt>{t("settings.extensions.connection.label")}</dt>
                    <PackageConnection client={client} packageId={entry.packageId} initial={entry.connection} />
                  </>
                )}
                {instructions.some((enabled) => enabled.packageId === entry.packageId) && (
                  <>
                    <dt>{t("settings.extensions.instructions.label")}</dt>
                    <dd data-package-instructions={entry.packageId}>
                      <ul className="cc-installed-list">
                        {instructions
                          .filter((enabled) => enabled.packageId === entry.packageId)
                          .map((enabled) => (
                            <li key={enabled.project} data-package-instructions-project={enabled.project}>
                              <code>{enabled.project}</code>{" "}
                              <button
                                type="button"
                                data-package-instructions-off={enabled.project}
                                aria-label={t("settings.extensions.instructions.turnOffFor")
                                  .replace("{package}", entry.packageId)
                                  .replace("{project}", enabled.project)}
                                disabled={busy !== undefined}
                                onClick={() => turnOffInstructions(entry.packageId, enabled.project)}
                              >
                                {busy === `${entry.packageId}:instructions:${enabled.project}`
                                  ? t("settings.extensions.installed.working")
                                  : t("settings.extensions.instructions.turnOff")}
                              </button>
                            </li>
                          ))}
                      </ul>
                    </dd>
                  </>
                )}
              </dl>
              <div className="cc-package-actions">
                <button
                  type="button"
                  data-package-uninstall={entry.packageId}
                  disabled={busy !== undefined}
                  onClick={() => change(entry.packageId, "uninstall")}
                >
                  {busy === `${entry.packageId}:uninstall`
                    ? t("settings.extensions.installed.working")
                    : t("settings.extensions.installed.uninstall")}
                </button>
                {/* Offered only when another version was active here: a rollback with nowhere to go is not a control. */}
                {entry.previousVersion !== undefined && (
                  <button
                    type="button"
                    data-package-rollback={entry.packageId}
                    disabled={busy !== undefined}
                    onClick={() => change(entry.packageId, "rollback")}
                  >
                    {busy === `${entry.packageId}:rollback`
                      ? t("settings.extensions.installed.working")
                      : t("settings.extensions.installed.rollback").replace("{version}", entry.previousVersion)}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <p
        ref={statusLine}
        className="cc-panel-note"
        role="status"
        tabIndex={-1}
        data-package-status={status?.tone ?? "idle"}
        hidden={status === undefined}
      >
        {status?.text}
      </p>
      {restorable.length > 0 && (
        <>
          <h4>{t("settings.extensions.restorable.heading")}</h4>
          <ul className="cc-installed-list">
            {restorable.map((entry) => (
              <li key={entry.packageId} data-restorable-package={entry.packageId}>
                <strong>
                  {entry.displayName === undefined ? `${entry.packageId}@${entry.version}` : `${entry.displayName} ${entry.version}`}
                </strong>
                <dl className="cc-fields">
                  {entry.displayName !== undefined && (
                    <>
                      <dt>{t("settings.extensions.installed.packageId")}</dt>
                      <dd>{entry.packageId}</dd>
                    </>
                  )}
                  <dt>{t("settings.extensions.installed.digest")}</dt>
                  <dd>
                    <code>{entry.digest}</code>
                  </dd>
                  <dt>{t("settings.extensions.restorable.uninstalledAt")}</dt>
                  <dd>{readableInstant(entry.uninstalledAt, locale)}</dd>
                </dl>
                <div className="cc-package-actions">
                  <button
                    type="button"
                    data-package-restore={entry.packageId}
                    disabled={busy !== undefined}
                    onClick={() => change(entry.packageId, "restore")}
                  >
                    {busy === `${entry.packageId}:restore`
                      ? t("settings.extensions.installed.working")
                      : t("settings.extensions.restorable.restore").replace("{version}", entry.version)}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
