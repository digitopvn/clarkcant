import { existsSync } from "node:fs";

import { NOTICE_BODY_MAX, nowInstant } from "@clarkcant/contracts";
import { currentSchemaVersion, dataFolderIsOpenToOthers, dismissNotificationByKey, type FinishedRestore, settleUpdateBackup, untoldUpdateBackup } from "@clarkcant/storage";

import { dataCommand, restoreCommand } from "./data-commands.ts";
import { ownerLocale } from "./host-text.ts";
import { noticeText } from "./notice-text.ts";
import { type NoticeServices, recordNodeNotice } from "./notices.ts";

/** The words after `clarkcant` that close the data folder to the computer's other accounts. */
const KEEP_PRIVATE = "status --private";
const OPEN_TO_OTHERS = "data-folder-open";

export interface DataFolderNoticeServices extends NoticeServices {
  runtime: NoticeServices["runtime"] & { dataDir: string };
}

/**
 * What a start has to tell the node's owner about the data folder, each once: that it finished a restore which had been
 * cut off, that the data was backed up before an update the
 * version before cannot follow, and that other accounts of the computer can go into it.
 *
 * Told through the inbox, since the person is seldom at the terminal the node runs in. The folder is left as it is:
 * another account may be using it on purpose. In a container there is no other account, and what it cannot see is the
 * computer's.
 */
export function tellAboutDataFolder(
  services: DataFolderNoticeServices,
  log: (line: string) => void,
  { inDocker = existsSync("/.dockerenv"), restored, installedIn }: {
    inDocker?: boolean; restored?: FinishedRestore | undefined;
    /** Where this node is installed, which the commands name; the running code's own folder when not given. */
    installedIn?: string | undefined;
  } = {},
): void {
  const { db, dataDir, identity } = services.runtime;
  const say = noticeText(ownerLocale(services.runtime)).dataFolder;
  const at = nowInstant();
  try {
    if (restored !== undefined) {
      const whole = say.restoreFinished.body(restored.before);
      recordNodeNotice(services, {
        sourceKind: "system", category: "alert", severity: "warning",
        title: say.restoreFinished.title,
        body: whole.length <= NOTICE_BODY_MAX ? whole : say.restoreFinished.body(undefined),
        ...(restored.before === undefined ? {} : { asWritten: [restored.before] }),
        dedupKey: `data-folder-restore-finished:${restored.backup}:${at}`, at,
      });
    }
    const backup = untoldUpdateBackup(dataDir, currentSchemaVersion(db));
    if (backup !== undefined) {
      const command = restoreCommand(backup.name, dataDir, inDocker, installedIn);
      const whole = say.backedUp.body(command);
      recordNodeNotice(services, {
        sourceKind: "system", category: "update", severity: "info",
        title: say.backedUp.title,
        // A command cut off in the middle is not the command.
        body: whole.length <= NOTICE_BODY_MAX ? whole : say.backedUp.body(undefined),
        asWritten: [command],
        dedupKey: `data-folder-backed-up:${backup.name}`, at,
      });
      settleUpdateBackup(backup);
    }

    if (inDocker || !dataFolderIsOpenToOthers(dataDir)) {
      dismissNotificationByKey(db, { principalId: identity.ownerPrincipalId, dedupKey: OPEN_TO_OTHERS, at });
      return;
    }
    const command = dataCommand(KEEP_PRIVATE, dataDir, inDocker, installedIn);
    const whole = say.openToOthers.body(command);
    const { created } = recordNodeNotice(services, {
      sourceKind: "system", category: "alert", severity: "warning",
      title: say.openToOthers.title,
      body: whole.length <= NOTICE_BODY_MAX ? whole : say.openToOthers.body(`clarkcant ${KEEP_PRIVATE}`),
      asWritten: [command],
      dedupKey: OPEN_TO_OTHERS, at,
    });
    if (created) log(`${say.openToOthers.title}. ${whole}`);
  } catch (cause) {
    // Tried again at the next start. A node that cannot say this can still serve.
    log(`could not record what there is to say about the data folder: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
}
