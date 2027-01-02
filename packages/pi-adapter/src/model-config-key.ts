import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Whether the model configuration directory holds a key a worker can use for `provider`.
 *
 * Read from the files, synchronously, so the answer is the same right after a restart as later on, and asking costs no
 * route. It mirrors the SDK: a stored sign-in (`auth.json`) owns its provider, else `models.json` may name a key. A
 * value that refers to an environment variable does not count, since a worker's environment carries no provider key.
 */
export function modelConfigHoldsKey(env: Readonly<Record<string, string | undefined>>, provider: string): boolean {
  const configured = env["PI_CODING_AGENT_DIR"]?.trim();
  const directory = configured
    ? configured.replace(/^~(?=$|[/\\])/u, () => homedir())
    : join(homedir(), ".pi", "agent");
  const stored = record(record(readJson(join(directory, "auth.json")))[provider]);
  if (stored["type"] !== undefined) return stored["type"] === "oauth" || usable(stored["key"], record(stored["env"]));
  return usable(record(record(record(readJson(join(directory, "models.json")))["providers"])[provider])["apiKey"]);
}

/**
 * A literal, or a `!command` the SDK runs. `$$` and `$!` are literal characters. A reference counts only when the stored
 * sign-in carries that name in its own `env` block, which the SDK reads for it.
 */
function usable(value: unknown, env: Record<string, unknown> = {}): boolean {
  if (typeof value !== "string" || value === "") return false;
  if (value.startsWith("!")) return true;
  const references = value.replace(/\$[$!]/gu, "").matchAll(/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/gu);
  return [...references].every(([, braced, bare]) => {
    const held = env[braced ?? bare ?? ""];
    return typeof held === "string" && held !== "";
  });
}

/** `models.json` may hold `//` comments and trailing commas, as the SDK allows. An unreadable file holds nothing. */
function readJson(path: string): unknown {
  try {
    const text = readFileSync(path, "utf8")
      .replace(/^\uFEFF/u, "")
      .replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*/gu, (match) => (match.startsWith('"') ? match : ""))
      .replace(/"(?:\\.|[^"\\])*"|,(\s*[}\]])/gu, (match, tail: string | undefined) => tail ?? match);
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}
