#!/usr/bin/env node
/**
 * Interactive onboarding for a ClarkCant node.
 *
 * One script for macOS, Linux and Windows: it runs on the same Node the runtime needs, so there is
 * nothing else to install before it can speak. It checks the machine, asks the few questions a node
 * actually needs answered (how to run it, which model answers, where its data lives), writes `.env`,
 * installs dependencies and prints the exact command that starts the node.
 *
 * Two properties matter more than the prompts:
 *
 * - A value the operator already put in `.env` is kept unless they type a replacement, and the file's
 *   comments and unrelated lines survive. Onboarding twice must not undo configuration.
 * - A secret is never echoed back: not while typed, not in the summary, not in a log line. The summary
 *   says whether a key is set, which is all anyone reading the screen needs.
 *
 * Non-interactive use (CI, a VPS bootstrap) passes `--yes` with flags; see `--help`.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { stdin, stdout, platform, versions, argv, exit } from "node:process";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MIN_NODE = [22, 19, 0];

/** Providers the onboarding offers, and the variable that holds each one's key. */
export const PROVIDERS = [
  { id: "deepseek", label: "DeepSeek", keyVar: "DEEPSEEK_API_KEY", defaultModel: "deepseek-flash" },
  { id: "google", label: "Google Gemini", keyVar: "GEMINI_API_KEY", defaultModel: "" },
  { id: "openai", label: "OpenAI", keyVar: "OPENAI_API_KEY", defaultModel: "" },
  { id: "openrouter", label: "OpenRouter", keyVar: "OPENROUTER_API_KEY", defaultModel: "" },
  { id: "none", label: "No model for now (scripted recipes and installed capabilities only)", keyVar: "", defaultModel: "" },
];

/** `a.b.c` compared against a minimum, as numbers rather than strings. */
export function meetsVersion(version, minimum) {
  const parts = version.replace(/^v/, "").split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let index = 0; index < minimum.length; index += 1) {
    const have = parts[index] ?? 0;
    if (have !== minimum[index]) return have > minimum[index];
  }
  return true;
}

/**
 * Set variables in `.env` content without disturbing anything else in it.
 *
 * A line that assigns the name (commented-out or not) is replaced in place, so the value lands under the
 * comment that explains it; a name the file never mentions is appended. `undefined` leaves a name alone.
 */
export function upsertEnv(content, values) {
  const lines = content.split(/\r?\n/);
  const pending = new Map(Object.entries(values).filter(([, value]) => value !== undefined));
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^\s*#?\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(lines[index] ?? "");
    const name = match?.[1];
    if (name === undefined || !pending.has(name)) continue;
    // A commented line is only taken over when no live assignment of the same name follows.
    const isComment = /^\s*#/.test(lines[index] ?? "");
    if (isComment && lines.slice(index + 1).some((line) => new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`).test(line))) continue;
    lines[index] = `${name}=${quoteEnv(pending.get(name))}`;
    pending.delete(name);
  }
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  for (const [name, value] of pending) lines.push(`${name}=${quoteEnv(value)}`);
  return `${lines.join("\n")}\n`;
}

/**
 * Quote a value so the runtime's `.env` parser and Docker Compose's read the same bytes.
 *
 * Neither unescapes the same way, so nothing is escaped: a value that needs quoting is single-quoted, which both
 * parsers take literally (Compose does not expand `$` inside single quotes), and a value that cannot be written
 * that way is refused rather than silently changed.
 */
export function quoteEnv(value) {
  if (/[\r\n]/.test(value)) throw new Error("A value cannot span lines");
  if (!/[\s#"'$\\]/.test(value)) return value;
  if (value.includes("'")) throw new Error("A value that needs quoting cannot also contain a single quote");
  return `'${value}'`;
}

/** Plain identifiers (label, model, domain) are checked where they are typed, so the error names the field. */
export function checkPlain(name, value) {
  if (/["'$\\\r\n`]/.test(value)) throw new Error(`${name} cannot contain quotes, backslashes, backticks or $`);
  return value;
}

/** Live (uncommented, non-empty) values in `.env` content. */
export function readEnv(content) {
  const values = {};
  for (const line of content.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (match === null) continue;
    let value = match[2] ?? "";
    const quoted = /^(["'])(.*)\1$/.exec(value);
    if (quoted?.[2] !== undefined) value = quoted[2];
    if (value !== "" && !value.startsWith("#")) values[match[1]] = value;
  }
  return values;
}

export function parseFlags(args) {
  const flags = { yes: false, dryRun: false, skipInstall: false, help: false };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const next = () => {
      const value = args[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`${arg} needs a value`);
      index += 1;
      return value;
    };
    if (arg === "--yes" || arg === "-y") flags.yes = true;
    else if (arg === "--dry-run") flags.dryRun = true;
    else if (arg === "--skip-install") flags.skipInstall = true;
    else if (arg === "--help" || arg === "-h") flags.help = true;
    else if (arg === "--mode") flags.mode = next();
    else if (arg === "--provider") flags.provider = next();
    else if (arg === "--model") flags.model = next();
    else if (arg === "--data-dir") flags.dataDir = next();
    else if (arg === "--label") flags.label = next();
    else if (arg === "--port") flags.port = next();
    else if (arg === "--domain") flags.domain = next();
    else throw new Error(`Unknown option: ${arg}`);
  }
  if (flags.mode !== undefined && !["local", "docker", "docker-public"].includes(flags.mode)) {
    throw new Error(`--mode must be local, docker or docker-public, not ${flags.mode}`);
  }
  if (flags.provider !== undefined && !PROVIDERS.some((provider) => provider.id === flags.provider)) {
    throw new Error(`--provider must be one of ${PROVIDERS.map((provider) => provider.id).join(", ")}`);
  }
  return flags;
}

const HELP = `ClarkCant onboarding

Usage: node tools/setup.mjs [options]

  --mode <local|docker|docker-public>  how the node runs (default: local)
  --provider <id>                      deepseek, google, openai, openrouter or none
  --model <id>                         model id for the provider
  --data-dir <path>                    where identity, database and blobs live (local mode)
  --label <name>                       the node's display label
  --port <n>                           gateway port (default 8765)
  --domain <host>                      public hostname for docker-public (TLS via Caddy)
  --skip-install                       do not run pnpm install / docker compose build
  --dry-run                            show what would change, write nothing
  -y, --yes                            accept defaults; never prompt

A provider key is read from the environment variable the provider uses (for example
DEEPSEEK_API_KEY) when --yes is given, so it never has to appear on a command line.
`;

const color = (code) => (text) => (stdout.isTTY && !process.env.NO_COLOR ? `\u001b[${code}m${text}\u001b[0m` : text);
const bold = color("1");
const dim = color("2");
const green = color("32");
const yellow = color("33");
const red = color("31");

function which(command) {
  const result = spawnSync(platform === "win32" ? "where" : "which", [command], { encoding: "utf8" });
  return result.status === 0;
}

function versionOf(command, args = ["--version"]) {
  const result = spawnSync(command, args, { encoding: "utf8", shell: platform === "win32" });
  return result.status === 0 ? result.stdout.trim().split(/\r?\n/)[0] : undefined;
}

function run(command, args, options = {}) {
  process.stdout.write(dim(`$ ${command} ${args.join(" ")}\n`));
  const result = spawnSync(command, args, { cwd: ROOT, stdio: "inherit", shell: platform === "win32", ...options });
  return result.status === 0;
}

function createPrompter(flags) {
  if (flags.yes) {
    return { text: async (_q, fallback = "") => fallback, choose: async (_q, options, index = 0) => options[index], confirm: async (_q, fallback = true) => fallback, secret: async () => "", close() {} };
  }
  /*
   * Lines are queued rather than awaited with `rl.question`, so answers piped in all at once (a script, a
   * test) are consumed one per prompt instead of being dropped while the next prompt is not yet asked.
   */
  const rl = createInterface({ input: stdin, output: stdout, terminal: stdin.isTTY });
  const queued = [];
  const waiting = [];
  let closed = false;
  rl.on("line", (line) => (waiting.length > 0 ? waiting.shift()(line) : queued.push(line)));
  rl.on("close", () => {
    closed = true;
    for (const resolveLine of waiting.splice(0)) resolveLine(undefined);
  });
  const line = async (prompt) => {
    stdout.write(prompt);
    const answer = queued.length > 0 ? queued.shift() : closed ? undefined : await new Promise((resolveLine) => waiting.push(resolveLine));
    if (answer === undefined) throw new Error("Input ended before setup finished. Nothing was written.");
    if (!stdin.isTTY) stdout.write("\n");
    return answer.trim();
  };
  return {
    async text(question, fallback = "") {
      const answer = await line(`${question}${fallback ? dim(` [${fallback}]`) : ""}: `);
      return answer === "" ? fallback : answer;
    },
    async choose(question, options, fallbackIndex = 0) {
      if (question) stdout.write(`${question}\n`);
      options.forEach((option, index) => stdout.write(`  ${index + 1}) ${option.label}\n`));
      for (;;) {
        const answer = await line(`Choose 1-${options.length}${dim(` [${fallbackIndex + 1}]`)}: `);
        if (answer === "") return options[fallbackIndex];
        const index = Number.parseInt(answer, 10) - 1;
        if (options[index] !== undefined) return options[index];
        stdout.write(yellow("  Not one of the choices; try again.\n"));
      }
    },
    async confirm(question, fallback = true) {
      const answer = (await line(`${question} ${dim(fallback ? "[Y/n]" : "[y/N]")}: `)).toLowerCase();
      return answer === "" ? fallback : answer.startsWith("y");
    },
    /** A secret: typed characters are not echoed, and an empty answer keeps what is there. */
    async secret(question) {
      if (!stdin.isTTY) return line(`${question}: `);
      // Readline would echo each key, so the terminal is read raw and nothing typed is written back.
      // Readline's own key listener is detached for the duration, or it would buffer the secret as the next line.
      const keyListeners = stdin.listeners("keypress");
      for (const listener of keyListeners) stdin.off("keypress", listener);
      stdout.write(`${question}: `);
      stdin.setRawMode(true);
      stdin.resume();
      try {
        return await new Promise((resolveSecret, rejectSecret) => {
          let value = "";
          const onData = (chunk) => {
            for (const char of chunk.toString("utf8")) {
              if (char === "\r" || char === "\n") {
                stdin.off("data", onData);
                return resolveSecret(value.trim());
              }
              if (char === "\u0003") {
                stdin.off("data", onData);
                return rejectSecret(new Error("Stopped. Nothing was written."));
              }
              if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
              else if (char >= " ") value += char;
            }
          };
          stdin.on("data", onData);
        });
      } finally {
        stdin.setRawMode(false);
        stdout.write("\n");
        for (const listener of keyListeners) stdin.on("keypress", listener);
      }
    },
    close() {
      rl.close();
    },
  };
}

function checkMachine(mode) {
  const checks = [];
  checks.push({
    name: "Node.js",
    ok: meetsVersion(versions.node, MIN_NODE),
    detail: `v${versions.node} (needs ${MIN_NODE.join(".")}+, 24 recommended)`,
    required: true,
  });
  const pnpm = versionOf("pnpm");
  const corepack = which("corepack");
  checks.push({
    name: "pnpm",
    ok: pnpm !== undefined || corepack,
    detail: pnpm !== undefined ? `v${pnpm}` : corepack ? "missing; Corepack can provide it" : "missing, and Corepack is not available",
    required: mode === "local",
  });
  checks.push({ name: "git", ok: which("git"), detail: versionOf("git") ?? "missing", required: false });
  const docker = versionOf("docker");
  const compose = docker === undefined ? undefined : versionOf("docker", ["compose", "version"]);
  checks.push({
    name: "Docker Compose",
    ok: compose !== undefined,
    detail: compose ?? (docker ? "docker found, the compose plugin is missing" : "missing"),
    required: mode !== "local",
  });
  return checks;
}

function printChecks(checks) {
  for (const check of checks) {
    const mark = check.ok ? green("✓") : check.required ? red("✗") : yellow("•");
    stdout.write(`  ${mark} ${check.name.padEnd(15)} ${dim(check.detail)}\n`);
  }
}

async function main() {
  let flags;
  try {
    flags = parseFlags(argv.slice(2));
  } catch (error) {
    stdout.write(`${red(error.message)}\n\n${HELP}`);
    exit(2);
  }
  if (flags.help) {
    stdout.write(HELP);
    return;
  }

  const ask = createPrompter(flags);
  try {
    stdout.write(`\n${bold("ClarkCant setup")} ${dim(`— ${platform}, repository ${ROOT}`)}\n`);
    stdout.write(dim("Nothing is written until the summary step. Ctrl+C leaves everything as it was.\n\n"));

    // Step 1: how the node runs.
    stdout.write(bold("1/5  How should this node run?\n"));
    const modes = [
      { id: "local", label: "On this machine with Node.js (development, a desktop)" },
      { id: "docker", label: "In Docker on this machine (loopback only)" },
      { id: "docker-public", label: "In Docker behind Caddy with automatic HTTPS (a VPS with a domain)" },
    ];
    const mode = flags.mode ?? (await ask.choose("", modes, 0)).id;

    // Step 2: machine check, for the mode chosen.
    stdout.write(`\n${bold("2/5  Checking this machine\n")}`);
    const checks = checkMachine(mode);
    printChecks(checks);
    const blocking = checks.filter((check) => check.required && !check.ok);
    if (blocking.length > 0) {
      stdout.write(`\n${red(`Cannot continue: ${blocking.map((check) => check.name).join(", ")} missing or too old.`)}\n`);
      stdout.write("See docs/installation.md for how to install them on this platform. Nothing was changed.\n");
      exit(1);
    }

    // Step 3: the model.
    const envPath = join(ROOT, ".env");
    const envExists = existsSync(envPath);
    const current = envExists ? readEnv(readFileSync(envPath, "utf8")) : {};
    stdout.write(`\n${bold("3/5  Which model answers conversations?\n")}`);
    if (envExists) stdout.write(dim("  An existing .env was found; its values are the defaults, and Enter keeps them.\n"));
    const currentProvider = PROVIDERS.findIndex((provider) => provider.id === current.CC_MODEL_PROVIDER);
    const provider =
      flags.provider !== undefined
        ? PROVIDERS.find((candidate) => candidate.id === flags.provider)
        : await ask.choose("", PROVIDERS, currentProvider >= 0 ? currentProvider : 0);
    const updates = {};
    if (provider.id === "none") {
      updates.CC_MODEL_PROVIDER = "";
      updates.CC_MODEL_ID = "";
    } else {
      const sameProvider = current.CC_MODEL_PROVIDER === provider.id;
      const modelDefault = flags.model ?? (sameProvider ? current.CC_MODEL_ID : undefined) ?? provider.defaultModel;
      let model = await ask.text(`  Model id for ${provider.label}`, modelDefault ?? "");
      while (model === "" && !flags.yes) {
        stdout.write(yellow("  A provider needs a model; the node will not pick one for you.\n"));
        model = await ask.text(`  Model id for ${provider.label}`);
      }
      if (model === "") throw new Error(`--provider ${provider.id} needs --model`);
      checkPlain("Model id", model);
      updates.CC_MODEL_PROVIDER = provider.id;
      updates.CC_MODEL_ID = model;
      const hasKey = current[provider.keyVar] !== undefined || process.env[provider.keyVar] !== undefined;
      const typed = await ask.secret(`  ${provider.keyVar}${hasKey ? " (Enter keeps the one already set)" : " (Enter to add it later)"}`);
      if (typed !== "") updates[provider.keyVar] = typed;
      else if (flags.yes && process.env[provider.keyVar] && !current[provider.keyVar]) updates[provider.keyVar] = process.env[provider.keyVar];
    }

    // Step 4: where the node lives.
    stdout.write(`\n${bold("4/5  Node identity and storage\n")}`);
    const label = flags.label ?? (await ask.text("  Label shown for this node", current.CLARKCANT_LABEL ?? "my clark"));
    checkPlain("Label", label);
    updates.CLARKCANT_LABEL = label;
    // Behind Caddy the node's port is never published, so there is nothing to choose.
    const port = mode === "docker-public" ? "8765" : flags.port ?? (await ask.text("  Gateway port", current.CLARKCANT_PORT ?? "8765"));
    if (!/^\d{2,5}$/.test(port) || Number(port) > 65535) throw new Error(`Port ${port} is not a TCP port`);
    if (mode !== "docker-public") updates.CLARKCANT_PORT = port;
    let dataDir;
    if (mode === "local") {
      dataDir = flags.dataDir ?? (await ask.text("  Data directory (identity, database, blobs)", defaultDataDir(current, { root: ROOT, home: homedir() })));
      updates.CLARKCANT_DATA_DIR = dataDir;
      // Where the node finds the widget runtime it serves to widget frames; Docker sets its own.
      updates.CC_WEB_DIST = join(ROOT, "apps", "web", "dist");
      // The page the node serves may always embed widget frames. This names the web dev server (`pnpm dev:web`) as
      // well, for somebody changing the interface. A value already chosen is kept.
      updates.CC_APP_ORIGIN = current.CC_APP_ORIGIN ?? "http://127.0.0.1:5173";
    }
    if (mode === "docker-public") {
      const domain = flags.domain ?? (await ask.text("  Public domain that points at this server (for HTTPS)", current.CLARKCANT_DOMAIN ?? ""));
      if (domain === "") throw new Error("docker-public needs a domain whose DNS points at this server");
      checkPlain("Domain", domain);
      updates.CLARKCANT_DOMAIN = domain;
    }

    // Step 5: summary, write, install.
    stdout.write(`\n${bold("5/5  Summary\n")}`);
    const shown = { ...current, ...updates };
    const rows = [
      ["Mode", mode],
      ["Model", provider.id === "none" ? "none (scripted only)" : `${updates.CC_MODEL_PROVIDER} / ${updates.CC_MODEL_ID}`],
      ["API key", keyStatus(provider, shown, mode)],
      ["Label", label],
      ["Port", port],
      ...(dataDir ? [["Data dir", dataDir]] : []),
      ...(updates.CLARKCANT_DOMAIN ? [["Domain", updates.CLARKCANT_DOMAIN]] : []),
      [".env", envExists ? "update in place (other lines kept)" : "create from .env.example"],
    ];
    for (const [name, value] of rows) stdout.write(`  ${name.padEnd(9)} ${value}\n`);

    if (flags.dryRun) {
      stdout.write(`\n${yellow("Dry run: nothing written.")}\n`);
      return;
    }
    if (!(await ask.confirm("\nWrite .env and continue?", true))) {
      stdout.write("Stopped. Nothing was written.\n");
      return;
    }

    if (!envExists) copyFileSync(join(ROOT, ".env.example"), envPath);
    writeFileSync(envPath, upsertEnv(readFileSync(envPath, "utf8"), updates));
    // Owner-only, because it now holds a provider key. A no-op on Windows, where ACLs decide.
    if (platform !== "win32") chmodSync(envPath, 0o600);
    stdout.write(`${green("✓")} wrote .env ${dim("(gitignored; never commit it)")}\n`);

    const start = startCommand(mode, { dataDir, label, port });
    if (!flags.skipInstall && (await ask.confirm(mode === "local" ? "Install dependencies now (pnpm install)?" : "Build the Docker image now?", true))) {
      const ok = mode === "local" ? installLocal() : run("docker", ["compose", ...composeFiles(mode), "build"]);
      if (!ok) {
        stdout.write(`\n${red("The install step failed.")} .env was kept. Fix the error above, then run it again: ${bold("pnpm onboard --skip-install")} skips straight to the summary.\n`);
        exit(1);
      }
    }

    // A container's data is in a volume this script does not read; an earlier setup is the sign that there is some.
    if (mode === "local" ? existsSync(resolve(ROOT, dataDir, "node.sqlite")) : envExists) {
      stdout.write(`\n${yellow(mode === "local" ? "Clark has data here already." : "If Clark has run here before, it has data already.")} A newer version changes it on its first start, so copy it before that:\n\n  ${bold(backupCommand(mode, { dataDir }))}\n`);
    }
    stdout.write(`\n${green(bold("Ready."))} Start the node with:\n\n  ${bold(start)}\n\n`);
    const gateway = mode === "docker-public" ? `https://${updates.CLARKCANT_DOMAIN}` : `http://127.0.0.1:${port}`;
    stdout.write(`Check it: ${bold(`curl ${gateway}/health`)}\n`);
    stdout.write(`Then sign a browser in, with a link that works once: ${bold(signInCommand(mode, { dataDir, port }))}\n`);
    if (mode === "docker-public") stdout.write(dim("Caddy issues the certificate on first start; ports 80 and 443 must be open.\n"));
    stdout.write(dim("Guide: docs/installation.md\n"));
  } finally {
    ask.close();
  }
}

/**
 * What the summary says about the key. A key only in this shell reaches a node started from this shell, never a
 * container, which reads `.env` alone, so the two are reported differently.
 */
export function keyStatus(provider, envValues, mode) {
  if (provider.keyVar === "") return "not needed";
  if (envValues[provider.keyVar]) return "set in .env (hidden)";
  if (process.env[provider.keyVar]) {
    return mode === "local" ? yellow("set in this shell only; start the node from this shell") : yellow("set in this shell only; the container will not see it");
  }
  return yellow("not set; the node starts and reports the model unreachable");
}

function composeFiles(mode) {
  return mode === "docker-public" ? ["-f", "docker-compose.yml", "-f", "docker/compose.public.yml"] : [];
}

const quote = (value) => (/[\s"']/.test(value) ? `"${value}"` : value);

/**
 * The data folder onboarding offers: the one `.env` already names, else the checkout's `.data` where an earlier node has
 * kept its data, else where the node and the command line look when nothing names one (`~/.clarkcant`).
 */
export function defaultDataDir(current, { root, home }) {
  if (current.CLARKCANT_DATA_DIR !== undefined) return current.CLARKCANT_DATA_DIR;
  return existsSync(join(root, ".data", "node.sqlite")) ? "./.data" : join(home, ".clarkcant");
}

/** What prints the link a browser is opened with. The node serves the page itself, so nothing else has to run. */
export function signInCommand(mode, { dataDir, port }) {
  const elsewhere = port !== "8765";
  if (mode !== "local") {
    // Inside the container the node is on its usual port; the link has to name the one the host publishes.
    const origin = mode === "docker" && elsewhere ? [`--origin http://127.0.0.1:${port}`] : [];
    return ["docker compose", ...composeFiles(mode), "exec clarkcant clarkcant web code", ...origin].join(" ");
  }
  const url = elsewhere ? ` --url http://127.0.0.1:${port}` : "";
  return `pnpm clarkcant web code --data-dir ${quote(dataDir)}${url}`;
}

/** Copies what the node keeps, with the version just installed. It works while an older one is still running. */
export function backupCommand(mode, { dataDir }) {
  return mode === "local"
    ? `pnpm clarkcant backup --data-dir ${quote(dataDir)}`
    : ["docker compose", ...composeFiles(mode), "run --rm --entrypoint clarkcant clarkcant backup"].join(" ");
}

function startCommand(mode, { dataDir, label, port }) {
  if (mode !== "local") return ["docker compose", ...composeFiles(mode), "up -d"].join(" ");
  return `node apps/runtime/src/main.ts --data-dir ${quote(dataDir)} --label ${quote(label)} --port ${port}`;
}

function installLocal() {
  if (versionOf("pnpm") === undefined && !which("corepack")) {
    stdout.write(yellow("Neither pnpm nor Corepack was found (Node 25+ no longer bundles Corepack). Run: npm install -g corepack\n"));
    return false;
  }
  if (versionOf("pnpm") === undefined && !run("corepack", ["enable"])) {
    stdout.write(yellow("corepack enable failed; on Linux/macOS it may need sudo, on Windows an elevated shell.\n"));
    return false;
  }
  if (!run("pnpm", ["install", "--frozen-lockfile"])) return false;
  dropOldExecuteBit();
  // The web build holds the widget runtime the node serves to widget frames (CC_WEB_DIST).
  if (!run("pnpm", ["run", "build"])) return false;
  refreshReleaseNotes();
  return true;
}

/**
 * Take the execute bit off the file that was the `clark` command up to 0.3.0-beta.3. `pnpm install` set it there, git
 * counts that as a change, and an update that touches the file is refused. A file that cannot be changed is left as it
 * is: the checkout works either way, and `docs/installation.md` names the command for it.
 */
export function dropOldExecuteBit(root = ROOT) {
  const file = join(root, "packages", "widget-cli", "src", "cli.ts");
  try {
    const { mode } = statSync(file);
    if ((mode & 0o111) !== 0) chmodSync(file, mode & 0o666);
  } catch {
    // Said above: never a reason to stop the setup.
  }
}

/**
 * Rebuild the release notes this checkout's own tags reach (`tools/release/history.mjs --source`), so a `git pull`
 * that brought a published release also brings its notes. Best effort, never a reason to fail onboarding: when the
 * isolated release tooling cannot install or the checkout holds no release history (a shallow clone), Clark shows the
 * notes committed with the checkout and the reason is printed.
 */
function refreshReleaseNotes() {
  if (!run("pnpm", ["--dir", "tools/release", "install", "--frozen-lockfile"])) {
    stdout.write(yellow("The release tooling did not install, so the release notes were not refreshed; Clark shows the notes committed with this checkout.\n"));
    return;
  }
  // The Node running onboarding, not whichever `node` is first on PATH; without a shell, so a path with spaces holds.
  run(process.execPath, ["tools/release/history.mjs", "--source"], { shell: false });
}

if (resolve(argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    stdout.write(`\n${red(error instanceof Error ? error.message : String(error))}\n`);
    exit(1);
  });
}
