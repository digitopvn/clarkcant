import { type ReactElement, type Ref, useCallback, useEffect, useRef, useState } from "react";

import { codingAgentCopyHoldsWork, type CodingAgentCopiesResponse, type CodingAgentCopy } from "@clarkcant/contracts";

import { GatewayError, type GatewayClient } from "../api.ts";
import { formatFileSize } from "../attachments.ts";
import { readableInstant } from "../blocks.tsx";
import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import type { MessageKey } from "../i18n/messages.ts";
import { SettingsRow } from "./controls/primitives.tsx";

type Found = CodingAgentCopiesResponse | "loading" | "failed";
type Translate = (key: MessageKey) => string;

/** What the last press came to, in the words shown below the list. */
export interface CopyOutcome { kind: "removed" | "opened" | (typeof REFUSALS)[number] | "failed"; project: string }
const REFUSALS = ["OPEN_UNAVAILABLE", "COPY_IN_USE", "COPY_CHANGED", "COPY_NOT_FOUND", "COPY_NOT_REMOVED"] as const;

/** A refusal in words. One this page does not know says no more than that it did not work. */
function refusedAs(cause: unknown): CopyOutcome["kind"] {
  const code = cause instanceof GatewayError ? cause.code : undefined;
  // The copy came to hold work after it was listed as holding none, which is one more way of having changed.
  if (code === "COPY_HOLDS_WORK") return "COPY_CHANGED";
  return REFUSALS.find((known) => known === code) ?? "failed";
}

/**
 * The copies of projects that coding agents worked in and that are still on the node's machine: what each is of and
 * was for, how large it is, what is in it and nowhere else, and a way to open or remove it.
 *
 * Read from disk each time the tab opens and after every press, so the list is what is there and not what was meant to
 * happen. A copy that holds work is removed only after the person has read what would be lost and chosen that.
 */
export function CodingAgentCopies({ client }: { client: Pick<GatewayClient, "codingAgentCopies" | "openCodingAgentCopy" | "removeCodingAgentCopy"> }): ReactElement {
  const [found, setFound] = useState<Found>("loading");
  const [asking, setAsking] = useState<CodingAgentCopy | undefined>(undefined);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [outcome, setOutcome] = useState<CopyOutcome | undefined>(undefined);
  const statusLine = useRef<HTMLParagraphElement>(null);

  const read = useCallback(async (signal?: AbortSignal): Promise<void> => {
    const answer = await client.codingAgentCopies(signal).catch(() => "failed" as const);
    if (signal?.aborted !== true) setFound(answer);
  }, [client]);
  useEffect(() => {
    const controller = new AbortController();
    void read(controller.signal);
    return () => { controller.abort(); };
  }, [read]);

  const act = async (copy: CodingAgentCopy, kind: "removed" | "opened", run: () => Promise<void>): Promise<void> => {
    if (busy !== undefined) return;
    setBusy(copy.copyId);
    setOutcome(undefined);
    const came = await run().then(() => kind, refusedAs);
    if (kind === "removed") await read();
    setAsking(undefined);
    setBusy(undefined);
    setOutcome({ kind: came, project: copy.project });
    // The buttons pressed may be gone with the copy, so a keyboard goes on from the line that says what happened.
    if (kind === "removed") statusLine.current?.focus();
  };

  return (
    <CodingAgentCopiesView
      found={found}
      asking={asking}
      busy={busy}
      outcome={outcome}
      statusLine={statusLine}
      onOpen={(copy) => void act(copy, "opened", () => client.openCodingAgentCopy(copy.copyId))}
      onRemove={(copy) => {
        if (busy !== undefined) return;
        setOutcome(undefined);
        if (codingAgentCopyHoldsWork(copy)) setAsking(copy);
        else void act(copy, "removed", () => client.removeCodingAgentCopy(copy, false));
      }}
      onKeep={() => { if (busy === undefined) setAsking(undefined); }}
      onDiscard={(copy) => void act(copy, "removed", () => client.removeCodingAgentCopy(copy, true))}
    />
  );
}

export interface CodingAgentCopiesViewProps {
  found: Found;
  /** The copy whose removal the person is being asked about, as it was listed when they pressed Remove. */
  asking?: CodingAgentCopy | undefined;
  /** The copy something is being done with. Nothing else can be pressed meanwhile. */
  busy?: string | undefined;
  outcome?: CopyOutcome | undefined;
  statusLine?: Ref<HTMLParagraphElement>;
  onOpen: (copy: CodingAgentCopy) => void;
  onRemove: (copy: CodingAgentCopy) => void;
  onKeep: () => void;
  onDiscard: (copy: CodingAgentCopy) => void;
}

export function CodingAgentCopiesView({ found, asking, busy, outcome, statusLine, onOpen, onRemove, onKeep, onDiscard }: CodingAgentCopiesViewProps): ReactElement {
  const t = useT();
  const locale = useLocale();
  // Where Remove was pressed, so that keeping a copy leaves the keyboard on its row.
  const returnTo = useRef<string | undefined>(undefined);
  return (
    <section className="cc-panel-section" data-agent-copies={typeof found === "string" ? found : "found"}>
      <h3>{t("settings.control.copies.heading")}</h3>
      <p className="cc-panel-note">{t("settings.control.copies.intro")}</p>
      {typeof found === "string" ? (
        <p className="cc-panel-note" role="status">{t(`settings.control.copies.${found}`)}</p>
      ) : found.copies.length === 0 ? (
        <p className="cc-panel-note">{t("settings.control.copies.none")}</p>
      ) : (
        <ul className="cc-browser-list">
          {found.copies.map((copy) => {
            const named = { project: copy.project };
            // A copy that changed since the question was asked is not the one the person read about.
            const asked = asking?.copyId === copy.copyId && asking.digest === copy.digest;
            return (
              <li key={copy.copyId} data-agent-copy={copy.copyId}>
                <SettingsRow
                  layout="stacked"
                  label={copy.agent === undefined ? copy.project : `${copy.project} · ${copy.agent}`}
                  description={copy.goal ?? t("settings.control.copies.noGoal")}
                >
                  <p className="cc-panel-note" data-agent-copy-holds={copy.onlyHere === undefined ? "unread" : codingAgentCopyHoldsWork(copy) ? "work" : "nothing"}>
                    {[...holds(copy, t), sizeOf(copy, t), ...(copy.changedAt === undefined ? [] : [fillMessage(t("settings.control.copies.changed"), { when: readableInstant(copy.changedAt, locale) })])].join(" · ")}
                  </p>
                  <p className="cc-panel-note"><code>{copy.path}</code></p>
                  {copy.inUse ? <p className="cc-panel-note" id={`cc-copy-in-use-${copy.copyId}`}>{t("settings.control.copies.inUse")}</p> : null}
                  {asked ? (
                    <Question copy={copy} removing={busy === copy.copyId} onKeep={onKeep} onDiscard={onDiscard} />
                  ) : (
                    <div className="cc-panel-row">
                      <button
                        type="button"
                        className="cc-action"
                        aria-label={fillMessage(t("settings.control.copies.openNamed"), named)}
                        aria-disabled={busy !== undefined}
                        onClick={() => { onOpen(copy); }}
                      >
                        {t("settings.control.copies.open")}
                      </button>
                      <button
                        type="button"
                        className="cc-action"
                        ref={(button) => {
                          if (button === null || returnTo.current !== copy.copyId) return;
                          returnTo.current = undefined;
                          button.focus();
                        }}
                        aria-label={fillMessage(t("settings.control.copies.removeNamed"), named)}
                        aria-disabled={busy !== undefined || copy.inUse}
                        {...(copy.inUse ? { "aria-describedby": `cc-copy-in-use-${copy.copyId}` } : {})}
                        onClick={() => {
                          if (copy.inUse) return;
                          returnTo.current = copy.copyId;
                          onRemove(copy);
                        }}
                      >
                        {t(busy === copy.copyId ? "settings.control.copies.removing" : "settings.control.copies.remove")}
                      </button>
                    </div>
                  )}
                </SettingsRow>
              </li>
            );
          })}
        </ul>
      )}
      {typeof found === "string" || found.omitted === 0 ? null : (
        <p className="cc-panel-note" data-agent-copies-omitted={found.omitted}>
          {fillMessage(t(counted("settings.control.copies.omitted", found.omitted)), { count: found.omitted })}
        </p>
      )}
      <p className="cc-panel-note" role="status" tabIndex={-1} ref={statusLine} data-agent-copy-outcome={outcome?.kind} data-tone={outcome === undefined || outcome.kind === "removed" || outcome.kind === "opened" ? undefined : "error"}>
        {outcome === undefined ? "" : fillMessage(t(`settings.control.copies.outcome.${outcome.kind}`), { project: outcome.project })}
      </p>
    </section>
  );
}

/** What would be lost, before it is. The keyboard starts on keeping the copy, so that Enter pressed twice loses nothing. */
function Question({ copy, removing, onKeep, onDiscard }: { copy: CodingAgentCopy; removing: boolean } & Pick<CodingAgentCopiesViewProps, "onKeep" | "onDiscard">): ReactElement {
  const t = useT();
  const question = fillMessage(t("settings.control.copies.ask"), { project: copy.project });
  return (
    <div role="group" aria-label={question} aria-describedby={`cc-copy-lost-${copy.copyId}`} data-agent-copy-asking="true">
      <p className="cc-setting-label">{question}</p>
      <p className="cc-panel-note" id={`cc-copy-lost-${copy.copyId}`}>{loses(copy, t).join(" ")}</p>
      <div className="cc-panel-row">
        <button type="button" className="cc-action" autoFocus aria-disabled={removing} onClick={onKeep}>{t("settings.control.copies.keep")}</button>
        <button type="button" className="cc-action" data-tone="danger" aria-disabled={removing} onClick={() => { onDiscard(copy); }}>
          {t(removing ? "settings.control.copies.removing" : "settings.control.copies.discard")}
        </button>
      </div>
    </div>
  );
}

type Counted = "omitted" | "holds.files" | "holds.commits" | "holds.ignoredWork" | "lose.files" | "lose.commits" | "lose.ignoredWork";
function counted<Key extends Counted>(key: `settings.control.copies.${Key}`, count: number): MessageKey {
  return `${key}.${count === 1 ? "one" : "many"}` as MessageKey;
}

function holds({ onlyHere }: CodingAgentCopy, t: Translate): string[] {
  if (onlyHere === undefined) return [t("settings.control.copies.holds.unread")];
  const { files, commits, ignored, ignoredWork } = onlyHere;
  return [
    ...(files === 0 && commits === 0 && ignoredWork === undefined ? [t("settings.control.copies.holds.nothing")] : []),
    ...(files === 0 ? [] : [fillMessage(t(counted("settings.control.copies.holds.files", files)), { count: files })]),
    ...(commits === 0 ? [] : [fillMessage(t(counted("settings.control.copies.holds.commits", commits)), { count: commits })]),
    ...(ignoredWork === undefined ? [] : [fillMessage(t(counted("settings.control.copies.holds.ignoredWork", ignoredWork.count)), { count: ignoredWork.count })]),
    ...(ignored ? [t("settings.control.copies.holds.ignored")] : []),
  ];
}

function loses({ onlyHere, branch }: CodingAgentCopy, t: Translate): string[] {
  const { files, commits, ignored, ignoredWork } = onlyHere ?? { files: 0, commits: 0, ignored: false };
  return [
    ...(onlyHere === undefined ? [t("settings.control.copies.lose.unread")] : []),
    ...(files === 0 ? [] : [fillMessage(t(counted("settings.control.copies.lose.files", files)), { count: files })]),
    ...(commits === 0 || branch !== undefined ? [] : [fillMessage(t(counted("settings.control.copies.lose.commits", commits)), { count: commits })]),
    ...(ignoredWork === undefined ? [] : [
      fillMessage(t(counted("settings.control.copies.lose.ignoredWork", ignoredWork.count)), { count: ignoredWork.count, names: ignoredWork.names.join(", ") }),
    ]),
    ...(ignored ? [t("settings.control.copies.lose.ignored")] : []),
    ...(commits === 0 || branch === undefined ? [] : [fillMessage(t("settings.control.copies.stay"), { branch })]),
    t("settings.control.copies.noUndo"),
  ];
}

function sizeOf({ bytes, bytesExact }: CodingAgentCopy, t: Translate): string {
  return bytesExact ? formatFileSize(bytes) : fillMessage(t("settings.control.copies.atLeast"), { size: formatFileSize(bytes) });
}
