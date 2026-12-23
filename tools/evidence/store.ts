import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { arch, platform, release } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { parseRecord, RecordError, type EvidenceRecord } from "./record.ts";

export const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * Where records are kept unless the command names another folder. `.data/` is ignored by Git, and records stay there:
 * they can hold a person's codes, the shape of a machine and what a provider charged, none of which belongs in the
 * repository.
 */
export const EVIDENCE_DIR = join(REPO_ROOT, ".data", "evidence");

/**
 * The exact code a record is about.
 *
 * Read from Git and from nowhere else: a run that cannot say which code it ran is not evidence, so this throws rather
 * than leaving the field open or taking somebody's word for it.
 */
export function buildIdentity(root: string = REPO_ROOT): EvidenceRecord["build"] {
  let commit: string;
  let changed: string;
  try {
    const git = (...args: string[]): string =>
      execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    commit = git("rev-parse", "--verify", "HEAD^{commit}");
    changed = git("status", "--porcelain");
  } catch {
    throw new RecordError("No record was written: this folder's Git commit cannot be read, and a record has to name the code it is about.");
  }
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version?: string };
  return { commit, dirty: changed !== "", app: version ?? "unknown" };
}

export function thisDevice(browser: string | null = null): EvidenceRecord["device"] {
  return { os: `${platform()} ${release()}`, arch: arch(), node: process.versions.node, browser };
}

/** Writes a record after reading it back through the same check every reader uses. */
export function writeRecord(record: EvidenceRecord, dir: string = EVIDENCE_DIR): string {
  const checked = parseRecord(JSON.parse(JSON.stringify(record)));
  const folder = join(dir, "records");
  mkdirSync(folder, { recursive: true });
  const parts = [checked.about, checked.level, ...(checked.gate === null ? [] : [checked.gate]), checked.endedAt.replace(/[^0-9TZ]/gu, "")];
  const name = [...new Set(parts)].join("-").toLowerCase();
  let file = join(folder, `${name}.json`);
  for (let again = 2; existsSync(file); again += 1) file = join(folder, `${name}-${String(again)}.json`);
  writeFileSync(file, `${JSON.stringify(checked, null, 2)}\n`, { flag: "wx" });
  return file;
}

export interface StoredRecords {
  records: EvidenceRecord[];
  /** Files that are not a record this version reads, with the reason. They are shown, never silently left out. */
  unreadable: { file: string; why: string }[];
}

/** Every record below the folder, newest first, including the ones copied in from another machine. */
export function readRecords(dir: string = EVIDENCE_DIR): StoredRecords {
  const found: StoredRecords = { records: [], unreadable: [] };
  const folder = join(dir, "records");
  if (!existsSync(folder)) return found;
  for (const name of readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".json")).sort()) {
    try {
      found.records.push(parseRecord(JSON.parse(readFileSync(join(folder, name), "utf8"))));
    } catch (cause) {
      found.unreadable.push({ file: name, why: cause instanceof Error ? cause.message : String(cause) });
    }
  }
  found.records.sort((a, b) => b.endedAt.localeCompare(a.endedAt));
  return found;
}
