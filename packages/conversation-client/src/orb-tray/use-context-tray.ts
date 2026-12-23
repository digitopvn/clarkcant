import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  TRAY_ITEMS_MAX,
  desktopRefExpiresAt,
  type AppIntent,
  type DesktopCollection,
  type DesktopContextRef,
  type DesktopContextStatus,
  type DesktopGrant,
  type TrayIntentKind,
} from "@clarkcant/contracts";

import type { AttachmentAction, AttachmentChip, ChipSource } from "../attachments.ts";
import type { ContextAnswer, ContextPreview, ContextRefusal, DesktopContextClient } from "../desktop-context.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import type { LocaleChoice } from "../i18n/locale.ts";
import type { MessageKey } from "../i18n/messages.ts";
import type { AddedFile, AttachmentComposerState } from "../use-attachment-composer.ts";
import { useDesktopContext } from "../use-desktop-context.ts";
import { rowMeant, trayRows, type TrayRow } from "./tray-rows.ts";

type Translate = (key: MessageKey) => string;

/** One of the tray's five commands, however it was given: a press, a key, a typed line or a sentence. */
export type TrayCommand = Pick<AppIntent, "trayPosition" | "trayThing"> & { kind: TrayIntentKind; key?: string };

/** What the last thing the person did came to, said once in the tray. */
export type TrayOutcome =
  | { kind: "refused"; refusal: ContextRefusal }
  | { kind: "brought"; collection: DesktopCollection }
  | { kind: "attached" | "saved"; name: string }
  /** Several at once, said only while one of them is still in the tray. */
  | { kind: "attached-all"; count: number }
  | { kind: "done"; say: string }
  | { kind: "not-attached"; name: string; reason: string };

/** A refusal in words: what did not happen, and what to do now. */
export function refusalText(t: Translate, refusal: ContextRefusal): string {
  const words = t(`desk.refused.${refusal.refused}`);
  return refusal.grant === undefined ? words : fillMessage(words, { grant: t(`desk.grant.${refusal.grant}`) });
}

/** A name for a thing: a file's own, or what kind of thing it is when it has none worth reading. */
export function refName(t: Translate, ref: DesktopContextRef): string {
  if (ref.region !== undefined) return fillMessage(t("desk.kind.region"), { width: ref.region.width, height: ref.region.height });
  return ref.kind === "text" ? t("desk.kind.text") : ref.label;
}

export const rowName = (t: Translate, row: TrayRow): string => (row.state === "attached" ? row.chip.filename : refName(t, row.item));

export interface ContextTray {
  /** Missing in a browser and in an older shell. */
  client: DesktopContextClient | undefined;
  status: DesktopContextStatus | undefined;
  accept: (status: DesktopContextStatus) => void;
  /** Everything in the tray, in the order it is drawn and counted. */
  rows: readonly TrayRow[];
  /** How many things a page says its tray holds, which is all anybody outside the page is told. */
  count: number;
  outcome: TrayOutcome | undefined;
  working: boolean;
  /** Raised each time the summon key brought something, so the tray opens where it is drawn. */
  summoned: number;
  shown: { handle: string; preview: ContextPreview } | undefined;
  setShown: (shown: { handle: string; preview: ContextPreview } | undefined) => void;
  /** Ask the desktop for something and say what came of it. The answer decides; nothing is shown as done before it. */
  ask: <T extends object>(task: () => Promise<ContextAnswer<T>>, done: (answer: T) => TrayOutcome | undefined) => Promise<void>;
  addFiles: (files: readonly File[], way: ChipSource["way"]) => void;
  /** The one executor for remove, clear, pin, unpin and attach. Resolves with what was done; throws why it was not. */
  run: (command: TrayCommand) => Promise<string>;
  /** The same for a press, whose reason is said in the tray instead of thrown. */
  press: (command: TrayCommand) => Promise<boolean>;
}

export interface ContextTrayDeps {
  chips: readonly AttachmentChip[];
  dispatchChips: (action: Extract<AttachmentAction, { type: "pin" | "remove" }>) => void;
  addFiles: AttachmentComposerState["addFiles"];
  /** Takes a file off the message, on the node too when it is on its way there. */
  removeChip: (id: string) => void;
  locale: LocaleChoice;
  t: Translate;
}

/**
 * The context tray: what goes with the next message, and what was brought in from the desktop and waits to be attached.
 *
 * It keeps nothing of its own. What is attached is the composer's chips and what is suggested is the desktop shell's
 * list, so a thing taken out here is out of both, and the tray above the composer and the one on the Orb cannot disagree.
 */
export function useContextTray({ chips, dispatchChips, addFiles, removeChip, locale, t }: ContextTrayDeps): ContextTray {
  const { client, status, accept } = useDesktopContext(locale);
  const [items, setItems] = useState<readonly DesktopContextRef[]>([]);
  const [working, setWorking] = useState(0);
  const [outcome, setOutcome] = useState<TrayOutcome | undefined>(undefined);
  const [summoned, setSummoned] = useState(0);
  const [shown, setShown] = useState<{ handle: string; preview: ContextPreview } | undefined>(undefined);
  const asked = useRef(0);

  // The shell holds the list. Asking for it again is what drops a thing that expired, changed or lost its permission.
  const refresh = useCallback(async (): Promise<void> => {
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
        setSummoned((times) => times + 1);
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

  const rows = useMemo(() => trayRows(chips, items), [chips, items]);
  // "Now with your message" stops being true when that message has gone.
  useEffect(() => {
    setOutcome((said) => {
      const gone = said?.kind === "attached" ? !chips.some(({ filename }) => filename === said.name) : said?.kind === "attached-all" && chips.length < said.count;
      return gone ? undefined : said;
    });
  }, [chips]);
  /** What a command is about: the tray as last drawn, also for one that arrives while another is still running. */
  const now = useRef({ rows, chips });
  now.current = { rows, chips };

  const ask = useCallback<ContextTray["ask"]>(
    async (task, done) => {
      setWorking((running) => running + 1);
      setOutcome(undefined);
      try {
        const answer = await task();
        setOutcome(answer.ok ? done(answer) : { kind: "refused", refusal: answer });
      } finally {
        setWorking((running) => running - 1);
        await refresh();
      }
    },
    [refresh],
  );

  const attach = useCallback(
    async (items: readonly DesktopContextRef[]): Promise<TrayOutcome> => {
      if (client === undefined) throw new Error(t("tray.refused.empty"));
      const files: File[] = [];
      const sources: ChipSource[] = [];
      let refused: { refusal: ContextRefusal; name: string } | undefined;
      let missed = 0;
      for (const item of items) {
        // The shell checks the permissions, the time and the file itself again here, so an old or changed one stops now.
        const answer = await client.attach(item.handle);
        if (answer.ok) {
          files.push(answer.file);
          sources.push({ way: "desktop", app: item.source.app, handle: item.handle });
        } else {
          refused ??= { refusal: answer, name: refName(t, item) };
          missed += 1;
        }
      }
      // Together, so that the first upload makes the conversation the others go into.
      const added: readonly AddedFile[] = files.length === 0 ? [] : await addFiles(files, undefined, undefined, sources);
      // The message has its copy now. The shell need not keep the thing for the rest of its time.
      await Promise.all(sources.map(({ handle }, index) => (added[index]?.state === "failed" || handle === undefined ? undefined : client.release(handle as DesktopContextRef["handle"]))));
      const failed = added.flatMap((one, index) => (one.state === "failed" ? [{ name: files[index]?.name ?? "", reason: one.reason }] : []));
      if (refused !== undefined) {
        if (items.length === 1) return { kind: "refused", refusal: refused.refusal };
        return { kind: "not-attached", name: refused.name, reason: fillMessage(t("tray.refused.notAll"), { count: missed, reason: refusalText(t, refused.refusal) }) };
      }
      if (failed[0] !== undefined) return { kind: "not-attached", ...failed[0] };
      if (files.length === 1 && files[0] !== undefined) return { kind: "attached", name: files[0].name };
      return { kind: "attached-all", count: files.length };
    },
    [addFiles, client, t],
  );

  /** Carry one command out. What it comes back with is what is said, in the tray and to whoever asked out loud. */
  const carryOut = useCallback(
    async (command: TrayCommand): Promise<TrayOutcome> => {
      const { rows } = now.current;
      const say = (key: MessageKey, values: Record<string, string | number> = {}): TrayOutcome => ({ kind: "done", say: fillMessage(t(key), values) });
      if (rows.length === 0) throw new Error(t("tray.refused.empty"));
      const named = command.key !== undefined || command.trayPosition !== undefined;
      const meant = command.key === undefined ? rowMeant(rows, command) : rows.find((row) => row.key === command.key);
      if (named && meant === undefined) throw new Error(fillMessage(t("tray.refused.nothingThere"), { count: rows.length }));
      const drop = async (gone: readonly TrayRow[]): Promise<void> => {
        for (const row of gone) if (row.state === "attached") removeChip(row.chip.id);
        // A copy taken off while it was on its way leaves nothing behind in the shell either.
        const handles = gone.flatMap((row) => (row.state === "suggested" ? [row.item.handle] : row.chip.source?.handle === undefined ? [] : [row.chip.source.handle as DesktopContextRef["handle"]]));
        const forgotten = new Set<string>(handles);
        setItems((current) => current.filter((item) => !forgotten.has(item.handle)));
        await Promise.all(handles.map((handle) => client?.release(handle)));
        await refresh();
      };
      switch (command.kind) {
        case "tray.remove": {
          if (meant === undefined) throw new Error(fillMessage(t("tray.refused.whichOne"), { count: rows.length }));
          await drop([meant]);
          return say("tray.done.removed", { name: rowName(t, meant) });
        }
        case "tray.clear":
          await drop(rows);
          return say("tray.done.cleared", { count: rows.length });
        case "tray.pin":
        case "tray.unpin": {
          const pinned = command.kind === "tray.pin";
          const chosen = meant === undefined ? rows : [meant];
          const ids = chosen.flatMap((row) => (row.state === "attached" && row.chip.state !== "failed" ? [row.chip.id] : []));
          if (ids.length === 0) throw new Error(t("tray.refused.pinSuggested"));
          dispatchChips({ type: "pin", ids, pinned });
          return say(pinned ? "tray.done.pinned" : "tray.done.unpinned");
        }
        case "tray.attach": {
          const suggested = (meant === undefined ? rows : [meant]).flatMap((row) => (row.state === "suggested" ? [row.item] : []));
          if (suggested.length === 0) throw new Error(t("tray.refused.allAttached"));
          return attach(suggested);
        }
        default: {
          const unreachable: never = command.kind;
          throw new Error(`no such tray command ${String(unreachable)}`);
        }
      }
    },
    [attach, client, dispatchChips, refresh, removeChip, t],
  );

  const perform = useCallback(
    async (command: TrayCommand): Promise<TrayOutcome> => {
      setWorking((running) => running + 1);
      setOutcome(undefined);
      try {
        const came = await carryOut(command);
        setOutcome(came);
        return came;
      } finally {
        setWorking((running) => running - 1);
        await refresh();
      }
    },
    [carryOut, refresh],
  );

  const run = useCallback(
    async (command: TrayCommand): Promise<string> => {
      const came = await perform(command);
      if (came.kind === "refused") throw new Error(refusalText(t, came.refusal));
      if (came.kind === "not-attached") throw new Error(fillMessage(t("desk.notAttached"), { name: came.name, reason: came.reason }));
      if (came.kind === "attached-all") return fillMessage(t("tray.done.attached"), { count: came.count });
      return came.kind === "done" ? came.say : came.kind === "attached" ? fillMessage(t("desk.attached"), { name: came.name }) : "";
    },
    [perform, t],
  );
  const press = useCallback(
    (command: TrayCommand): Promise<boolean> =>
      perform(command).then(
        (came) => came.kind !== "refused" && came.kind !== "not-attached",
        (cause: unknown) => {
          setOutcome({ kind: "done", say: cause instanceof Error ? cause.message : String(cause) });
          return false;
        },
      ),
    [perform],
  );

  return {
    client,
    status,
    accept,
    rows,
    count: Math.min(rows.length, TRAY_ITEMS_MAX),
    outcome,
    working: working > 0,
    summoned,
    shown,
    setShown,
    ask,
    addFiles: useCallback((files, way) => void addFiles(files, undefined, undefined, { way }), [addFiles]),
    run,
    press,
  };
}

/** Turning a permission on, from wherever the tray found it missing. */
export function turnOnGrant(tray: Pick<ContextTray, "client" | "ask" | "accept">, grant: DesktopGrant): Promise<void> {
  const { client } = tray;
  if (client === undefined) return Promise.resolve();
  return tray.ask(() => client.setGrant(grant, true), (answer) => {
    tray.accept(answer.status);
    return undefined;
  });
}
