import { useEffect, useRef, useState, type ReactElement, type Ref } from "react";

import type {
  CodingAgentChange, CodingAgentChangesResponse, GitObservationBinding, MovedCodingAgentChanges, SurfacePhase,
} from "@clarkcant/contracts";
import type { GatewayClient } from "./api.ts";
import { fillMessage } from "./i18n/fill-message.ts";
import type { MessageKey } from "./i18n/messages.ts";
import { LiveNote } from "./surface-status.tsx";

/**
 * What a coding agent changed, and the person putting it into the project folder they work in.
 *
 * An agent writes in a copy of its own. Here is the way from there into the project: every changed file with how it fits
 * the folder now, all of them or the chosen ones, and the same way back.
 */
export interface AgentChangesActions {
  read: GatewayClient["readAgentChanges"];
  bring: GatewayClient["bringAgentChanges"];
  takeOut: GatewayClient["takeOutAgentChanges"];
  /** The node writes what was done into the conversation. */
  refresh: () => void;
}

type Available = Extract<CodingAgentChangesResponse, { status: "available" }>;
/** What a press came to. `unknown`: the node's answer never came, so it may have been done. */
type Outcome = { did: "bring" | "takeOut"; answer: MovedCodingAgentChanges | { status: "unknown" } };
export type AgentChangesView = { status: "closed" | "pending" } | CodingAgentChangesResponse;

/** What happened to one file, and what putting it in comes to, with the reason when it cannot be. */
function fileWords({ change, state, why, renamedFrom, renamedTo }: CodingAgentChange, t: (key: MessageKey) => string): string {
  const other = renamedFrom ?? renamedTo;
  return [
    other === undefined ? t(`blocks.agentChanges.${change}`)
      : fillMessage(t(renamedFrom === undefined ? "blocks.agentChanges.renamedTo" : "blocks.agentChanges.renamedFrom"), { path: other }),
    ...(why !== undefined ? [t(`blocks.agentChanges.why.${why}`)] : state === "ready" ? [] : [t(`blocks.agentChanges.state.${state}`)]),
  ].join(" · ");
}

const canGoIn = ({ state }: CodingAgentChange): boolean => state === "ready" || state === "merged";

export function AgentChanges({ taskId, binding, actions, t }: {
  taskId: string;
  binding: GitObservationBinding;
  actions: AgentChangesActions;
  t: (key: MessageKey) => string;
}): ReactElement {
  const [view, setView] = useState<AgentChangesView>({ status: "closed" });
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [moving, setMoving] = useState<Outcome["did"] | undefined>(undefined);
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const request = useRef<AbortController | undefined>(undefined);
  const opener = useRef<HTMLButtonElement>(null);
  const pressed = useRef(false);
  useEffect(() => () => request.current?.abort(), []);
  // The button that was pressed goes away once there is nothing left for it to do. The keyboard stays on this card then.
  useEffect(() => {
    if (pressed.current && document.activeElement === document.body) opener.current?.focus({ preventScroll: true });
    pressed.current = false;
  }, [view]);

  async function look(): Promise<void> {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const answer = await actions.read(taskId, binding, controller.signal).catch(() => ({ status: "unavailable" } as const));
    if (!controller.signal.aborted) setView(answer);
  }

  function toggle(): void {
    if (moving !== undefined) return;
    setOutcome(undefined);
    if (view.status !== "closed") {
      request.current?.abort();
      setView({ status: "closed" });
      return;
    }
    setLeft(new Set());
    setView({ status: "pending" });
    void look();
  }

  async function move(did: Outcome["did"], shown: Available): Promise<void> {
    if (moving !== undefined) return;
    const chosen = shown.files.filter((file) => canGoIn(file) && !left.has(file.path)).map(({ path }) => path);
    if (did === "bring" && chosen.length === 0) return;
    setMoving(did);
    setOutcome(undefined);
    // Not given up when the card goes away: the node does it either way, and says so in the conversation.
    const answer = await (did === "bring"
      ? actions.bring(taskId, { version: 2, binding, headSha: shown.headSha, digest: shown.digest, destination: shown.destination, files: chosen })
      : actions.takeOut(taskId, binding)).catch(() => ({ status: "unknown" } as const));
    setOutcome({ did, answer });
    setMoving(undefined);
    pressed.current = true;
    if (answer.status === "done" || answer.status === "unknown") actions.refresh();
    await look();
  }

  return <AgentChangesList {...{ view, left, moving, outcome, opener, t }} onToggle={toggle}
    onChoose={(path, wanted) => setLeft((now) => {
      const next = new Set(now);
      // A new name is one change: choosing either side of it chooses both, so it never leaves two copies or none.
      const file = view.status === "available" ? view.files.find((one) => one.path === path) : undefined;
      for (const one of [path, file?.renamedFrom ?? file?.renamedTo]) {
        if (one === undefined) continue;
        if (wanted) next.delete(one); else next.add(one);
      }
      return next;
    })}
    onMove={(did) => { if (view.status === "available") void move(did, view); }} />;
}

const PHASE: Record<Outcome["answer"]["status"], SurfacePhase> = {
  done: "success", nothing: "success", conflict: "partial", changed: "partial", unknown: "partial", busy: "partial",
  refused: "error", failed: "error", "too-large": "unavailable", unavailable: "unavailable",
};

/** How many files a sentence names. The list has them all. */
const NAMED = 5;

function outcomeWords({ did, answer }: Outcome, t: (key: MessageKey) => string): string {
  const names = (files: readonly CodingAgentChange[]): string =>
    files.slice(0, NAMED).map(({ path }) => path).join(", ") + (files.length > NAMED ? `… (+${String(files.length - NAMED)})` : "");
  if (answer.status !== "done" && answer.status !== "conflict") return t(`blocks.agentChanges.${answer.status}`);
  const said = (key: MessageKey, files: readonly CodingAgentChange[]): string => fillMessage(t(key), { count: files.length, files: names(files), project: answer.project });
  if (answer.status === "conflict") return said(did === "bring" ? "blocks.agentChanges.conflict" : "blocks.agentChanges.stays", answer.files);
  return [
    answer.files.length === 0 ? "" : said(did === "bring" ? "blocks.agentChanges.broughtIn" : "blocks.agentChanges.takenOut", answer.files),
    answer.left.length === 0 ? "" : said("blocks.agentChanges.stays", answer.left),
  ].filter(Boolean).join(" ");
}

export function AgentChangesList({ view, left, moving, outcome, opener, t, onToggle, onChoose, onMove }: {
  view: AgentChangesView;
  left: ReadonlySet<string>;
  moving: Outcome["did"] | undefined;
  outcome: Outcome | undefined;
  opener?: Ref<HTMLButtonElement>;
  t: (key: MessageKey) => string;
  onToggle: () => void;
  onChoose: (path: string, wanted: boolean) => void;
  onMove: (did: Outcome["did"]) => void;
}): ReactElement {
  const open = view.status !== "closed";
  const shown = view.status === "available" ? view : undefined;
  const able = shown?.files.filter(canGoIn) ?? [];
  const chosen = able.filter(({ path }) => !left.has(path)).length;
  const folder = shown && fillMessage(t(shown.destination.ref === null ? "blocks.agentChanges.folder" : "blocks.agentChanges.folderBranch"), {
    project: shown.project, branch: shown.destination.ref?.slice("refs/heads/".length) ?? "", head: shown.destination.headSha.slice(0, 12),
  });
  const phase: SurfacePhase | undefined = moving !== undefined || view.status === "pending" ? "pending"
    : outcome !== undefined ? PHASE[outcome.answer.status] : open && shown === undefined ? "unavailable" : undefined;
  const note = moving !== undefined ? t("blocks.agentChanges.moving") : outcome !== undefined ? outcomeWords(outcome, t)
    : view.status === "closed" || view.status === "available" ? null : t(`blocks.agentChanges.${view.status}`);
  return (
    <div className="cc-card-stack" data-agent-changes={view.status} aria-live="off">
      <div className="cc-card-actions">
        <button ref={opener} type="button" className="cc-action" data-agent-changes-toggle="true" aria-expanded={open} aria-disabled={moving !== undefined} onClick={onToggle}>
          {t(open ? "blocks.agentChanges.hide" : "blocks.agentChanges.open")}
        </button>
      </div>
      {shown && (
        <>
          <p className="cc-freshness" style={{ margin: 0 }}>{shown.files.length === 0 ? t("blocks.agentChanges.none") : folder}</p>
          {shown.files.length > 0 && (
            <ul className="cc-agent-changes" tabIndex={0} aria-label={t("blocks.agentChanges.list")}>
              {shown.files.map((file) => {
                const goes = canGoIn(file);
                return (
                  <li key={file.path} data-agent-change={file.state}>
                    <label className="cc-check">
                      <input type="checkbox" checked={goes && !left.has(file.path)} disabled={!goes || moving !== undefined}
                        onChange={(event) => onChoose(file.path, event.currentTarget.checked)} />
                      <span>
                        <code>{file.path}</code>
                        <small className="cc-freshness">
                          {fileWords(file, t)}
                        </small>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="cc-card-actions">
            {able.length > 0 && (
              <button type="button" className="cc-action" data-agent-changes-bring="true"
                aria-disabled={chosen === 0 || moving !== undefined} onClick={() => onMove("bring")}>
                {fillMessage(t(chosen === 1 ? "blocks.agentChanges.bringOne" : "blocks.agentChanges.bring"), { count: chosen })}
              </button>
            )}
            {shown.brought > 0 && (
              <button type="button" className="cc-action" data-agent-changes-take-out="true" aria-disabled={moving !== undefined} onClick={() => onMove("takeOut")}>
                {t("blocks.agentChanges.takeOut")}
              </button>
            )}
          </div>
        </>
      )}
      <LiveNote phase={phase} data-agent-changes-outcome={outcome?.answer.status}>{note}</LiveNote>
    </div>
  );
}
