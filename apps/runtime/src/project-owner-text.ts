import { existsSync } from "node:fs";

import type { AppIntentLocale } from "@clarkcant/contracts";
import type { ForeignOwner } from "@clarkcant/project-work";

/**
 * What a person is told when Git will not open a project because another user of the machine owns its folder: why, and
 * the one command that puts it right. The command is theirs to run. Clark neither takes a folder over nor tells Git to
 * trust one, so both are named here and neither is done.
 */
export function projectOwnerText({ path, owner, user }: ForeignOwner, locale: AppIntentLocale, inDocker = existsSync("/.dockerenv")): string {
  const folder = `'${path.replaceAll("'", "'\\''")}'`;
  const command = `${inDocker ? "docker compose exec -u root clarkcant" : "sudo"} chown -R ${String(user)} ${folder}`;
  if (locale === "en") {
    return [
      `Git does not open the project at ${path}, so nothing was started: the folder belongs to user number ${String(owner)}, and Clark runs as user number ${String(user)}.`,
      `Give the folder to the user Clark runs as, then ask again. ${inDocker ? "On the computer that runs Docker, in the folder with Clark's docker-compose.yml" : "On the computer Clark runs on"}, run:`,
      command,
      `The files then belong to user number ${String(user)}${inDocker ? " outside Docker too" : ""}. Clark has not changed who owns them, or Git's own safety setting.`,
    ].join("\n\n");
  }
  return [
    `Git không mở dự án ở ${path} nên chưa có gì được bắt đầu: thư mục này thuộc về người dùng số ${String(owner)}, còn Clark chạy bằng người dùng số ${String(user)}.`,
    `Hãy chuyển thư mục cho người dùng mà Clark đang chạy, rồi yêu cầu lại. ${inDocker ? "Trên máy chạy Docker, trong thư mục có tệp docker-compose.yml của Clark" : "Trên máy Clark đang chạy"}, chạy lệnh:`,
    command,
    `Sau đó các tệp sẽ thuộc về người dùng số ${String(user)}${inDocker ? ", kể cả ở bên ngoài Docker" : ""}. Clark không tự đổi chủ sở hữu của tệp, cũng không đổi thiết lập an toàn của Git.`,
  ].join("\n\n");
}

/** What a tool answers with then: the person reads the host's own words with the command in them, and the model is told to leave it to them. */
export function projectOwnerAnswer(foreign: ForeignOwner, locale: AppIntentLocale): { text: string; hostBlocks: Record<string, unknown>[] } {
  return {
    text: "Nothing was started or changed. Git does not open this project, because its folder belongs to another user of this machine than the one " +
      "Clark runs as. The host has shown the person why and the exact command that puts it right, so say only that it is there. " +
      "Do not run it for them, and do not change Git's safe.directory setting.",
    hostBlocks: [{ type: "text", format: "plain", content: projectOwnerText(foreign, locale), streaming: false }],
  };
}
