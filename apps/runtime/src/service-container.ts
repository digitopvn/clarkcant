import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { posix, resolve } from "node:path";

import { AGENT_SHELL_VARIABLE, DEFAULT_RESOURCE_PROFILE, type EngineCapacity, RESOURCE_PROFILES, type ResourceProfile } from "@clarkcant/contracts";

/**
 * The container a package's service facet runs in.
 *
 * A service facet is third-party code, and a separate process is not a sandbox: on the Node versions this node supports,
 * the permission model confines files and child processes but not the network, and Node itself calls it a seat belt. So
 * a service runs only inside a container, and a node without an engine does not run it at all — there is no process-only
 * fallback, because a weaker boundary the person never agreed to is exactly what "autonomy never overrides isolation"
 * rules out.
 *
 * What the container is given, and nothing else:
 *
 *   - **No network.** `--network none`: the service cannot reach the internet, the machine, or a sibling on localhost.
 *   - **Its package, read-only**, at `/pkg`, and **one private folder**, read-write, at `/data`. The root filesystem is
 *     read-only, `/run`, `/var/tmp` and `/dev` included under either engine, and there is no writable `/dev/shm`; `/tmp`
 *     is the one small memory-backed scratch space, and it cannot hold an executable.
 *   - **No privilege.** A non-root user, every capability dropped, no privilege escalation, and bounded processes,
 *     memory and CPU. Under rootless Docker the user is the container's id 0, because that is the only id the daemon
 *     maps back to the person's own account; it holds none of those privileges either (`ROOTLESS_DOCKER_USER`).
 *   - **Standard streams only.** The host speaks the Model Context Protocol over stdin/stdout (`docker run -i`), so no
 *     port is opened and there is nothing for a widget frame, or anything else on the machine, to connect to.
 *
 * The image is Node's official one, pinned by digest, because a service facet's entry is JavaScript and an image named
 * only by a tag is whatever the registry says it is on the day it is pulled. Its registry is named too: Docker reads a
 * bare `node` as Docker Hub's, but Podman resolves a short name through the host's own registry configuration, which
 * differs between Linux distributions and Podman machines and can refuse it or ask which registry is meant.
 */

export const SERVICE_IMAGE = "docker.io/library/node@sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402";

/** Label every service container carries, so a node can find the ones it started even after it crashed. */
export const SERVICE_NODE_LABEL = "clarkcant.node";

/** The sentence a person and a readiness reason read when a node has no engine that can run a service. */
export const NEEDS_ENGINE_REASON = "needs Docker or Podman to run; this node has neither running";

export type ContainerEngineName = "docker" | "podman";

export type ServiceEngine =
  | {
      available: true;
      engine: ContainerEngineName;
      version: string;
      /**
       * Set only when the engine is Docker running rootless, where a container's ids are mapped onto subordinate ids of
       * the person's own account rather than kept as they are. See `serviceRunArgs`.
       */
      rootless?: true;
      /**
       * Set only when Docker remaps user namespaces (`userns-remap`): a container's id N is then these plus N on this
       * machine, so a service is another user here than `--user` names. `null` when where its ids start is not known.
       */
      remapped?: { uid: number; gid: number } | null;
    }
  | {
      available: false;
      /** One sentence a person can act on; it is what a capability's blocked reason shows. */
      reason: string;
      /** What each engine answered, for the log. */
      detail: string;
    };

/** What running the engine's command line answered. `status` is null when it could not be run or did not finish. */
export interface EngineAnswer {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Runs the engine's command line. Injected so a test can answer without an engine installed. */
export type EngineRunner = (binary: string, args: readonly string[], timeoutMs: number) => Promise<EngineAnswer>;

/**
 * What the engine's command line is given of this node's environment: how to find itself, its engine and its
 * credential helper, and nothing else. The node's own environment holds provider keys; the command line needs none of
 * them, and the container gets only the variables `serviceRunArgs` names.
 */
const ENGINE_ENV_ALLOWLIST = [
  "PATH",
  "Path",
  "PATHEXT",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "ProgramFiles",
  "SystemDrive",
  "SystemRoot",
  "SYSTEMROOT",
  "windir",
  "TEMP",
  "TMP",
  "TMPDIR",
  "XDG_RUNTIME_DIR",
  "XDG_CONFIG_HOME",
  // The user's session bus, which rootless Podman asks systemd through to place a container in a scope it can limit.
  "DBUS_SESSION_BUS_ADDRESS",
  "DOCKER_HOST",
  "DOCKER_CONTEXT",
  "DOCKER_CONFIG",
  "DOCKER_CERT_PATH",
  "DOCKER_TLS_VERIFY",
  "CONTAINER_HOST",
  "CONTAINER_CONNECTION",
  "CONTAINERS_CONF",
];

export function engineEnvironment(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of ENGINE_ENV_ALLOWLIST) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/** Asynchronous, so a slow engine never holds the node's event loop, and bounded, so a hung one never holds a caller. */
export const runEngine: EngineRunner = (binary, args, timeoutMs) =>
  new Promise((settle) => {
    execFile(
      binary,
      [...args],
      { encoding: "utf8", timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024, env: engineEnvironment() },
      (error, stdout, stderr) => {
        const status = error === null ? 0 : typeof error.code === "number" ? error.code : null;
        settle({ status, stdout: `${stdout ?? ""}`, stderr: `${stderr ?? ""}` });
      },
    );
  });

export interface ServiceEngineOptions {
  timeoutMs?: number;
  run?: EngineRunner;
}

function failureOf(binary: string, answer: EngineAnswer): string {
  if (answer.status === 0) return `${binary}: answered nothing`;
  const detail = answer.stderr.trim().split("\n").at(-1)?.slice(0, 160) ?? "";
  return `${binary}: ${answer.status === null ? "not found or did not answer" : `exit ${String(answer.status)}`}${detail === "" ? "" : ` (${detail})`}`;
}

/**
 * The first engine that can run a Linux container, found by asking it rather than by looking for a binary.
 *
 * Different from `detectContainerEngine`, which asks whether an image can be built at all: Docker on Windows can be
 * switched to Windows containers, where it answers `version` perfectly well and still cannot run the Node image. That
 * case is reported by name, because "install Docker" is the wrong advice for a person who has it installed.
 */
export async function detectServiceEngine(options: ServiceEngineOptions = {}): Promise<ServiceEngine> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const run = options.run ?? runEngine;
  const failures: string[] = [];
  let dockerOs: string | undefined;

  const docker = await run("docker", ["version", "--format", "{{.Server.Os}} {{.Server.Version}}"], timeoutMs);
  if (docker.status === 0 && docker.stdout.trim() !== "") {
    const [os, version] = docker.stdout.trim().split(/\s+/);
    if (os === "linux") {
      const found = { available: true as const, engine: "docker" as const, version: version ?? "unknown" };
      const security = await dockerSecurityOptions(run, timeoutMs);
      if (security.has("name=rootless")) return { ...found, rootless: true };
      return security.has("name=userns") ? { ...found, remapped: await remappedIds(run, timeoutMs) } : found;
    }
    dockerOs = os ?? "unknown";
    failures.push(`docker runs ${dockerOs} containers, and a service needs Linux ones`);
  } else {
    failures.push(failureOf("docker", docker));
  }

  // Podman runs Linux containers everywhere it runs: natively on Linux, in its own machine on macOS and Windows.
  const podman = await run("podman", ["version", "--format", "{{.Client.Version}}"], timeoutMs);
  if (podman.status === 0 && podman.stdout.trim() !== "") {
    return { available: true, engine: "podman", version: podman.stdout.trim().split("\n")[0] ?? "unknown" };
  }
  failures.push(failureOf("podman", podman));

  return {
    available: false,
    reason:
      dockerOs === undefined
        ? NEEDS_ENGINE_REASON
        : `needs Docker switched to Linux containers, or Podman; Docker here runs ${dockerOs} containers`,
    detail: failures.join("; "),
  };
}

/**
 * What the Docker daemon says among its security options: `name=rootless` when it runs rootless, `name=userns` when it
 * remaps user namespaces.
 *
 * An answer that cannot be read counts as neither, which is how every Docker was treated before this was asked: the
 * service then starts as the node's own ids and, on such a daemon, fails on its first write with a reason in its log.
 */
async function dockerSecurityOptions(run: EngineRunner, timeoutMs: number): Promise<ReadonlySet<string>> {
  const info = await run("docker", ["info", "--format", "{{json .SecurityOptions}}"], timeoutMs);
  if (info.status !== 0) return new Set();
  try {
    const options: unknown = JSON.parse(info.stdout);
    return new Set(Array.isArray(options) ? options.flatMap((option) => (typeof option === "string" ? option.split(",") : [])) : []);
  } catch {
    return new Set();
  }
}

/** Where a remapping Docker's ids start on this machine, which it says in the name of its data folder: `<uid>.<gid>`. */
async function remappedIds(run: EngineRunner, timeoutMs: number): Promise<{ uid: number; gid: number } | null> {
  const info = await run("docker", ["info", "--format", "{{.DockerRootDir}}"], timeoutMs);
  const named = info.status === 0 ? /\/(\d+)\.(\d+)\s*$/.exec(info.stdout) : null;
  return named === null ? null : { uid: Number(named[1]), gid: Number(named[2]) };
}

/**
 * What the engine says about the machine it runs containers on: its memory, its CPUs, and whether it enforces the
 * memory and CPU limits a profile sets.
 *
 * Asked separately from `detectServiceEngine`, once per engine by the service host, so the rootless check and finding
 * an engine stay as they were. An answer that cannot be read leaves a field undefined, and `decideResourceProfile` then
 * grants without that check and says so; it never guesses a number.
 *
 * Docker reports `MemoryLimit` and `CPUCfsQuota`, which are false where the daemon cannot apply the limits (rootless
 * without cgroup v2 delegation, or a kernel without the controllers). Podman reports the cgroup controllers its user may
 * use; without `memory` and `cpu` among them a rootless Podman accepts the flags and does not apply them.
 */
export async function readEngineCapacity(
  engine: ContainerEngineName,
  options: ContainerControlOptions = {},
): Promise<EngineCapacity> {
  const run = options.run ?? runEngine;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const positive = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
  if (engine === "docker") {
    const format = "{{json .MemTotal}} {{json .NCPU}} {{json .MemoryLimit}} {{json .CPUCfsQuota}}";
    const answer = await run(engine, ["info", "--format", format], timeoutMs);
    if (answer.status !== 0) return {};
    const [memory, cpus, memoryLimit, cpuQuota] = answer.stdout
      .trim()
      .split(/\s+/)
      .map((field): unknown => {
        try {
          return JSON.parse(field);
        } catch {
          return undefined;
        }
      });
    return {
      memoryBytes: positive(memory),
      cpus: positive(cpus),
      enforcesLimits: typeof memoryLimit === "boolean" && typeof cpuQuota === "boolean" ? memoryLimit && cpuQuota : undefined,
    };
  }
  const answer = await run(engine, ["info", "--format", "{{json .Host}}"], timeoutMs);
  if (answer.status !== 0) return {};
  try {
    const host = JSON.parse(answer.stdout) as { memTotal?: unknown; cpus?: unknown; cgroupControllers?: unknown };
    const controllers: unknown[] | undefined = Array.isArray(host.cgroupControllers) ? host.cgroupControllers : undefined;
    return {
      memoryBytes: positive(host.memTotal),
      cpus: positive(host.cpus),
      enforcesLimits: controllers === undefined ? undefined : controllers.includes("memory") && controllers.includes("cpu"),
    };
  } catch {
    return {};
  }
}

/** A container name that is stable for one facet of one generation on one node, and valid for both engines. */
export function serviceContainerName(input: { nodeId: string; generationId: string; facetId: string }): string {
  const digest = createHash("sha256")
    .update(`${input.nodeId}\n${input.generationId}\n${input.facetId}`)
    .digest("hex")
    .slice(0, 24);
  return `clarkcant-svc-${digest}`;
}

export interface ServiceContainerSpec {
  engine: ContainerEngineName;
  nodeId: string;
  name: string;
  /** The package's own directory on this machine, mounted read-only. */
  packageRoot: string;
  /** The facet's private folder on this machine, mounted read-write. `prepareServiceDataDir` creates it. */
  dataDir: string;
  /** The facet's entry, relative to the package root, as the manifest declares it. */
  entry: string;
  /** The user the container runs as. Defaults to `serviceContainerUser`. */
  user?: { uid: number; gid: number };
  /** The engine is Docker running rootless, as `detectServiceEngine` found it. */
  rootless?: boolean;
  /** The profile the host granted. Defaults to `interactive-light`, the envelope every service ran in before profiles. */
  profile?: ResourceProfile;
  image?: string;
}

/**
 * The user a service runs as.
 *
 * On Linux the private folder is owned by whoever runs the node, and a container user with a different id could not
 * write it, so the node's own ids are used — unless the node runs as root, which a service must never be. Then the
 * service is an unprivileged user and the folder is given to it (`giveServiceDataDir`). Docker Desktop and Podman
 * machines on macOS and Windows map file ownership for their mounts, so a fixed unprivileged id works there.
 */
export function serviceUser(platform: NodeJS.Platform = process.platform): { uid: number; gid: number } {
  if (platform === "win32" || typeof process.getuid !== "function" || typeof process.getgid !== "function") {
    return { uid: 1000, gid: 1000 };
  }
  const uid = process.getuid();
  const gid = process.getgid();
  return uid === 0 ? { uid: 65534, gid: 65534 } : { uid, gid };
}

/**
 * The user a service runs as under rootless Docker.
 *
 * Rootless Docker maps the container's id 0 onto the account that runs the daemon, which is the person's own, and every
 * other id onto a subordinate id that account does not own. The node's own ids inside the container would therefore be
 * a stranger on the host, unable to write the private folder the node created; id 0 is the one that writes it as the
 * person. It holds no privilege: every capability is dropped, escalation is refused, the root filesystem is read-only
 * and there is no network, and outside the container it is the unprivileged person who started the daemon.
 */
export const ROOTLESS_DOCKER_USER = { uid: 0, gid: 0 } as const;

/** The user a service's container runs as on this engine. */
export function serviceContainerUser(spec: { engine: ContainerEngineName; rootless?: boolean }): { uid: number; gid: number } {
  return spec.engine === "docker" && spec.rootless === true ? ROOTLESS_DOCKER_USER : serviceUser();
}

/**
 * The user a service is on this machine, which is whose its folders have to be: the one its container runs as, moved by
 * Docker's remapping where there is one. Undefined when where the remapping starts is not known.
 */
export function serviceHostUser(spec: {
  engine: ContainerEngineName;
  rootless?: boolean;
  remapped?: { uid: number; gid: number } | null;
}): { uid: number; gid: number } | undefined {
  const user = serviceContainerUser(spec);
  if (spec.remapped === undefined) return user;
  return spec.remapped === null ? undefined : { uid: spec.remapped.uid + user.uid, gid: spec.remapped.gid + user.gid };
}

/**
 * What a person is told when Docker remaps user namespaces on a Linux node, or undefined when it does not. A node run as
 * root hands each service's folder to the user the service is on this machine. Any other node cannot, and could only get
 * round it by opening the folder to everybody or by turning the remapping off for the container, which an administrator
 * turned on; it does neither.
 */
export function remappingNotice(
  engine: ServiceEngine,
  node: { platform: NodeJS.Platform; uid: number | undefined } = { platform: process.platform, uid: process.getuid?.() },
): string | undefined {
  if (!engine.available || engine.remapped === undefined || node.platform !== "linux") return undefined;
  const said = "Docker here remaps user namespaces (userns-remap), so a service is another user on this machine than its container says";
  const runsAs = serviceHostUser(engine);
  if (node.uid === 0 && runsAs !== undefined) return `${said}: user ${String(runsAs.uid)}, which each service's private folder is handed to`;
  const why = node.uid === 0 ? "which user that is could not be read" : "only a node run as root can hand its folder to that user";
  return `${said}. Services here may be unable to write their private folders: ${why}. Use rootless Docker or Podman, or turn userns-remap off.`;
}

/**
 * The arguments that start one service container.
 *
 * Pure, so a test can read exactly what the boundary is without an engine. The entry is joined as a POSIX path under
 * `/pkg`, because the path inside the container is Linux whatever the host is, and a manifest's entry has already been
 * checked to stay inside the package.
 */
/**
 * A folder as a `--mount` source.
 *
 * The engine reads `--mount` as comma-separated fields, quoted CSV-style, so a folder whose path holds a comma or a quote
 * would be read as more fields than it is — a second `source=` or a dropped `readonly`. Such a path is refused rather
 * than escaped: the boundary is the one thing here that must mean exactly what it says.
 */
export function mountSource(path: string): string {
  const absolute = resolve(path);
  if (/[,"\r\n]/u.test(absolute)) {
    throw new Error(`the folder ${absolute} cannot be given to a service: its path holds a comma, a quote or a line break`);
  }
  return absolute;
}

export function serviceRunArgs(spec: ServiceContainerSpec): string[] {
  const user = spec.user ?? serviceContainerUser(spec);
  const entry = posix.join("/pkg", spec.entry.replaceAll("\\", "/"));
  const bounds = (spec.profile ?? RESOURCE_PROFILES[DEFAULT_RESOURCE_PROFILE]).container;
  return [
    "run",
    "-i",
    "--rm",
    "--name",
    spec.name,
    "--label",
    `${SERVICE_NODE_LABEL}=${spec.nodeId}`,
    "--network",
    "none",
    "--read-only",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--pids-limit",
    String(bounds.pids),
    "--memory",
    `${String(bounds.memoryMib)}m`,
    "--cpus",
    String(bounds.cpus),
    "--tmpfs",
    `/tmp:rw,noexec,nosuid,size=${String(bounds.tmpfsMib)}m`,
    // Rootless Podman maps the container's ids into the user's own namespace; keeping the id is what lets the private
    // folder stay writable. Docker has no such flag: rootful Docker needs none, and rootless Docker is given the one id
    // that maps back to the person instead (`ROOTLESS_DOCKER_USER`).
    // Podman's `--read-only` also mounts writable tmpfs on `/run`, `/var/tmp` and `/tmp` by default, with its own sizes
    // and without `noexec`. Turned off, so `/tmp` above is the only scratch space, with the profile's size and `noexec`,
    // `/run` and `/var/tmp` stay read-only as they are under Docker, and Podman mounts `/dev` and `/dev/shm` read-only.
    ...(spec.engine === "podman" ? ["--userns", "keep-id", "--read-only-tmpfs=false"] : []),
    // Docker's `/dev` is a writable tmpfs that allows executables, owned by the container's id 0 — the id a service runs
    // as under rootless Docker — and its `/dev/shm` is a further 64 MiB outside the profile. A read-only `/dev` of our
    // own (`dev`, so the device nodes the engine adds still work) closes both: Docker then mounts no `/dev/shm` on it.
    ...(spec.engine === "docker" ? ["--tmpfs", "/dev:ro,nosuid,noexec,dev,mode=755"] : []),
    // The service's stdout is the protocol, which carries what a person gave it. Either engine would also keep a copy:
    // Docker in its log files, unrotated, for as long as the container lives; Podman in its log driver, which on a
    // systemd host is the person's journal and outlives the container. The host reads the stream itself and needs none.
    "--log-driver",
    "none",
    "--user",
    `${String(user.uid)}:${String(user.gid)}`,
    // `--mount` rather than `--volume`: its fields are named, so a Windows path's drive-letter colon is not read as a
    // separator, and a missing source is refused instead of being created as an empty root-owned directory.
    "--mount",
    `type=bind,source=${mountSource(spec.packageRoot)},target=/pkg,readonly`,
    "--mount",
    `type=bind,source=${mountSource(spec.dataDir)},target=/data`,
    "--workdir",
    "/pkg",
    "--env",
    "HOME=/data",
    "--env",
    "NODE_ENV=production",
    // The server is code this node did not write: it and what it starts are not the person.
    "--env",
    `${AGENT_SHELL_VARIABLE}=1`,
    spec.image ?? SERVICE_IMAGE,
    "node",
    entry,
  ];
}

/** Create the facet's private folder before it is mounted, so the engine does not create it as root. */
export function prepareServiceDataDir(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true });
}

export interface ContainerControlOptions {
  run?: EngineRunner;
  timeoutMs?: number;
}

/**
 * Make sure the pinned image is on this machine, fetching it once if it is not.
 *
 * Separate from starting a service because the first fetch can take minutes on a slow connection, and a handshake
 * timed for a process that is already there would read that as a service that never answered.
 */
export async function ensureServiceImage(
  engine: ContainerEngineName,
  options: ContainerControlOptions & { image?: string } = {},
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const run = options.run ?? runEngine;
  const image = options.image ?? SERVICE_IMAGE;
  const present = await run(engine, ["image", "inspect", "--format", "{{.Id}}", image], 20_000);
  if (present.status === 0) return { ok: true };
  const pulled = await run(engine, ["pull", "--quiet", image], options.timeoutMs ?? 600_000);
  if (pulled.status === 0) return { ok: true };
  const detail = pulled.stderr.trim().split("\n").at(-1)?.slice(0, 200) ?? "";
  return { ok: false, reason: `the service runtime image could not be fetched${detail === "" ? "" : `: ${detail}`}` };
}

/**
 * Remove one container by name, whether or not it is still running.
 *
 * `rm --force` rather than `kill`: a container started with `--rm` removes itself once it stops, and one that is
 * already gone answers with an error that means the same thing as success here.
 */
export async function removeServiceContainer(
  engine: ContainerEngineName,
  name: string,
  options: ContainerControlOptions = {},
): Promise<void> {
  await (options.run ?? runEngine)(engine, ["rm", "--force", name], options.timeoutMs ?? 15_000);
}

/**
 * Remove every service container this node left behind.
 *
 * A node that crashed cannot stop what it started, and a container is not a child process the operating system reaps
 * with its parent. The label is how the next boot finds exactly this node's containers and no one else's.
 */
export async function sweepServiceContainers(
  engine: ContainerEngineName,
  nodeId: string,
  options: ContainerControlOptions = {},
): Promise<string[]> {
  const run = options.run ?? runEngine;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const listed = await run(engine, ["ps", "--all", "--quiet", "--filter", `label=${SERVICE_NODE_LABEL}=${nodeId}`], timeoutMs);
  if (listed.status !== 0) return [];
  const ids = listed.stdout
    .split(/\s+/)
    .map((id) => id.trim())
    .filter((id) => /^[0-9a-f]{6,64}$/i.test(id));
  if (ids.length > 0) await run(engine, ["rm", "--force", ...ids], timeoutMs);
  return ids;
}
