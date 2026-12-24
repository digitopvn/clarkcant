import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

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

import { splitRefused, type AttachmentAction, type AttachmentChip, type ChipSource } from "../attachments.ts";
import type { ContextAnswer, ContextPreview, ContextRefusal, DesktopContextClient } from "../desktop-context.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import type { LocaleChoice } from "../i18n/locale.ts";
import type { MessageKey } from "../i18n/messages.ts";
import type { AddedFile, AttachmentComposerState } from "../use-attachment-composer.ts";
import { useDesktopContext } from "../use-desktop-context.ts";
import { isPicture, rememberTray, rowsMeant, rowsWhenSaid, severalMeant, trayRows, type DrawnTray, type TrayRow } from "./tray-rows.ts";

type Translate = (key: MessageKey) => string;

/** One of the tray's five commands, however it was given: a press, a key, a typed line or a sentence. */
export type TrayCommand = Pick<AppIntent, "trayPosition" | "trayPositions" | "trayExcept" | "trayThing" | "trayNumbered"> & { kind: TrayIntentKind; key?: string };

/** What the last thing the person did came to, said once in the tray. */
export type TrayOutcome =
  | { kind: "refused"; refusal: ContextRefusal }
  | { kind: "brought"; collection: DesktopCollection }
  | { kind: "attached" | "saved"; name: string }
  /** Several at once, said only while one of them is still in the tray. */
  | { kind: "attached-all"; count: number }
  | { kind: "done"; say: string }
  | { kind: "not-attached"; name: string; reason: string };

/** What was to be attached still waits in the tray, and nothing the person did since says so. */
class StillWaiting extends Error {}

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

/** Why there is nothing to attach among these: all of it is with the message, or the first that is not cannot be sent from here. */
export function notWaiting(rows: readonly TrayRow[], t: Translate): string {
  const missing = rows.find((row) => row.state === "attached" && row.chip.state !== "ready");
  if (missing?.state !== "attached") return t("tray.refused.allAttached");
  const { filename, state, reason } = missing.chip;
  if (state === "checking") return t("tray.refused.busy");
  return fillMessage(t("desk.notAttached"), { name: filename, reason: state === "again" ? t("webAccess.files.again") : (reason ?? "") }).trim();
}

export interface ContextTray {
  /** Missing in a browser and in an older shell. */
  client: DesktopContextClient | undefined;
  status: DesktopContextStatus | undefined;
  accept: (status: DesktopContextStatus) => void;
  /** Everything in the tray, in the order it is drawn and counted. */
  rows: readonly TrayRow[];
  /** The number drawn on a thing, which is what it is called by. A thing alone in the tray has none. */
  numberOf: (key: string) => number | undefined;
  /** How many things a page says its tray holds, which is all anybody outside the page is told. */
  count: number;
  /** Files refused in a crowd: no rows, but one sentence with the reasons, until the person puts it away. */
  refused: readonly AttachmentChip[];
  dismissRefused: () => void;
  outcome: TrayOutcome | undefined;
  working: boolean;
  /** Raised each time the summon key brought something, so the tray opens where it is drawn. */
  summoned: number;
  shown: { handle: string; preview: ContextPreview } | undefined;
  setShown: (shown: { handle: string; preview: ContextPreview } | undefined) => void;
  /** Ask the desktop for something and say what came of it. The answer decides; nothing is shown as done before it. */
  ask: <T extends object>(task: () => Promise<ContextAnswer<T>>, done: (answer: T) => TrayOutcome | undefined) => Promise<void>;
  addFiles: (files: readonly File[], way: ChipSource["way"]) => void;
  /**
   * The one executor for remove, clear, pin, unpin and attach. Resolves with what was done; throws why it was not.
   * `at` is when the command began to be said or was sent (`performance.now()`): it is about the tray as it was then.
   */
  run: (command: TrayCommand, at?: number) => Promise<string>;
  /** The same for a press, which has nobody to throw to. */
  press: (command: TrayCommand) => Promise<boolean>;
}

export interface ContextTrayDeps {
  chips: readonly AttachmentChip[];
  dispatchChips: (action: Extract<AttachmentAction, { type: "pin" | "remove" }>) => void;
  addFiles: AttachmentComposerState["addFiles"];
  uploadHeld: AttachmentComposerState["uploadHeld"];
  /** Takes a file off the message, on the node too when it is on its way there. */
  removeChip: (id: string) => void;
  /** The conversation the message is written in. */
  conversationId: string | undefined;
  locale: LocaleChoice;
  t: Translate;
}

/**
 * The context tray: what goes with the next message, and what was brought in from the desktop and waits to be attached.
 *
 * It keeps nothing of its own. What is attached is the composer's chips and what is suggested is the desktop shell's
 * list, so a thing taken out here is out of both, and the tray above the composer and the one on the Orb cannot disagree.
 */
export function useContextTray({ chips, dispatchChips, addFiles, uploadHeld, removeChip, conversationId, locale, t }: ContextTrayDeps): ContextTray {
  const { client, status, accept } = useDesktopContext(locale);
  const [items, setItems] = useState<readonly DesktopContextRef[]>([]);
  const [working, setWorking] = useState(0);
  const [outcome, setOutcome] = useState<TrayOutcome | undefined>(undefined);
  const [summoned, setSummoned] = useState(0);
  const [shown, setShown] = useState<{ handle: string; preview: ContextPreview } | undefined>(undefined);
  const asked = useRef(0);
  /** Which command began last, and which one the tray's word is about. */
  const turns = useRef({ begun: 0, said: 0 });
  /**
   * What a command came to. Commands overlap, and attaching takes as long as its file: one that is done after a later one
   * was answered does not talk over it. That something is not with the message is said all the same, as nothing else would.
   */
  const conclude = useCallback((turn: number, came: TrayOutcome | undefined, unsaid = came?.kind === "refused" || came?.kind === "not-attached"): void => {
    const late = turn < turns.current.said;
    if (late && !unsaid) return;
    if (!late) turns.current.said = turn;
    setOutcome(came);
  }, []);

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
        conclude(++turns.current.begun, answer.ok ? { kind: "brought", collection: answer.collection } : { kind: "refused", refusal: answer });
        setSummoned((times) => times + 1);
        void refresh();
      }),
    [client, conclude, refresh],
  );
  // One timer, for the moment the next thing is forgotten.
  useEffect(() => {
    if (items.length === 0) return;
    const next = Math.min(...items.map(desktopRefExpiresAt));
    const timer = setTimeout(() => void refresh(), Math.max(0, next - Date.now()) + 100);
    return () => clearTimeout(timer);
  }, [items, refresh]);

  const rows = useMemo(() => trayRows(chips, items), [chips, items]);
  const { refused } = useMemo(() => splitRefused(chips), [chips]);
  const dismissRefused = useCallback(() => {
    for (const { id } of refused) removeChip(id);
  }, [refused, removeChip]);
  // "Now with your message" stops being true when that message has gone.
  useEffect(() => {
    setOutcome((said) => {
      const gone = said?.kind === "attached" ? !chips.some(({ filename }) => filename === said.name) : said?.kind === "attached-all" && chips.length < said.count;
      return gone ? undefined : said;
    });
  }, [chips]);
  /**
   * What a command is about: the tray as last drawn, also for one that arrives while another is still running, and for a
   * spoken one, whose microphone keeps the executor it was opened with.
   */
  const now = useRef({ rows, refused, dismissRefused, addFiles, uploadHeld, conversationId });
  now.current = { rows, refused, dismissRefused, addFiles, uploadHeld, conversationId };
  /** The tray as it was while a sentence was being said, which is what the sentence is about. */
  const drawn = useRef<DrawnTray[]>([]);
  useLayoutEffect(() => {
    drawn.current = rememberTray(drawn.current, { at: performance.now(), rows });
  }, [rows]);
  /** Things being read for the message. One that is asked for again is not read twice, and one taken out leaves this. */
  const reading = useRef(new Set<string>());

  const ask = useCallback<ContextTray["ask"]>(
    async (task, done) => {
      const turn = ++turns.current.begun;
      setWorking((running) => running + 1);
      setOutcome(undefined);
      try {
        const answer = await task();
        conclude(turn, answer.ok ? done(answer) : { kind: "refused", refusal: answer });
      } finally {
        setWorking((running) => running - 1);
        await refresh();
      }
    },
    [conclude, refresh],
  );

  /** What became of the files that were to go with the message. */
  const whatCame = useCallback(
    (added: readonly AddedFile[], names: readonly string[]): TrayOutcome => {
      const kept = names.filter((_, index) => added[index]?.state === "added");
      for (const [index, one] of added.entries()) if (one.state === "failed") return { kind: "not-attached", name: names[index] ?? "", reason: one.reason };
      if (kept[0] === undefined) throw new Error(t("tray.refused.takenOut"));
      return kept.length === 1 ? { kind: "attached", name: kept[0] } : { kind: "attached-all", count: kept.length };
    },
    [t],
  );

  const attach = useCallback(
    async (asked: readonly DesktopContextRef[]): Promise<TrayOutcome> => {
      if (client === undefined) throw new Error(t("tray.refused.empty"));
      const items = asked.filter((item) => !reading.current.has(item.handle));
      if (items.length === 0) throw new Error(t("tray.refused.busy"));
      const from = now.current.conversationId;
      let read: { file: File; source: ChipSource & { handle: string } }[] = [];
      let refused: { refusal: ContextRefusal; name: string } | undefined;
      let missed = 0;
      for (const { handle } of items) reading.current.add(handle);
      let added: readonly AddedFile[] = [];
      try {
        for (const item of items) {
          // Taken out while an earlier one was being read.
          if (!reading.current.has(item.handle)) continue;
          // The shell checks the permissions, the time and the file itself again here, so an old or changed one stops now.
          const answer = await client.attach(item.handle);
          if (!reading.current.has(item.handle)) continue;
          if (answer.ok) {
            read.push({ file: answer.file, source: { way: "desktop", app: item.source.app, handle: item.handle } });
          } else {
            refused ??= { refusal: answer, name: refName(t, item) };
            missed += 1;
          }
        }
        read = read.filter(({ source }) => reading.current.has(source.handle));
        // Asked for in a conversation the person has left since. The things still wait in the tray.
        if (read.length > 0 && from !== undefined && now.current.conversationId !== from) throw new StillWaiting(t("tray.refused.movedOn"));
        // Together, so that the first upload makes the conversation the others go into.
        if (read.length > 0) added = await now.current.addFiles(read.map(({ file }) => file), undefined, undefined, read.map(({ source }) => source));
      } finally {
        for (const { handle } of items) reading.current.delete(handle);
      }
      // The message has its copy now. The shell need not keep the thing for the rest of its time.
      await Promise.all(read.map(({ source }, index) => (added[index]?.state === "failed" ? undefined : client.release(source.handle as DesktopContextRef["handle"]))));
      if (refused !== undefined) {
        if (items.length === 1) return { kind: "refused", refusal: refused.refusal };
        return { kind: "not-attached", name: refused.name, reason: fillMessage(t("tray.refused.notAll"), { count: missed, reason: refusalText(t, refused.refusal) }) };
      }
      return whatCame(added, read.map(({ file }) => file.name));
    },
    [client, t, whatCame],
  );

  /** Carry one command out. What it comes back with is what is said, in the tray and to whoever asked out loud. */
  const carryOut = useCallback(
    async (command: TrayCommand, at: number | undefined): Promise<TrayOutcome> => {
      const { rows, refused, dismissRefused } = now.current;
      const say = (key: MessageKey, values: Record<string, string | number> = {}): TrayOutcome => ({ kind: "done", say: fillMessage(t(key), values) });
      if (rows.length === 0) {
        if (command.kind !== "tray.clear" || refused.length === 0) throw new Error(t("tray.refused.empty"));
        dismissRefused();
        return say("tray.done.cleared", { count: refused.length });
      }
      const said = rowsWhenSaid(drawn.current, rows, at);
      if (said === undefined) throw new Error(t("tray.refused.changed"));
      // Attaching right after the summon key can be said before what it brought is drawn. It is then about what came.
      const about = said.length === 0 && command.kind === "tray.attach" ? rows : said.flatMap(({ now: row }) => (row === undefined ? [] : [row]));
      const named = command.key !== undefined || command.trayPosition !== undefined;
      const places = command.key === undefined && command.trayPositions === undefined ? rowsMeant(said.map(({ then }) => then), command) : [];
      const found = places.map((place) => said.find(({ then }) => then === place)?.now);
      if (about.length === 0 || found.includes(undefined)) throw new Error(t("tray.refused.changed"));
      const [first, second] = found;
      if (first !== undefined && second !== undefined && command.kind !== "tray.clear") {
        const [one, other] = [rows.indexOf(first) + 1, rows.indexOf(second) + 1];
        const saying = t(`tray.say.${command.kind.slice("tray.".length) as "attach" | "remove" | "pin" | "unpin"}`);
        throw new Error(fillMessage(t("tray.ask.which"), {
          first: one, firstName: rowName(t, first), sayFirst: fillMessage(saying, { number: one }),
          second: other, secondName: rowName(t, second), saySecond: fillMessage(saying, { number: other }),
        }));
      }
      const meant = command.key === undefined ? first : rows.find((row) => row.key === command.key);
      if (named && meant === undefined) throw new Error(fillMessage(t("tray.refused.nothingThere"), { count: rows.length }));
      const drop = async (gone: readonly TrayRow[]): Promise<void> => {
        for (const row of gone) {
          reading.current.delete(row.state === "suggested" ? row.item.handle : (row.chip.source?.handle ?? ""));
          if (row.state === "attached") removeChip(row.chip.id);
        }
        // A copy taken off while it was on its way leaves nothing behind in the shell either.
        const handles = gone.flatMap((row) => (row.state === "suggested" ? [row.item.handle] : row.chip.source?.handle === undefined ? [] : [row.chip.source.handle as DesktopContextRef["handle"]]));
        const forgotten = new Set<string>(handles);
        setItems((current) => current.filter((item) => !forgotten.has(item.handle)));
        await Promise.all(handles.map((handle) => client?.release(handle)));
        await refresh();
      };
      switch (command.kind) {
        case "tray.remove": {
          if (command.trayPositions !== undefined) {
            const named = severalMeant(said.map(({ then }) => then), command);
            if (named === undefined) throw new Error(fillMessage(t("tray.refused.nothingThere"), { count: rows.length }));
            if (named === "unclear") throw new Error(t("tray.ask.whichOnes"));
            // One that went away while the sentence was said is no longer there to be taken out, or to be all that stays.
            const still = named.map((place) => said.find(({ then }) => then === place)?.now);
            if (still.includes(undefined)) throw new Error(t("tray.refused.changed"));
            const others = about.filter((row) => !still.includes(row) && (command.trayExcept !== "picture" || isPicture(row)));
            const gone = command.trayExcept === undefined ? about.filter((row) => still.includes(row)) : others;
            const [only] = gone;
            if (only === undefined) throw new Error(t("tray.refused.nothingElse"));
            // Each is held by what it is and not by its place, so none moves up into the place of one taken out before it.
            await drop(gone.toReversed());
            return gone.length === 1 ? say("tray.done.removed", { name: rowName(t, only) }) : say("tray.done.cleared", { count: gone.length });
          }
          if (meant === undefined) throw new Error(fillMessage(t("tray.refused.whichOne"), { count: rows.length }));
          await drop([meant]);
          return say("tray.done.removed", { name: rowName(t, meant) });
        }
        case "tray.clear":
          if (refused.length > 0) dismissRefused();
          await drop(about);
          return say("tray.done.cleared", { count: about.length });
        case "tray.pin":
        case "tray.unpin": {
          const pinned = command.kind === "tray.pin";
          const chosen = meant === undefined ? about : [meant];
          const ids = chosen.flatMap((row) => (row.state === "attached" && row.chip.state !== "failed" ? [row.chip.id] : []));
          if (ids.length === 0) throw new Error(t("tray.refused.pinSuggested"));
          dispatchChips({ type: "pin", ids, pinned });
          return say(pinned ? "tray.done.pinned" : "tray.done.unpinned");
        }
        case "tray.attach": {
          const suggested = (meant === undefined ? about : [meant]).flatMap((row) => (row.state === "suggested" ? [row.item] : []));
          if (suggested.length > 0) return attach(suggested);
          // In a browser signed in to another computer, a file waits in the page until the person says it may go there.
          const held = (meant === undefined ? about : [meant]).flatMap((row) => (row.state === "attached" && row.chip.state === "local" ? [row.chip] : []));
          if (held.length === 0) throw new Error(notWaiting(meant === undefined ? about : [meant], t));
          return whatCame(await now.current.uploadHeld(held.map(({ id }) => id)), held.map(({ filename }) => filename));
        }
        default: {
          const unreachable: never = command.kind;
          throw new Error(`no such tray command ${String(unreachable)}`);
        }
      }
    },
    [attach, client, dispatchChips, refresh, removeChip, t, whatCame],
  );

  const perform = useCallback(
    async (command: TrayCommand, at?: number): Promise<TrayOutcome> => {
      const turn = ++turns.current.begun;
      setWorking((running) => running + 1);
      setOutcome(undefined);
      try {
        const came = await carryOut(command, at);
        conclude(turn, came);
        return came;
      } catch (cause) {
        // Said in the tray for a spoken command too: with the chat closed there is no other place to read it.
        conclude(turn, { kind: "done", say: cause instanceof Error ? cause.message : String(cause) }, cause instanceof StillWaiting);
        throw cause;
      } finally {
        setWorking((running) => running - 1);
        await refresh();
      }
    },
    [carryOut, conclude, refresh],
  );

  const run = useCallback(
    async (command: TrayCommand, at?: number): Promise<string> => {
      const came = await perform(command, at);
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
        () => false,
      ),
    [perform],
  );

  return {
    client,
    status,
    accept,
    rows,
    numberOf: useCallback((key) => (rows.length > 1 ? rows.findIndex((row) => row.key === key) + 1 || undefined : undefined), [rows]),
    count: Math.min(rows.length, TRAY_ITEMS_MAX),
    refused,
    dismissRefused,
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
