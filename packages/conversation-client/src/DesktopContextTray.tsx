import {
  useEffect, useId, useRef, useState,
  type ClipboardEvent as ReactClipboardEvent, type DragEvent, type KeyboardEvent, type ReactElement,
} from "react";

import type {
  DesktopCapability,
  DesktopCollection,
  DesktopContextRef,
  DesktopContextStatus,
  DesktopDisplay,
  DesktopGrant,
  DesktopWindow,
} from "@clarkcant/contracts";

import { formatFileSize, type AttachmentChip } from "./attachments.ts";
import { thumbnailUrl } from "./ConversationComposerBar.tsx";
import { wholeDisplay, wholeWindow, type ContextAnswer, type DesktopContextClient } from "./desktop-context.ts";
import { fillMessage } from "./i18n/fill-message.ts";
import { useT } from "./i18n/locale-context.tsx";
import type { MessageKey } from "./i18n/messages.ts";
import { sourceApps, type TrayRow } from "./orb-tray/tray-rows.ts";
import { refName, refusalText, rowName, turnOnGrant, type ContextTray, type TrayOutcome } from "./orb-tray/use-context-tray.ts";
import { RefusedFiles } from "./refused-files.tsx";
import { useObjectUrls } from "./use-object-urls.ts";

export { refName, refusalText };

type Translate = (key: MessageKey) => string;

/** What a collection brought and what it left out, one sentence each. */
export function collectionText(t: Translate, { items, skipped, incomplete }: DesktopCollection): string {
  return [
    ...(items.length > 0 || skipped.length === 0 ? [fillMessage(t("desk.brought"), { count: items.length })] : []),
    ...skipped.map(({ reason, count }) => fillMessage(t(`desk.skipped.${reason}`), { count })),
    ...(incomplete ? [t("desk.incomplete")] : []),
  ].join(" ");
}

/** Why a way in does not work on this computer, or nothing when it may. */
function blockedBy(status: DesktopContextStatus, capability: DesktopCapability): MessageKey | undefined {
  const report = status.capabilities.find((entry) => entry.capability === capability);
  // A system that did not answer once may answer now, and the permission is asked for by trying.
  if (report?.state !== "unsupported" || report.reason === "helper-failed") return undefined;
  // The same for the question to Finder: whether macOS allows it by now is only known by asking it.
  if (capability === "selection" && report.reason === "os-permission") return undefined;
  return `desk.reason.${report.reason}`;
}

/** How many there are and where they came from: "4 mục từ Files". */
export function trayHeading(t: Translate, rows: readonly TrayRow[]): string {
  const count = rows.length === 1 ? t("tray.countOne") : fillMessage(t("tray.count"), { count: rows.length });
  const apps = sourceApps(rows);
  return apps.length === 0 ? count : fillMessage(t("tray.countFrom"), { count, apps: apps.join(", ") });
}

export interface DesktopContextTrayProps {
  tray: ContextTray;
  /**
   * `composer`: what waits to be attached, above the message it would go with; what is attached is that message's own
   * chips. `orb`: everything, under the Orb, for somebody working with the chat closed.
   */
  placement: "composer" | "orb";
  /**
   * Ask about what is in the tray out loud. Attaches what is not attached yet, which the button says. `uploadTo` is the
   * computer a file that is still only in this browser would go to, which it says too.
   */
  talk?: { following: boolean; listening: boolean; uploadTo?: string | undefined; start: () => void } | undefined;
  /** The page's own file picker, which is the way in where there is no desktop to ask. */
  onPickFiles?: (() => void) | undefined;
}

/**
 * What the person wants Clark to look at next: one tray, drawn above the composer or under the Orb.
 *
 * In the desktop app things are brought in from other applications and wait here, marked as not sent, until the person
 * attaches them. In a browser nothing can be brought in, so it offers what a page can take and says why that is all.
 * Every way in is a plain button, so there is always one that needs neither a pointer nor speech; the list of windows and
 * screens is the keyboard's way to a picture, and the way that works where no frame can be drawn over the screen.
 *
 * Nothing here holds a path, and nothing enters a message on its own. What the buttons do is `tray.press`, the same
 * function a typed or spoken command ends in.
 */
export function DesktopContextTray({ tray, placement, talk, onPickFiles }: DesktopContextTrayProps): ReactElement | null {
  const t = useT();
  const panelId = useId();
  const headingId = useId();
  const { client, status, rows, outcome } = tray;
  const [open, setOpen] = useState(false);
  const [targets, setTargets] = useState<{ displays: DesktopDisplay[]; windows: DesktopWindow[] } | undefined>(undefined);
  const toggle = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLOListElement>(null);
  /** The button the person last used, which may go away with what it did: a permission's, a window's, Stop. */
  const used = useRef<{ element: Element | null; row: number | undefined }>({ element: null, row: undefined });
  const seen = useRef(placement === "orb" || !rows.some((row) => row.state === "suggested") ? tray.summoned : 0);

  // The composer's list is behind its button, so what the summon key brought opens it. The Orb's is always in view.
  useEffect(() => {
    if (tray.summoned === seen.current) return;
    seen.current = tray.summoned;
    if (placement === "composer") setOpen(true);
  }, [placement, tray.summoned]);

  // A button that is gone takes the keyboard's place on the page with it, so the place moves to the thing that took the
  // row's place, or to the tray's own button.
  useEffect(() => {
    const { element, row } = used.current;
    if (element === null || element.isConnected) return;
    used.current = { element: null, row: undefined };
    if (document.activeElement !== document.body) return;
    const left = list.current?.querySelectorAll<HTMLButtonElement>("[data-desk-remove]");
    const next = placement === "orb" && row !== undefined ? (left?.[row] ?? left?.[left.length - 1]) : undefined;
    (next ?? toggle.current)?.focus();
  });

  const images = new Map(rows.flatMap((row) => (row.state === "attached" && row.chip.localImage !== undefined ? [[row.key, row.chip.localImage] as const] : [])));
  const thumbnail = useObjectUrls((id, signal) => thumbnailUrl(images.get(id)!, signal), placement === "orb" ? [...images.keys()] : []);

  const orb = placement === "orb";
  const suggested = rows.filter((row) => row.state === "suggested");
  const drawn = orb ? rows : suggested;
  const grants = status?.grants;
  if (!orb && (client === undefined || grants === undefined || (!grants.read && !grants.capture && suggested.length === 0))) return null;

  const remember = (row?: number) => {
    used.current = { element: document.activeElement, row };
  };
  const ask = <T extends object>(task: () => Promise<ContextAnswer<T>>, done: (answer: T) => TrayOutcome | undefined): void => {
    remember();
    void tray.ask(task, done);
  };
  const bring = (task: () => Promise<ContextAnswer<{ collection: DesktopCollection }>>): void =>
    ask(task, ({ collection }) => {
      setTargets(undefined);
      return { kind: "brought", collection };
    });
  const act = (command: Parameters<ContextTray["press"]>[0], row?: number): void => {
    remember(row);
    void tray.press(command);
  };

  const takeFiles = (event: DragEvent | ReactClipboardEvent, files: FileList) => {
    // On the Orb the whole screen takes files, and what is around this already attaches them.
    if (orb || client === undefined || grants?.read !== true || files.length === 0) return;
    // The composer around this would upload them at once; dropped here, they wait for the person instead.
    event.preventDefault();
    event.stopPropagation();
    setOpen(true);
    const given = [...files];
    bring(() => client.adoptFiles(given));
  };

  const needed = grants === undefined || suggested.length === 0 ? [] : (["storage", "export"] as const).filter((grant) => !grants[grant]);
  const turnOnButton = (grant: DesktopGrant) => (
    <button
      key={grant} type="button" className="cc-action" data-desk-turn-on={grant}
      onClick={() => {
        remember();
        void turnOnGrant(tray, grant);
      }}
    >
      {fillMessage(t("desk.turnOn"), { grant: t(`desk.grant.${grant}`) })}
    </button>
  );
  const stop = status?.capturing === true && client !== undefined && (
    <button
      type="button" className="cc-action" data-tone="danger" data-desk-stop
      onClick={() => {
        remember();
        void client.stop();
      }}
    >
      {t("desk.stop")}
    </button>
  );
  const said = (
    <span role="status" data-desk-status>
      {tray.working ? t("desk.working") : outcome === undefined || outcome.kind === "refused" || outcome.kind === "not-attached" ? "" : outcomeText(t, outcome)}
    </span>
  );
  const problem = outcome?.kind === "refused" ? (
    <p className="cc-desk-refusal" role="alert" data-desk-refused={outcome.refusal.refused}>
      {refusalText(t, outcome.refusal)}{" "}
      {outcome.refusal.grant !== undefined && outcome.refusal.grant !== "input" && turnOnButton(outcome.refusal.grant)}
    </p>
  ) : outcome?.kind === "not-attached" ? (
    <p className="cc-desk-refusal" role="alert" data-desk-not-attached>
      {fillMessage(t("desk.notAttached"), { name: outcome.name, reason: outcome.reason })}
    </p>
  ) : null;
  const ways = client !== undefined && status !== undefined && status.capabilities.length > 0 ? (
    <DesktopWays
      client={client} status={status} targets={targets} bring={bring} turnOnButton={turnOnButton}
      onTargets={() => {
        if (targets !== undefined) setTargets(undefined);
        else ask(client.targets, (answer) => {
          setTargets(answer);
          return undefined;
        });
      }}
    />
  ) : null;

  const listed = drawn.length === 0 ? null : (
    <ol ref={list} className="cc-desk-items" aria-label={t(orb ? "tray.list" : "desk.list")} data-tray-list>
      {drawn.map((row, index) => (
        <TrayItem
          key={row.key}
          row={row}
          number={tray.numberOf(row.key)}
          isPicture={orb && row.state === "attached" && images.has(row.key)}
          picture={row.state === "attached" && images.has(row.key) ? thumbnail(row.key) : undefined}
          preview={row.state === "suggested" && tray.shown?.handle === row.item.handle ? tray.shown.preview : undefined}
          onPreview={(item) => {
            if (tray.shown?.handle === item.handle) tray.setShown(undefined);
            else ask(() => client!.preview(item.handle), ({ preview }) => {
              tray.setShown({ handle: item.handle, preview });
              return undefined;
            });
          }}
          onAttach={() => act({ kind: "tray.attach", key: row.key }, index)}
          onSave={orb ? undefined : (item) => ask(() => client!.save(item.handle), ({ name }) => ({ kind: "saved", name }))}
          onPin={(chip) => act({ kind: chip.pinned === true ? "tray.unpin" : "tray.pin", key: row.key }, index)}
          onRemove={() => act({ kind: "tray.remove", key: row.key }, index)}
        />
      ))}
    </ol>
  );
  const clearButton = rows.length > 1 && (
    <button type="button" className="cc-action" data-tray-clear onClick={() => act({ kind: "tray.clear" })}>{t("tray.clear")}</button>
  );
  const needs = needed.length > 0 && (
    <div className="cc-desk-actions" data-desk-needed>
      <span className="cc-panel-note">{t("desk.attach.needs")}</span>
      {needed.map(turnOnButton)}
    </div>
  );

  if (orb) {
    // One that could not be attached says so in its own row, and does not keep the others from being talked about.
    const going = rows.filter((row) => row.state === "suggested" || row.chip.state !== "failed");
    const pickFirst = rows.some((row) => row.state === "attached" && row.chip.state === "again");
    const held = rows.filter((row) => row.state === "attached" && row.chip.state === "local").length;
    const words = held > 0 ? "tray.talkUpload" : suggested.length > 0 ? (going.length === 1 ? "tray.talkOne" : "tray.talk") : going.length === 1 ? "tray.talkReadyOne" : "tray.talkReady";
    return (
      <div className="cc-orb-tray-wrap">
        {rows.length > 0 && (
          <section className="cc-desk cc-orb-tray" data-owner="host" data-desk={suggested.length} data-orb-tray={rows.length} aria-labelledby={headingId}>
            <div className="cc-desk-bar">
              <h2 id={headingId} className="cc-orb-tray-heading">
                <span className="cc-sr-only">{t("tray.title")}: </span>
                <bdi data-tray-heading>{trayHeading(t, rows)}</bdi>
              </h2>
              {clearButton}
              {stop}
            </div>
            {listed}
            {needs}
            {talk !== undefined && needed.length === 0 && going.length > 0 && !pickFirst && (talk.following && suggested.length === 0 && held === 0
              ? talk.listening && <p className="cc-panel-note" data-tray-talking>{t("tray.talking")}</p>
              : (
                <button
                  type="button" className="cc-action cc-orb-tray-talk" data-emphasis="primary" data-tray-talk disabled={tray.working}
                  onClick={() => {
                    remember();
                    talk.start();
                  }}
                >
                  {fillMessage(t(words), { count: held > 0 ? held : going.length, node: talk.uploadTo ?? t("webAccess.files.thatNode") })}
                </button>
              ))}
          </section>
        )}
        <RefusedFiles
          files={tray.refused}
          onDismiss={() => {
            remember();
            tray.dismissRefused();
          }}
        />
        {problem}
        <div className="cc-orb-tray-ways">
          <button
            ref={toggle} type="button" className="cc-orb-tray-add" data-tray-ways aria-expanded={open} aria-controls={panelId}
            onClick={() => setOpen(!open)}
          >
            {t(open ? "tray.waysClose" : "tray.ways")}
          </button>
          {said}
        </div>
        {open && (
          <div id={panelId} className="cc-desk-panel" role="group" aria-label={t("tray.ways")}>
            {ways ?? (
              <div className="cc-desk-actions">
                {onPickFiles !== undefined && <button type="button" className="cc-action" data-tray-pick onClick={onPickFiles}>{t("tray.pick")}</button>}
              </div>
            )}
            <p className="cc-panel-note">{t("tray.dropPaste")}</p>
            {client === undefined && <p className="cc-panel-note" data-tray-browser-only>{fillMessage(t("tray.browserOnly"), { reason: t("desk.reason.browser-page") })}</p>}
          </div>
        )}
      </div>
    );
  }

  return (
    <section
      className="cc-desk"
      data-owner="host"
      data-desk={suggested.length}
      aria-label={t("desk.title")}
      onDragOver={(event) => {
        if (grants?.read === true && event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => takeFiles(event, event.dataTransfer.files)}
      onPaste={(event) => takeFiles(event, event.clipboardData.files)}
    >
      <div className="cc-desk-bar">
        <button ref={toggle} type="button" className="cc-action" data-desk-toggle aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
          {t("desk.title")}
          {suggested.length > 0 && ` (${String(suggested.length)})`}
        </button>
        {stop}
        {said}
      </div>
      {problem}
      {open && (
        <div id={panelId} className="cc-desk-panel">
          {ways}
          {listed === null ? <p className="cc-panel-note">{t("desk.empty")}</p> : (
            <>
              <div className="cc-desk-bar">
                <strong data-tray-heading>{trayHeading(t, suggested)}</strong>
                {needed.length === 0 && suggested.length > 1 && (
                  <button type="button" className="cc-action" data-emphasis="primary" data-tray-attach-all onClick={() => act({ kind: "tray.attach" })}>
                    {fillMessage(t("tray.attachAll"), { count: suggested.length })}
                  </button>
                )}
                {clearButton}
              </div>
              {listed}
            </>
          )}
          {needs}
          {grants?.read === true && <p className="cc-panel-note">{t("desk.drop")}</p>}
        </div>
      )}
    </section>
  );
}

/** Every way to bring something in from the rest of the desktop, and why one of them does not work here. */
function DesktopWays({ client, status, targets, bring, turnOnButton, onTargets }: {
  client: DesktopContextClient;
  status: DesktopContextStatus;
  targets: { displays: DesktopDisplay[]; windows: DesktopWindow[] } | undefined;
  bring: (task: () => Promise<ContextAnswer<{ collection: DesktopCollection }>>) => void;
  turnOnButton: (grant: DesktopGrant) => ReactElement;
  onTargets: () => void;
}): ReactElement {
  const t = useT();
  const [count, setCount] = useState(1);
  const { grants } = status;
  const selectionBlocked = blockedBy(status, "selection");
  const captureBlocked = blockedBy(status, "display-capture");
  const latest = async () => {
    const answer = await client.recentScreenshots(count);
    if (answer.ok || answer.refused !== "NO_FOLDER") return answer;
    // No folder is approved yet, so the first use is where the person approves one.
    const chosen = await client.chooseScreenshotFolder();
    return chosen.ok ? client.recentScreenshots(count) : chosen;
  };
  return (
    <>
      <div className="cc-desk-actions">
        {grants.read ? (
          <>
            {selectionBlocked === undefined && (
              <button type="button" className="cc-action" data-desk-selection onClick={() => bring(client.collectSelection)}>
                {t("desk.selection")}
              </button>
            )}
            <button type="button" className="cc-action" data-desk-files onClick={() => bring(client.pickFiles)}>{t("desk.files")}</button>
            <span className="cc-desk-latest">
              <button type="button" className="cc-action" data-desk-screenshots onClick={() => bring(latest)}>{t("desk.screenshots")}</button>
              <input
                type="number" min={1} max={12} value={count} aria-label={t("desk.screenshots.count")} data-desk-count
                onChange={(event) => setCount(Math.min(12, Math.max(1, Math.trunc(Number(event.target.value)) || 1)))}
              />
            </span>
          </>
        ) : turnOnButton("read")}
        {!grants.capture ? turnOnButton("capture") : captureBlocked === undefined && (
          <>
            <button type="button" className="cc-action" data-desk-area onClick={() => bring(client.pickRegion)}>{t("desk.area")}</button>
            <button type="button" className="cc-action" data-desk-targets aria-expanded={targets !== undefined} onClick={onTargets}>{t("desk.targets")}</button>
          </>
        )}
      </div>
      {grants.read && selectionBlocked !== undefined && <p className="cc-panel-note" data-desk-blocked="selection">{t(selectionBlocked)}</p>}
      {grants.capture && captureBlocked !== undefined && captureBlocked !== selectionBlocked && (
        <p className="cc-panel-note" data-desk-blocked="display-capture">{t(captureBlocked)}</p>
      )}
      {grants.capture && targets !== undefined && (
        <div role="group" aria-label={t("desk.targets.list")} className="cc-desk-targets">
          {targets.windows.length === 0 && <p className="cc-panel-note">{t("desk.targets.none")}</p>}
          {targets.windows.map((window) => (
            <button key={window.windowId} type="button" className="cc-action" data-desk-window={window.windowId} onClick={() => bring(() => client.captureRegion(wholeWindow(window)))}>
              <bdi>{[window.app, window.title].filter((part) => part.trim() !== "").join(" – ")}</bdi>
            </button>
          ))}
          {targets.displays.map((display, index) => (
            <button key={display.displayId} type="button" className="cc-action" data-desk-display={display.displayId} onClick={() => bring(() => client.captureRegion(wholeDisplay(display)))}>
              {fillMessage(t("desk.targets.display"), { number: index + 1, width: display.bounds.width, height: display.bounds.height })}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

function outcomeText(t: Translate, outcome: Exclude<TrayOutcome, { kind: "refused" | "not-attached" }>): string {
  if (outcome.kind === "done") return outcome.say;
  if (outcome.kind === "attached-all") return fillMessage(t("tray.done.attached"), { count: outcome.count });
  return outcome.kind === "brought"
    ? collectionText(t, outcome.collection)
    : fillMessage(t(`desk.${outcome.kind}`), { name: outcome.name });
}

/** What stands between a thing and the message, said in words beside it: colour and outline only repeat it. */
function stateText(t: Translate, row: TrayRow): string {
  if (row.state === "suggested") return t("tray.suggestedState");
  const { chip } = row;
  if (chip.state === "checking") return t("tray.uploading");
  if (chip.state === "failed") return t("tray.failedState");
  if (chip.state === "local") return t("webAccess.files.local");
  if (chip.state === "again") return t("webAccess.files.again");
  return t(chip.pinned === true ? "tray.pinnedState" : "tray.attachedState");
}

function sourceText(t: Translate, row: TrayRow): string {
  const app = row.state === "attached" ? row.chip.source?.app : row.item.source.app;
  if (app !== undefined && app.trim() !== "") return fillMessage(t("desk.from"), { app });
  if (row.state === "suggested") return t("tray.source.desktop");
  if (row.chip.source?.of !== undefined) return fillMessage(t("composer.attachments.cutFrom"), { name: row.chip.source.of });
  return row.chip.source === undefined ? "" : t(`tray.source.${row.chip.source.way}`);
}

function TrayItem({ row, number, isPicture, picture, preview, onPreview, onAttach, onSave, onPin, onRemove }: {
  row: TrayRow;
  number: number | undefined;
  isPicture: boolean;
  picture: string | undefined;
  preview: { kind: "image"; url: string } | { kind: "text"; text: string } | undefined;
  onPreview: (item: DesktopContextRef) => void;
  onAttach: () => void;
  /** Left out on the Orb, where a row is short: a copy is saved from the tray above the composer. */
  onSave: ((item: DesktopContextRef) => void) | undefined;
  onPin: (chip: AttachmentChip) => void;
  onRemove: () => void;
}): ReactElement {
  const t = useT();
  const name = rowName(t, row);
  const may = (operation: DesktopContextRef["allowedOperations"][number]) => row.state === "suggested" && row.item.allowedOperations.includes(operation);
  const action = (key: MessageKey, attribute: Record<string, string>, act: () => void) => (
    <button
      type="button" className="cc-action" {...attribute} aria-label={fillMessage(t("desk.itemAction"), { action: t(key), name })}
      onClick={act}
    >
      {t(key)}
    </button>
  );
  // A number and its unit stay on one line.
  const size = formatFileSize(row.state === "attached" ? row.chip.sizeBytes : row.item.sizeBytes).replace(" ", "\u00a0");
  const chip = row.state === "attached" ? row.chip : undefined;
  return (
    <li
      data-tray-row={row.state}
      data-tray-pinned={chip?.pinned === true ? "true" : undefined}
      {...(row.state === "suggested" ? { "data-desk-item": row.item.handle, "data-desk-kind": row.item.kind } : {})}
      // The key a list is pruned with everywhere else. Only from a control of this row, so a preview can be read and copied.
      onKeyDown={(event: KeyboardEvent<HTMLLIElement>) => {
        if (event.key !== "Delete" || !(event.target instanceof HTMLButtonElement)) return;
        event.preventDefault();
        onRemove();
      }}
    >
      {/* Read out too: it is what the thing is called by, and above the composer it does not start at 1. */}
      {number !== undefined && <span className="cc-chip-index" data-tray-number={number}>{number}</span>}
      {/* A picture is decoded after the row is drawn, so its room is kept: a row that grew would push what is under it away. */}
      {isPicture && (picture === undefined
        ? <span className="cc-chip-preview" aria-hidden="true" />
        : <img className="cc-chip-preview" src={picture} alt="" draggable={false} />)}
      <span className="cc-desk-name">
        <bdi>{name}</bdi>
        <small>
          <span className="cc-tray-state">{stateText(t, row)}</span>
          {[sourceText(t, row), size].filter(Boolean).map((part) => ` · ${part}`).join("")}
        </small>
        {chip?.state === "failed" && chip.reason !== undefined && <small className="cc-desk-refusal">{chip.reason}</small>}
      </span>
      {may("attach") && action("desk.attach", { "data-desk-attach": "" }, onAttach)}
      {row.state === "suggested" && may("preview") && action(preview === undefined ? "desk.preview" : "desk.preview.hide", { "data-desk-preview": "" }, () => onPreview(row.item))}
      {row.state === "suggested" && onSave !== undefined && may("save") && action("desk.save", { "data-desk-save": "" }, () => onSave(row.item))}
      {chip !== undefined && chip.state !== "failed" && action(chip.pinned === true ? "tray.unpin" : "tray.pin", { "data-tray-pin": "" }, () => onPin(chip))}
      {action("desk.remove", { "data-desk-remove": "" }, onRemove)}
      {preview !== undefined && (preview.kind === "image"
        ? <img className="cc-desk-preview" src={preview.url} alt={name} />
        : <pre className="cc-desk-preview" tabIndex={0}>{preview.text}</pre>)}
    </li>
  );
}
