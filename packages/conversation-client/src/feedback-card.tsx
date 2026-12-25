import { useState, type ReactElement } from "react";

import {
  type DiagnosticLine,
  type FeedbackCard,
  type FeedbackKind,
  type FeedbackPublication,
  type FeedbackPublishIntent,
  type FeedbackRequestInput,
  type SurfacePhase,
  REPORT_DESCRIPTION_MAX_CHARS,
  canRetry,
} from "@clarkcant/contracts";

import type { BlockActions, FeedbackCardState } from "./blocks.tsx";
import { useLocale } from "./i18n/locale-context.tsx";
import type { MessageKey } from "./i18n/messages.ts";
import { LiveNote } from "./surface-status.tsx";

/**
 * The host-owned Feedback Composer and its result, in the conversation (#510).
 *
 * `compose`: Bug or Feature, the person's words, whether safe diagnostics go with them and exactly which, a preview of
 * the issue as it would be filed, and Create issue. A report Clark or `/report bug …` already prepared arrives as a
 * compose card holding it: the exact issue, read-only, and Create issue — the only way that report is filed.
 * `result`: what the publish came to, written when it happened — the issue, what was shared, what was already filed,
 * how a feature fits the product, and whether Clark may offer to handle the issue. There is no Handle button: handling
 * is not available in this build, and the card says why. Check again only looks; Send again, offered once GitHub was
 * seen not to hold the report, is the one that sends.
 *
 * Without handlers — a transcript, a search result — and once a later result card answers it, a card draws the record
 * and no controls, because a button that cannot act, or has acted, is a fake control. The result is a pure function of
 * its props; the composer keeps only the text being typed, like a form card.
 */

type T = (key: MessageKey) => string;

/** Where a press on a feedback card stands, read through the shared status contract: a reply nobody can read is partial. */
export const FEEDBACK_PRESS_PHASE: Record<FeedbackCardState["status"], SurfacePhase | undefined> = {
  preparing: "pending",
  // A preview is shown in place, not said: nothing happened that the person has to hear about.
  prepared: undefined,
  publishing: "pending",
  done: "success",
  failed: "error",
  unknown: "partial",
};

function pressText(state: FeedbackCardState, t: T): string | undefined {
  switch (state.status) {
    case "preparing":
      return t("feedback.preview.loading");
    case "publishing":
      return t(state.intent === "check" ? "feedback.checking" : "feedback.creating");
    case "done":
      return t("feedback.created");
    case "failed":
      // An answer this app cannot read is already a whole sentence; any other failure is the node's reason in the card's,
      // which says the press can be tried again only where Try again is offered beside it.
      if (state.press === undefined) return state.message;
      return fill(t(state.next === "retry" ? "feedback.failed" : "feedback.failed.final"), { reason: state.message });
    case "unknown":
      return state.message;
    case "prepared":
      return undefined;
  }
}

/** A press that can be made again as it was: one that did not get through, or a publish whose outcome is not known. */
type RepeatablePress = Extract<FeedbackCardState, { status: "failed" | "unknown" }>;

/**
 * Moves focus from a pressed Try again or Check again to the note around it, which stays while the press runs and says
 * what it comes to: the button itself goes away with the state it was offered for, and focus must not fall to the page.
 */
function keepFocusOnNote(event: { currentTarget: Element } | undefined): void {
  const note = event?.currentTarget.closest<HTMLElement>("[data-feedback-press]");
  note?.focus();
}

/**
 * What a press on a feedback card came to, in live regions mounted with the card, so the answer is heard when it
 * arrives: a failure interrupts, anything else waits its turn. Beside it, what can help: Try again when the press did
 * not get through or its outcome is not known, and sending it again is safe (`canRetry`); Check again whenever whether
 * the report was filed is not known. Nothing is offered for a refusal the node decided.
 */
function FeedbackPressNote({
  state,
  t,
  onRetry,
  onCheck,
}: {
  state: FeedbackCardState | undefined;
  t: T;
  /** Repeats the press that failed; absent where the card cannot repeat it as it was (the words changed since). */
  onRetry?: (state: RepeatablePress) => void;
  /** Asks the node where the report stands; absent where the card already offers that press. */
  onCheck?: (reportId: string) => void;
}): ReactElement {
  const phase = state === undefined ? undefined : FEEDBACK_PRESS_PHASE[state.status];
  const retry =
    (state?.status === "failed" || state?.status === "unknown") && canRetry({ phase: "error", ...(state.next === undefined ? {} : { next: state.next }) })
      ? state
      : undefined;
  return (
    <div className="cc-feedback-press" data-feedback-press tabIndex={-1}>
      <LiveNote phase={phase} className="cc-command-status" data-result={state?.status === "done" || state?.status === "failed" || state?.status === "unknown" ? state.status : undefined}>
        {state === undefined ? undefined : pressText(state, t)}
      </LiveNote>
      {retry === undefined || onRetry === undefined ? null : (
        <div className="cc-command-actions">
          <button
            type="button"
            className="cc-chip"
            data-feedback-retry
            onClick={(event?: { currentTarget: Element }) => {
              keepFocusOnNote(event);
              onRetry(retry);
            }}
          >
            {t("surface.retry")}
          </button>
        </div>
      )}
      {state?.status !== "unknown" || onCheck === undefined ? null : (
        <div className="cc-command-actions">
          <button
            type="button"
            className="cc-chip"
            data-feedback-check-unread
            onClick={(event?: { currentTarget: Element }) => {
              keepFocusOnNote(event);
              onCheck(state.reportId);
            }}
          >
            {t("feedback.checkAgain")}
          </button>
        </div>
      )}
    </div>
  );
}

function fill(text: string, values: Record<string, string>): string {
  return Object.entries(values).reduce((acc, [key, value]) => acc.split(`{${key}}`).join(value), text);
}

function DiagnosticsList({ lines }: { lines: readonly DiagnosticLine[] }): ReactElement {
  return (
    <dl className="cc-feedback-diagnostics" data-feedback-diagnostics>
      {lines.map((line) => (
        <div key={line.label} className="cc-feedback-diagnostic">
          <dt>{line.label}</dt>
          <dd>{line.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function FeedbackCardBlock({ block, t, actions }: { block: FeedbackCard; t: T; actions?: BlockActions }): ReactElement | null {
  if (block.owner !== "host") return null;
  const answered = actions?.answeredFeedbackCards?.includes(block.cardId) === true;
  const live = actions?.onFeedbackCreate !== undefined && !answered;
  if (block.stage === "result") return <FeedbackResult block={block} t={t} {...(actions === undefined || !live ? {} : { actions })} />;
  if (block.reportId !== undefined && block.preview !== undefined) {
    return <FeedbackPrepared block={block} t={t} {...(live && actions !== undefined ? { actions } : {})} />;
  }
  if (!live) return <FeedbackComposeRecord block={block} t={t} answered={answered} />;
  return <FeedbackComposer block={block} t={t} actions={actions} state={actions?.feedback?.[block.cardId]} />;
}

/** The composer as a record: what it offered, with nothing to press. */
function FeedbackComposeRecord({ block, t, answered }: { block: FeedbackCard; t: T; answered: boolean }): ReactElement {
  return (
    <section
      className="cc-card cc-feedback-card"
      data-owner="host"
      data-feedback-stage="compose"
      {...(answered ? { "data-feedback-answered": true } : {})}
      aria-label={t("feedback.title.compose")}
    >
      <header className="cc-card-head">
        <h3 className="cc-card-title">{t("feedback.title.compose")}</h3>
      </header>
      <div className="cc-card-body">
        {block.kind === undefined ? null : <p className="cc-list-subtitle">{t(block.kind === "bug" ? "feedback.kind.bug" : "feedback.kind.feature")}</p>}
        {block.description === undefined ? null : <p className="cc-list-title">{block.description}</p>}
        <p className="cc-list-subtitle">{fill(t("feedback.repository"), { repo: block.repository })}</p>
        {answered ? (
          <p className="cc-command-status" data-result="done">
            {t("feedback.created")}
          </p>
        ) : null}
      </div>
    </section>
  );
}

/**
 * A report already prepared — by Clark, voice or `/report bug …` — exactly as Create issue would file it. Read-only:
 * what is shown is what is sent, and the person's press is the only thing that sends it. Without `actions` (a
 * snapshot, or once a result answers it) it is the record of what was offered.
 */
function FeedbackPrepared({ block, t, actions }: { block: FeedbackCard; t: T; actions?: BlockActions }): ReactElement | null {
  const reportId = block.reportId;
  const preview = block.preview;
  if (reportId === undefined || preview === undefined) return null;
  const state = actions?.feedback?.[block.cardId];
  const busy = state?.status === "publishing";
  const done = state?.status === "done";
  return (
    <section
      className="cc-card cc-feedback-card"
      data-owner="host"
      data-feedback-stage="compose"
      data-feedback-prepared={reportId}
      aria-label={t("feedback.title.compose")}
    >
      <header className="cc-card-head">
        <h3 className="cc-card-title">{t("feedback.title.compose")}</h3>
        {block.kind === undefined ? null : (
          <span className="cc-badge">{t(block.kind === "bug" ? "feedback.kind.bug" : "feedback.kind.feature")}</span>
        )}
      </header>
      <div className="cc-card-body">
        <div className="cc-feedback-preview" data-feedback-preview>
          <p className="cc-list-title">{t("feedback.preview.heading")}</p>
          {preview.duplicateOf === undefined ? null : (
            <p className="cc-list-subtitle" data-feedback-duplicate={preview.duplicateOf.number}>
              {fill(t("feedback.preview.duplicate"), { number: String(preview.duplicateOf.number) })}
            </p>
          )}
          {preview.searchUnavailable === undefined ? null : (
            <p className="cc-list-subtitle">{fill(t("feedback.preview.searchUnavailable"), { reason: preview.searchUnavailable })}</p>
          )}
          {block.title === undefined ? null : <p className="cc-list-title">{block.title}</p>}
          <pre className="cc-feedback-body">{preview.body}</pre>
        </div>
        <PhilosophyFit block={block} t={t} />
        <RelatedIssues block={block} t={t} />
        <details className="cc-feedback-shared" data-feedback-shared>
          <summary>{t("feedback.shared.summary")}</summary>
          <p className="cc-list-subtitle">{t("feedback.shared.words")}</p>
          {block.diagnostics.length > 0 ? <DiagnosticsList lines={block.diagnostics} /> : <p className="cc-list-subtitle">{t("feedback.shared.none")}</p>}
          <p className="cc-list-subtitle">{t("feedback.shared.never")}</p>
          <p className="cc-list-subtitle">{fill(t("feedback.repository"), { repo: block.repository })}</p>
        </details>
        {actions === undefined ? null : (
          <div className="cc-form-foot">
            {state === undefined || state.status === "prepared" ? <p className="cc-list-subtitle">{t("feedback.prepared.notSent")}</p> : null}
            <FeedbackPressNote
              state={state}
              t={t}
              onRetry={(failed) => actions.onFeedbackCreate?.({ cardId: block.cardId, reportId, intent: failed.intent ?? "send" })}
              onCheck={(id) => actions.onFeedbackCreate?.({ cardId: block.cardId, reportId: id, intent: "check" })}
            />
            {done ? null : (
              <div className="cc-command-actions">
                <button
                  type="button"
                  className="cc-action"
                  data-emphasis="primary"
                  data-feedback-create
                  disabled={busy}
                  onClick={() => actions.onFeedbackCreate?.({ cardId: block.cardId, reportId, intent: "send" })}
                >
                  {t("feedback.create")}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/** How a feature fits the product, as the host wrote it in the person's language. */
function PhilosophyFit({ block, t }: { block: FeedbackCard; t: T }): ReactElement | null {
  if (block.philosophy === undefined) return null;
  return (
    <div className="cc-feedback-philosophy" data-feedback-philosophy={block.philosophy.verdict}>
      <p className="cc-list-subtitle">
        {t(
          block.philosophy.verdict === "aligned"
            ? "feedback.philosophy.aligned"
            : block.philosophy.verdict === "aligned-with-constraints"
              ? "feedback.philosophy.constraints"
              : "feedback.philosophy.conflict",
        )}
      </p>
      {block.philosophy.constraints.length === 0 ? null : (
        <ul className="cc-list">
          {block.philosophy.constraints.map((constraint) => (
            <li key={constraint.invariant} className="cc-list-subtitle">
              {constraint.invariant}: {constraint.note}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What GitHub already holds that looks like this report, each with why it matched. */
function RelatedIssues({ block, t }: { block: FeedbackCard; t: T }): ReactElement | null {
  if (block.related === undefined || block.related.length === 0) return null;
  return (
    <details className="cc-feedback-related">
      <summary>{t("feedback.related")}</summary>
      <ul className="cc-list">
        {block.related.map((entry) => (
          <li key={entry.issue.number} className="cc-list-subtitle">
            <a href={entry.issue.url} target="_blank" rel="noopener noreferrer">
              #{entry.issue.number} {entry.issue.title}
            </a>{" "}
            ({entry.basis})
          </li>
        ))}
      </ul>
    </details>
  );
}

function FeedbackComposer({
  block,
  t,
  actions,
  state,
}: {
  block: FeedbackCard;
  t: T;
  actions: BlockActions | undefined;
  state: FeedbackCardState | undefined;
}): ReactElement {
  const [kind, setKind] = useState<FeedbackKind>(block.kind ?? "bug");
  const [description, setDescription] = useState(block.description ?? "");
  const [includeDiagnostics, setIncludeDiagnostics] = useState(true);
  const request: FeedbackRequestInput = { kind, description: description.trim(), source: "composer", includeDiagnostics };
  const busy = state?.status === "preparing" || state?.status === "publishing";
  const done = state?.status === "done";
  const empty = description.trim() === "";
  // Counted as the node counts it. Longer words are kept in the box and said to be too long, never cut.
  const length = description.trim().length;
  const tooLong = length > REPORT_DESCRIPTION_MAX_CHARS;
  const locale = useLocale();
  const count = (value: number): string => new Intl.NumberFormat(locale).format(value);
  const requestKey = JSON.stringify(request);
  const preview = state?.status === "prepared" && state.requestKey === requestKey ? state : undefined;
  const idPrefix = `feedback-${block.cardId}`;
  return (
    <section className="cc-card cc-feedback-card" data-owner="host" data-feedback-stage="compose" aria-label={t("feedback.title.compose")}>
      <header className="cc-card-head">
        <h3 className="cc-card-title">{t("feedback.title.compose")}</h3>
      </header>
      <div className="cc-card-body cc-feedback-form">
        <fieldset className="cc-feedback-kind" disabled={busy || done}>
          <legend className="cc-list-subtitle">{t("feedback.kind.label")}</legend>
          {(["bug", "feature"] as const).map((option) => (
            <label key={option} className="cc-feedback-kind-option">
              <input
                type="radio"
                name={`${idPrefix}-kind`}
                value={option}
                checked={kind === option}
                data-feedback-kind={option}
                onChange={() => setKind(option)}
              />{" "}
              {t(option === "bug" ? "feedback.kind.bug" : "feedback.kind.feature")}
            </label>
          ))}
        </fieldset>
        <label className="cc-list-subtitle" htmlFor={`${idPrefix}-description`}>
          {t("feedback.description.label")}
        </label>
        <textarea
          id={`${idPrefix}-description`}
          className="cc-field-input cc-feedback-description"
          data-feedback-description
          rows={4}
          aria-invalid={tooLong || undefined}
          {...(tooLong ? { "aria-describedby": `${idPrefix}-too-long` } : {})}
          disabled={busy || done}
          placeholder={t(kind === "bug" ? "feedback.description.placeholderBug" : "feedback.description.placeholderFeature")}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
        {tooLong ? (
          <p className="cc-field-error" id={`${idPrefix}-too-long`} role="status" data-feedback-too-long>
            {fill(t("feedback.description.tooLong"), { limit: count(REPORT_DESCRIPTION_MAX_CHARS), length: count(length) })}
          </p>
        ) : null}
        <label className="cc-feedback-include">
          <input
            type="checkbox"
            checked={includeDiagnostics}
            disabled={busy || done}
            data-feedback-include-diagnostics
            onChange={(event) => setIncludeDiagnostics(event.target.checked)}
          />{" "}
          {t("feedback.includeDiagnostics")}
        </label>
        <details className="cc-feedback-shared" data-feedback-shared>
          <summary>{t("feedback.shared.summary")}</summary>
          <p className="cc-list-subtitle">{t("feedback.shared.words")}</p>
          {includeDiagnostics && block.diagnostics.length > 0 ? (
            <DiagnosticsList lines={block.diagnostics} />
          ) : (
            <p className="cc-list-subtitle">{t("feedback.shared.none")}</p>
          )}
          <p className="cc-list-subtitle">{t("feedback.shared.never")}</p>
          <p className="cc-list-subtitle">{fill(t("feedback.repository"), { repo: block.repository })}</p>
        </details>
        {preview === undefined ? null : (
          <div className="cc-feedback-preview" data-feedback-preview>
            <p className="cc-list-title">{t("feedback.preview.heading")}</p>
            {preview.draft.duplicateOf === undefined ? null : (
              <p className="cc-list-subtitle" data-feedback-duplicate={preview.draft.duplicateOf.number}>
                {fill(t("feedback.preview.duplicate"), { number: String(preview.draft.duplicateOf.number) })}
              </p>
            )}
            {preview.draft.relatedSearch.state === "unavailable" ? (
              <p className="cc-list-subtitle">{fill(t("feedback.preview.searchUnavailable"), { reason: preview.draft.relatedSearch.reason })}</p>
            ) : null}
            <p className="cc-list-title">{preview.draft.title}</p>
            <pre className="cc-feedback-body">{preview.draft.duplicateOf === undefined ? preview.draft.body : (preview.draft.occurrence ?? preview.draft.body)}</pre>
          </div>
        )}
        <div className="cc-form-foot">
          <FeedbackPressNote
            state={state}
            t={t}
            // The same press again, only while the words are the ones it was for: other words are another report.
            {...((state?.status === "failed" || state?.status === "unknown") && state.requestKey === requestKey
              ? {
                  onRetry: (failed: RepeatablePress) =>
                    failed.press === "preview"
                      ? actions?.onFeedbackPreview?.({ cardId: block.cardId, request })
                      : actions?.onFeedbackCreate?.({ cardId: block.cardId, request, ...(failed.intent === undefined ? {} : { intent: failed.intent }) }),
                }
              : {})}
            // The words go with the check only while they are the report's, so a later Create for them acts on it again.
            onCheck={(id) =>
              actions?.onFeedbackCreate?.({
                cardId: block.cardId,
                reportId: id,
                intent: "check",
                ...(state?.status === "unknown" && state.requestKey === requestKey ? { request } : {}),
              })
            }
          />
          {done ? null : (
            <div className="cc-command-actions">
              <button
                type="button"
                className="cc-action"
                data-feedback-preview-button
                disabled={busy || empty || tooLong}
                onClick={() => actions?.onFeedbackPreview?.({ cardId: block.cardId, request })}
              >
                {t("feedback.preview")}
              </button>
              <button
                type="button"
                className="cc-action"
                data-emphasis="primary"
                data-feedback-create
                disabled={busy || empty || tooLong}
                onClick={() => actions?.onFeedbackCreate?.({ cardId: block.cardId, request })}
              >
                {t("feedback.create")}
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

const STATUS_KEY: Record<FeedbackPublication["status"], MessageKey> = {
  published: "feedback.status.created",
  unknown: "feedback.status.unknown",
  failed: "feedback.status.failed",
  "needs-access": "feedback.status.needsAccess",
  refused: "feedback.status.refused",
};

const STATUS_TONE: Record<FeedbackPublication["status"], string | undefined> = {
  published: "ok",
  unknown: "warn",
  failed: "danger",
  "needs-access": "warn",
  refused: "danger",
};

/**
 * The result of a publish, as written. Pure: what a later check found is a new card, never a change to this one.
 * Check again only looks for the report on GitHub; Send again — offered only once GitHub was seen not to hold it, or
 * refused it in a way sending again can help — is the press that sends. An outcome checking cannot settle offers no
 * Check again: it says so, links the person's own GitHub list and the manual page with a duplicate warning, and leaves
 * Send anyway to the person.
 */
export function FeedbackResult({ block, t, actions }: { block: FeedbackCard; t: T; actions?: BlockActions }): ReactElement | null {
  const publication = block.publication;
  if (publication === undefined || block.reportId === undefined) return null;
  const reportId = block.reportId;
  const live = actions?.onFeedbackCreate !== undefined;
  const state = actions?.feedback?.[block.cardId];
  const busy = state?.status === "publishing";
  const inconclusive = publication.status === "unknown" ? publication.inconclusive : undefined;
  const status =
    publication.status === "published" && publication.mode === "commented"
      ? "feedback.status.commented"
      : inconclusive === undefined
        ? STATUS_KEY[publication.status]
        : "feedback.status.inconclusive";
  const press = (label: MessageKey, marker: string, intent: FeedbackPublishIntent): ReactElement | null =>
    live ? (
      <button
        type="button"
        className="cc-action"
        {...{ [marker]: true }}
        // aria-disabled, not disabled: a disabled button drops the focus that pressed it to the page.
        aria-disabled={busy ? "true" : undefined}
        onClick={() => {
          if (busy) return;
          actions?.onFeedbackCreate?.({ cardId: block.cardId, reportId, intent });
        }}
      >
        {t(label)}
      </button>
    ) : null;
  return (
    <section
      className="cc-card cc-feedback-card"
      data-owner="host"
      data-feedback-stage="result"
      data-feedback-status={publication.status}
      aria-label={t("feedback.title.result")}
    >
      <header className="cc-card-head">
        <h3 className="cc-card-title">{t("feedback.title.result")}</h3>
        <span className="cc-badge" data-tone={STATUS_TONE[publication.status]}>
          {t(status)}
        </span>
      </header>
      <div className="cc-card-body">
        {block.title === undefined ? null : <p className="cc-list-title">{block.title}</p>}
        {publication.status === "published" ? (
          <p className="cc-list-subtitle">
            <a href={publication.commentUrl ?? publication.issue.url} target="_blank" rel="noopener noreferrer" data-feedback-issue={publication.issue.number}>
              {publication.commentUrl === undefined ? t("feedback.open") : t("feedback.openComment")} #{publication.issue.number}
            </a>
          </p>
        ) : publication.status === "needs-access" ? (
          <>
            <p className="cc-list-subtitle">{publication.reason}</p>
            <p className="cc-list-subtitle">
              <a href={publication.manualUrl} target="_blank" rel="noopener noreferrer" data-feedback-manual>
                {t("feedback.openManual")}
              </a>
            </p>
          </>
        ) : inconclusive === undefined ? (
          <p className="cc-list-subtitle">{publication.reason}</p>
        ) : (
          <div data-feedback-inconclusive>
            <p className="cc-list-subtitle">{publication.reason}</p>
            <p className="cc-list-subtitle">
              <a href={inconclusive.searchUrl} target="_blank" rel="noopener noreferrer" data-feedback-search>
                {fill(t("feedback.inconclusive.search"), { date: inconclusive.since.slice(0, 10) })}
              </a>
            </p>
            <p className="cc-list-subtitle">
              <a href={inconclusive.manualUrl} target="_blank" rel="noopener noreferrer" data-feedback-manual>
                {t("feedback.openManual")}
              </a>
            </p>
            <p className="cc-list-subtitle" data-feedback-duplicate-warning>
              {t("feedback.inconclusive.warning")}
            </p>
          </div>
        )}
        {publication.status === "unknown" && inconclusive === undefined ? press("feedback.checkAgain", "data-feedback-check", "check") : null}
        {inconclusive === undefined ? null : press("feedback.sendAnyway", "data-feedback-send-anyway", "send-anyway")}
        {publication.status === "failed" && publication.retryable ? press("feedback.sendAgain", "data-feedback-send-again", "send") : null}
        {live ? (
          <FeedbackPressNote
            state={state}
            t={t}
            onRetry={(failed) => actions?.onFeedbackCreate?.({ cardId: block.cardId, reportId, intent: failed.intent ?? "send" })}
            // Where the card already offers Check again for this report, that press is the way to check.
            {...(publication.status === "unknown" && inconclusive === undefined
              ? {}
              : { onCheck: (id: string) => actions?.onFeedbackCreate?.({ cardId: block.cardId, reportId: id, intent: "check" }) })}
          />
        ) : null}
        <PhilosophyFit block={block} t={t} />
        <RelatedIssues block={block} t={t} />
        {block.eligibility === undefined ? null : (
          <div className="cc-feedback-handling" data-feedback-eligibility={block.eligibility.eligible ? "eligible" : block.eligibility.code}>
            <p className="cc-list-title">{t("feedback.handling.heading")}</p>
            {block.eligibility.eligible ? (
              <p className="cc-list-subtitle">{block.eligibility.reason}</p>
            ) : (
              <>
                <p className="cc-list-subtitle">{fill(t("feedback.handling.notNow"), { reason: block.eligibility.reason })}</p>
                {block.eligibility.suggestion === "plan-split" ? <p className="cc-list-subtitle">{t("feedback.handling.planSplit")}</p> : null}
                {block.eligibility.blockers.length === 0 ? null : (
                  <p className="cc-list-subtitle">
                    {t("feedback.handling.blockers")}{" "}
                    {block.eligibility.blockers.map((blocker, index) => (
                      <span key={blocker.number}>
                        {index === 0 ? "" : ", "}
                        {blocker.url === undefined ? (
                          `#${String(blocker.number)}`
                        ) : (
                          <a href={blocker.url} target="_blank" rel="noopener noreferrer">
                            #{blocker.number}
                          </a>
                        )}
                      </span>
                    ))}
                  </p>
                )}
              </>
            )}
          </div>
        )}
        {block.diagnostics.length === 0 ? null : (
          <details className="cc-feedback-shared">
            <summary>{t("feedback.diagnostics.shared")}</summary>
            <DiagnosticsList lines={block.diagnostics} />
          </details>
        )}
      </div>
    </section>
  );
}
