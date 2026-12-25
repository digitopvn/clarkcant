import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual, promisify } from "node:util";

import type { BrowserCaptureArtifact, BrowserCaptureInspection, BrowserDriver, FirstScreen, PublicPageState } from "@clarkcant/browser-playwright";
import { digestSchema, observationIdSchema, type AutomationAction, type Digest } from "@clarkcant/contracts";
import { inspectReadmeSource, inspectionGit } from "@clarkcant/project-work";
import { listProjects } from "@clarkcant/storage";

import { matchesProjectName, verifyProject, type ProjectFinderDeps } from "./project-finder.ts";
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
  guidePath?: string;
};
type WebsitePlan = Readonly<Website & { alternateGuidePath?: string }>;
/** What the site showed in place of the page that was asked for. `scripts`: nothing, even with its own code running. */
export type PageTrouble = NonNullable<FirstScreen["trouble"]>;
/** `restless`: the page needed its own code and did not come to rest with it. */
export type CaptureRefusal = "project" | "metadata" | "permission" | "unavailable" | "layout" | "stopped" | "restless" | PageTrouble;
type Capture = { ok: false; reason: CaptureRefusal } | {
  ok: true;
  site: Website;
  frame: BrowserCaptureArtifact;
  inspected: Extract<BrowserCaptureInspection, { ok: true }>;
  /** Present when the page showed nothing until it could run its own code. Says what the picture may lack. */
  scripted?: PublicPageState;
};

/** Trusted host callbacks. A repository hint, page or worker cannot issue an observation or capture grant. */
export interface WebsiteCaptureHost {
  projects: ProjectFinderDeps;
  /** The authorized connector must verify the repository identity and visibility before returning its homepage. */
  lookupPublicWebsite: (repository: string, signal: AbortSignal) => Promise<string | undefined>;
  allowed: (site: Readonly<Website>, permission: "observe" | "capture") => boolean;
  withoutSidebar?: boolean;
  chartOnly?: boolean;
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

const restrictedTopics = new Set([
  "account", "admin", "auth", "billing", "checkout", "dashboard", "internal", "login", "logout", "ops", "private",
  "settings", "sign", "signin", "signout", "user", "invite", "key", "keys", "password", "secret", "session", "token",
  "activate", "confirm", "create", "delete", "disable", "enable", "pay", "payment", "publish", "remove", "reset",
  "revoke", "submit", "subscribe", "unsubscribe", "update",
]);

/** A page that shows prices, by the names such a page commonly has. It is public by its nature, so no link has to vouch for it. */
export function isPricingPath(path: string): boolean {
  return /^\/(?:(?:en|vi)\/)?(?:pricing|plans|gia|bang-gia)\/?$/u.test(path);
}

/** Where the README says the prices are, or the usual place. */
async function pricingPage(markdown: string, origin: string) {
  const { readmeLinks } = await import("@clarkcant/browser-playwright");
  for (const link of readmeLinks(markdown)) {
    if (link.slice(0, origin.length).toLowerCase() === origin && isPricingPath(link.slice(origin.length))) return link.slice(origin.length);
  }
  return "/pricing";
}

// Compare the literal destination before URL normalization can discard a port or traversal.
// Only a short topic slug in a guide directory is eligible, never an arbitrary route.
async function documentedGuides(markdown: string, origin: string) {
  const paths = new Set<string>();
  const { readmeLinks } = await import("@clarkcant/browser-playwright");
  for (const link of readmeLinks(markdown)) {
    if (link.slice(0, origin.length).toLowerCase() !== origin) continue;
    const path = link.slice(origin.length);
    const topic = /^\/(?:docs\/)?guides?\/([a-z]{2,16}(?:-[a-z]{2,16}){0,4})\/?$/.exec(path)?.[1];
    if (!topic || topic.split("-").some((word) => restrictedTopics.has(word))) continue;
    paths.add(path);
    if (paths.size === 2) break;
  }
  return [...paths];
}

function target(projects: ProjectFinderDeps, name: string) {
  const exact = name.normalize().trim().toLowerCase();
  if (!exact) return;
  const [one, other] = listProjects(projects.db, projects.nodeId, -1).filter((project) =>
    matchesProjectName(project, exact));
  if (!one || other) return;
  const checked = verifyProject(projects, one.projectId);
  if (!checked.ok || !matchesProjectName(checked.project, exact) || !ownsReadmeProject(projects, one.path)) return;
  const repository = githubRepository(one.gitRemote);
  return repository ? { projectId: one.projectId, path: one.path, repository } : undefined;
}

type WebsiteLookupHost = Pick<WebsiteCaptureHost, "projects" | "lookupPublicWebsite">;

/** Capture and approval use the same local checks, including a fresh snapshot after the network request. */
async function discover(host: WebsiteLookupHost, name: string, taskId: string, signal: AbortSignal, guide: boolean | "pricing" | (string & {})) {
  signal.throwIfAborted();
  const project = target(host.projects, name);
  if (!project) return { ok: false, reason: "project" } as const;
  const { projectId, path, repository } = project;
  const snapshot = async () => {
    try {
      const current = target(host.projects, name);
      if (current?.projectId !== projectId || current.path !== path || current.repository !== repository) return;
      const remote = await inspectionGit(["config", "--local", "--get-all", "remote.origin.url"], path, signal);
      if (githubRepository(remote) !== repository) return;
      return await inspectReadmeSource(path, taskId, signal);
    } catch {
      // A dirty or missing source invalidates the review even if one document has already succeeded.
      signal.throwIfAborted();
      return;
    }
  };
  const source = await snapshot();
  if (!source) return { ok: false, reason: "project" } as const;
  signal.throwIfAborted();
  const origin = publicHomepage(await host.lookupPublicWebsite(repository, signal) ?? "");
  signal.throwIfAborted();
  if (!origin) return { ok: false, reason: "metadata" } as const;
  const exact = typeof guide === "string" && guide !== "pricing" ? guide : undefined;
  const paths = guide === "pricing" || (exact !== undefined && isPricingPath(exact)) ? [await pricingPage(source.text, origin)]
    : guide ? await documentedGuides(source.text, origin) : [];
  // A grant names one exact page per attempt. A retake may address the second documented page.
  if (exact !== undefined && !paths.includes(exact)) return { ok: false, reason: "metadata" } as const;
  const guidePath = exact ?? paths[0];
  const current = async () => {
    const live = await snapshot();
    return live?.repositoryId === source.repositoryId && live.head === source.head &&
      live.branch === source.branch && live.text === source.text;
  };
  if (!await current()) return { ok: false, reason: "project" } as const;
  signal.throwIfAborted();
  const site = Object.freeze({
    projectId, repository, repositoryId: source.repositoryId, head: source.head, branch: source.branch, origin,
    ...(guidePath ? { guidePath } : {}),
    readmeDigest: digestSchema.parse("sha256:" + createHash("sha256").update(source.text).digest("hex")),
  });
  return { ok: true, site, current, alternateGuidePath: paths[1] } as const;
}

/** Resolve the exact subject of a grant without contacting the homepage or exposing the local path. */
export async function resolveProjectHomepage(
  host: WebsiteLookupHost, name: string, taskId: string, signal: AbortSignal, includeGuide: boolean | "pricing" = false,
): Promise<WebsitePlan | undefined> {
  try {
    const result = await discover(host, name, taskId, signal, includeGuide);
    if (!result.ok) return;
    return result.alternateGuidePath
      ? Object.freeze({ ...result.site, alternateGuidePath: result.alternateGuidePath })
      : result.site;
  } catch {
    return;
  }
}

/** Revalidate a review after the optional document has settled, including a failed navigation. */
export async function stillCurrentWebsite(
  host: WebsiteLookupHost, name: string, taskId: string, signal: AbortSignal, expected: WebsitePlan,
): Promise<boolean> {
  if ("alternateGuidePath" in expected) {
    return isDeepStrictEqual(await resolveProjectHomepage(host, name, taskId, signal, true), expected);
  }
  try {
    const current = await discover(host, name, taskId, signal, expected.guidePath ?? false);
    return current.ok && isDeepStrictEqual(current.site, expected);
  } catch {
    return false;
  }
}

/** Public overview only. Return bytes for local review, with no persistence or model transfer. */
export function captureProjectHomepage(
  host: WebsiteCaptureHost, name: string, signal: AbortSignal, taskId?: string,
): Promise<Capture> {
  return captureProjectDocument(host, name, signal, taskId, { purpose: "overview" });
}

/** Require the same documented guide at capture time. A changed link never falls back to another page. */
export function captureProjectGuide(
  host: WebsiteCaptureHost, name: string, signal: AbortSignal, taskId: string, guidePath: string,
): Promise<Capture> {
  return captureProjectDocument(host, name, signal, taskId, { purpose: "section", guidePath });
}

async function captureProjectDocument(
  host: WebsiteCaptureHost, name: string, signal: AbortSignal, taskId: string | undefined,
  document: { purpose: "overview" } | { purpose: "section"; guidePath: string },
): Promise<Capture> {
  const stop = AbortSignal.any([signal, AbortSignal.timeout(35_000)]);
  let driver: BrowserDriver | undefined;
  const cancel = () => { driver?.stop("capture ended"); void driver?.close().catch(() => undefined); };
  stop.addEventListener("abort", cancel, { once: true });
  try {
    const { projects } = host;
    const id = taskId ?? projects.newId("task");
    const result = await discover(host, name, id, stop, document.purpose === "section" ? document.guidePath : false);
    if (!result.ok) return result;
    const { site, current } = result;
    const { origin } = site;
    if (document.purpose === "section" && (!site.guidePath || site.guidePath !== document.guidePath)) {
      return { ok: false, reason: "metadata" };
    }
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
    const page = origin + (document.purpose === "section" ? document.guidePath : "/");
    // The first screen as a visitor sees it makes the better picture. A guide keeps to its own first section, and
    // the last try takes whichever of the two is smaller and so has less on it that could be missing.
    const screenFirst = document.purpose === "overview" || isPricingPath(document.guidePath);
    const wanted = host.chartOnly ? ["chart" as const] : host.withoutSidebar ? [document.purpose]
      : screenFirst ? ["screen" as const, document.purpose] : [document.purpose, "screen" as const];
    const look = async (publicScripts: boolean): Promise<Capture> => {
      const made = createDriver({
        profileName: document.purpose === "section" ? projects.newId("guide") : id,
        profileDir: "", nodeId: projects.nodeId, allowedOrigins: [origin],
        publicDocument: page, publicScripts, hostResolverRules: pinned.rules,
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
      if (opened.status !== "applied") return { ok: false, reason: opened.verification === "observed-absent" ? "restless" : "unavailable" };
      let trouble: PageTrouble | undefined;
      for (let attempt = 0; attempt < 3; attempt++) {
        await delay(200 * (attempt + 1), undefined, { signal: stop });
        if (!allowed()) return { ok: false, reason: "permission" };
        const view = await browser.observe();
        if ((publicScripts ? view.url.replace(/#.*$/su, "") : view.url) !== page || view.observation.containsSensitiveInput) break;
        // An error page that answers with status 200 is not the page. Look again in case it was only on its way.
        trouble = view.firstScreen?.trouble;
        // Nothing more comes to a page whose code does not run.
        if (trouble === "scripts") break;
        if (trouble || (view.firstScreen?.loading && attempt < 2)) continue;
        const order = attempt === 2 ? wanted.toSorted((a, b) => Number(a === "screen") - Number(b === "screen")) : wanted;
        const frame = order.map((purpose) => contentFrame(view, purpose, host.withoutSidebar)).find((found) => found);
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
        const scripted = browser.publicState;
        await browser.close();
        driver = undefined;
        const [inspected] = await inspectCaptures([capture.artifact], stop);
        stop.throwIfAborted();
        if (!inspected?.ok || inspected.sourceDigest !== capture.artifact.digest) break;
        if (!await current()) return { ok: false, reason: "project" };
        if (!allowed()) return { ok: false, reason: "permission" };
        return { ok: true, site, frame: capture.artifact, inspected, ...(scripted && { scripted }) };
      }
      return { ok: false, reason: trouble ?? "layout" };
    };
    const plain = await look(false);
    if (plain.ok || plain.reason !== "scripts") return plain;
    // The page is empty until its own code runs. Only then does that code get to run, in a browser made for it.
    await driver?.close();
    driver = undefined;
    if (!allowed()) return { ok: false, reason: "permission" };
    return await look(true);
  } catch {
    return { ok: false, reason: signal.aborted ? "stopped" : "unavailable" };
  } finally {
    stop.removeEventListener("abort", cancel);
    await driver?.close().catch(() => undefined);
  }
}
