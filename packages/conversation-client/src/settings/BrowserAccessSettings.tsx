import { type ReactElement, useCallback, useEffect, useState } from "react";

import {
  BROWSER_CAPABILITIES,
  type BrowserCapability,
  type BrowserCapabilityState,
  type NodeEnvironment,
  type WebSessionView,
} from "@clarkcant/contracts";

import { GatewayError, type GatewayClient } from "../api.ts";
import { readableInstant } from "../blocks.tsx";
import { NOT_USED_YET, browserCapabilities } from "../browser-capabilities.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import { SIGN_IN_COMMAND, SIGN_IN_COMMAND_IN_DOCKER } from "../WebSignIn.tsx";
import { useScreenShape } from "../workspace/projection/screen-shape.ts";
import { AddPhone } from "./AddPhone.tsx";
import { SettingsRow } from "./controls/primitives.tsx";

/**
 * The browsers let in to this node, and which computer has what.
 *
 * The second half is three lists and never one: what the browser on this desk offers, what the computer Clark runs on
 * has, and which other computers are paired with it. Merged, they would offer a microphone the server does not have
 * and a folder the laptop cannot see.
 */
export function BrowserAccessSettings({ client }: { client: GatewayClient }): ReactElement {
  return (
    <>
      <SignedInBrowsers client={client} />
      <WhatIsWhere client={client} />
    </>
  );
}

type BrowsersReading =
  | { kind: "loading" | "older" | "failed" }
  /** `openAt` is where a phone can open Clark, `null` when nowhere, and absent for a browser that may not let one in. */
  | { kind: "known"; sessions: WebSessionView[]; openAt?: string | null | undefined };

export function SignedInBrowsers({ client }: { client: GatewayClient }): ReactElement {
  const t = useT();
  const [reading, setReading] = useState<BrowsersReading>({ kind: "loading" });
  const [outcome, setOutcome] = useState<"revoked" | "failed" | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    try {
      setReading({ kind: "known", ...(await client.webSessions()) });
    } catch (cause) {
      setReading({ kind: cause instanceof GatewayError && cause.status === 404 ? "older" : "failed" });
    }
  }, [client]);
  useEffect(() => {
    void read();
  }, [read]);

  const revoke = async (act: () => Promise<void>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setOutcome(undefined);
    try {
      await act();
      setOutcome("revoked");
    } catch {
      setOutcome("failed");
    }
    await read();
    setBusy(false);
  };

  return (
    <section className="cc-panel-section" data-browser-access={reading.kind}>
      <h3>{t("webAccess.browsers.heading")}</h3>
      <BrowserList
        reading={reading}
        signedInHere={client.isWebSession}
        busy={busy}
        onRevoke={(sessionId) => void revoke(() => client.revokeWebSession(sessionId))}
        onRevokeOthers={() => void revoke(() => client.revokeWebSessions({ keepThis: client.isWebSession }))}
        onSignOut={() => void revoke(() => client.signOut())}
      />
      {reading.kind === "known" && reading.openAt !== undefined && <AddPhone client={client} openAt={reading.openAt} onUsed={() => void read()} />}
      <p className="cc-panel-note" role="status" data-browser-revoke={outcome} data-tone={outcome === "failed" ? "error" : undefined}>
        {outcome === undefined ? "" : t(outcome === "revoked" ? "webAccess.browsers.revoked" : "webAccess.browsers.revokeFailed")}
      </p>
    </section>
  );
}

export interface BrowserListProps {
  reading: BrowsersReading;
  /** This page is one of the browsers listed, rather than the node's own app. */
  signedInHere: boolean;
  busy: boolean;
  onRevoke: (sessionId: string) => void;
  onRevokeOthers: () => void;
  onSignOut: () => void;
}

export function BrowserList({ reading, signedInHere, busy, onRevoke, onRevokeOthers, onSignOut }: BrowserListProps): ReactElement {
  const t = useT();
  const locale = useLocale();
  if (reading.kind === "loading") return <p className="cc-panel-note">{t("settings.common.loading")}</p>;
  if (reading.kind === "older") return <p className="cc-panel-note">{t("webAccess.places.nodeOlder")}</p>;
  if (reading.kind !== "known") return <p className="cc-panel-note" role="alert">{t("webAccess.browsers.failed")}</p>;
  const { sessions } = reading;
  const others = sessions.filter((session) => !session.current);
  return (
    <>
      <p className="cc-panel-note">{t("webAccess.browsers.description")}</p>
      {sessions.length === 0 ? (
        <p className="cc-panel-note">{t("webAccess.browsers.none")}</p>
      ) : (
        <ul className="cc-browser-list">
          {sessions.map((session) => (
            <li key={session.sessionId} data-browser-session={session.sessionId} data-browser-current={session.current}>
              <SettingsRow
                label={session.label}
                description={fillMessage(t("webAccess.browsers.times"), {
                  created: readableInstant(session.createdAt, locale),
                  seen: readableInstant(session.lastSeenAt, locale),
                })}
              >
                {session.current ? (
                  <span className="cc-badge" data-tone="ok">{t("webAccess.browsers.this")}</span>
                ) : (
                  <button
                    type="button"
                    className="cc-action"
                    data-browser-revoke-one={session.sessionId}
                    aria-label={fillMessage(t("webAccess.browsers.revokeNamed"), { label: session.label })}
                    aria-disabled={busy}
                    onClick={() => onRevoke(session.sessionId)}
                  >
                    {t("webAccess.browsers.revoke")}
                  </button>
                )}
              </SettingsRow>
            </li>
          ))}
        </ul>
      )}
      <div className="cc-panel-row">
        {others.length > 0 && (
          <button type="button" className="cc-action" data-browser-revoke-others="true" aria-disabled={busy} onClick={onRevokeOthers}>
            {t(signedInHere ? "webAccess.browsers.revokeOthers" : "webAccess.browsers.revokeAll")}
          </button>
        )}
        {signedInHere && (
          <button type="button" className="cc-action" data-browser-sign-out="true" aria-disabled={busy} onClick={onSignOut}>
            {t("webAccess.browsers.signOut")}
          </button>
        )}
      </div>
      <p className="cc-panel-note">
        {t("webAccess.browsers.add")} <code>{SIGN_IN_COMMAND}</code>. {t("webAccess.browsers.addDocker")} <code>{SIGN_IN_COMMAND_IN_DOCKER}</code>
      </p>
    </>
  );
}

export type EnvironmentReading =
  | { kind: "loading" | "older" | "newer" | "failed" }
  | { kind: "known"; environment: NodeEnvironment };

function WhatIsWhere({ client }: { client: GatewayClient }): ReactElement {
  const touched = useScreenShape() !== "desktop";
  const [here, setHere] = useState<Record<BrowserCapability, BrowserCapabilityState> | undefined>(undefined);
  const [there, setThere] = useState<EnvironmentReading>({ kind: "loading" });
  useEffect(() => {
    let live = true;
    void browserCapabilities().then((states) => {
      if (live) setHere(states);
    });
    client.environment().then(
      (answer) => {
        if (live) setThere(answer.kind === "known" ? answer : { kind: "newer" });
      },
      (cause: unknown) => {
        if (live) setThere({ kind: cause instanceof GatewayError && cause.status === 404 ? "older" : "failed" });
      },
    );
    return () => {
      live = false;
    };
  }, [client]);
  return <Places here={here} there={there} cameraButton={touched} />;
}

const READING_NOTE = {
  loading: "settings.common.loading",
  older: "webAccess.places.nodeOlder",
  newer: "webAccess.places.nodeNewer",
  failed: "webAccess.places.failed",
} as const;

const RESOURCES = ["commands", "terminals", "projects", "model", "voice"] as const;

export function Places({
  here,
  there,
  cameraButton = false,
}: {
  here: Record<BrowserCapability, BrowserCapabilityState> | undefined;
  there: EnvironmentReading;
  /** Whether the message box has the button that opens the system's camera, as it does on a phone or a tablet. */
  cameraButton?: boolean;
}): ReactElement {
  const t = useT();
  const environment = there.kind === "known" ? there.environment : undefined;
  return (
    <section className="cc-panel-section" data-places="true">
      <h3>{t("webAccess.places.heading")}</h3>

      <div className="cc-place" data-place="browser">
        <h4>{t("webAccess.places.browser")}</h4>
        {here === undefined ? (
          <p className="cc-panel-note">{t("settings.common.loading")}</p>
        ) : (
          BROWSER_CAPABILITIES.map((capability) => <BrowserCapabilityRow key={capability} capability={capability} state={here[capability]} throughSystem={capability === "camera" && cameraButton} />)
        )}
      </div>

      <div className="cc-place" data-place="node">
        <h4>{fillMessage(t("webAccess.places.node"), { node: environment?.node.label ?? t("webAccess.files.thatNode") })}</h4>
        {there.kind !== "known" ? (
          <p className="cc-panel-note" data-environment={there.kind}>{t(READING_NOTE[there.kind])}</p>
        ) : (
          <>
            {there.environment.headless && <p className="cc-panel-note" data-node-headless="true">{t("webAccess.places.headless")}</p>}
            {RESOURCES.map((resource) => {
              const { available } = there.environment.resources[resource];
              return (
                <div key={resource} data-node-resource={resource}>
                  <SettingsRow
                    label={t(`webAccess.resource.${resource}`)}
                    state={available ? "ok" : "absent"}
                    {...(available ? {} : { description: t(`webAccess.missing.${resource}`) })}
                  >
                    <span className="cc-badge" data-tone={available ? "ok" : "warn"}>
                      {!available
                        ? t("webAccess.state.unsupported")
                        : resource === "projects"
                          ? fillMessage(t(there.environment.resources.projects.count === 1 ? "webAccess.resource.projectsCount.one" : "webAccess.resource.projectsCount"), { count: there.environment.resources.projects.count })
                          : t("webAccess.state.available")}
                    </span>
                  </SettingsRow>
                </div>
              );
            })}
          </>
        )}
      </div>

      {environment !== undefined && (
        <div className="cc-place" data-place="paired">
          <h4>{t("webAccess.places.paired")}</h4>
          {environment.pairedNodes.length === 0 ? (
            <p className="cc-panel-note">{t("webAccess.places.pairedNone")}</p>
          ) : (
            environment.pairedNodes.map((node) => <SettingsRow key={node.nodeId} label={node.label} description={t("webAccess.places.pairedOne")} />)
          )}
        </div>
      )}
    </section>
  );
}

/** A capability that is missing says why it is, and what works instead: a state alone would be a dead end. */
function BrowserCapabilityRow({
  capability,
  state: ofThePage,
  throughSystem,
}: {
  capability: BrowserCapability;
  state: BrowserCapabilityState;
  /** The system opens it for the person and hands over the one photo, so the page's own permission does not matter. */
  throughSystem: boolean;
}): ReactElement {
  const t = useT();
  const bySystem = throughSystem && ofThePage !== "unsupported";
  const state = bySystem ? "available" : ofThePage;
  const missing = state === "denied" || state === "insecure" || state === "unsupported";
  const unused = !missing && !bySystem && NOT_USED_YET.has(capability);
  return (
    <div data-browser-capability={capability} data-capability-state={state}>
      <SettingsRow
        label={t(`webAccess.capability.${capability}`)}
        state={missing ? "absent" : "ok"}
        {...(missing
          ? { description: `${t(`webAccess.why.${state}`)} ${t(`webAccess.instead.${capability}`)}` }
          : unused
            ? { description: t(`webAccess.instead.${capability}`) }
            : bySystem
              ? { description: t("webAccess.capability.cameraButton") }
              : {})}
      >
        <span className="cc-badge" data-tone={missing ? "warn" : unused ? undefined : "ok"}>
          {t(unused ? "webAccess.state.notUsed" : `webAccess.state.${state}`)}
        </span>
      </SettingsRow>
    </div>
  );
}
