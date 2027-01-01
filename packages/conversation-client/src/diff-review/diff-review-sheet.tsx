/**
 * A change, line by line, where the person points at the line they mean before saying or typing "this line".
 *
 * The sheet covers the work and leaves the composer and the voice bar in reach, so it is not modal. It draws the patch
 * the node gave for one revision; which line is pointed at, and what became of the sentence about it, are what the node
 * holds (`anchor-api.ts`), never something this page decides.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from "react";

import {
  readPatch,
  type AnchoredDiffLine, type DiffAnchorState, type GitObservationResponse, type PatchFile, type SelectedPatchRequest,
} from "@clarkcant/contracts";
import { AgentChanges } from "../agent-changes.tsx";
import type { Timeline } from "../api.ts";
import type { GitObservationActions } from "../git-observations.tsx";
import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";
import type { MessageKey } from "../i18n/messages.ts";
import { useStageView } from "../stage/shell-store.ts";
import { replyHeadline } from "../stage/turn-view.ts";
import type { DiffAnchorApi } from "./anchor-api.ts";
import { returnFocusTarget } from "../Modal.tsx";
import { installDiffReviewStyles } from "./diff-review-styles.ts";
import { DiffLines } from "./diff-lines.tsx";
import { diffRows, placeOf, targetGrid, type DiffView } from "./line-grid.ts";
import { closeDiffReview, useOpenDiffReview, type OpenDiffReview } from "./review-store.ts";

type Loaded =
  | { status: "loading" | "unavailable" }
  | { status: "ready"; revision: SelectedPatchRequest; files: PatchFile[]; canBringIn: boolean };

export interface DiffReviewProps {
  api: DiffAnchorApi;
  actions: GitObservationActions | undefined;
  conversationId: string | undefined;
  /** Changes when the conversation gains something, so the sheet looks again at whether the change is still the same. */
  changeKey: string;
  /** A reply is being written here, so nothing can be sent until it is done. */
  busy: boolean;
  /** Sends a sentence as the composer does. */
  send: (text: string) => void;
  /** The conversation, which the sheet reads Clark's reply from where the sheet covers it. */
  messages: Timeline["messages"];
}

/** The sheet for whatever change was opened in this conversation; nothing otherwise. */
export function DiffReviewHost({ api, actions, conversationId, changeKey, busy, send, messages }: DiffReviewProps): ReactElement | null {
  const open = useOpenDiffReview();
  const elsewhere = open !== undefined && conversationId !== undefined && open.binding.conversationId !== conversationId;
  useEffect(() => {
    if (elsewhere) closeDiffReview();
  }, [elsewhere]);
  if (!open || !actions || conversationId !== open.binding.conversationId) return null;
  return (
    <DiffReviewSheet
      key={`${open.taskId} ${open.binding.repositoryId} ${open.binding.digest}`}
      review={open} conversationId={conversationId} api={api} actions={actions} changeKey={changeKey} busy={busy} send={send} messages={messages}
    />
  );
}

const sameChange = (checked: GitObservationResponse, revision: SelectedPatchRequest): boolean =>
  checked.status === "unavailable" || (checked.headSha === revision.headSha && checked.digest === revision.digest);

/** The revision the folder has now and its patch, read the way the card's own buttons read them. */
async function readChange(actions: GitObservationActions, review: OpenDiffReview, signal: AbortSignal): Promise<Loaded> {
  const { taskId, binding } = review;
  const checked = await actions.read(taskId, binding, signal, { includeSelectedPatch: true, ...(actions.changes && { includeChanges: true }) });
  if (checked.status === "unavailable" || !checked.canPreviewPatch || !actions.preview) return { status: "unavailable" };
  const revision = { version: 1 as const, binding, headSha: checked.headSha, digest: checked.digest };
  const patch = await actions.preview(taskId, revision, signal);
  if (patch.status !== "available") return { status: "unavailable" };
  return { status: "ready", revision, files: readPatch(patch.patch), canBringIn: checked.canBringIn === true };
}

/** The composer, the voice bar and what the voice bar stands above it. */
const BOTTOM_BARS = [".cc-composer-wrap", ...[".cc-voice", ".cc-orb-tray-wrap", ".cc-orb-tray-ways"].map((part) => `.cc-voice-scrim[data-voice-collapsed="true"] ${part}`)].join(", ");

/** How far from the bottom of the window the composer and the voice bar reach, so the sheet ends above them. */
function useAboveComposer(): number {
  const [bottom, setBottom] = useState(120);
  useLayoutEffect(() => {
    const measure = (): void => {
      let top = window.innerHeight;
      for (const bar of document.querySelectorAll(BOTTOM_BARS)) {
        const box = bar.getBoundingClientRect();
        if (box.height > 0) top = Math.min(top, box.top);
      }
      setBottom(Math.max(8, Math.round(window.innerHeight - top) + 8));
    };
    measure();
    const timer = window.setInterval(measure, 500);
    window.addEventListener("resize", measure);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("resize", measure);
    };
  }, []);
  return bottom;
}

function DiffReviewSheet({ review, conversationId, api, actions, changeKey, busy, send, messages }: {
  review: OpenDiffReview;
  conversationId: string;
  api: DiffAnchorApi;
  actions: GitObservationActions;
  changeKey: string;
  busy: boolean;
  send: (text: string) => void;
  messages: Timeline["messages"];
}): ReactElement {
  const t = useT();
  const titleId = useId();
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [held, setHeld] = useState<DiffAnchorState>({});
  const [changed, setChanged] = useState(false);
  const [notice, setNotice] = useState<MessageKey | undefined>(undefined);
  const [view, setView] = useState<DiffView>(() => (window.matchMedia?.("(max-width: 760px)").matches ? "unified" : "split"));
  const [fileAt, setFileAt] = useState(0);
  const [focused, setFocused] = useState<string | undefined>(undefined);
  const sheet = useRef<HTMLElement>(null);
  const lines = useRef(new Map<string, HTMLButtonElement>());
  const asked = useRef(0);
  const seen = useRef(changeKey);
  const latest = useRef({ api, actions });
  latest.current = { api, actions };
  const bottom = useAboveComposer();
  useLayoutEffect(installDiffReviewStyles, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoaded({ status: "loading" });
    setHeld({});
    setChanged(false);
    setNotice(undefined);
    void (async () => {
      const next = await readChange(latest.current.actions, review, controller.signal);
      if (controller.signal.aborted) return;
      if (next.status === "ready") {
        const open = await latest.current.api.point(conversationId, { ...next.revision, taskId: review.taskId });
        if (controller.signal.aborted) return;
        if (open.status === "changed") setChanged(true);
      }
      setLoaded(next);
    })().catch(() => {
      if (!controller.signal.aborted) setLoaded({ status: "unavailable" });
    });
    return () => controller.abort();
  }, [attempt, conversationId, review]);

  // Closing the sheet, or leaving the conversation, forgets what was pointed at: "this line" means nothing without it.
  useEffect(() => () => void latest.current.api.clear(conversationId).catch(() => undefined), [conversationId]);

  useEffect(() => {
    if (loaded.status !== "ready") return;
    let watching = true;
    const read = async (): Promise<void> => {
      const at = asked.current;
      const next = await latest.current.api.state(conversationId).catch(() => undefined);
      if (watching && next && at === asked.current) setHeld(next);
    };
    const timer = window.setInterval(() => void read(), 1500);
    void read();
    return () => {
      watching = false;
      window.clearInterval(timer);
    };
  }, [loaded, conversationId, changeKey]);

  useEffect(() => {
    if (loaded.status !== "ready" || seen.current === changeKey) return;
    seen.current = changeKey;
    const controller = new AbortController();
    void latest.current.actions.read(review.taskId, review.binding, controller.signal)
      .then((checked) => {
        if (!controller.signal.aborted && !sameChange(checked, loaded.revision)) setChanged(true);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [changeKey, loaded, review]);

  const stale = changed || held.heard?.state === "stale";
  const file = loaded.status === "ready" ? loaded.files[Math.min(fileAt, loaded.files.length - 1)] : undefined;
  const rows = useMemo(
    () => (loaded.status === "ready" && file ? diffRows(file, loaded.revision.digest, view) : []),
    [loaded, file, view],
  );
  const grid = useMemo(() => targetGrid(rows), [rows]);
  const pointed = stale ? undefined : held.line?.lineId;
  const tabStop = [pointed, focused].find((id) => id !== undefined && placeOf(grid, id) !== undefined)
    ?? grid.flat().find((id) => id !== undefined);

  const ready = loaded.status === "ready";
  useEffect(() => {
    if (!ready) return;
    const active = document.activeElement;
    // Keyboard users arrive on a line; a person already typing elsewhere keeps their place.
    if (active === null || active === document.body || active === review.opener || sheet.current?.contains(active)) {
      sheet.current?.querySelector<HTMLButtonElement>('button[data-line-id][tabindex="0"]')?.focus({ preventScroll: true });
    }
  }, [ready, review]);

  function close(): void {
    const { opener } = review;
    closeDiffReview();
    // The card that opened it may have left the stage; the composer is then where the next sentence is written.
    returnFocusTarget(opener ?? null)?.focus({ preventScroll: true });
  }

  async function point(lineId: string | undefined): Promise<void> {
    if (loaded.status !== "ready" || stale) return;
    const at = ++asked.current;
    setNotice(undefined);
    try {
      const answer = await api.point(conversationId, { ...loaded.revision, taskId: review.taskId, ...(lineId !== undefined && { lineId }) });
      if (at !== asked.current) return;
      setHeld(answer.status === "anchored" ? { line: answer.line } : {});
      if (answer.status === "changed") setChanged(true);
      else if (answer.status === "no-line") setNotice("diffReview.noLine");
      else if (answer.status === "unavailable") setNotice("diffReview.unavailable");
    } catch {
      if (at === asked.current) setNotice("diffReview.pointFailed");
    }
  }

  const revision = loaded.status === "ready" ? loaded.revision.digest.replace("sha256:", "").slice(0, 7) : "";
  const place = (line: AnchoredDiffLine): string => fillMessage(t(`diffReview.place.${line.side}`), { line: line.number });

  const heard = held.line && held.heard?.lineId === held.line.lineId ? held.heard : undefined;
  // On the stage the sheet covers where a reply would be read, so what Clark says while it is open is said here too.
  const covered = useStageView().active;
  const openedAfter = useRef(messages.at(-1)?.messageId);
  const reply = covered ? replyHeadline(messages.slice(messages.findLastIndex((message) => message.messageId === openedAfter.current) + 1)) : undefined;
  return (
    <section
      ref={sheet}
      className="cc-diff-review"
      role="dialog"
      aria-labelledby={titleId}
      data-diff-review={loaded.status}
      data-view={view}
      style={{ ["--cc-diff-review-bottom" as string]: `${bottom}px` }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.stopPropagation();
        close();
      }}
    >
      <header className="cc-diff-review-head">
        <button type="button" className="cc-action" data-diff-review-close="true" onClick={close}>{t("diffReview.close")}</button>
        <div>
          <h2 id={titleId}>{t("diffReview.title")}</h2>
          {loaded.status === "ready" && <p>{fillMessage(t("diffReview.subtitle"), { files: loaded.files.length, revision })}</p>}
        </div>
        <div className="cc-diff-review-views" role="group" aria-label={t("diffReview.view")}>
          {(["split", "unified"] as const).map((one) => (
            <button key={one} type="button" className="cc-action" aria-pressed={view === one} data-diff-view={one} onClick={() => setView(one)}>
              {t(`diffReview.${one}`)}
            </button>
          ))}
        </div>
      </header>

      {stale && (
        <div className="cc-diff-review-stale" role="alert" data-diff-review-stale="true">
          <p>{t("diffReview.stale")}</p>
          <button type="button" className="cc-action" data-diff-review-reload="true" onClick={() => setAttempt((now) => now + 1)}>
            {t("diffReview.reload")}
          </button>
        </div>
      )}

      {loaded.status === "ready" && loaded.canBringIn && actions.changes && (
        <div className="cc-diff-review-apply">
          <AgentChanges key={`${loaded.revision.headSha} ${loaded.revision.digest}`} taskId={review.taskId} binding={review.binding} actions={actions.changes} t={t} />
        </div>
      )}

      {loaded.status === "ready" && loaded.files.length > 0 && (
        <div className="cc-diff-review-files" role="group" aria-label={t("diffReview.files")}>
          {loaded.files.map((one, at) => (
            <button key={one.path} type="button" className="cc-action" aria-pressed={one === file} data-diff-file={one.path} onClick={() => setFileAt(at)}>
              {one.path}
              <span aria-hidden="true" className="cc-diff-review-added">+{one.added}</span>
              <span aria-hidden="true" className="cc-diff-review-removed">−{one.removed}</span>
              <span className="cc-sr-only">{fillMessage(t("diffReview.fileCounts"), { added: one.added, removed: one.removed })}</span>
            </button>
          ))}
        </div>
      )}

      <div className="cc-diff-review-body">
        {ready && view === "split" && (
          <div className="cc-diff-review-sides" aria-hidden="true">
            <span>{t("diffReview.before")}</span>
            <span>{t("diffReview.after")}</span>
          </div>
        )}
        {file && file.hunks.length === 0 && <p className="cc-diff-review-hunk">{t("diffReview.noText")}</p>}
        <DiffLines
          rows={rows} view={view} pointed={pointed} tabStop={tabStop} stale={stale} t={t}
          register={(id, element) => {
            if (element) lines.current.set(id, element);
            else lines.current.delete(id);
          }}
          onFocusLine={setFocused}
          focusLine={(id) => lines.current.get(id)?.focus()}
          onPoint={(id) => void point(id)}
          note={heard && held.line && !stale ? {
            lineId: heard.lineId,
            content: (
              <div className="cc-diff-chip" data-diff-heard={heard.state}>
                <p>“{heard.sentence}”</p>
                <p>{fillMessage(t("diffReview.heard.anchored"), { place: place(held.line), revision })}</p>
              </div>
            ),
          } : undefined}
        />
      </div>

      {reply && (
        <div className="cc-diff-review-reply" role="status" data-diff-review-reply="true">
          <p className="cc-diff-review-understood">{t("diffReview.reply")}</p>
          <p>{`${reply.head} ${reply.detail}`.trim()}</p>
        </div>
      )}
      <footer className="cc-diff-review-foot" role="status" data-diff-review-status={heard?.state ?? (pointed ? "pointed" : "open")}>
        {loaded.status === "loading" && <p className="cc-diff-review-muted">{t("diffReview.loading")}</p>}
        {loaded.status === "unavailable" && <p>{t("diffReview.unavailable")}</p>}
        {notice && <p>{t(notice)}</p>}
        {ready && !stale && !pointed && <p className="cc-diff-review-muted">{t("diffReview.hint")}</p>}
        {ready && !stale && held.line && heard?.state !== "asking" && (
          <p data-diff-pointed={`${held.line.path}:${held.line.side}:${held.line.number}`}>
            {fillMessage(t("diffReview.pointed"), { place: place(held.line), path: held.line.path })}
          </p>
        )}
        {ready && !stale && heard && heard.state !== "asking" && heard.state !== "stale" && (
          <p className="cc-diff-review-muted">{t(`diffReview.heard.${heard.state}`)}</p>
        )}
        {ready && !stale && held.line && heard?.state === "asking" && (
          <div data-diff-understood="true">
            <p className="cc-diff-review-understood">{t("diffReview.understood.title")}</p>
            <p>{fillMessage(t("diffReview.understood.body"), {
              place: place(held.line), path: held.line.path, text: held.line.text.trim(), sentence: heard.sentence,
            })}</p>
            <div className="cc-card-actions">
              <button type="button" className="cc-action" data-diff-understood-no="true" onClick={() => void point(undefined)}>
                {t("diffReview.understood.no")}
              </button>
              <button type="button" className="cc-action" data-emphasis="primary" data-diff-understood-yes="true" aria-disabled={busy || undefined}
                onClick={() => {
                  if (!busy) send(t("diffReview.understood.yesSentence"));
                }}>
                {t("diffReview.understood.yes")}
              </button>
              <span className="cc-diff-review-muted">{t("diffReview.understood.hint")}</span>
            </div>
          </div>
        )}
      </footer>
    </section>
  );
}
