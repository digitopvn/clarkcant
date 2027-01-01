import { chromium, defineConfig, devices } from "@playwright/test";
import { statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

import { ensureLocalTls } from "./apps/runtime/src/test-support/media-fixtures.ts";
import { chromiumTestArgs } from "./tools/chromium-test-args.ts";

/**
 * End-to-end configuration.
 *
 * Two servers are started: the headless node, and a production build of the web client
 * served from `vite preview`. The build is used rather than the dev server on purpose —
 * "it works in dev" is a weaker claim than "the artifact a user would receive works".
 *
 * The node's data directory is fixed so the test can read the bearer token the node
 * generates, which is the only way in.
 */
const DATA_DIR = ".data/e2e";
/**
 * Dedicated ports for this suite.
 *
 * They are deliberately not the ports a developer runs the app on. Sharing them meant the
 * only way to run the browser suite was to stop the dev servers first, and reusing whatever
 * happened to answer on the port was worse: Playwright will happily adopt a server pointed at
 * a different data directory, so the suite ran against the dev node and failed on a missing
 * identity file — which reads like a test bug rather than the wrong server. Override with
 * `CC_E2E_NODE_PORT` and `CC_E2E_WEB_PORT` when those ports are taken.
 */
const NODE_PORT = Number(process.env.CC_E2E_NODE_PORT ?? 8876);
const WEB_PORT = Number(process.env.CC_E2E_WEB_PORT ?? 4273);
/**
 * A local stand-in for the public npm registry (`apps/runtime/src/test-support/npm-fixture-registry.ts`), so the
 * "install a remote npm package" journey never leaves the machine. Fixed like the other two ports: the runtime
 * node needs this server's URL in its own `env` (`CC_NPM_REGISTRY_URL` below) before either process starts.
 */
const NPM_REGISTRY_PORT = Number(process.env.CC_E2E_NPM_REGISTRY_PORT ?? 8878);
/**
 * The audio journey's https origin (`apps/web/e2e/audio-document.spec.ts` serves it on loopback). The node is started
 * with this origin in its media policy and with the origin's certificate trusted, so the fetch it makes is the real one:
 * TLS, the policy check and the bounded read. The certificate is made here, before any server starts, because a node
 * reads `NODE_EXTRA_CA_CERTS` only when it starts; it is kept outside the wiped data directory and never committed.
 */
const MEDIA_PORT = Number(process.env.CC_E2E_MEDIA_PORT ?? 8884);
const MEDIA_TLS = ensureLocalTls(join(process.cwd(), ".data", "e2e-media-tls"));
const LIVE_PROVIDER = process.env.CC_LIVE_PROVIDER_TEST === "1";
const VOICE_WAV = LIVE_PROVIDER ? process.env.CC_LIVE_VOICE_WAV?.trim() : undefined;
if (VOICE_WAV && process.env.CC_LIVE_PROVIDER !== "1") {
  throw new Error("Set CC_LIVE_PROVIDER=1 to allow sending the selected microphone recording to the live provider.");
}
if (VOICE_WAV && (!isAbsolute(VOICE_WAV) || !/\.wav$/i.test(VOICE_WAV) || !statSync(VOICE_WAV, { throwIfNoEntry: false })?.isFile())) {
  throw new Error("CC_LIVE_VOICE_WAV must be an absolute path to an existing WAV file.");
}
// A recording uses Live transcription unless this run explicitly requests the dedicated
// recognizer. Never inherit the node's regular choice from the shell or a local .env.
const WAV_RECOGNIZER = process.env.CC_LIVE_VOICE_RECOGNIZER?.trim() ?? "";
if (VOICE_WAV && WAV_RECOGNIZER && !["gemini-transcribe", "gemini-transcribe-live-1"].includes(WAV_RECOGNIZER)) {
  throw new Error("CC_LIVE_VOICE_RECOGNIZER must be gemini-transcribe, gemini-transcribe-live-1 or unset.");
}
const NODE_ENV_FILE_FLAG = LIVE_PROVIDER && !VOICE_WAV ? "" : " --no-env-file";
// Failure reports can include the whole conversation as an accessibility snapshot.
if (LIVE_PROVIDER) process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";

// Published so a test can point the client at the node this run started, rather than at the
// default the client would otherwise assume.
process.env.CC_E2E_NODE_PORT = String(NODE_PORT);
process.env.CC_E2E_WEB_PORT = String(WEB_PORT);
process.env.CC_E2E_MEDIA_PORT = String(MEDIA_PORT);
process.env.CC_E2E_MEDIA_CERT = MEDIA_TLS.certPath;
process.env.CC_E2E_MEDIA_KEY = MEDIA_TLS.keyPath;

/**
 * `CC_E2E_LAYOUT=stage` runs the parity journeys against the stage layout instead of the classic one: the ones that read,
 * write, speak or work in the conversation, which the two layouts draw differently. It is run by hand, not by CI: a
 * second pass over those 28 files, about twenty minutes on one worker. `stage-*.spec.ts` are not in it, since they
 * choose their own layout in the ordinary run and put the shared node back to classic.
 */
const STAGE_RUN = process.env.CC_E2E_LAYOUT === "stage";
const STAGE_JOURNEYS = `**/{${[
  "action-widget", "approval", "attachments", "background-work", "canvas", "canvas-pointing", "composer-command-chips",
  "first-success", "inbox", "install-approval", "interaction-state", "j1", "lazy-attachments", "lens", "long-conversation",
  "model-picker", "onboarding", "question", "question-voice", "saved-tools", "slash-commands", "status-cards",
  "suggestions", "terminal", "turn-stop", "voice", "widget", "widget-library",
].join(",")}}.spec.ts`;

export default defineConfig({
  testDir: "./apps/web/e2e",
  ...(STAGE_RUN ? { globalSetup: "./apps/web/e2e/choose-stage-layout.ts", testMatch: STAGE_JOURNEYS } : {}),
  // A supplied recording must never become the microphone of an unrelated test.
  ...(VOICE_WAV ? { testMatch: "**/voice-live-provider.spec.ts" } : {}),
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    /*
     * Every test starts as somebody who has already been through the first-run screen.
     *
     * That screen has its own test, which clears this state; the rest of the suite is about what the interface does
     * afterwards, and making each of them walk through it again would be a line of noise in eight spec files instead
     * of one here.
     */
    storageState: {
      cookies: [],
      origins: [{ origin: `http://127.0.0.1:${WEB_PORT}`, localStorage: [{ name: "cc_onboarded", value: "1" }] }],
    },
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: {
          // A synthetic microphone and an auto-accepted permission prompt. Without these the voice
          // spec cannot run at all in CI, and a voice feature verified only by hand is a voice
          // feature verified only when someone remembers to.
          // On Windows, also Playwright's own disabled features plus Chromium's local-port randomization, whose
          // collisions fail loopback connects with ERR_NO_BUFFER_SPACE (tools/chromium-test-args.ts).
          args: [
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream",
            ...(VOICE_WAV ? [`--use-file-for-fake-audio-capture=${VOICE_WAV}%noloop`] : []),
            ...(await chromiumTestArgs(chromium)),
          ],
        },
      },
    },
  ],
  webServer: [
    {
      // `CC_VOICE_FIXTURE` loads a scripted voice provider, so the browser-to-node path is exercised
      // for real without a provider account and without spending quota on every run. The adapter
      // that talks to the real provider is covered by unit tests instead, which is the only way
      // those two things can both be true.
      // `CC_MODEL_FIXTURE` replaces the model turn with a scripted one that composes a real surface
      // through the production pipeline. Two reasons it is set here rather than per-test: a composed
      // surface can only be produced by a turn, so without it the browser path that renders one could
      // never be exercised in CI; and a checked-out `.env` with provider keys in it must not turn
      // every local e2e run into a paid provider call.
      // `CC_SESSION_FIXTURE` answers a project-session request without spawning a worker. Starting
      // one for real needs a provider, takes far longer than a browser assertion should, and would
      // leave a session behind on whatever machine ran the suite.
      //
      // Passed through `env` rather than as a `VAR=value` prefix on the command. The prefix is shell
      // syntax, and this command is run by whatever shell the platform's test runner uses: on Windows
      // that is cmd.exe, which reads `CC_VOICE_FIXTURE=1` as a program name and refuses to start the
      // server at all. The suite was unrunnable there, which is a worse failure than a failing test —
      // it looks like an infrastructure problem and so nobody reads it as a missing verification.
      // The data directory is wiped before the node starts, so the suite means the same thing on every run.
      // It is not housekeeping: several specs assert an exact set of records (a node that has exactly one credential,
      // a transcript with exactly one card), and a data directory kept from a previous run makes those assertions false
      // for a reason that has nothing to do with the code — a failure that reads like a regression and is not one.
      // A fresh directory is also what a first run looks like, which is the state these specs are written about.
      command: `node -e "require('node:fs').rmSync('${DATA_DIR}',{recursive:true,force:true})" && node apps/runtime/src/main.ts --data-dir ${DATA_DIR} --port ${NODE_PORT} --label e2e-node${NODE_ENV_FILE_FLAG}`,
      env: {
        // For live-provider tests: if CC_LIVE_PROVIDER_TEST is set, disable fixtures so the real provider is used.
        // Otherwise, use fixtures for predictable testing.
        ...(LIVE_PROVIDER
          ? {
              // The audio journey cannot inject a finished sentence, even by accident.
              CC_LIVE_PROVIDER_TEST: VOICE_WAV ? "0" : "1",
              CC_VOICE_FIXTURE: "0",
              CC_MODEL_FIXTURE: "0",
              ...(VOICE_WAV ? { CC_VOICE_RECOGNIZER: WAV_RECOGNIZER } : {}),
            }
          : {
              CC_VOICE_FIXTURE: "1",
              CC_MODEL_FIXTURE: "1",
              CC_SESSION_FIXTURE: "1",
              /*
               * `CC_FRAME_GRANT_FIXTURE` lets a spec shorten the lifetime of the frame URLs minted next, so a frame whose
               * URL has lapsed can be exercised in seconds instead of five minutes. It can only shorten the lifetime,
               * and the node answers 404 on its route when started without it.
               */
              CC_FRAME_GRANT_FIXTURE: "1",
              /*
               * `CC_BROWSER_TOKEN_FIXTURE` registers two in-process browser-token providers — one that mints scoped,
               * revocable tokens and one that cannot scope — and a route that hands back what was minted, so the token
               * journey can search the page and the node for a value it knows. Random values, no provider account; the
               * node answers 404 on that route when started without it.
               */
              CC_BROWSER_TOKEN_FIXTURE: "1",
              /*
               * `CC_UPDATE_CHECK_FIXTURE` adds a route that runs the package update check once, when the update journey
               * has installed a version and wants the notice for the next one. A fixture node never runs the periodic
               * check, and the node answers 404 on that route when started without it.
               */
              CC_UPDATE_CHECK_FIXTURE: "1",
              /*
               * `CC_GITHUB_FIXTURE` files product reports (`/report`, the Feedback Composer) to an in-process GitHub, so
               * the report journey never reaches the real repository and needs no token.
               */
              CC_GITHUB_FIXTURE: "1",
              /*
               * Every variable `apps/runtime/src/readiness.ts` counts as a configured credential, blanked. Playwright
               * starts this node with the developer's shell environment underneath `env`, so a provider key exported
               * locally made the node report a credential CI's node does not have, and the credentials specs failed
               * on one machine and passed on the other. A blank value is what readiness treats as not configured.
               */
              GEMINI_API_KEY: "",
              TYPESAFE_API_KEY: "",
              OPENROUTER_API_KEY: "",
              /*
               * The decision provider's environment, blanked for the same reason: the decision provider journey asserts
               * what the card says on a node that follows an environment naming no provider, no account id and no token.
               * `CLARKCANT_JEV_ENABLED` is left alone, because a blank value there reads as switched off.
               */
              CLOUDFLARE_API_TOKEN: "",
              CLOUDFLARE_ACCOUNT_ID: "",
              CLARKCANT_DECISION_PROVIDER: "",
              CLARKCANT_DECISION_MODEL: "",
              CLARKCANT_JEV_LOCAL_ONLY: "",
            }),
        /*
         * A directory the install journey can resolve against. Without one the route refuses with NO_DIRECTORY, which
         * is the honest answer for a node nobody configured — but it would mean the only install journey a browser
         * could ever walk is the refusal.
         */
        CC_DIRECTORY_INDEX: join(process.cwd(), "apps", "web", "e2e", "fixtures", "directory.json"),
        // The journeys read only that fixture: a browser suite must not depend on, or reach, the live Marketplace.
        CC_OFFICIAL_MARKETPLACE: "off",
        /*
         * The fake providers the egress and image-generator journeys reach listen on loopback (`127.0.0.1:8879` and
         * `127.0.0.1:8881`). A node refuses loopback,
         * private and link-local egress origins unless it is started with this setting; a manifest cannot turn it on.
         */
        CC_EGRESS_ALLOW_PRIVATE_NETWORK: "1",
        /*
         * Where the app — and therefore the widget runtime bundle — is served from. A widget document is served by
         * the node but its runtime comes from the app, and the two are different origins in this suite. Without
         * this the injected bootstrap points at the node, where nothing serves that file.
         */
        CC_APP_ORIGIN: `http://127.0.0.1:${WEB_PORT}`,
        /*
         * Where the node may read the widget runtime bundle from. In production the node is deployed with the app it
         * serves; here the suite has just built it, and the frame imports that file from the node so the request is
         * same-origin for an opaque-origin document.
         */
        CC_WEB_DIST: join(process.cwd(), "apps", "web", "dist"),
        /*
         * Points the "install a remote npm package" journey at the local fixture registry below instead of the
         * public npm registry, which is unreachable from a sandboxed CI runner and does not have this fixture's
         * package. Without this the runtime falls back to its own default (the real registry) and the suite's
         * outcome depends on the network.
         */
        CC_NPM_REGISTRY_URL: `http://127.0.0.1:${NPM_REGISTRY_PORT}`,
        /*
         * The one origin the audio journey may fetch from, and its certificate. The origin is written as an address, so
         * the media policy's private-address rule lets the node reach it; a name that resolved to loopback would be refused.
         */
        CC_MEDIA_ORIGINS: `https://127.0.0.1:${MEDIA_PORT}`,
        NODE_EXTRA_CA_CERTS: MEDIA_TLS.certPath,
      },
      url: `http://127.0.0.1:${NODE_PORT}/health`,
      reuseExistingServer: false,
      stdout: "pipe",
    },
    {
      // Starts before the runtime node needs it (Playwright starts every `webServer` entry in parallel and
      // waits on each `url`), serving the one npm package the install-journey fixtures reference
      // (`com.acme.dashboard`) from a real tarball built at boot from `apps/web/e2e/fixtures/dashboard-widget`.
      command: `node apps/runtime/src/test-support/npm-fixture-registry.ts`,
      env: { CC_NPM_FIXTURE_REGISTRY_PORT: String(NPM_REGISTRY_PORT) },
      url: `http://127.0.0.1:${NPM_REGISTRY_PORT}/com.acme.dashboard`,
      reuseExistingServer: false,
      stdout: "pipe",
    },
    {
      // `corepack pnpm` rather than `pnpm`: the workspace pins pnpm 12 through `packageManager`, and a
      // globally installed older pnpm tries to switch to it and fails when its own managed copy is not
      // present. Going through Corepack asks for the pinned version directly.
      command: `corepack pnpm --filter @clarkcant/app-web run build && corepack pnpm --filter @clarkcant/app-web exec vite preview --port ${WEB_PORT} --strictPort --host 127.0.0.1`,
      url: `http://127.0.0.1:${WEB_PORT}`,
      reuseExistingServer: false,
      timeout: 180_000,
      stdout: "pipe",
    },
  ],
});
