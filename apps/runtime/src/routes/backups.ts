import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import type { DataBackup, DataBackups } from "@clarkcant/contracts";
import { listDataFolderBackups, type DataFolderBackup } from "@clarkcant/storage";

import type { NodeServices } from "../services.ts";
import { type GatewayRequest, type GatewayResponse, fail, json } from "./http.ts";

export interface BackupRouteDeps {
  services: Pick<NodeServices, "runtime">;
  request: GatewayRequest;
}

const LISTED = 50;

/** Data folders a copy is being made of. A second one at the same time would only take disk and time. */
const making = new Set<string>();

const SOURCE = fileURLToPath(new URL("../../../..", import.meta.url));

/** The node is stopped when this runs, so it names the installation it belongs to and works from any folder. */
export function restoreCommand(name: string, dataDir: string, inDocker = existsSync("/.dockerenv"), source = SOURCE): string {
  // The container's own data folder is the one the command takes by itself.
  if (inDocker) return `docker compose run --rm --entrypoint clarkcant clarkcant backup restore ${name}`;
  const quoted = (path: string): string => (/\s/.test(path) ? `"${path}"` : path);
  return `pnpm -C ${quoted(resolve(source))} clarkcant backup restore ${name} --data-dir ${quoted(resolve(dataDir))}`;
}

const shown = ({ name, folder, createdAt, bytes, unread }: DataFolderBackup, dataDir: string): DataBackup => ({
  name, folder: resolve(folder), createdAt, bytes, unread: unread.length, restore: restoreCommand(name, dataDir),
});

function backUp(dataDir: string): Promise<DataFolderBackup> {
  return new Promise((done, failed) => {
    const worker = new Worker(new URL("../data-backup-worker.ts", import.meta.url), { name: "clarkcant-backup", workerData: { dataDir } });
    worker.once("message", done);
    worker.once("error", failed);
    worker.once("exit", () => failed(new Error("the backup ended without an answer")));
  });
}

/**
 * `GET /backups` lists the copies kept with this node's data; `POST /backups` makes one, the same one
 * `clarkcant backup` makes. Putting one back is the command's alone: the node has to be stopped for it.
 */
export async function handleBackupRoutes({ services, request }: BackupRouteDeps): Promise<GatewayResponse | undefined> {
  if (request.path !== "/backups") return undefined;
  const { dataDir } = services.runtime;
  if (request.method === "GET") {
    const answer: DataBackups = {
      dataDir: resolve(dataDir),
      making: making.has(dataDir),
      backups: listDataFolderBackups(dataDir).slice(0, LISTED).map((backup) => shown(backup, dataDir)),
    };
    return json(200, answer);
  }
  if (request.method !== "POST") return undefined;
  if (making.has(dataDir)) return fail(409, "BACKUP_RUNNING", "a backup is being made already");
  making.add(dataDir);
  try {
    return json(201, shown(await backUp(dataDir), dataDir));
  } catch (cause) {
    process.stderr.write(`backup failed: ${cause instanceof Error ? cause.message : String(cause)}\n`);
    return fail(500, "BACKUP_FAILED", "the backup could not be finished; nothing was changed, and the reason is in the node's log");
  } finally {
    making.delete(dataDir);
  }
}
