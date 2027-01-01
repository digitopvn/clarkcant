import { spawn, type ChildProcess } from "node:child_process";

export * from "./confinement/index.ts";

/**
 * Execution supervisor.
 *
 * Running a tool is not the same as isolating it. A child process runs with the
 * parent's user identity and can reach anything that user can, so the profiles here
 * are described as containment and the code says plainly when it is not a sandbox.
 *
 * Two guarantees are real and enforced:
 *
 * - The environment is an explicit allowlist. Provider keys, SSH agent sockets and
 *   cloud credentials are not inherited, which is what stops untrusted build code
 *   from reading the operator's own credentials.
 * - Cancellation reports what actually happened. A process that ignores SIGTERM and
 *   is later killed is reported as `forced`, not as a clean stop, because claiming
 *   a graceful shutdown that did not occur hides a real side effect.
 */

export interface ExecutionProfile {
  name: "read-only-inspect" | "build" | "test" | "browser-worker" | "virtual-desktop";
  /** Environment variable names the child may inherit. Nothing else is passed. */
  envAllowlist: string[];
  /** Containment level achieved in practice. */
  containment: "process-only" | "container" | "vm";
  /** Whether untrusted code may run under this profile without further review. */
  acceptsUntrustedCode: boolean;
  timeoutMs: number;
  maxOutputBytes: number;
}

export const BUILTIN_PROFILES: Record<string, ExecutionProfile> = {
  "read-only-inspect": {
    name: "read-only-inspect",
    envAllowlist: ["PATH", "HOME", "LANG", "TZ"],
    containment: "process-only",
    acceptsUntrustedCode: false,
    timeoutMs: 60_000,
    maxOutputBytes: 512 * 1024,
  },
  build: {
    name: "build",
    envAllowlist: ["PATH", "HOME", "LANG", "TZ", "CI"],
    containment: "process-only",
    acceptsUntrustedCode: false,
    timeoutMs: 600_000,
    maxOutputBytes: 4 * 1024 * 1024,
  },
  test: {
    name: "test",
    envAllowlist: ["PATH", "HOME", "LANG", "TZ", "CI"],
    containment: "process-only",
    acceptsUntrustedCode: false,
    timeoutMs: 900_000,
    maxOutputBytes: 8 * 1024 * 1024,
  },
  "browser-worker": {
    name: "browser-worker",
    envAllowlist: ["PATH", "HOME", "LANG", "TZ", "DISPLAY"],
    containment: "process-only",
    acceptsUntrustedCode: false,
    timeoutMs: 300_000,
    maxOutputBytes: 2 * 1024 * 1024,
  },
  "virtual-desktop": {
    name: "virtual-desktop",
    envAllowlist: ["PATH", "HOME", "LANG", "TZ", "DISPLAY", "WAYLAND_DISPLAY"],
    containment: "container",
    acceptsUntrustedCode: true,
    timeoutMs: 600_000,
    maxOutputBytes: 2 * 1024 * 1024,
  },
};

/**
 * Build the environment for a child.
 *
 * Only names on the profile's allowlist are forwarded. In particular `SSH_AUTH_SOCK`,
 * `DOCKER_HOST`, `AWS_*`, `GITHUB_TOKEN`, `NPM_TOKEN` and every provider API key are
 * excluded, so a build script has no route to the operator's credentials.
 */
export function buildEnvironment(
  profile: ExecutionProfile,
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of profile.envAllowlist) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/** Credential-bearing variables that must never be forwarded, asserted by the test. */
export const NEVER_FORWARDED = [
  "SSH_AUTH_SOCK",
  "DOCKER_HOST",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "NPM_TOKEN",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
] as const;

export type RunOutcome =
  | { status: "exited"; code: number; stdout: string; stderr: string; durationMs: number }
  | { status: "timeout"; partialStdout: string; partialStderr: string; durationMs: number }
  | { status: "cancelled"; graceful: boolean; partialStdout: string; durationMs: number }
  | { status: "refused"; reason: string };

export interface RunRequest {
  command: string;
  args: string[];
  cwd: string;
  profile: ExecutionProfile;
  /** Set when the code being run was not written by the user. */
  codeIsUntrusted?: boolean;
  signal?: AbortSignal;
}

/** How long a process group is given to leave after being asked, before it is killed. */
const KILL_GRACE_MS = 5_000;

/**
 * Signal everything a run started, not only the process the supervisor spawned.
 *
 * A build or test command starts its own children. Signalling the leader alone leaves them running after the run
 * was reported as stopped. Windows has no process groups here, so only the leader is signalled there.
 */
function signalRun(child: ChildProcess, signal: NodeJS.Signals): void {
  if (process.platform !== "win32" && child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // The group is already gone.
    }
  }
  child.kill(signal);
}

/**
 * Run a command under a profile.
 *
 * `codeIsUntrusted` combined with a profile that does not accept untrusted code is a
 * refusal, not a warning. Reporting the limitation is the honest outcome; running it
 * anyway and calling the process boundary a sandbox is not.
 */
export async function runUnderProfile(request: RunRequest): Promise<RunOutcome> {
  // No container or VM adapter exists, so a profile that promises either would run as a plain process.
  if (request.profile.containment !== "process-only") {
    return {
      status: "refused",
      reason: `profile ${request.profile.name} asks for ${request.profile.containment} containment, and this node has no adapter that provides it`,
    };
  }
  if (request.signal?.aborted) return { status: "cancelled", graceful: true, partialStdout: "", durationMs: 0 };
  if (request.codeIsUntrusted && !request.profile.acceptsUntrustedCode) {
    return {
      status: "refused",
      reason: `profile ${request.profile.name} achieves ${request.profile.containment} containment, which is not sufficient for untrusted code; use an isolated service or a VM-backed profile instead`,
    };
  }

  const startedAt = Date.now();
  return await new Promise<RunOutcome>((resolve) => {
    const child = spawn(request.command, request.args, {
      cwd: request.cwd,
      env: buildEnvironment(request.profile),
      stdio: ["ignore", "pipe", "pipe"],
      // Its own process group, so that stopping the run reaches what the command started.
      detached: process.platform !== "win32",
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    let cancelled = false;

    const append = (current: string, chunk: Buffer): string => {
      if (current.length >= request.profile.maxOutputBytes) return current;
      return current + chunk.toString("utf8");
    };

    child.stdout.on("data", (chunk: Buffer) => {
      stdout = append(stdout, chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = append(stderr, chunk);
    });

    let killTimer: NodeJS.Timeout | undefined;
    // SIGKILL after a grace period, because a process that ignores SIGTERM must not be able to hold the supervisor
    // open indefinitely.
    const stop = (): void => {
      signalRun(child, "SIGTERM");
      killTimer ??= setTimeout(() => {
        if (!settled) signalRun(child, "SIGKILL");
      }, KILL_GRACE_MS);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, request.profile.timeoutMs);

    const onAbort = (): void => {
      cancelled = true;
      stop();
    };
    request.signal?.addEventListener("abort", onAbort, { once: true });

    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      request.signal?.removeEventListener("abort", onAbort);
      resolve({ status: "refused", reason: `could not start ${request.command}: ${error.message}` });
    });

    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      request.signal?.removeEventListener("abort", onAbort);
      const durationMs = Date.now() - startedAt;

      if (timedOut) {
        resolve({ status: "timeout", partialStdout: stdout, partialStderr: stderr, durationMs });
        return;
      }
      if (cancelled) {
        // A clean exit after SIGTERM is a graceful stop; anything else, including a
        // signal-killed process, is reported as forced so the difference is visible.
        resolve({
          status: "cancelled",
          graceful: signal === null && code === 0,
          partialStdout: stdout,
          durationMs,
        });
        return;
      }
      resolve({ status: "exited", code: code ?? -1, stdout, stderr, durationMs });
    });
  });
}

/**
 * @status-ref execution-supervisor.container-adapters
 * TODO(P3): container and VM execution adapters. The profile model, environment
 * allowlist, timeout, process-group cancellation and output bounding are implemented
 * and tested for process containment. A profile that asks for `container` or `vm`
 * containment (today `virtual-desktop`) is refused until an adapter can provide it.
 */
export const CONTAINER_ADAPTER_STATUS = "process-profiles-implemented-container-refused";
