import { existsSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The command that lets a browser in, as the person at this node's terminal can run it: from the node's own folder, or
 * through Docker when the node runs in a container, where nothing else of the image is on their path.
 */
export function signInCommand(node: { dataDir: string; host: string; port: number }, inDocker = existsSync("/.dockerenv")): string {
  if (inDocker) return "docker compose exec clarkcant clarkcant web code";
  // Listening on every address includes this one, which is where the command can prove it is on the same machine.
  const at = ["0.0.0.0", "::", "localhost"].includes(node.host) ? "127.0.0.1" : node.host;
  const url = at === "127.0.0.1" && node.port === 8765 ? "" : ` --url http://${at.includes(":") ? `[${at}]` : at}:${String(node.port)}`;
  const dataDir = resolve(node.dataDir);
  return `pnpm clarkcant web code --data-dir ${/[\s"']/u.test(dataDir) ? `"${dataDir}"` : dataDir}${url}`;
}
