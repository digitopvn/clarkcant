#!/usr/bin/env node
/**
 * Points Clark at a piece of code, the way an editor's "send to Clark" command would.
 *
 *   node docs/examples/point-at-code.mjs <file> <first line>-<last line> [name]
 *   node docs/examples/point-at-code.mjs src/account.ts 12-30 getUserId
 *
 * Then say or type "sửa hàm này" or "have Claude fix this function". Save the file first: Clark reads what is on disk.
 * An editor calls this with its own variables for the open file, the selected lines and the name under the cursor.
 *
 * It uses the same settings as `clarkcant`: CLARKCANT_URL, CLARKCANT_TOKEN and CLARKCANT_DATA_DIR.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";

const url = (process.env.CLARKCANT_URL ?? "http://127.0.0.1:8765").replace(/\/+$/, "");

function stop(why) {
  process.stderr.write(`${why}\n`);
  process.exit(1);
}

/** This machine's own token is read only for a node on this machine, and is never shown. */
function token() {
  if (process.env.CLARKCANT_TOKEN) return process.env.CLARKCANT_TOKEN;
  if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) stop("Set CLARKCANT_TOKEN for a node on another machine.");
  try {
    return JSON.parse(readFileSync(join(process.env.CLARKCANT_DATA_DIR ?? join(homedir(), ".clarkcant"), "identity.json"), "utf8")).localToken;
  } catch {
    return stop("No node was found on this machine. Start Clark, or set CLARKCANT_DATA_DIR.");
  }
}

async function ask(method, path, body) {
  const answer = await fetch(url + path, {
    method,
    headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" },
    ...(body && { body: JSON.stringify(body) }),
  }).catch(() => stop(`Clark did not answer at ${url}.`));
  const said = await answer.json().catch(() => ({}));
  return answer.ok ? said : stop(`${said.code ?? answer.status}: ${said.message ?? "Clark refused this."}`);
}

const [given, range, name] = process.argv.slice(2);
const [from, to] = /^\d+(?:-\d+)?$/.test(range ?? "") ? [...range.split("-"), range].map(Number) : [];
if (!given || !from || !to) stop("Usage: point-at-code.mjs <file> <first line>-<last line> [name]");

const file = realpathSync(given);
const root = realpathSync(execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dirname(file), encoding: "utf8" }).trim());
const path = relative(root, file).split(sep).join("/");

// The project's id on this node, found by its folder's name as the @ list in the composer finds it.
const folder = basename(root);
const { suggestions } = await ask("GET", `/composer/suggestions?trigger=@&q=${encodeURIComponent(folder)}`);
const projects = suggestions.filter(({ ref }) => ref?.kind === "project" && ref.label === folder);
if (projects.length !== 1) stop(projects.length === 0 ? `Clark does not know a project called ${folder} yet.` : `Clark knows ${projects.length} projects called ${folder}.`);

// The digest of exactly those lines, joined by a line feed and without one at the end. A byte order mark is no part of the
// first one, and TextDecoder leaves it out. If they change before Clark uses them, Clark says so. `commit:<whole commit id>`
// works too, for an editor that shows a commit.
const lines = new TextDecoder().decode(readFileSync(file)).split(/\r?\n/).slice(from - 1, to);
if (lines.length !== to - from + 1) stop(`${path} has no line ${to}.`);

const { reference } = await ask("POST", "/workspace/references", {
  v: 1,
  clientId: "client_editor",
  kind: "code-symbol",
  resourceId: projects[0].ref.projectId,
  symbol: { path, name: name ?? `${basename(file)}:${range}`, lines: [from, to] },
  revision: `sha256:${createHash("sha256").update(lines.join("\n")).digest("hex")}`,
  source: { surface: "other" },
});
process.stdout.write(`Clark has ${reference.label} for ${Math.round(reference.ttlMs / 60_000)} minutes.\n`);
