/**
 * The desktop smoke at each display scale people commonly use, one after the other.
 *
 * A window's size and place, and the edges of a picture of the screen, are rounded to whole pixels, and differently at
 * each scale. The scale is Chromium's own switch, so one virtual screen is enough. Each run is a fresh app: the switch
 * is read once, at the start.
 */
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import electron from "electron";

const SCALES = [1, 1.25, 1.5, 2];
const app = join(dirname(fileURLToPath(import.meta.url)), "..");
const broken = [];

for (const scale of SCALES) {
  const started = Date.now();
  const run = spawnSync(electron, [app, "--smoke-test", `--force-device-scale-factor=${scale}`], {
    encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], timeout: 120_000, maxBuffer: 64 * 1024 * 1024,
  });
  let report;
  try {
    report = JSON.parse(run.stdout);
  } catch {
    // An app that ended before its report has said why on stderr.
  }
  const name = `${String(scale * 100)}%`;
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (run.status === 0 && report?.failed.length === 0) {
    process.stdout.write(`${name}: ${String(report.checks.length)} checks passed in ${seconds} s\n`);
    continue;
  }
  broken.push(name);
  process.stdout.write(`${name}: failed after ${seconds} s (${run.error?.message ?? `exit ${String(run.status ?? run.signal)}`})\n`);
  process.stdout.write(report === undefined ? run.stdout ?? "" : `${JSON.stringify(report.checks.filter(([, passed]) => !passed), null, 2)}\n`);
}

if (broken.length > 0) {
  process.stderr.write(`The desktop smoke failed at ${broken.join(", ")}.\n`);
  process.exitCode = 1;
}
