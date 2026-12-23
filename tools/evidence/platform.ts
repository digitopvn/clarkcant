import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";

import { RECORD_VERSION, resultOf, type CheckResult, type EvidenceRecord } from "./record.ts";
import { type ReportedTest } from "./run-specs.ts";
import { REPO_ROOT } from "./store.ts";

/**
 * What a system can be asked without a person in front of it. It narrows what the owner still has to look at on a real
 * Windows PC or Mac, and replaces none of it: a hosted machine has nobody to answer a dialog and no real monitor.
 *
 * The record holds titles written in this repository and how each ended. What a test or the desktop app printed is
 * left out, because that is where folders, account names and machine names are.
 */
export const PLATFORM = [
  { about: "a command stays in its folder", files: ["packages/execution-supervisor/test/confinement-held.spec.ts", "apps/runtime/test/command-canary.spec.ts"] },
  {
    about: "the desktop adapters",
    files: ["system", "capture", "context", "context-parts", "geometry"].map((part) => `apps/desktop/test/desktop-${part}.spec.ts`),
  },
] as const;

export interface Smoke {
  /** Whether the desktop app could be started at all. */
  started: boolean;
  /** What it printed, or nothing when it ended before it could. */
  printed: string;
}

const SMOKE = "apps/desktop, --smoke-test";
const WHOLE_FILE = "the whole file";
const APP_STARTS = "the desktop app starts";
/** Named in the app's own check, which tests pictures and selections against another app's window. */
const CONTEXT_CHECK = "every pixel of a rectangle in another app's window is that window's";

/** Starts the desktop app the way `pnpm --filter @clarkcant/app-desktop run smoke` does. */
export async function runDesktopSmoke(): Promise<Smoke> {
  const folder = join(REPO_ROOT, "apps", "desktop");
  let electron: unknown;
  try {
    // The package answers with the path of the app it downloaded for this system.
    electron = createRequire(join(folder, "package.json"))("electron");
  } catch {
    return { started: false, printed: "" };
  }
  if (typeof electron !== "string") return { started: false, printed: "" };
  return await new Promise<Smoke>((done) => {
    let printed = "";
    const child = spawn(electron, [".", "--smoke-test"], { cwd: folder, stdio: ["ignore", "pipe", "inherit"] });
    const late = setTimeout(() => child.kill(), 180_000);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (printed += chunk));
    child.on("error", () => {
      clearTimeout(late);
      done({ started: false, printed: "" });
    });
    child.on("close", () => {
      clearTimeout(late);
      done({ started: true, printed });
    });
  });
}

export function smokeChecks({ started, printed }: Smoke): CheckResult[] {
  const check = (title: string, outcome: CheckResult["outcome"]): CheckResult => ({ where: SMOKE, title, outcome });
  if (!started) return [check(APP_STARTS, "not-run")];
  let checks: unknown;
  try {
    ({ checks } = JSON.parse(printed.slice(printed.indexOf("{"))) as { checks?: unknown });
  } catch {
    // It started and ended without its answer.
  }
  if (!Array.isArray(checks) || checks.length === 0) return [check("the desktop app finishes its own check", "broke")];
  const named = checks.flatMap((entry: unknown): CheckResult[] =>
    // The third value is what the app saw, which can hold the names of windows and folders.
    Array.isArray(entry) && typeof entry[0] === "string" ? [check(entry[0], entry[1] === true ? "held" : "broke")] : []);
  return named.some(({ title }) => title.startsWith(CONTEXT_CHECK)) ? named
    : [...named, check("selections and pictures against another app's window, which the app's own check has only for X11", "not-run")];
}

export interface PlatformInput {
  specs: readonly ReportedTest[];
  smoke: Smoke;
  build: EvidenceRecord["build"];
  device: EvidenceRecord["device"];
  startedAt: string;
  endedAt: string;
}

export function platformRecord({ specs, smoke, build, device, startedAt, endedAt }: PlatformInput): EvidenceRecord {
  const checks = [
    ...PLATFORM.flatMap(({ files }) => files).flatMap((file): CheckResult[] => {
      const own = specs.filter((test) => test.file === file);
      return own.length === 0 ? [{ where: file, title: WHOLE_FILE, outcome: "not-run" }]
        : own.map(({ title, outcome }) => ({ where: file, title, outcome }));
    }),
    ...specs.filter(({ file }) => file === "Vitest").map(({ file, title, outcome }) => ({ where: file, title, outcome })),
    ...smokeChecks(smoke),
  ];
  const undone = checks.filter(({ outcome }) => outcome === "not-run").length;
  return {
    version: RECORD_VERSION,
    // Its own name, and not that of the gate a person goes through on such a machine.
    about: `platform-${device.os.split(" ")[0] ?? "unknown"}`,
    level: "fixture", gate: null, result: resultOf(checks),
    why: undone === 0 ? null : `${String(undone)} of ${String(checks.length)} checks do not run on this system`,
    build, device, provider: { kind: "scripted", name: null }, synthetic: true, by: "test-runner",
    startedAt, endedAt, checks, observations: [],
  };
}

/**
 * Whether the machine did its part. A test that skips itself here is a part this system lacks; a file nothing was
 * reported from, or an app that never started, is a run that did not happen.
 */
export function platformComplete({ result, checks }: EvidenceRecord): boolean {
  return result !== "broke" && result !== "not-run"
    && !checks.some(({ title, outcome }) => outcome === "not-run" && (title === WHOLE_FILE || title === APP_STARTS));
}
