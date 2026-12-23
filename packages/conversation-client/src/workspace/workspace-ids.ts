import {
  sceneCommandIdSchema,
  sceneGroupIdSchema,
  sceneItemIdSchema,
  workspaceClientIdSchema,
  type SceneGroupId,
  type SceneItemId,
  type WorkspaceClientId,
} from "@clarkcant/contracts";

import type { TextStorage } from "./scene-drafts.ts";

/** 128 random bits. `crypto.randomUUID` is missing on a page the node serves over plain HTTP to another device. */
function random(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const newSceneCommandId = () => sceneCommandIdSchema.parse(`cmd_${random()}`);
export const newSceneItemId = (): SceneItemId => sceneItemIdSchema.parse(`sitem_${random()}`);
export const newSceneGroupId = (): SceneGroupId => sceneGroupIdSchema.parse(`sgrp_${random()}`);
export const newWorkspaceClientId = (): WorkspaceClientId => workspaceClientIdSchema.parse(`client_${random()}`);

/**
 * What one open page signs its edits with: its screen's id, then something of its own.
 *
 * A screen's id alone can be two pages at once: a browser copies `sessionStorage` into a duplicated tab, and every tab
 * shares `localStorage`. The node keeps one draft in a conflict for each id, so the second page's words would replace
 * the first's.
 */
export const pageClientId = (clientId: WorkspaceClientId): WorkspaceClientId =>
  workspaceClientIdSchema.parse(`${clientId}-${random().slice(0, 16)}`);

/**
 * This screen's id, made the first time and read back after that.
 *
 * It is what keeps the views of two screens apart; two pages with one id open looking at the same place.
 * `sessionStorage` gives each browser tab its own; `localStorage` suits a surface there is only one of on a device.
 */
export function workspaceClientId(storage: TextStorage, key = "clarkcant.workspace.client"): WorkspaceClientId {
  try {
    const kept = workspaceClientIdSchema.safeParse(storage.getItem(key));
    if (kept.success) return kept.data;
  } catch {
    // A blocked storage: this screen gets a new id each time it opens.
  }
  const clientId = newWorkspaceClientId();
  try {
    storage.setItem(key, clientId);
  } catch {
    // As above.
  }
  return clientId;
}
