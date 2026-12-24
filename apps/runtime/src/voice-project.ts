import { lstatSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import type { ComposerReference, VoiceProjectSelection } from "@clarkcant/contracts";
import { decideExecution, readExecutionPolicy } from "@clarkcant/core";
import { managedRepositoryId, snapshotSymbolBranches } from "@clarkcant/project-work";
import { oneRow } from "@clarkcant/storage";

import { verifyProjectLocation } from "./project-finder.ts";
import { ownsReadmeProject } from "./readme-images-tool.ts";
import type { NodeServices } from "./services.ts";

type Host = Pick<NodeServices, "runtime" | "conductor" | "projects">;
type Reference = Extract<ComposerReference, { kind: "project" }>;

export interface VoiceProject {
  reference: Reference;
  repositoryId: string;
  heads: ReadonlyMap<string, string>;
}

export function voiceProjectRetry(en: boolean) {
  return en
    ? "Close voice and reopen Check code name by voice for this project. Say one code name and its exact branch. No work started."
    : "Kết thúc cuộc nói chuyện rồi mở lại Tra tên mã bằng giọng nói cho dự án này. Chỉ nói một tên mã và tên nhánh chính xác. Chưa chạy tác vụ.";
}

export function mayReadSymbols(services: Host, id: string) {
  return decideExecution({
    policy: readExecutionPolicy(services.conductor, services.runtime.identity.ownerPrincipalId),
    action: { kind: "effect", category: "read", operationDigest: "sha256:spoken-symbol:" + id },
    intent: { kind: "interactive", origin: "person" },
  }).kind === "execute";
}

export function selectedProject(services: Pick<Host, "projects">, reference: Reference) {
  const { projects } = services;
  const { projectId, label } = reference;
  const live = verifyProjectLocation(projects, projectId);
  if (!live.ok || live.project.name !== label) return;
  const { path } = live.project;
  if (!ownsReadmeProject(projects, path) || !lstatSync(join(path, ".git"), { throwIfNoEntry: false })?.isDirectory()) return;
  return { name: label, projectId, path, repositoryId: managedRepositoryId(projectId, path) };
}

/** Pin local branches before audio. Neither the path nor the list of refs leaves the host. */
export async function prepareVoiceProject(services: Host, selection: VoiceProjectSelection, signal: AbortSignal) {
  const { conversationId, projectId, label, revision } = selection;
  const reference: Reference = { kind: "project", projectId, label };
  const { db, identity } = services.runtime;
  const resolve = () => {
    if (signal.aborted || !mayReadSymbols(services, revision) || !oneRow(db,
      "SELECT 1 FROM conversations JOIN conversation_authority USING (conversation_id, home_node_id) WHERE conversation_id = ? AND home_node_id = ?",
      conversationId, identity.nodeId)) return;
    return selectedProject(services, reference);
  };
  const target = resolve();
  if (!target) return;
  const snapshot = await snapshotSymbolBranches({ root: target.path, projectId, signal });
  if (!snapshot?.heads.size || snapshot.repositoryId !== target.repositoryId || !isDeepStrictEqual(target, resolve())) return;
  return { ...snapshot, reference };
}
