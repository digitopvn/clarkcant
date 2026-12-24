import { parentPort, workerData } from "node:worker_threads";

import { backUpDataFolder } from "@clarkcant/storage";

/** One backup, in a thread of its own: copying a large folder would otherwise hold up every answer and every voice. */
const { dataDir } = workerData as { dataDir: string };
parentPort?.postMessage(backUpDataFolder({ dataDir, now: () => new Date().toISOString() }));
