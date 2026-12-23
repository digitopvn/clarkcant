import {
  useCallback, useEffect, useId, useRef, useState,
  type ClipboardEvent as ReactClipboardEvent, type DragEvent, type ReactElement,
} from "react";

import {
  desktopRefExpiresAt,
  type DesktopCapability,
  type DesktopCollection,
  type DesktopContextRef,
  type DesktopContextStatus,
  type DesktopDisplay,
  type DesktopGrant,
  type DesktopWindow,
} from "@clarkcant/contracts";

import { formatFileSize } from "./attachments.ts";
import { wholeDisplay, wholeWindow, type ContextAnswer, type ContextPreview, type ContextRefusal } from "./desktop-context.ts";
import { fillMessage } from "./i18n/fill-message.ts";
import { useT } from "./i18n/locale-context.tsx";
import type { MessageKey } from "./i18n/messages.ts";
import type { AddedFile } from "./use-attachment-composer.ts";
import { useDesktopContext } from "./use-desktop-context.ts";

type Translate = (key: MessageKey) => string;

/** What the last thing the person did came to, said once beside the buttons. */
type Outcome =
  | { kind: "refused"; refusal: ContextRefusal }
  | { kind: "brought"; collection: DesktopCollection }
  | { kind: "attached" | "saved"; name: string }
  | { kind: "not-attached"; name: string; reason: string };

/** A refusal in words: what did not happen, and what to do now. */
export function refusalText(t: Translate, refusal: ContextRefusal): string {
  const words = t(`desk.refused.${refusal.refused}`);
  return refusal.grant === undefined ? words : fillMessage(words, { grant: t(`desk.grant.${refusal.grant}`) });
}

/** What a collection brought and what it left out, one sentence each. */
export function collectionText(t: Translate, { items, skipped, incomplete }: DesktopCollection): string {
  return [
    ...(items.length > 0 || skipped.length === 0 ? [fillMessage(t("desk.brought"), { count: items.length })] : []),
    ...skipped.map(({ reason, count }) => fillMessage(t(`desk.skipped.${reason}`), { count })),
    ...(incomplete ? [t("desk.incomplete")] : []),
  ].join(" ");
}

/** A name for a thing: a file's own, or what kind of thing it is when it has none worth reading. */
export function refName(t: Translate, ref: DesktopContextRef): string {
  if (ref.region !== undefined) return fillMessage(t("desk.kind.region"), { width: ref.region.width, height: ref.region.height });
  return ref.kind === "text" ? t("desk.kind.text") : ref.label;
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

/**
 * What the person brings in from the rest of their computer, above the message they are writing.
 *
 * It is there only in the desktop app and only once the person has allowed something, and stays one button until they
 * open it or the summon key brings something. Every way in is a plain button, so there is always one that needs neither
 * a pointer nor speech; the list of windows and screens is the keyboard's way to a picture, and the way that works where
 * no frame can be drawn over the screen.
 *
 * Nothing here holds a path, and nothing enters a message on its own: "attach" is a press for each thing.
 */
export function DesktopContextTray({ addFiles }: { addFiles: (files: readonly File[]) => Promise<readonly AddedFile[]> }): ReactElement | null {
  const t = useT();
  const panelId = useId();
  const { client, status, accept } = useDesktopContext();
  const [items, setItems] = useState<readonly DesktopContextRef[]>([]);
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(0);
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [targets, setTargets] = useState<{ displays: DesktopDisplay[]; windows: DesktopWindow[] } | undefined>(undefined);
  const [shown, setShown] = useState<{ handle: string; preview: ContextPreview } | undefined>(undefined);
  const [count, setCount] = useState(1);
  const toggle = useRef<HTMLButtonElement>(null);
  const asked = useRef(0);
  /** The button the person last used, which may go away with what it did: a permission's, a window's, Stop. */
  const used = useRef<Element | null>(null);

  // The shell holds the list. Asking for it again is what drops a thing that expired, changed or lost its permission.
  const refresh = useCallback(async () => {
    const turn = ++asked.current;
    const answer = await client?.items();
    if (answer?.ok !== true || turn !== asked.current) return;
    const kept = answer.collection.items;
    setItems(kept);
    // What the shell has forgotten is not kept here either.
    setShown((current) => (kept.some((ref) => ref.handle === current?.handle) ? current : undefined));
  }, [client]);

  useEffect(() => void refresh(), [refresh, status]);
  useEffect(
    () =>
      client?.onCollected((answer) => {
        setOutcome(answer.ok ? { kind: "brought", collection: answer.collection } : { kind: "refused", refusal: answer });
        setOpen(true);
        void refresh();
      }),
    [client, refresh],
  );
  // One timer, for the moment the next thing is forgotten.
  useEffect(() => {
    if (items.length === 0) return;
    const next = Math.min(...items.map(desktopRefExpiresAt));
    const timer = setTimeout(() => void refresh(), Math.max(0, next - Date.now()) + 100);
    return () => clearTimeout(timer);
  }, [items, refresh]);

  // A button that is gone takes the keyboard's place on the page with it, so the place moves to the tray's own button.
  useEffect(() => {
    if (used.current === null || used.current.isConnected) return;
    used.current = null;
    if (document.activeElement === document.body) toggle.current?.focus();
  });

  if (client === undefined || status === undefined) return null;
  const { grants, capturing } = status;
  if (!grants.read && !grants.capture && items.length === 0) return null;

  /** Ask for something and say what came of it. The answer decides; nothing is shown as done before it. */
  async function run<T extends object>(task: () => Promise<ContextAnswer<T>>, done: (answer: T) => Outcome | undefined | Promise<Outcome | undefined>) {
    used.current = document.activeElement;
    setWorking((running) => running + 1);
    setOutcome(undefined);
    try {
      const answer = await task();
      setOutcome(answer.ok ? await done(answer) : { kind: "refused", refusal: answer });
    } finally {
      setWorking((running) => running - 1);
      await refresh();
    }
  }
  const bring = (task: () => Promise<ContextAnswer<{ collection: DesktopCollection }>>) =>
    void run(task, ({ collection }) => {
      setTargets(undefined);
      return { kind: "brought", collection };
    });
  const turnOn = (grant: DesktopGrant) =>
    void run(() => client.setGrant(grant, true), (answer) => {
      accept(answer.status);
      return undefined;
    });
  const latest = async () => {
    const answer = await client.recentScreenshots(count);
    if (answer.ok || answer.refused !== "NO_FOLDER") return answer;
    // No folder is approved yet, so the first use is where the person approves one.
    const chosen = await client.chooseScreenshotFolder();
    return chosen.ok ? client.recentScreenshots(count) : chosen;
  };
  const forget = async (handle: string) => {
    setShown((current) => (current?.handle === handle ? undefined : current));
    await client.release(handle);
    await refresh();
    toggle.current?.focus();
  };

  const adopt = (event: DragEvent | ReactClipboardEvent, files: FileList) => {
    if (!grants.read || files.length === 0) return;
    // The composer around this would upload them at once; dropped here, they wait for the person instead.
    event.preventDefault();
    event.stopPropagation();
    setOpen(true);
    const given = [...files];
    bring(() => client.adoptFiles(given));
  };

  const selectionBlocked = blockedBy(status, "selection");
  const captureBlocked = blockedBy(status, "display-capture");
  const needed = (["storage", "export"] as const).filter((grant) => !grants[grant]);
  const turnOnButton = (grant: DesktopGrant) => (
    <button key={grant} type="button" className="cc-action" data-desk-turn-on={grant} onClick={() => turnOn(grant)}>
      {fillMessage(t("desk.turnOn"), { grant: t(`desk.grant.${grant}`) })}
    </button>
  );

  return (
    <section
      className="cc-desk"
      data-owner="host"
      data-desk={items.length}
      aria-label={t("desk.title")}
      onDragOver={(event) => {
        if (grants.read && event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => adopt(event, event.dataTransfer.files)}
      onPaste={(event) => adopt(event, event.clipboardData.files)}
    >
      <div className="cc-desk-bar">
        <button ref={toggle} type="button" className="cc-action" data-desk-toggle aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
          {t("desk.title")}
          {items.length > 0 && ` (${String(items.length)})`}
        </button>
        {capturing && (
          <button
            type="button" className="cc-action" data-tone="danger" data-desk-stop
            onClick={() => {
              used.current = document.activeElement;
              void client.stop();
            }}
          >
            {t("desk.stop")}
          </button>
        )}
        <span role="status" data-desk-status>
          {working > 0 ? t("desk.working") : outcome !== undefined && outcome.kind !== "refused" && outcome.kind !== "not-attached" ? outcomeText(t, outcome) : ""}
        </span>
      </div>
      {outcome?.kind === "refused" && (
        <p className="cc-desk-refusal" role="alert" data-desk-refused={outcome.refusal.refused}>
          {refusalText(t, outcome.refusal)}{" "}
          {outcome.refusal.grant !== undefined && outcome.refusal.grant !== "input" && turnOnButton(outcome.refusal.grant)}
        </p>
      )}
      {outcome?.kind === "not-attached" && (
        <p className="cc-desk-refusal" role="alert" data-desk-not-attached>
          {fillMessage(t("desk.notAttached"), { name: outcome.name, reason: outcome.reason })}
        </p>
      )}
      {open && (
        <div id={panelId} className="cc-desk-panel">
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
                <button
                  type="button" className="cc-action" data-desk-targets aria-expanded={targets !== undefined}
                  onClick={() => {
                    if (targets !== undefined) setTargets(undefined);
                    else void run(client.targets, (answer) => {
                      setTargets(answer);
                      return undefined;
                    });
                  }}
                >
                  {t("desk.targets")}
                </button>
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
          {items.length === 0 ? <p className="cc-panel-note">{t("desk.empty")}</p> : (
            <ul className="cc-desk-items" aria-label={t("desk.list")}>
              {items.map((ref) => (
                <DesktopItem
                  key={ref.handle}
                  item={ref}
                  preview={shown?.handle === ref.handle ? shown.preview : undefined}
                  onPreview={() => {
                    if (shown?.handle === ref.handle) setShown(undefined);
                    else void run(() => client.preview(ref.handle), ({ preview }) => {
                      setShown({ handle: ref.handle, preview });
                      return undefined;
                    });
                  }}
                  onAttach={() => void run(() => client.attach(ref.handle), async ({ file }) => {
                    const [added] = await addFiles([file]);
                    if (added?.state === "failed") return { kind: "not-attached", name: file.name, reason: added.reason };
                    // Taken off the message again while it was on its way: the person knows what they did.
                    return added?.state === "added" ? { kind: "attached", name: file.name } : undefined;
                  })}
                  onSave={() => void run(() => client.save(ref.handle), ({ name }) => ({ kind: "saved", name }))}
                  onRemove={() => void forget(ref.handle)}
                />
              ))}
            </ul>
          )}
          {items.length > 0 && needed.length > 0 && (
            <div className="cc-desk-actions" data-desk-needed>
              <span className="cc-panel-note">{t("desk.attach.needs")}</span>
              {needed.map(turnOnButton)}
            </div>
          )}
          {grants.read && <p className="cc-panel-note">{t("desk.drop")}</p>}
        </div>
      )}
    </section>
  );
}

function outcomeText(t: Translate, outcome: Extract<Outcome, { kind: "brought" | "attached" | "saved" }>): string {
  return outcome.kind === "brought"
    ? collectionText(t, outcome.collection)
    : fillMessage(t(`desk.${outcome.kind}`), { name: outcome.name });
}

function DesktopItem({ item, preview, onPreview, onAttach, onSave, onRemove }: {
  item: DesktopContextRef;
  preview: ContextPreview | undefined;
  onPreview: () => void;
  onAttach: () => void;
  onSave: () => void;
  onRemove: () => void;
}): ReactElement {
  const t = useT();
  const name = refName(t, item);
  const may = (operation: DesktopContextRef["allowedOperations"][number]) => item.allowedOperations.includes(operation);
  const from = item.source.app ?? "";
  const action = (key: MessageKey, attribute: Record<string, string>, act: () => void) => (
    <button type="button" className="cc-action" {...attribute} aria-label={fillMessage(t("desk.itemAction"), { action: t(key), name })} onClick={act}>
      {t(key)}
    </button>
  );
  return (
    <li data-desk-item={item.handle} data-desk-kind={item.kind}>
      <span className="cc-desk-name">
        <bdi>{name}</bdi>
        <small>{[from === "" ? "" : fillMessage(t("desk.from"), { app: from }), formatFileSize(item.sizeBytes)].filter(Boolean).join(" · ")}</small>
      </span>
      {may("attach") && action("desk.attach", { "data-desk-attach": "" }, onAttach)}
      {may("preview") && action(preview === undefined ? "desk.preview" : "desk.preview.hide", { "data-desk-preview": "" }, onPreview)}
      {may("save") && action("desk.save", { "data-desk-save": "" }, onSave)}
      {action("desk.remove", { "data-desk-remove": "" }, onRemove)}
      {preview !== undefined && (preview.kind === "image"
        ? <img className="cc-desk-preview" src={preview.url} alt={name} />
        : <pre className="cc-desk-preview" tabIndex={0}>{preview.text}</pre>)}
    </li>
  );
}
