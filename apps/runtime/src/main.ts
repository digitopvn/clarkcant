#!/usr/bin/env node
/**
 * Headless runtime entry point.
 *
 * Boots a node and serves the authenticated command gateway on loopback by default.
 * Binding a public interface requires saying what protects it (`exposure.ts`), because a node with a
 * public listener and no TLS is the deployment mistake the blueprint names: application
 * authorization is required regardless of how private the network looks.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { nowInstant } from "@clarkcant/contracts";
import { bundledPackagesRoot, resolveFrameAncestors } from "@clarkcant/core";
import { confinement } from "@clarkcant/execution-supervisor";
import { applyEnvFile } from "@clarkcant/pi-adapter";
import { DatabaseIsNewerError, DataFolderError, type FinishedRestore } from "@clarkcant/storage";

import { createNodeServer } from "./server.ts";
import { sweepTaskWorktrees } from "./worktree-sweep.ts";
import { reconcileFeedbackAtStart } from "./routes/feedback.ts";
import { resumeImageEditsAtStart } from "./application/image-edits.ts";
import type { ViewDescriptor } from "./model-turn.ts";
import { fixtureGatesFromEnv, loadFixtureComposition } from "./bootstrap/fixtures.ts";
import { createNodeModelTurn } from "./bootstrap/model-bootstrap.ts";
import { createRuntimeWiring, wireRuntime } from "./bootstrap/runtime-bootstrap.ts";
import { attachDurablePilot, attachNodeWork } from "./bootstrap/work-bootstrap.ts";
import { sweepDurableRuns } from "./durable-runs-cleanup.ts";
import { startLeaseSweeper } from "./lease-sweeper.ts";
import { startUnknownEffectNoticeSweep } from "./effect-notices.ts";
import { dataCommand, pauseBeforeExit, restoreCommand, UPDATE_WITHOUT_BACKUP } from "./data-commands.ts";
import { tellAboutDataFolder } from "./data-folder-notices.ts";
import { performEmergencyStop } from "./application/emergency-stop.ts";
import { closeNodeEvents } from "./node-events.ts";
import { STOP_GRACE_MS } from "./process-tree.ts";
import { killRunningCommandsNow, refuseNewCommands } from "./run-command.ts";
import { shutdownStepBudget } from "./shutdown-budget.ts";
import { attachNodeVoice } from "./bootstrap/voice-bootstrap.ts";
import { attachTerminalGateway } from "./terminal-gateway.ts";
import { attachApiSocket } from "./api-socket.ts";
import { decideBind } from "./exposure.ts";
import { signInCommand } from "./sign-in-command.ts";
import { servesWebApp } from "./routes/web-app.ts";
import { type Runtime, type RuntimeOptions, bootRuntime } from "./node.ts";
import { type HostText, hostText } from "./host-text.ts";
import { detectContainerEngine } from "./container-engine.ts";
import { listenOnUnixSocket, prepareSocketPath } from "./unix-socket.ts";
import { registerNodeTools } from "./tool-catalogue.ts";
import { createNodeTools } from "./node-tools.ts";
import { configureDashboardReview } from "./dashboard-review.ts";
import { bundledReportLines, syncBundledPackages } from "./application/bundled-packages.ts";
import { packageInstallDepsOf } from "./application/package-install.ts";
import { bootNodeServices, type NodeServices } from "./services.ts";

interface CliOptions {
  dataDir: string;
  host: string;
  port: number;
  label: string;
  allowPublicBind: boolean;
  /** The https address TLS ends at in front of this node, where a browser may sign in. */
  publicOrigin: string | undefined;
  /** `host` is a private address on a network that protects the traffic itself. */
  trustedNetwork: boolean;
  dashboardReview: string | undefined;
  /** When set, the node listens on a Unix socket instead of a port. */
  socket: string | undefined;
  /** When false, `./.env` is not read, so the node sees only the environment it was started with. */
  readEnvFile: boolean;
  /** Take an update the version before cannot follow without a backup of the data. For one start. */
  updateWithoutBackup: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const get = (name: string): string | undefined => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  return {
    dataDir: get("data-dir") ?? join(homedir(), ".clarkcant"),
    host: get("host") ?? "127.0.0.1",
    port: Number.parseInt(get("port") ?? "8765", 10),
    label: get("label") ?? "local runtime",
    allowPublicBind: argv.includes("--allow-public-bind"),
    publicOrigin: get("public-origin"),
    trustedNetwork: argv.includes("--trusted-network"),
    socket: get("socket"),
    dashboardReview: get("dashboard-review"),
    readEnvFile: !argv.includes("--no-env-file"),
    updateWithoutBackup: argv.includes(UPDATE_WITHOUT_BACKUP),
  };
}

/** A checkout that has built the web app serves it without being told where it is. A value already set is kept. */
function useBuiltWebApp(): void {
  if ((process.env["CC_WEB_DIST"] ?? "") !== "") return;
  const built = join(import.meta.dirname, "..", "..", "web", "dist");
  if (existsSync(join(built, "index.html"))) process.env["CC_WEB_DIST"] = built;
}

/**
 * The environment file in the start directory may turn the packages this app ships off, and nothing else about them:
 * whatever folder it named would be installed unasked and labelled as ClarkCant's own. Only the environment the node was
 * started with can name another app folder. `before` is the value that environment held. True when the file's value
 * was refused.
 */
function refuseBuiltInsFromEnvFile(before: string | undefined): boolean {
  if (process.env["CC_BUILTIN_PACKAGES"] === before || bundledPackagesRoot(process.env) === undefined) return false;
  if (before === undefined) delete process.env["CC_BUILTIN_PACKAGES"];
  else process.env["CC_BUILTIN_PACKAGES"] = before;
  process.stderr.write("ignored CC_BUILTIN_PACKAGES from the env file: it can only turn the built-in packages off\n");
  return true;
}

/** The packages this app ships are listed from its own folder. A value already set is kept, so `off` turns them off. */
function useBundledPackages(): void {
  if ((process.env["CC_BUILTIN_PACKAGES"] ?? "") !== "") return;
  process.env["CC_BUILTIN_PACKAGES"] = join(import.meta.dirname, "..", "..", "..");
}

/** In both languages: which one the person reads is kept in the very data that is not open yet. */
function sayAtStart(words: (startup: HostText["startup"]) => string): void {
  for (const locale of ["vi", "en"] as const) process.stderr.write(`${words(hostText(locale).startup)}\n`);
}

/** Open the node's data, or stop with the reason: a stack trace says nothing to a person who went back a version. */
async function openRuntime(options: RuntimeOptions, onRestored: (restore: FinishedRestore) => void): Promise<Runtime> {
  try {
    return bootRuntime({
      ...options,
      onRestoreFinished: (restore) => {
        sayAtStart((startup) => startup.restoreFinished({ dataDir: resolve(options.dataDir), before: restore.before }));
        onRestored(restore);
      },
      onUpdateCopy: (copy) => {
        sayAtStart((startup) =>
          copy === "copying"
            ? startup.copying(resolve(options.dataDir))
            : startup.copied({ folder: resolve(copy.folder), back: restoreCommand(copy.name, options.dataDir) }));
      },
    });
  } catch (cause) {
    if (cause instanceof DataFolderError) {
      const { problem } = cause;
      sayAtStart((startup) =>
        problem.why === "restore-unfinished"
          ? startup.restoreUnfinished({ ...problem, list: dataCommand("backup list", options.dataDir) })
          : startup.notCopied(problem));
      const pause = pauseBeforeExit(problem);
      if (pause > 0) {
        sayAtStart((startup) => startup.waitingBeforeRetry(pause / 60_000));
        // The first process of a container ignores a signal it does not listen for, and stopping it has to stay quick.
        for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit(2));
        await new Promise((done) => setTimeout(done, pause));
      }
    }
    else if (cause instanceof DatabaseIsNewerError) {
      sayAtStart((startup) => startup.dataIsNewer({ dataDir: options.dataDir, found: cause.found, supported: cause.supported }));
    } else throw cause;
    process.exit(2);
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));

  // Credentials are read from a local file before anything is assembled, because whether the
  // node has a model decides whether the conductor is built with a way to answer at all. A
  // variable already present in the environment wins, so a deployment that sets the real
  // secret does not have it replaced by a file in the checkout. Only the names taken are
  // reported; no value is ever written to a log.
  //
  // `--no-env-file` skips the file entirely. A harness that starts the node from the checkout (the browser suite) needs
  // the node to see exactly the environment it was handed: the file fills variables that are unset *or blank*, so a
  // harness that blanks a provider key would otherwise have it filled back in from a developer's local `.env`.
  const startedWith = process.env["CC_BUILTIN_PACKAGES"];
  const envFile = options.readEnvFile
    ? applyEnvFile(join(process.cwd(), ".env"), process.env, (path) => readFileSync(path, "utf8"))
    : { loaded: [] as string[] };
  if (refuseBuiltInsFromEnvFile(startedWith)) {
    envFile.loaded = envFile.loaded.filter((name) => name.toUpperCase() !== "CC_BUILTIN_PACKAGES");
  }
  if (envFile.loaded.length > 0) {
    process.stderr.write(`read ${envFile.loaded.length} variable(s) from .env: ${envFile.loaded.join(", ")}\n`);
  }

  /*
   * Where this node may listen and the names a browser may use for it. Decided after the local file is read, because
   * that is where a server writes its public origin, and before anything is opened, so a refusal leaves nothing behind.
   */
  const bind = decideBind({ ...options, publicOrigin: options.publicOrigin ?? process.env["CC_PUBLIC_ORIGIN"] });
  if (!bind.ok) {
    process.stderr.write(`${bind.message.trimEnd()}\n`);
    process.exit(2);
  }
  useBuiltWebApp();
  useBundledPackages();

  // Checked once here, after `.env` is read, so a malformed value stops the node with the reason instead of every
  // widget frame failing later without one.
  const frameAncestors = resolveFrameAncestors(process.env["CC_APP_ORIGIN"]);
  if (!frameAncestors.ok) {
    process.stderr.write(`${frameAncestors.message}\n`);
    process.exit(2);
  }

  // Filled after the node boots. The catalog is built from widget dependencies that only exist
  // once `bootNodeServices` has run, and the node is created with the model turn already in hand,
  // so the turn reads this lazily at the moment a conversation starts rather than at startup.
  const viewCatalog: ViewDescriptor[] = [];

  /*
   * The seams the node publishes after it is built, and what the model turn reads back through them.
   *
   * The model turn is built before the services because whether this node has a model decides how the conductor is
   * assembled, and the session store lives in the services. The turn's callbacks fire long after both exist, which is
   * why these are one object of getters rather than eight values.
   */
  const wiring = createRuntimeWiring();

  /*
   * The fixture gates, and the deterministic composition behind them.
   *
   * Read after `.env` has been applied, and named here rather than inferred anywhere else: a node either says it is
   * running a fixture — and says so at startup — or it is a node. The composition is loaded through
   * `bootstrap/fixtures.ts`, which reaches `test-support/` only when a gate matched, so this process never carries
   * fixture code it is not running.
   */
  const fixtureGates = fixtureGatesFromEnv(process.env);
  const fixtures = await loadFixtureComposition(fixtureGates);
  const modelFixture = fixtureGates.model;
  const sessionFixture = fixtureGates.session;

  /**
   * The deterministic composer, for the browser suite.
   *
   * The wiring is handed over as getters because the node publishes most of it only after the services are built,
   * and this composer is handed to `bootNodeServices` before they exist: it is called once a message arrives, long
   * after everything it reads has been assigned.
   */
  const fixtureCompose = modelFixture
    ? fixtures?.createModelComposer({
        services: () => services,
        dataDir: options.dataDir,
        wiring: {
          approvals: () => wiring.approval.deps,
          command: () => wiring.command.deps,
          search: () => wiring.search.deps,
          projects: () => wiring.project.deps,
          interactions: (conversationId) => wiring.interaction.deps?.(conversationId),
          secrets: () => wiring.secret.deps,
          compose: () => wiring.model.compose,
        },
      })
    : undefined;

  /**
   * A session starter that starts nothing, when the session fixture is on.
   *
   * The flow that starts a session in a chosen directory has a browser half, and proving it must not spawn a worker
   * process — which would need a provider, a longer wait than any test should take, and would leave a session behind
   * on the machine running the suite.
   */
  const fixtureProjectSessions = sessionFixture ? fixtures?.fixtureProjectSessions() : undefined;

  /*
   * The runtime is opened here, before the model turn is built, so the model somebody chose can be read first.
   *
   * It is the same handle the service container would have opened, handed to it below rather than opened twice: one
   * database file is one connection. Opening it later would mean the turn had already decided this node has no model,
   * which is exactly how a choice made in Settings came to be stored and never used.
   */
  let restored: FinishedRestore | undefined;
  const runtime = await openRuntime(
    { dataDir: options.dataDir, label: options.label, updateWithoutBackup: options.updateWithoutBackup },
    (restore) => { restored = restore; },
  );

  /*
   * The model a person chose, the background routing, and the turn itself.
   *
   * Built here because whether this node has a model decides how the conductor is assembled below, and because the
   * node publishes most of what a turn reads only after the services exist: the seams are getters for exactly that
   * reason, and the model and the instructions are read per turn rather than captured.
   */
  const modelTurn = await createNodeModelTurn({
    env: process.env,
    dataDir: options.dataDir,
    runtime,
    services: () => services,
    viewCatalog: () => viewCatalog,
    wiring: {
      sessionIndex: () => wiring.session.index,
      sessionPrincipalId: () => wiring.session.principalId,
      search: () => wiring.search.deps,
      projects: () => wiring.project.deps,
      command: () => wiring.command.deps,
      interactions: (conversationId) => wiring.interaction.deps?.(conversationId),
      secrets: () => wiring.secret.deps,
    },
  });

  const services: NodeServices = bootNodeServices({
    dataDir: options.dataDir,
    label: options.label,
    // The handle opened above, so the container does not open a second connection to the same file.
    runtime,
    ...(modelTurn === undefined ? {} : { respondWithModel: modelTurn.answer }),
    // The fixture is a composer rather than a model: it never displaces the model turn, and the
    // recipes still answer everything it declines.
    ...(fixtureCompose === undefined ? {} : { composeFromIntent: fixtureCompose }),
    ...(fixtureProjectSessions === undefined ? {} : { projectSessions: fixtureProjectSessions }),
    ...(modelTurn === undefined
      ? {}
      : {
          model: {
            provider: modelTurn.selection.provider,
            id: modelTurn.selection.id,
            ...(modelTurn.budget.maxWallClockMs === undefined ? {} : { maxWallClockMs: modelTurn.budget.maxWallClockMs }),
            maxTokens: modelTurn.budget.maxTokens,
            ...(modelTurn.selection.thinkingLevel === undefined ? {} : { thinkingLevel: modelTurn.selection.thinkingLevel }),
          },
        }),
  });

  services.exposure = bind.exposure;
  tellAboutDataFolder(services, (line) => process.stderr.write(`${line}\n`), { restored });

  const dashboard = options.dashboardReview === undefined ? undefined
    : await configureDashboardReview(services.runtime.db, options.dashboardReview);
  if (options.dashboardReview !== undefined && !dashboard) {
    process.stderr.write("Dashboard review disabled. Check the local configuration and interactive terminal.\n");
  }

  /*
   * Publish what the node owns, and report what it is.
   *
   * After the services exist, because every seam published here reads them, and before the browser can connect,
   * because a turn arriving in the first second has to find them.
   */
  /*
   * The work supervisor, the journal, and what a child inherits — before anything can start work, so the first
   * command is journaled and the first shell already has the node's keys withheld.
   */
  const work = attachNodeWork({ services, env: process.env, envLoaded: envFile.loaded });
  // What the pilot kept for work that is gone since, whether or not it is on this time.
  try {
    sweepDurableRuns({ db: services.runtime.db, nodeId: services.runtime.identity.nodeId, dataDir: services.runtime.dataDir });
  } catch (cause) {
    process.stderr.write(`old durable runs were not removed: ${cause instanceof Error ? cause.name : "unknown error"}\n`);
  }
  await attachDurablePilot(services, process.env);

  /*
   * An in-process GitHub for product reports, only when its gate is on, so the report journey files somewhere that is
   * not the real repository. Absent, reports go to ClarkCant's repository with the person's own token.
   */
  if (fixtureGates.github) {
    const github = fixtures?.createFakeGithub();
    if (github !== undefined) services.feedbackGithub = github;
    process.stderr.write("product reports: FIXTURE GitHub loaded — reports are kept in this process, not filed (CC_GITHUB_FIXTURE=1)\n");
  }
  /*
   * A stand-in for the image service, only when its gate is on: the real adapter, pointed at an address on this machine.
   * Absent, photo edits go to the service the adapter names, and only once the person saved a key and allowed it.
   */
  if (fixtureGates.imageEditOrigin !== undefined) {
    const standIn = fixtures?.createImageEditFixture(fixtureGates.imageEditOrigin);
    if (standIn !== undefined) Object.assign(services, standIn);
    process.stderr.write("photo edits: FIXTURE image service loaded — pictures go to a stand-in on this machine (CC_IMAGE_EDIT_FIXTURE=1)\n");
  }
  /*
   * The frame-grant lifetime a browser journey can shorten, only when its gate is on. Absent, the node mints every grant
   * with the production lifetime and has no route that could change it.
   */
  if (fixtureGates.frameGrant) {
    const frameGrant = fixtures?.createFrameGrantFixture();
    if (frameGrant !== undefined) services.frameGrantFixture = frameGrant;
    process.stderr.write("frame grants: fixture lifetime seam loaded (CC_FRAME_GRANT_FIXTURE=1)\n");
  }
  // An expired lease is released on a timer, so a resource nobody contends for does not read as held forever.
  const leaseSweeper = startLeaseSweeper({
    db: services.runtime.db,
    nodeId: services.runtime.identity.nodeId,
    now: () => nowInstant(),
  });

  const runtimeHandles = wireRuntime({
    services,
    dataDir: options.dataDir,
    wiring,
    gates: fixtureGates,
    fixtures,
    modelTurn,
    viewCatalog,
    work,
  });

  /*
   * In-process browser-token providers, only when their gate is on, registered with the broker `wireRuntime` created.
   * Absent, the broker has no adapter and refuses every request as having none.
   */
  if (fixtureGates.browserTokens) {
    const tokens = fixtures?.createBrowserTokenFixture();
    if (tokens !== undefined && services.browserTokens !== undefined) {
      for (const adapter of tokens.adapters) services.browserTokens.register(adapter);
      services.browserTokenFixture = tokens;
    }
    process.stderr.write("browser tokens: FIXTURE providers loaded — tokens are random values minted in this process (CC_BROWSER_TOKEN_FIXTURE=1)\n");
  }

  /*
   * A route that runs the package update check once, only when its gate is on. Absent, updates are checked only by the
   * periodic job, and nothing can ask for a check.
   */
  if (fixtureGates.updateCheck) {
    const updateCheck = fixtures?.createUpdateCheckFixture(services);
    if (updateCheck !== undefined) services.updateCheckFixture = updateCheck;
    process.stderr.write("update checks: fixture route loaded — a journey can run the package check once (CC_UPDATE_CHECK_FIXTURE=1)\n");
  }

  /*
   * What the previous process of this node left open, reported where it was asked for.
   *
   * After `wireRuntime`, because a re-run needs the turn control it publishes, and before the server listens, so a
   * person opening the conversation sees the report rather than a request that silently never answers.
   */
  try {
    const recovered = work.recover();
    if (recovered.interrupted + recovered.uncertainTasks > 0) {
      process.stderr.write(
        `recovered ${String(recovered.interrupted)} unfinished run(s) from the previous process: ` +
          `${String(recovered.rerun)} re-run, ${String(recovered.reaped)} leftover process group(s) stopped, ` +
          `${String(recovered.uncertainTasks)} task(s) marked uncertain\n`,
      );
    }
    if (recovered.unsettledEffects > 0) {
      process.stderr.write(`${String(recovered.unsettledEffects)} effect(s) on this node still need reconciling\n`);
    }
  } catch (cause) {
    // A recovery that cannot run leaves the rows for the next boot; it must not stop this one from serving.
    process.stderr.write(`could not recover unfinished work: ${cause instanceof Error ? cause.message : String(cause)}\n`);
  }

  // Tried once here rather than in the first command, and said, because it decides what runs unasked on this machine.
  const isolation = confinement();
  process.stderr.write(
    isolation.available
      ? `commands are kept inside their project folder (${isolation.mechanism})\n`
      : `commands cannot be kept inside their project folder on this machine (${isolation.gap}); Settings → Control decides whether each one is asked about\n`,
  );

  // After recovery, which is what turns an effect the previous process handed off and never heard back about into
  // `unknown`: the first pass reports those at once, and later passes report the ones this process leaves unknown.
  const effectNotices = startUnknownEffectNoticeSweep(services);

  // After recovery too, so a task the previous process left running is already called uncertain and its worktree is
  // left for it; only a finished task's leftover worktree is taken away. Not awaited: git on a slow disk must not hold
  // the node back from serving, and a sweep that fails is tried again on the next boot.
  void sweepTaskWorktrees(services, { worktreesDir: join(services.runtime.dataDir, "worktrees") })
    .then((sweep) => {
      if (sweep.removed.length + sweep.kept.length > 0) {
        process.stderr.write(
          `task worktrees left by the previous process: ${String(sweep.removed.length)} removed, ` +
            `${String(sweep.kept.length)} kept with uncommitted changes\n`,
        );
      }
    })
    .catch((cause: unknown) => {
      process.stderr.write(`could not sweep task worktrees: ${cause instanceof Error ? cause.message : String(cause)}\n`);
    });
  // Product reports the previous process stopped in the middle of sending: found by their marker, never sent again.
  void reconcileFeedbackAtStart(services)
    .then((swept) => {
      if (swept.checked > 0) process.stderr.write(`product reports left unsettled: ${String(swept.checked)} checked, ${String(swept.announced)} reported\n`);
    })
    .catch((cause: unknown) => {
      process.stderr.write(`could not check unsettled product reports: ${cause instanceof Error ? cause.message : String(cause)}\n`);
    });

  // Photo edits the previous process left without an outcome: asked about by the service's own id, never sent again.
  try {
    const edits = resumeImageEditsAtStart(services);
    if (edits.asked + edits.unknown > 0) {
      process.stderr.write(`photo edits left unsettled: ${String(edits.asked)} being asked about, ${String(edits.unknown)} with an unknown outcome\n`);
    }
  } catch (cause) {
    process.stderr.write(`could not look into unsettled photo edits: ${cause instanceof Error ? cause.message : String(cause)}\n`);
  }

  // What ships with the app is installed before anyone can ask for it, so the library offers it from the first page.
  for (const line of bundledReportLines(await syncBundledPackages(packageInstallDepsOf(services)))) {
    process.stderr.write(`${line}\n`);
  }

  // After recovery, so a task an automation started before the node stopped is already called uncertain rather than
  // started a second time; the first tick also picks up signals and runs the previous process recorded.
  services.automation?.kick();

  const server = createNodeServer({
    services,
    origin: `http://${options.host}:${options.port}`,
  });

  /*
   * The voice socket, attached to the same server as the command gateway.
   *
   * One origin and one token rather than a second service for a browser to discover. What is wired here is the
   * whole attachment: the credential read, the scripted provider when the gate is on, every answer that goes
   * through the same function its click goes through, and the startup line that says which provider this is.
   */
  const voiceFixture = fixtureGates.voice;
  const fixtureVoice = voiceFixture ? fixtures?.createVoiceFixture() : undefined;
  const voice = attachNodeVoice({
    server,
    services,
    fixtureVoice,
    env: process.env,
  });

  // The terminal socket, on the same server and behind the same token, for the same reason as the voice socket.
  const terminalGateway = attachTerminalGateway({
    server,
    access: services,
    terminals: services.terminals,
    piSessions: services.piSessions,
  });

  // The gateway over one WebSocket for third-party apps and AI tools, on the same server and behind the same token.
  const apiSocket = attachApiSocket({ server, services });

  /**
   * A port that is already taken, reported plainly.
   *
   * Node's default is an unhandled `'error'` event: twenty lines of stack trace and no
   * statement of the problem or what to do about it. This is the failure an operator of a
   * local node meets most often — a second node, or one left over from last time — so it is
   * worth four lines of plain language rather than a stack trace to interpret.
   */
  server.on("error", (cause: NodeJS.ErrnoException) => {
    if (cause.code === "EADDRINUSE" && options.socket !== undefined) {
      process.stderr.write(
        `Another node is already listening on ${options.socket}.\n` +
          "Two nodes on one socket would be one node answering for the other's identity. Stop it, or start" +
          " this one on a different path with --socket <path>.\n",
      );
      process.exit(1);
    }
    if (cause.code === "EADDRINUSE") {
      process.stderr.write(
        `Port ${options.port} on ${options.host} is already in use.\n` +
          "Another node is probably running. Stop it, or start this one on a different port with" +
          ` --port <number>.\n`,
      );
      process.exit(1);
    }
    process.stderr.write(
      options.socket === undefined
        ? `The node could not listen on ${options.host}:${options.port}: ${cause.message}\n`
        : `The node could not listen on ${options.socket}: ${cause.message}\n`,
    );
    process.exit(1);
  });

  /*
   * A failure nobody caught is written down rather than fatal, and this is the one that was actually killing the node.
   *
   * The evidence was narrow: a full browser suite saw the process disappear partway through and every request after it
   * fail with "connection refused", while a guard on unhandled *rejections* caught nothing at all. No rejection means
   * an exception - a thrown error on a path nobody wrapped, most likely a child process reporting a failure of its own
   * - and Node's default for that is also to exit.
   *
   * A node that exits takes every connected client with it, which is strictly worse than a line of stderr. The node's
   * job is to stay up and answer; a bad turn should end that turn, not every conversation at once.
   */
  const noteFailure = (what: string, reason: unknown): void => {
    process.stderr.write(
      `${what} (the node stays up): ${reason instanceof Error ? reason.message : String(reason)}\n`,
    );
  };
  process.on("unhandledRejection", (reason) => noteFailure("unhandled rejection", reason));
  process.on("uncaughtException", (error) => noteFailure("uncaught exception", error));

  const reportListening = (): void => {
    /*
     * Publish what this node can do, at boot rather than at the first turn.
     *
     * The tools are built on demand for a turn, and that is the right time for a turn. It is the wrong time for the
     * Tools tab, which asks the question before anything has been sent: publishing only inside the lazy builder meant
     * the answer was "none" exactly when somebody looked, which is what a probe against a running node showed.
     *
     * Built from the same wirings the turn uses, and without the folder-resolution refinement, which changes how
     * run_command picks a folder rather than whether it exists.
     */
    const bootCommand = wiring.command.deps;
    if (modelTurn?.publishTools !== undefined) {
      modelTurn.publishTools();
    } else if (bootCommand !== undefined) {
      // No model: only what the node itself can run.
      registerNodeTools(
        createNodeTools({
          search: services.search,
          projects: services.projects,
          command: bootCommand,
          terminals: { registry: services.terminals, newId: services.conductor.newId },
          work: {},
        }).map(
          (tool) => ({ name: tool.name, label: tool.label, description: tool.description }),
        ),
      );
    }
    process.stderr.write(
      options.socket === undefined
        ? `clarkcant node "${services.runtime.identity.label}" listening on http://${options.host}:${options.port}\n`
        : `clarkcant node "${services.runtime.identity.label}" listening on unix socket ${options.socket} (owner-only)\n`,
    );
    process.stderr.write(`node id: ${services.runtime.identity.nodeId}\n`);
    process.stderr.write(`data dir: ${services.runtime.dataDir}\n`);
    /*
     * Whether this machine can build the image, said at boot rather than left to be discovered when
     * somebody tries. A node that cannot build it is still a node; it just cannot be deployed that way here.
     */
    const engine = detectContainerEngine();
    process.stderr.write(
      engine.available
        ? `container engine: ${engine.engine} ${engine.version} — the OCI image can be built on this machine\n`
        : `container engine: none (${engine.reason}) — the OCI image cannot be built here: ${engine.detail}\n`,
    );
    process.stderr.write("commands require the bearer token stored in the node's identity.json\n");
    if (bind.note !== undefined) process.stderr.write(`${bind.note}\n`);
    process.stderr.write(
      servesWebApp()
        ? `browser access: for a single-use sign-in link, run in another terminal: ${signInCommand({ ...options, dataDir: services.runtime.dataDir })}\n`
        : "browser access: no web build was found, so this node has no page to open (build apps/web, or set CC_WEB_DIST)\n",
    );
  };

  /*
   * A socket path, when one was asked for, and a port otherwise.
   *
   * The stale-file handling and the owner-only mode live in `unix-socket.ts`, because both are about the
   * file rather than the server: `listen` refuses a path left behind by a crash, and a socket created
   * with a permissive umask is connectable by every process on the host.
   */
  if (options.socket !== undefined) {
    void prepareSocketPath(options.socket).then((prepared) => {
      if (!prepared.ok) {
        process.stderr.write(`${prepared.reason}\n`);
        process.exit(1);
      }
      if (prepared.removedStaleFile) {
        process.stderr.write(
          `removed the socket file at ${options.socket} left by a node that did not shut down\n`,
        );
      }
      listenOnUnixSocket(server, {
        path: options.socket as string,
        onListening: reportListening,
        onError: (cause) => {
          process.stderr.write(`The node could not listen on ${options.socket}: ${cause.message}\n`);
          process.exit(1);
        },
      });
    });
  } else {
    server.listen(options.port, options.host, reportListening);
  }

  /*
   * Closing the node: stop what it started, then let go of what it holds.
   *
   * Everything this process started goes first — commands, task workers, shells, background runs — through the same
   * stop a person uses, so a shutdown can never leave behind what a stop would have ended. Background runs are
   * marked interrupted rather than stopped, and say nothing in their conversation: the next boot reports them once,
   * with what it did about them. Then, once the stopped tasks have tidied up, the sessions, the sockets and the database.
   *
   * Bounded, because a shutdown that waits on something that is not listening is a node that will not close: past
   * the grace the process exits anyway, and whatever is left is the next boot's to find in the journal. A second
   * signal exits at once.
   */
  const SHUTDOWN_GRACE_MS = 5_000;
  /** Kept back from waiting on stopped tasks, for the steps that make the exit clean: sessions, tokens, sockets, the database. */
  const CLOSE_RESERVE_MS = 1_000;
  let closing = false;
  // An exit before a stop's grace has run out would skip its SIGKILL, since no timer fires after exit: taken now.
  const killChildrenNow = (): void => {
    dashboard?.stopDashboardReviewNow();
    killRunningCommandsNow();
    services.taskDispatch?.killAllNow();
  };
  const shutdown = (signal: string): void => {
    if (closing) {
      process.stderr.write(`received ${signal} again; exiting now\n`);
      killChildrenNow();
      process.exit(1);
    }
    closing = true;
    process.stderr.write(`received ${signal}; closing the node\n`);
    const closeBy = Date.now() + SHUTDOWN_GRACE_MS;
    // Nothing new starts in a node that is closing: it would outlive the process that has to stop it.
    refuseNewCommands();
    services.taskDispatch?.close();
    const hardStop = setTimeout(() => {
      process.stderr.write(`the node did not close within ${String(SHUTDOWN_GRACE_MS)} ms; exiting anyway\n`);
      killChildrenNow();
      process.exit(1);
    }, SHUTDOWN_GRACE_MS);
    hardStop.unref();
    leaseSweeper.stop();
    runtimeHandles.stopUpdateChecks();
    // Started now and awaited before the database closes: a snapshot a session is removing finishes, within its bound.
    // Handled here, as it is made: it is awaited only after the steps below, and a rejection must not go unhandled until then.
    const widgetDevClosed = runtimeHandles.closeWidgetDev().catch((cause: unknown) => {
      process.stderr.write(`widget dev sessions did not close cleanly: ${cause instanceof Error ? cause.message : String(cause)}\n`);
    });
    services.expirySweep?.stop();
    services.artifactSweep?.stop();
    services.memoryLearning?.close();
    effectNotices.stop();
    services.automation?.stop();
    // Started now and awaited before the database closes: a channel turn still finishing writes as it does.
    const channelsStopped = services.channels?.stop(1_500);
    services.peerDelivery?.stop();
    void (async () => {
      try {
        const stopped = await performEmergencyStop({
          db: services.runtime.db,
          ownerPrincipalId: services.runtime.identity.ownerPrincipalId,
          nodeId: services.runtime.identity.nodeId,
          newId: services.conductor.newId,
          turnControl: services.turnControl,
          taskDispatch: services.taskDispatch,
          terminals: services.terminals,
          services: services.serviceHost,
          work: work.supervisor,
          reason: "shutdown",
        });
        if (dashboard && !await dashboard.drainDashboardReview(1_800)) dashboard.stopDashboardReviewNow();
        await work.supervisor.drain(1_500);
        // After the drain, which left unfinished Durable work unfinished: this only lets go of its storage.
        await services.durablePilot?.close().catch(() => undefined);
        // A child given SIGTERM gets its grace before the group is killed; exiting first would skip the second step.
        if (stopped.commands + stopped.tasks + stopped.jobs > 0) {
          await new Promise((resolve) => setTimeout(resolve, STOP_GRACE_MS + 100));
        }
        // A stopped task still tidies up after its worker ends (its browser, its lease, its worktrees) and writes as it
        // does, so the database stays open while it does — for what is left before the hard stop, less the time kept
        // for the steps below. A task still tidying up past that is cut off when the process exits: a lease it did not
        // release expires on its time-to-live, and the next boot's worktree sweep removes its worktree once the task has
        // settled and holds nothing uncommitted.
        const dispatch = services.taskDispatch;
        if (dispatch !== undefined) {
          const budget = shutdownStepBudget({ deadline: closeBy, now: Date.now(), reserveMs: CLOSE_RESERVE_MS });
          if (!(await dispatch.drain(budget))) {
            process.stderr.write(`stopped tasks were still tidying up after ${String(budget)} ms; closing anyway\n`);
          }
        }
        if (channelsStopped !== undefined && !(await channelsStopped)) {
          process.stderr.write("channel turns were still running at shutdown; closing anyway\n");
        }
        await widgetDevClosed;
        // Stopped above. What it still writes is that it was stopped, so it has to end before the database closes.
        await services.memoryLearning?.settled();
        await modelTurn?.dispose();
        // Every browser token still held is withdrawn where its provider allows, rather than left to lapse.
        await services.browserTokens?.close();
        await voice.close();
        await terminalGateway.close();
        await apiSocket.close();
      } catch (cause) {
        process.stderr.write(`while closing: ${cause instanceof Error ? cause.message : String(cause)}\n`);
      }
      // An event stream never ends on its own, and `close` waits for every open request.
      closeNodeEvents(services);
      server.close(() => {
        services.runtime.close();
        process.exit(0);
      });
      // Idle keep-alive connections would otherwise hold `close` open until they time out.
      server.closeIdleConnections();
    })();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

await main();
