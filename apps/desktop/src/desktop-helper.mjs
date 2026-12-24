/**
 * Run one of the operating system's own programs, once, within limits.
 *
 * Used where Electron has no answer: PowerShell on Windows and `osascript` on macOS, each at its fixed system path so
 * nothing on the person's PATH can stand in for it. The script is a constant of this app; nothing a page, a widget or a
 * model wrote is ever part of it. There is no shell in between, the environment is cut to what the program needs, and
 * a program that takes too long or says too much is ended.
 */

import { spawn } from "node:child_process";

const HELPER_TIMEOUT_MS = 4_000;
const HELPER_MAX_BYTES = 1024 * 1024;
/**
 * `PSModulePath` stays behind on purpose. Under a terminal running PowerShell 7 it names that version's modules, which
 * Windows PowerShell finds first and cannot load; without it, Windows PowerShell looks in its own places.
 */
const PASSED_ENV = ["SystemRoot", "windir", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "HOME", "USER", "LANG", "TMPDIR"];

/**
 * @param {string} file an absolute path
 * @param {readonly string[]} args
 * @param {{ timeoutMs?: number, maxBytes?: number, signal?: AbortSignal | undefined, told?: Record<string, string> }} [options]
 *   `told` is what the program finds in its environment beside its script: data it reads, and never part of what it runs
 * @returns {Promise<{ ok: true, stdout: string } | { ok: false, reason: "spawn" | "timeout" | "too-large" | "exit", stderr: string }>}
 */
export function runHelper(file, args, options = {}) {
  const maxBytes = options.maxBytes ?? HELPER_MAX_BYTES;
  return new Promise((resolve) => {
    const env = Object.fromEntries(PASSED_ENV.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]])));
    Object.assign(env, options.told);
    const child = spawn(file, [...args], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env });
    const out = [];
    let size = 0;
    let stderr = "";
    let settled = false;
    const settle = (answer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", stopped);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      resolve(answer);
    };
    const stopped = () => settle({ ok: false, reason: "timeout", stderr });
    const timer = setTimeout(stopped, options.timeoutMs ?? HELPER_TIMEOUT_MS);
    if (options.signal?.aborted === true) stopped();
    options.signal?.addEventListener("abort", stopped, { once: true });
    child.on("error", () => settle({ ok: false, reason: "spawn", stderr }));
    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) return settle({ ok: false, reason: "too-large", stderr });
      out.push(chunk);
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 4_096) stderr += chunk.toString("utf8");
    });
    child.on("close", (code) => settle(code === 0 ? { ok: true, stdout: Buffer.concat(out).toString("utf8") } : { ok: false, reason: "exit", stderr }));
  });
}
