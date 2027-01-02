/**
 * Which layout is drawn: the classic conversation column or the stage.
 *
 * The choice is the node's `experience.shell` preference. This module keeps the page's copy of it, so every control that
 * changes it (the Settings row, a spoken or typed command, the agent) redraws at once, and remembers it on this device so
 * a reload does not show the other layout while the node is still answering.
 */
import { useSyncExternalStore } from "react";

import { PREFERENCE_REGISTRY, shellNameSchema, type ShellName } from "@clarkcant/contracts";

import type { GatewayClient } from "../api.ts";
import type { MessageKey } from "../i18n/messages.ts";

const STORAGE_KEY = "cc.shell";
/** What is drawn before the node has said, and on a device that remembers nothing: the preference's own default. */
const DEFAULT_SHELL = shellNameSchema.parse(PREFERENCE_REGISTRY["experience.shell"].default);

let shown: ShellName | undefined;
/** Which read or write was asked for last, so an older read answering late cannot put back the layout a write replaced. */
let latest = 0;
const listeners = new Set<() => void>();

function remembered(): ShellName {
  try {
    const stored = shellNameSchema.safeParse(globalThis.localStorage?.getItem(STORAGE_KEY));
    return stored.success ? stored.data : DEFAULT_SHELL;
  } catch {
    return DEFAULT_SHELL;
  }
}

export function shownShell(): ShellName {
  shown ??= remembered();
  return shown;
}

export function showShell(shell: ShellName): void {
  latest += 1;
  if (shownShell() === shell) return;
  shown = shell;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, shell);
  } catch {
    // A page that cannot keep it still draws it; the node holds the choice.
  }
  for (const listener of listeners) listener();
}

export function subscribeToShell(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useShownShell(): ShellName {
  return useSyncExternalStore(subscribeToShell, shownShell, () => DEFAULT_SHELL);
}

/** What the stage reads from the node's preferences: the layout, and whether a code face was chosen by the person. */
export interface StagePreferences {
  codeFontChosen: boolean;
}

export async function loadShell(client: GatewayClient): Promise<StagePreferences> {
  latest += 1;
  const ticket = latest;
  const listed = await client.preferences();
  const entry = (key: string) => listed.preferences.find((preference) => preference.key === key);
  const shell = shellNameSchema.safeParse(entry("experience.shell")?.value);
  if (ticket === latest && shell.success) showShell(shell.data);
  const codeFont = entry("experience.codeFont");
  return { codeFontChosen: codeFont !== undefined && !codeFont.isDefault };
}

export function shellLabelKey(shell: ShellName): MessageKey {
  return shell === "stage" ? "stage.layout.stage" : "stage.layout.classic";
}

/** Switch the layout for a typed, spoken or agent's command: the same preference write the Settings row makes. */
export async function selectShellShown(client: GatewayClient, shell: ShellName, t: (key: MessageKey) => string): Promise<string> {
  await client.writePreference("experience.shell", shell);
  showShell(shell);
  return t("stage.layout.changed").replace("{name}", t(shellLabelKey(shell)));
}

/** What the stage is showing now, for the parts of the conversation that draw differently on it. */
export interface StageView {
  /** The stage is drawn: it is the chosen layout and the window is big enough for it. */
  readonly active: boolean;
  readonly chatOpen: boolean;
  /** There is room for the stage to draw a turn's cards itself, beside the Orb or beside the drawer. */
  readonly lift: boolean;
}

const HIDDEN_STAGE: StageView = { active: false, chatOpen: false, lift: false };
let view: StageView = HIDDEN_STAGE;
const viewListeners = new Set<() => void>();

export function showStageView(next: StageView): void {
  if (next.active === view.active && next.chatOpen === view.chatOpen && next.lift === view.lift) return;
  view = next;
  for (const listener of viewListeners) listener();
}

function subscribeToStageView(listener: () => void): () => void {
  viewListeners.add(listener);
  return () => viewListeners.delete(listener);
}

export function useStageView(): StageView {
  return useSyncExternalStore(subscribeToStageView, () => view, () => HIDDEN_STAGE);
}
