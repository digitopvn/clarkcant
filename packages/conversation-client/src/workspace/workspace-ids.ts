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
 * This screen's id, made the first time and read back after that.
 *
 * Two screens open at once need two ids: it is what keeps their views apart and lets both keep a draft in one conflict.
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
