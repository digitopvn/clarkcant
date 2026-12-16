import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import type { BrowserCaptureArtifact, BrowserCaptureInspection, BrowserDriver } from "@clarkcant/browser-playwright";
import { digestSchema, observationIdSchema, type AutomationAction, type Digest } from "@clarkcant/contracts";
import { inspectReadmeSource, inspectionGit } from "@clarkcant/project-work";
import { listProjects } from "@clarkcant/storage";

import { verifyProject, type ProjectFinderDeps } from "./project-finder.ts";
import { ownsReadmeProject } from "./readme-images-tool.ts";
import { pinnedSites } from "./task-browser.ts";

export type Website = {
  projectId: string;
  repository: string;
  repositoryId: string;
  head: string;
  branch: string;
  readmeDigest: Digest;
  origin: string;
};
type Refusal = "project" | "metadata" | "permission" | "unavailable" | "layout" | "stopped";
type Capture = { ok: false; reason: Refusal } | {
  ok: true;
  site: Website;
  frame: BrowserCaptureArtifact;
  inspected: Extract<BrowserCaptureInspection, { ok: true }>;
};

/** Trusted host callbacks. A repository hint, page or worker cannot issue an observation or capture grant. */
export interface WebsiteCaptureHost {
  projects: ProjectFinderDeps;
  /** The authorized connector must verify the repository identity and visibility before returning its homepage. */
  lookupPublicWebsite: (repository: string, signal: AbortSignal) => Promise<string | undefined>;
  allowed: (site: Readonly<Website>, permission: "observe" | "capture") => boolean;
}

// Drop all remote syntax except the exact public forge name and the owner/repository identifier.
function githubRepository(remote: string | undefined) {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9][a-z0-9-]{0,38}\/[\w-][\w.-]{0,99}?)(?:\.git)?$/i.exec(remote ?? "");
  return match?.[1];
}

/** Use the local GitHub CLI's own credentials, outside the checkout and without inheriting node secrets. */
export async function lookupPublicWebsite(repository: string, signal: AbortSignal): Promise<string | undefined> {
  const remote = "github.com/" + repository;
  if (signal.aborted || githubRepository("https://" + remote) !== repository) return;
  try {
    const { stdout } = await promisify(execFile)("gh", [
      "repo", "view", remote, "--json", "nameWithOwner,isPrivate,visibility,homepageUrl",
    ], {
      cwd: dirname(process.execPath), windowsHide: true, timeout: 10_000, signal, maxBuffer: 8192,
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
        HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, APPDATA: process.env.APPDATA,
        LOCALAPPDATA: process.env.LOCALAPPDATA, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
        XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
        GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1",
      },
    });
    const metadata = JSON.parse(stdout);
    if (signal.aborted || metadata?.isPrivate !== false || metadata.visibility !== "PUBLIC" ||
      metadata.nameWithOwner !== repository || typeof metadata.homepageUrl !== "string") return;
    return publicHomepage(metadata.homepageUrl);
  } catch {
    // Diagnostics may include credentials or account details. Missing metadata never authorizes a fallback URL.
    return;
  }
}

/** Only an HTTPS homepage qualifies. Do not silently turn a route, dashboard or credential into authority. */
export function publicHomepage(value: string) {
  if (!/^https:\/\/[a-z0-9.-]+\/?$/iu.test(value)) return;
  const url = URL.parse(value);
  if (!url || isIP(url.hostname) || !url.hostname.includes(".") || url.hostname.endsWith(".localhost") ||
    url.hostname.split(".").some((part) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(part))) return;
  return url.origin;
}

function target(projects: ProjectFinderDeps, name: string) {
  const exact = name.normalize().trim().toLowerCase();
  if (!exact) return;
  const [one, other] = listProjects(projects.db, projects.nodeId, -1).filter((project) =>
    [project.name, ...project.aliases].some((alias) => alias.normalize().toLowerCase() === exact));
  if (!one || other || !verifyProject(projects, one.projectId).ok || !ownsReadmeProject(projects, one.path)) return;
  const repository = githubRepository(one.gitRemote);
  return repository ? { projectId: one.projectId, path: one.path, repository } : undefined;
}

type WebsiteLookupHost = Pick<WebsiteCaptureHost, "projects" | "lookupPublicWebsite">;

/** Capture and approval use the same local checks, including a fresh snapshot after the network request. */
async function discover(host: WebsiteLookupHost, name: string, taskId: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const project = target(host.projects, name);
  if (!project) return { ok: false, reason: "project" } as const;
  const { projectId, path, repository } = project;
  const snapshot = async () => {
    const current = target(host.projects, name);
    if (current?.projectId !== projectId || current.path !== path || current.repository !== repository) return;
    const remote = await inspectionGit(["config", "--local", "--get-all", "remote.origin.url"], path, signal);
    if (githubRepository(remote) !== repository) return;
    return inspectReadmeSource(path, taskId, signal);
  };
  const source = await snapshot();
  if (!source) return { ok: false, reason: "project" } as const;
  signal.throwIfAborted();
  const origin = publicHomepage(await host.lookupPublicWebsite(repository, signal) ?? "");
  signal.throwIfAborted();
  if (!origin) return { ok: false, reason: "metadata" } as const;
  const current = async () => {
    const live = await snapshot();
    return live?.repositoryId === source.repositoryId && live.head === source.head &&
      live.branch === source.branch && live.text === source.text;
  };
  if (!await current()) return { ok: false, reason: "project" } as const;
  signal.throwIfAborted();
  const site = Object.freeze({
    projectId, repository, repositoryId: source.repositoryId, head: source.head, branch: source.branch, origin,
    readmeDigest: digestSchema.parse("sha256:" + createHash("sha256").update(source.text).digest("hex")),
  });
  return { ok: true, site, current } as const;
}

/** Resolve the exact subject of a grant without contacting the homepage or exposing the local path. */
export async function resolveProjectHomepage(
  host: WebsiteLookupHost, name: string, taskId: string, signal: AbortSignal,
): Promise<Readonly<Website> | undefined> {
  try {
    const result = await discover(host, name, taskId, signal);
    return result.ok ? result.site : undefined;
  } catch {
    return;
  }
}

/** Public overview only. Return bytes for local review, with no persistence or model transfer. */
export async function captureProjectHomepage(
  host: WebsiteCaptureHost, name: string, signal: AbortSignal, taskId?: string,
): Promise<Capture> {
  const stop = AbortSignal.any([signal, AbortSignal.timeout(35_000)]);
  let driver: BrowserDriver | undefined;
  const cancel = () => { driver?.stop("capture ended"); void driver?.close().catch(() => undefined); };
  stop.addEventListener("abort", cancel, { once: true });
  try {
    const { projects } = host;
    const id = taskId ?? projects.newId("task");
    const result = await discover(host, name, id, stop);
    if (!result.ok) return result;
    const { site, current } = result;
    const { origin } = site;
    const allowed = () => {
      stop.throwIfAborted();
      const granted = host.allowed(site, "observe") === true && host.allowed(site, "capture") === true;
      stop.throwIfAborted();
      return granted;
    };
    if (!allowed()) return { ok: false, reason: "permission" };
    const pinned = await pinnedSites([origin]);
    if (!pinned.ok || pinned.rules.length !== 1) return { ok: false, reason: "unavailable" };
    const { createDriver, contentFrame, inspectCaptures } = await import("@clarkcant/browser-playwright");
    if (!await current()) return { ok: false, reason: "project" };
    if (!allowed()) return { ok: false, reason: "permission" };
    const page = origin + "/";
    const made = createDriver({
      profileName: id, profileDir: "", nodeId: projects.nodeId, allowedOrigins: [origin],
      publicDocument: page, hostResolverRules: pinned.rules,
    });
    if (!made.ok) return { ok: false, reason: "unavailable" };
    const browser = made.driver;
    driver = browser;
    const leaseEpoch = browser.startLease();
    const action = (operation: "navigate" | "screenshot", args: Record<string, unknown>,
      observationId = observationIdSchema.parse("obs_none")): AutomationAction => ({
      actionId: projects.newId("act"), targetId: browser.target.targetId, leaseEpoch, operation,
      arguments: args, expectedTargetVersion: browser.targetVersion, observationId, consequential: false,
    });
    const opened = await browser.act(action("navigate", { url: page }), { approvalGranted: false });
    stop.throwIfAborted();
    if (opened.status !== "applied") return { ok: false, reason: "unavailable" };
    for (let attempt = 0; attempt < 3; attempt++) {
      await delay(200 * (attempt + 1), undefined, { signal: stop });
      if (!allowed()) return { ok: false, reason: "permission" };
      const view = await browser.observe();
      if (view.url !== page || view.observation.containsSensitiveInput) break;
      const frame = contentFrame(view, "overview");
      if (!frame) continue;
      if (!allowed()) return { ok: false, reason: "permission" };
      const capture = await browser.captureArtifact(action("screenshot", frame, view.observation.observationId),
        { approvalGranted: false, captureAllowed: true });
      stop.throwIfAborted();
      if (!capture.ok) {
        if (capture.requiresReobservation) continue;
        break;
      }
      if (!allowed()) return { ok: false, reason: "permission" };
      await browser.close();
      driver = undefined;
      const [inspected] = await inspectCaptures([capture.artifact], stop);
      stop.throwIfAborted();
      if (!inspected?.ok || inspected.sourceDigest !== capture.artifact.digest) break;
      if (!await current()) return { ok: false, reason: "project" };
      if (!allowed()) return { ok: false, reason: "permission" };
      return { ok: true, site, frame: capture.artifact, inspected };
    }
    return { ok: false, reason: "layout" };
  } catch {
    return { ok: false, reason: signal.aborted ? "stopped" : "unavailable" };
  } finally {
    stop.removeEventListener("abort", cancel);
    await driver?.close().catch(() => undefined);
  }
}
