import { readdir, readFile } from "node:fs/promises";
import { availableParallelism, loadavg, tmpdir } from "node:os";
import { join } from "node:path";

import { BUILTIN_PROFILES, runUnderProfile, type ExecutionProfile } from "@clarkcant/execution-supervisor";

/**
 * Whether this machine has power and attention to spare for work nobody is waiting for.
 *
 * Each system says it in its own way, so each has its own reader and one shared answer. A machine that cannot say is
 * `unknown`, and background work waits: draining a battery nobody mentioned is worse than reading a day later.
 */
export type PowerSource = "mains" | "battery" | "unknown";

const PROBE_TIMEOUT_MS = 5_000;
const LINUX_POWER = "/sys/class/power_supply";

export async function readPowerSource(platform: NodeJS.Platform = process.platform): Promise<PowerSource> {
  try {
    if (platform === "linux") return await linuxPower(LINUX_POWER);
    if (platform === "darwin") return macPower(await run("/usr/bin/pmset", ["-g", "batt"]));
    if (platform === "win32") {
      return windowsPower(await run("powershell.exe", [
        "-NoProfile", "-NonInteractive", "-Command", "(Get-CimInstance Win32_Battery | Select-Object -ExpandProperty BatteryStatus) -join ','; 'read'",
      ]));
    }
  } catch {
    // An unreadable answer is not an answer.
  }
  return "unknown";
}

/** A supply that is plugged in decides. Only a system battery that is running down means battery: a mouse has one too. */
export async function linuxPower(directory: string): Promise<PowerSource> {
  const names = await readdir(directory).catch((cause: NodeJS.ErrnoException) => {
    // No such folder: a server or a container with no power supply to describe.
    if (cause.code === "ENOENT") return [] as string[];
    throw cause;
  });
  const value = async (name: string, file: string): Promise<string> =>
    (await readFile(join(directory, name, file), "utf8").catch(() => "")).trim().toLowerCase();
  let draining = false;
  for (const name of names) {
    const type = await value(name, "type");
    if ((type === "mains" || type === "usb") && await value(name, "online") === "1") return "mains";
    if (type === "battery" && await value(name, "scope") !== "device" && await value(name, "status") === "discharging") draining = true;
  }
  return draining ? "battery" : "mains";
}

export function macPower(output: string): PowerSource {
  if (/'Battery Power'/u.test(output)) return "battery";
  return /'AC Power'/u.test(output) ? "mains" : "unknown";
}

/** `BatteryStatus` 1, 4 and 5 are discharging, low and critical. A desktop has no battery row at all. */
export function windowsPower(output: string): PowerSource {
  const lines = output.trim().split(/\r?\n/u);
  if (lines.at(-1)?.trim() !== "read") return "unknown";
  const codes = lines.length > 1 ? lines[0]!.split(",").map((code) => code.trim()) : [];
  return codes.some((code) => code === "1" || code === "4" || code === "5") ? "battery" : "mains";
}

/** More than three quarters of the machine is already working. Windows keeps no such average and never says so. */
export function hostIsBusy(load = loadavg()[0] ?? 0, cores = availableParallelism()): boolean {
  return load / Math.max(1, cores) > 0.75;
}

/** A probe reads one line about the machine, so it gets what a read-only inspection gets and no credential. */
const PROBE_PROFILE: ExecutionProfile = {
  ...BUILTIN_PROFILES["read-only-inspect"]!,
  // PowerShell cannot start without knowing where Windows and its temporary folder are.
  envAllowlist: [...BUILTIN_PROFILES["read-only-inspect"]!.envAllowlist, "SystemRoot", "windir", "SystemDrive", "TEMP", "TMP", "PSModulePath"],
  timeoutMs: PROBE_TIMEOUT_MS,
  maxOutputBytes: 64 * 1024,
};

async function run(command: string, args: string[]): Promise<string> {
  const outcome = await runUnderProfile({ command, args, cwd: tmpdir(), profile: PROBE_PROFILE });
  if (outcome.status !== "exited" || outcome.code !== 0) throw new Error(`power probe did not answer: ${outcome.status}`);
  return outcome.stdout;
}
