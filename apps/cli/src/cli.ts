import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import {
  isPersonOnlyRoute,
  AGENT_SHELL_VARIABLE,
  MACHINE_SURFACE_HEADER,
  type MessageBlock,
  messageBlocksAsText,
  describeSkippedFacet,
  instructionNameSchema,
  manifestProblems,
  PACKAGE_INSTRUCTION_LIMITS,
  personOnlyRefusal,
  readPackageManifest,
  PROJECT_INSTRUCTION_LIMITS,
  PROJECT_INSTRUCTIONS_PATH,
  parseSseChunk,
  projectInstructionSnippetPath,
  projectInstructionsProblems,
} from "@clarkcant/contracts";

import { OPTION_SEPARATOR, answerCommand, capabilitiesCommand, improvementsCommand, inboxCommand, skillsCommand, readCommand, workCommand } from "./conversation-commands.ts";
import { webCommand } from "./web-command.ts";

/**
 * The `clarkcant` command.
 *
 * A client of a node's open gateway: every command is a request to a route any other app could make with the same
 * token, so what the terminal can do is exactly what HTTP, MCP and the WebSocket can do. It never starts a node of its
 * own. Three commands talk to no node at all: `instructions check` checks local files against an open contract, `backup`
 * copies a node's data folder and puts a copy back, which has to work when the node cannot start, and `status --private`
 * closes that folder to the computer's other accounts.
 *
 * Kept free of `process` so a test can drive it: the entry point hands in the environment, the streams and `fetch`.
 */

export interface CliIo {
  env: Record<string, string | undefined>;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Lines from standard input, for `clarkcant mcp`. */
  stdinLines?: () => AsyncIterable<string>;
  fetch?: typeof fetch;
  readFile?: (path: string) => string;
  /** The addresses this machine has on its networks. A node bound to one of them is still a node on this machine. */
  ownAddresses?: () => readonly string[];
  /** The folder of the checkout this command runs from. */
  checkout?: string;
  /** Whether this runs in the node's container, where the person who reads the answer is not. */
  inDocker?: boolean;
  /** Whether a process above this one carries the node's mark, for a command that dropped it from its own. */
  markedAncestor?: () => boolean;
}

/** The data folder onboarding offers, from the checkout's own folder. */
const ONBOARDING_DATA_DIR = ".data";

export interface Connection {
  url: string;
  token: string | undefined;
}

export const DEFAULT_URL = "http://127.0.0.1:8765";

const RESUME_IN_APP =
  "only you can resume, in the app: open ClarkCant and press Resume in the conversation. To sign a browser in to this node: clarkcant web code";

export const USAGE = `Usage: clarkcant <command> [options]

Commands:
  ask "<text>" [-c <conversationId>]   Ask Clark; the answer streams to stdout
  status                               Node health and identity
  status --private                     Keep this node's data folder to your account on the computer
  conversations                        List conversations
  new [title]                          Create a conversation
  read <conversationId> [--window latest|oldest] [--after <n>] [--before <n>] [--limit <n>]
                                       Print a page of a conversation, the newest unless asked otherwise
  inbox                                What is waiting for you, and the notices
  capabilities [words] [--limit n]     What is already here that could help with those words
  improvements                         What keeps going wrong and what might help
  skills [list]                        Skills kept under versions
  skills track <name>                  Start keeping versions of a skill
  skills propose <name> <file>         Offer a new text as a candidate
  skills evaluate <name> <rev> <suite.json>
                                       Run the suite on the used and candidate texts
  skills try|promote <name> <rev> [--allow-new-reach]
  skills stop-trial|rollback|report-failure <name>
  work [--all] [-c <id>]               Background work; --all includes what finished
  work stop <workId>                   Stop one piece of background work
  answer <conversationId> <questionId> [text] [--option <id>]... [--yes | --no]
                                       Answer a question Clark asked
  stop                                 Emergency stop: interrupt turns, kill running work, hold new work
  resume                               Says where to resume: only you can, in the app
  web code [--label <name>] [--origin <url>]
                                       A single-use link that signs a browser in to this node
  web sessions                         Browsers signed in to this node
  web revoke <id> | --all              Sign one browser out, or every one
  api <METHOD> <path> [jsonBody]       Call any REST route except a person's decision
  mcp                                  Serve MCP over stdio, bridged to the node's /mcp
  discover                             Print the node's discovery document
  backup [--to <folder>]               Copy this node's data; it may be running
  backup list                          The copies kept with the data
  backup check <name|folder>           Whether a copy is complete
  backup restore <name|folder>         Put a copy back, with the node stopped; what was there is kept
  instructions check [file|folder]     Check a project's ${PROJECT_INSTRUCTIONS_PATH}, or a package's
                                       instructions facets (its clarkcant.json), offline

Options:
  --url <url>          Node URL (CLARKCANT_URL, default ${DEFAULT_URL})
  --token <token>      Bearer token (CLARKCANT_TOKEN, else read from the data dir)
  --data-dir <dir>     The node's data folder (CLARKCANT_DATA_DIR, default ~/.clarkcant,
                       then ./${ONBOARDING_DATA_DIR} of the checkout this runs from)
  --json               Print raw JSON
  -h, --help           Show this help
`;

interface Parsed {
  positional: string[];
  flags: Map<string, string | true>;
}

function parseArgs(argv: string[]): Parsed {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  const takesValue = new Set(["url", "token", "data-dir", "c", "conversation", "label", "origin", "to", "window", "after", "before", "limit", "option"]);
  const switches = new Set(["json", "h", "help", "all", "private", "yes", "no"]);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === "--") {
      positional.push(...argv.slice(index + 1));
      break;
    }
    const name = arg.startsWith("--") ? arg.slice(2) : arg.startsWith("-") && arg.length === 2 ? arg.slice(1) : undefined;
    if (name === undefined) {
      positional.push(arg);
      continue;
    }
    if (takesValue.has(name)) {
      const value = argv[index + 1];
      // An unset variable in a script must not turn the folder that was meant into the one that is taken by itself.
      if (value === undefined || (value === "" && (name === "data-dir" || name === "to"))) throw new CliError(`${arg} needs a value`);
      const earlier = flags.get(name);
      flags.set(name, name === "option" && typeof earlier === "string" ? `${earlier}${OPTION_SEPARATOR}${value}` : value);
      index += 1;
    } else if (switches.has(name)) {
      flags.set(name, true);
    } else {
      // Refused rather than read as a switch: `--port 9000 status` must not run a command called "9000".
      throw new CliError(`unknown option ${arg} (text that starts with "-" goes after --)`);
    }
  }
  return { positional, flags };
}

/** The data folder a person named, if any. */
function namedDataDir(flags: Map<string, string | true>, io: CliIo): string | undefined {
  const flag = flags.get("data-dir");
  const given = typeof flag === "string" ? flag : io.env.CLARKCANT_DATA_DIR;
  return given === "" ? undefined : given;
}

/** Where a node keeps its data by itself, then where onboarding puts it in the checkout this command runs from. */
function usualDataDirs(io: CliIo): [string, ...string[]] {
  return [join(homedir(), ".clarkcant"), ...(io.checkout === undefined ? [] : [join(io.checkout, ONBOARDING_DATA_DIR)])];
}

/**
 * The data folder whose token a request uses: the one that was named, or the first a node is found in, so
 * `pnpm clarkcant web code` is enough in a checkout. A wrong guess is refused by the node. `backup` has no node to refuse
 * it, so it decides for itself (`backup-command.ts`).
 */
function resolveDataDir(flags: Map<string, string | true>, io: CliIo): string {
  const places = usualDataDirs(io);
  return namedDataDir(flags, io) ?? places.find((place) => localTokenIn(place, io) !== undefined) ?? places[0];
}

/**
 * Where the node is and how to prove who is asking.
 *
 * A flag wins over the environment, and the environment over the node's own identity file, so a script can point
 * one command elsewhere without touching the shell. The token is only read from the file, never written anywhere.
 *
 * The identity file holds this machine's own token, so it is only used for a node on this machine. Pointed at
 * another host, the CLI needs `--token` or `CLARKCANT_TOKEN`; it never sends the local token somewhere else.
 */
export function resolveConnection(flags: Map<string, string | true>, io: CliIo): Connection {
  const flag = (name: string): string | undefined => {
    const value = flags.get(name);
    return typeof value === "string" ? value : undefined;
  };
  const url = (flag("url") ?? io.env.CLARKCANT_URL ?? DEFAULT_URL).replace(/\/+$/, "");
  let token = flag("token") ?? io.env.CLARKCANT_TOKEN;
  if ((token === undefined || token === "") && isOnThisMachine(url, io.ownAddresses)) {
    token = localTokenIn(resolveDataDir(flags, io), io);
  }
  return { url, token: token === "" ? undefined : token };
}

/** The token of the node whose data is in `dataDir`, or undefined when no node has kept its data there. */
function localTokenIn(dataDir: string, io: CliIo): string | undefined {
  const read = io.readFile ?? ((path: string) => readFileSync(path, "utf8"));
  try {
    const identity = JSON.parse(read(join(dataDir, "identity.json"))) as { localToken?: unknown };
    return typeof identity.localToken === "string" ? identity.localToken : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether a URL names this machine: its loopback, or an address it holds itself, which is where a node listens when it
 * was started on a private network. An address is compared as written and a name is never looked up, so nothing a
 * network answers can make another host pass for this one.
 */
function isOnThisMachine(url: string, ownAddresses: CliIo["ownAddresses"]): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return false;
  }
  if (host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host)) return true;
  return ownAddresses?.().includes(host) ?? false;
}

const SIGN_IN_CODE_IS_YOURS =
  "only you can ask for a sign-in code. This command was started by Clark, so nothing was sent to the node. " +
  "Run clarkcant web code yourself, in a terminal of your own outside ClarkCant";

class CliError extends Error {}

export async function runCli(argv: string[], io: CliIo): Promise<number> {
  let parsed: Parsed;
  try {
    parsed = parseArgs(argv);
  } catch (cause) {
    if (!(cause instanceof CliError)) throw cause;
    io.stderr(`clarkcant: ${cause.message}\n\n${USAGE}`);
    return 1;
  }
  const { positional, flags } = parsed;
  const [command, ...rest] = positional;
  if (command === undefined || flags.has("h") || flags.has("help") || command === "help") {
    io.stdout(USAGE);
    return command === undefined && !flags.has("h") && !flags.has("help") ? 1 : 0;
  }

  // Offline: no connection is resolved, so not even the identity file is read.
  if (command === "instructions") return checkInstructions(rest, io, flags.has("json"));

  const asJson = flags.has("json");
  if (command === "backup" || (command === "status" && flags.has("private"))) return await onDataFolder(command, rest, flags, io, asJson);

  const connection = resolveConnection(flags, io);
  const doFetch = io.fetch ?? fetch;

  const call = async (
    method: string,
    path: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<{ status: number; body: unknown }> => {
    let response: Response;
    try {
      response = await doFetch(`${connection.url}${path}`, {
        method,
        headers: {
          ...extraHeaders,
          ...(connection.token === undefined ? {} : { authorization: `Bearer ${connection.token}` }),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (cause) {
      throw new CliError(
        `could not reach the node at ${connection.url} (${cause instanceof Error ? cause.message : String(cause)}). ` +
          "Is it running? Start one with `node apps/runtime/src/main.ts`, or pass --url.",
      );
    }
    const text = await response.text();
    let parsed: unknown = null;
    if (text.trim() !== "") {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    return { status: response.status, body: parsed };
  };

  const expectOk = (result: { status: number; body: unknown }): unknown => {
    if (result.status < 400) return result.body;
    const refusal = (result.body ?? {}) as { code?: string; message?: string };
    const hint = result.status === 401 ? " Pass --token, set CLARKCANT_TOKEN, or point --data-dir at the node's data directory." : "";
    throw new CliError(`${refusal.code ?? `HTTP ${String(result.status)}`}: ${(refusal.message ?? "the node refused the request").replace(/\.+$/, "")}.${hint}`);
  };

  const print = (value: unknown, text: () => string): void => {
    io.stdout(`${asJson ? JSON.stringify(value, null, 2) : text()}\n`);
  };

  try {
    switch (command) {
      case "status": {
        const health = expectOk(await call("GET", "/health"));
        const node = expectOk(await call("GET", "/node")) as { nodeId?: string; label?: string; model?: unknown };
        print({ health, node }, () => {
          const model = node.model as { provider?: string; id?: string } | null | undefined;
          return [
            `node     ${node.label ?? "?"} (${node.nodeId ?? "?"})`,
            `url      ${connection.url}`,
            `model    ${model == null ? "none configured" : `${model.provider ?? "?"}/${model.id ?? "?"}`}`,
          ].join("\n");
        });
        return 0;
      }
      case "discover": {
        const document = expectOk(await call("GET", "/.well-known/clarkcant.json"));
        io.stdout(`${JSON.stringify(document, null, 2)}\n`);
        return 0;
      }
      case "conversations": {
        const listed = expectOk(await call("GET", "/conversations")) as {
          conversations?: { conversationId: string; title?: string }[];
        };
        const conversations = listed.conversations ?? [];
        print(listed, () =>
          conversations.length === 0
            ? "No conversations yet. Start one with: clarkcant ask \"hello\""
            : conversations.map((item) => `${item.conversationId}  ${item.title ?? ""}`.trimEnd()).join("\n"),
        );
        return 0;
      }
      case "new": {
        const title = rest.join(" ").trim();
        const created = expectOk(await call("POST", "/conversations", title === "" ? {} : { title })) as {
          conversationId: string;
        };
        print(created, () => created.conversationId);
        return 0;
      }
      case "read":
      case "inbox":
      case "work":
      case "capabilities":
      case "improvements":
      case "skills":
      case "answer": {
        const commands = { capabilities: capabilitiesCommand, improvements: improvementsCommand, skills: skillsCommand, read: readCommand, inbox: inboxCommand, work: workCommand, answer: answerCommand };
        return await commands[command]({
          rest,
          flags,
          env: io.env,
          markedAncestor: () => io.markedAncestor?.() === true,
          call,
          expectOk,
          print,
          notice: (text) => io.stderr(`${text}\n`),
          refuse: (message) => {
            throw new CliError(message);
          },
        });
      }
      case "stop": {
        const stopped = expectOk(await call("POST", "/stop"));
        print(stopped, () => "Stopped. Running turns, commands and background work on the node were asked to end. New automations and tasks wait until you press Resume in the app.");
        return 0;
      }
      case "resume": {
        // Lifting a stop is the person's (`isPersonOnlyRoute`). This command is a program like any other: a turn of
        // Clark's can run it from a shell, so it sends nothing and says where the person presses Resume.
        throw new CliError(RESUME_IN_APP);
      }
      case "api": {
        const [method, path, body] = rest;
        if (method === undefined || path === undefined || !path.startsWith("/")) {
          throw new CliError("api needs a method and a path: clarkcant api GET /node");
        }
        let payload: unknown;
        if (body !== undefined) {
          try {
            payload = JSON.parse(body);
          } catch {
            throw new CliError("the body must be JSON, e.g. '{\"text\":\"hi\"}'");
          }
        }
        if (isPersonOnlyRoute(method, path)) {
          // An approval is the person's decision; a scriptable relay that an AI tool can drive does not carry it.
          throw new CliError(personOnlyRefusal("cli-api", method, path).message);
        }
        // Marked as the `clarkcant api` surface, so a route the node gates on machine surfaces (a widget's artifact
        // writes) decides it with the execution policy and records that it came through here.
        const result = await call(method.toUpperCase(), path, payload, { [MACHINE_SURFACE_HEADER]: "cli-api" });
        io.stdout(`${typeof result.body === "string" ? result.body : JSON.stringify(result.body, null, 2)}\n`);
        return result.status < 400 ? 0 : 1;
      }
      case "web": {
        // Making a code is the person's (`isPersonOnlyRoute`), and a turn of Clark's can run this from a shell.
        if (rest[0] === "code" && ((io.env[AGENT_SHELL_VARIABLE] ?? "") !== "" || io.markedAncestor?.() === true)) {
          throw new CliError(SIGN_IN_CODE_IS_YOURS);
        }
        const named = (name: string): string | undefined => {
          const value = flags.get(name);
          return typeof value === "string" ? value : undefined;
        };
        return await webCommand({
          rest,
          label: named("label"),
          origin: named("origin"),
          all: flags.has("all"),
          call,
          expectOk,
          print,
          refuse: (message) => {
            throw new CliError(message);
          },
        });
      }
      case "ask":
        return await ask(rest, flags, { connection, io, call, expectOk, doFetch, asJson });
      case "mcp":
        return await bridgeMcp({ connection, io, doFetch });
      default:
        io.stderr(`unknown command: ${command}\n\n${USAGE}`);
        return 1;
    }
  } catch (cause) {
    if (cause instanceof CliError) {
      io.stderr(`clarkcant: ${cause.message}\n`);
      return 1;
    }
    throw cause;
  }
}

/** The commands on the data folder itself: `backup`, and `status --private`. */
async function onDataFolder(asked: "backup" | "status", rest: string[], flags: Map<string, string | true>, io: CliIo, asJson: boolean): Promise<number> {
  // Node announces its own SQLite as an experiment the moment it is loaded, which reads like a warning about the backup.
  const { emitWarning } = process;
  process.emitWarning = ((warning: string | Error, ...rest: never[]): void => {
    if (!String(warning).startsWith("SQLite is an experimental feature")) emitWarning.call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  // Loaded for these commands alone: no other one needs a database.
  const { backupCommand, keepPrivateCommand } = await import("./backup-command.ts");
  const to = flags.get("to");
  // `pnpm clarkcant` says so in the environment, and a checkout has no `clarkcant` of its own to run.
  const name = io.env.npm_lifecycle_event === "clarkcant" ? "pnpm clarkcant" : "clarkcant";
  const typed = (words: string, folder: string): string => {
    if (io.inDocker !== true) return `${name} ${words}${folder}`;
    // A folder inside the container goes with it, so what is wanted elsewhere is copied out.
    if (words.startsWith("backup --to ")) return words.replace("backup --to", "docker compose cp clarkcant:/data/backups");
    // Clark is stopped when a copy is put back, and running when a browser signs in.
    return `docker compose ${words.startsWith("backup") ? "run --rm --entrypoint clarkcant" : "exec clarkcant"} clarkcant ${words}${folder}`;
  };
  try {
    const run = asked === "backup" ? backupCommand : keepPrivateCommand;
    return run({
      rest,
      dataDir: namedDataDir(flags, io),
      places: usualDataDirs(io),
      command: (words, dataDir) => typed(words, dataDir === undefined ? "" : ` --data-dir ${/\s/.test(dataDir) ? `"${dataDir}"` : dataDir}`),
      checkout: io.checkout,
      nameDataDir: flags.has("data-dir"),
      to: typeof to === "string" ? to : undefined,
      environment: io.env,
      now: () => new Date().toISOString(),
      print: (value, text) => io.stdout(`${asJson ? JSON.stringify(value, null, 2) : text()}\n`),
      warn: (text) => io.stderr(`${text}\n`),
      refuse: (message) => {
        throw new CliError(message);
      },
    });
  } catch (cause) {
    if (!(cause instanceof CliError)) throw cause;
    io.stderr(`clarkcant: ${cause.message}\n`);
    return 1;
  }
}

/**
 * `clarkcant instructions check [file|folder]`: conditional instructions against the open contract
 * (`project-instructions.ts` in `@clarkcant/contracts`), the same schema the node reads with. Checked as a file is
 * written now, so a missing `version` is reported even though a node still reads such a file as version 1.
 *
 * - A project folder is read as a project, so its `.clarkcant/instructions.json` is checked.
 * - A package folder (one with a `clarkcant.json`), or that `clarkcant.json` itself, is read as a package: the manifest is
 *   checked against the package contract, and each `instructions` facet's rules file and snippets as a project's are.
 *   A rule's `pin` is a warning there, since a node ignores it for a package.
 *
 * A rule that includes a snippet with no `.md` file beside it is a warning, not a problem: the file is still valid, and
 * the node states nothing for that name.
 */
function checkInstructions(rest: string[], io: CliIo, asJson: boolean): number {
  const [action, given = PROJECT_INSTRUCTIONS_PATH, extra] = rest;
  if (action !== "check" || extra !== undefined) {
    io.stderr(`clarkcant: instructions has one command: clarkcant instructions check [file|folder]\n`);
    return 1;
  }
  let path = given;
  try {
    const stat = statSync(path);
    if (stat.isDirectory()) {
      const manifest = join(path, "clarkcant.json");
      path = isFile(manifest) ? manifest : join(path, ...PROJECT_INSTRUCTIONS_PATH.split("/"));
    }
    if (!statSync(path).isFile()) throw new Error("not a file");
  } catch (cause) {
    io.stderr(`clarkcant: could not read ${path} (${cause instanceof Error ? cause.message : String(cause)})\n`);
    return 1;
  }
  const read = io.readFile ?? ((file: string) => readFileSync(file, "utf8"));
  const checked = basename(path) === "clarkcant.json" ? checkPackageInstructions(path, read) : checkRulesFile(path, read, false);
  const { problems, warnings, rules } = checked;
  if (checked.unreadable !== undefined) {
    io.stderr(`clarkcant: could not read ${checked.unreadable}\n`);
    return 1;
  }
  if (asJson) {
    io.stdout(`${JSON.stringify({ path, ok: problems.length === 0, problems, warnings }, null, 2)}\n`);
  } else {
    const lines = [
      ...problems.map((problem) => `${path}: ${problem}`),
      ...warnings.map((warning) => `${path}: warning: ${warning}`),
      ...(problems.length === 0 ? [`${path}: ok (${String(rules)} ${rules === 1 ? "rule" : "rules"})`] : []),
    ];
    io.stdout(`${lines.join("\n")}\n`);
  }
  return problems.length === 0 ? 0 : 1;
}

interface InstructionsCheck {
  problems: string[];
  warnings: string[];
  rules: number;
  /** A file that exists but could not be read, with why: the command fails rather than reporting on nothing. */
  unreadable?: string;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** One rules file: its size, its JSON, the contract, and its snippets beside it; `pinIgnored` warns about each `pin`. */
function checkRulesFile(path: string, read: (file: string) => string, pinIgnored: boolean): InstructionsCheck {
  let size: number;
  try {
    size = statSync(path).size;
  } catch (cause) {
    return { problems: [], warnings: [], rules: 0, unreadable: `${path} (${cause instanceof Error ? cause.message : String(cause)})` };
  }
  // Not read at all: a node does not read it either.
  if (size > PROJECT_INSTRUCTION_LIMITS.fileBytes) {
    return { problems: [`file: larger than ${String(PROJECT_INSTRUCTION_LIMITS.fileBytes)} bytes, so a node does not read it`], warnings: [], rules: 0 };
  }
  let text: string;
  try {
    text = read(path);
  } catch (cause) {
    return { problems: [], warnings: [], rules: 0, unreadable: `${path} (${cause instanceof Error ? cause.message : String(cause)})` };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { problems: ["file: not valid JSON"], warnings: [], rules: 0 };
  }
  const listed = (value as { rules?: unknown } | null)?.rules;
  const pins = pinIgnored && Array.isArray(listed)
    ? listed.flatMap((rule, index) =>
        (rule as { pin?: unknown } | null)?.pin === true ? [`rules[${String(index)}].pin: ignored for a package's rules; the rule is stated once per session`] : [],
      )
    : [];
  return {
    problems: projectInstructionsProblems(value),
    warnings: [...missingSnippets(path, listed), ...pins],
    rules: Array.isArray(listed) ? listed.length : 0,
  };
}

/** A package: its manifest against the package contract, then each `instructions` facet's rules file. */
function checkPackageInstructions(path: string, read: (file: string) => string): InstructionsCheck {
  let text: string;
  try {
    text = read(path);
  } catch (cause) {
    return { problems: [], warnings: [], rules: 0, unreadable: `${path} (${cause instanceof Error ? cause.message : String(cause)})` };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { problems: ["clarkcant.json: not valid JSON"], warnings: [], rules: 0 };
  }
  // Read the way a node reads it: a facet kind this build does not know is skipped, and said as a warning, since it
  // changes nothing about the package's instructions.
  const parsed = readPackageManifest(value);
  if (!parsed.success) {
    return {
      problems: parsed.error.issues.map((issue) => `clarkcant.json: ${issue.path.join(".") || "manifest"}: ${issue.message}`),
      warnings: [],
      rules: 0,
    };
  }
  const result: InstructionsCheck = {
    problems: manifestProblems(parsed.data).map((problem) => `clarkcant.json: ${problem}`),
    warnings: parsed.skippedFacets.map((facet) => `clarkcant.json: ${describeSkippedFacet(facet)}`),
    rules: 0,
  };
  const facets = parsed.data.facets.filter((facet) => facet.kind === "instructions");
  if (facets.length === 0) result.warnings.push("clarkcant.json: declares no instructions facet");
  for (const facet of facets) {
    const where = `facet ${facet.id} (${facet.entry})`;
    // Already reported above, and never opened: a rules file outside the package is not the package's.
    if (result.problems.includes(`clarkcant.json: facet ${facet.id}: ${facet.entry} escapes the package root`)) continue;
    const entry = join(dirname(path), ...facet.entry.split("/"));
    if (!isFile(entry)) {
      result.problems.push(`${where}: no such file in the package`);
      continue;
    }
    const checked = checkRulesFile(entry, read, true);
    if (checked.unreadable !== undefined) return checked;
    result.problems.push(...checked.problems.map((problem) => `${where}: ${problem}`));
    result.warnings.push(...checked.warnings.map((warning) => `${where}: ${warning}`), ...longSnippets(entry, read).map((warning) => `${where}: ${warning}`));
    result.rules += checked.rules;
  }
  return result;
}

/** Each `include` name, in a rule shaped well enough to have one, whose snippet file is not beside the instructions file. */
function missingSnippets(path: string, rules: unknown): string[] {
  if (!Array.isArray(rules)) return [];
  const warnings: string[] = [];
  for (const [index, rule] of rules.entries()) {
    const include = (rule as { include?: unknown } | null)?.include;
    if (!Array.isArray(include)) continue;
    for (const [at, name] of include.entries()) {
      if (!instructionNameSchema.safeParse(name).success) continue;
      const snippet = projectInstructionSnippetPath(name as string);
      if (!isFile(join(dirname(path), ...snippet.split("/")))) {
        warnings.push(
          `rules[${String(index)}].include[${String(at)}]: no ${snippet} beside this file, so the rule states nothing for it`,
        );
      }
    }
  }
  return warnings;
}

/** Each snippet beside a package's rules file that a node clips to the package slice, so its end is never stated. */
function longSnippets(path: string, read: (file: string) => string): string[] {
  const folder = join(dirname(path), "instructions");
  let names: string[];
  try {
    names = readdirSync(folder).filter((name) => name.endsWith(".md")).sort();
  } catch {
    return [];
  }
  const warnings: string[] = [];
  for (const name of names) {
    let text: string;
    try {
      text = read(join(folder, name)).trim();
    } catch {
      continue;
    }
    if (text.length > PACKAGE_INSTRUCTION_LIMITS.snippetChars) {
      warnings.push(
        `instructions/${name}: ${String(text.length)} characters; a node states only the first ${String(PACKAGE_INSTRUCTION_LIMITS.snippetChars)} of a package's snippet`,
      );
    }
  }
  return warnings;
}

interface AskContext {
  connection: Connection;
  io: CliIo;
  call: (method: string, path: string, body?: unknown) => Promise<{ status: number; body: unknown }>;
  expectOk: (result: { status: number; body: unknown }) => unknown;
  doFetch: typeof fetch;
  asJson: boolean;
}

/**
 * Ask Clark and write the answer as it is produced.
 *
 * The streaming route, so a long answer is readable while it is written. Text goes to stdout and everything about
 * the conversation — its id, the tools the turn ran — to stderr, which keeps `clarkcant ask ... > answer.md` clean.
 */
async function ask(rest: string[], flags: Map<string, string | true>, context: AskContext): Promise<number> {
  const { io, connection } = context;
  const text = rest.join(" ").trim();
  if (text === "") throw new CliError("ask needs something to say: clarkcant ask \"what can you do?\"");

  const given = flags.get("c") ?? flags.get("conversation");
  let conversationId = typeof given === "string" ? given : undefined;
  if (conversationId === undefined) {
    const created = context.expectOk(await context.call("POST", "/conversations", { title: text.slice(0, 60) })) as {
      conversationId: string;
    };
    conversationId = created.conversationId;
    io.stderr(`conversation ${conversationId} (continue with -c ${conversationId})\n`);
  }

  let response: Response;
  try {
    response = await context.doFetch(`${connection.url}/conversations/${encodeURIComponent(conversationId)}/messages/stream`, {
      method: "POST",
      headers: {
        ...(connection.token === undefined ? {} : { authorization: `Bearer ${connection.token}` }),
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({ text }),
    });
  } catch (cause) {
    throw new CliError(`could not reach the node at ${connection.url} (${cause instanceof Error ? cause.message : String(cause)})`);
  }
  if (!response.ok || response.body === null) {
    let body: unknown;
    try {
      body = JSON.parse(await response.text());
    } catch {
      body = null;
    }
    context.expectOk({ status: response.status, body });
    throw new CliError(`the node answered ${String(response.status)} without a stream`);
  }

  const decoder = new TextDecoder();
  let buffer = "";
  let wrote = false;
  let failed = false;
  let done: Record<string, unknown> | undefined;
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      const parsed = parseSseChunk(buffer + decoder.decode(chunk, { stream: true }));
      buffer = parsed.rest;
      for (const event of parsed.events) {
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(event.data) as Record<string, unknown>;
        } catch {
          data = { text: event.data };
        }
        if (event.event === "delta" && typeof data.text === "string") {
          if (!context.asJson) io.stdout(data.text);
          wrote = wrote || data.text !== "";
        } else if (event.event === "tool-start" && !context.asJson) {
          const label = typeof data.label === "string" ? data.label : typeof data.name === "string" ? data.name : "a tool";
          io.stderr(`[${label}]\n`);
        } else if (event.event === "error") {
          failed = true;
          io.stderr(`clarkcant: ${typeof data.message === "string" ? data.message : "the turn failed"}\n`);
        } else if (event.event === "done") {
          done = data;
        }
      }
    }
  } catch (cause) {
    // A connection that drops mid-turn is a failure to report, not a crash with a stack trace.
    throw new CliError(`the stream from the node broke off: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
  if (done === undefined && !failed) {
    // No `done` means the answer is incomplete; a script redirecting stdout must not take it as the whole reply.
    if (wrote) io.stdout("\n");
    io.stderr("clarkcant: the stream ended before the turn finished, so the answer above may be incomplete\n");
    return 1;
  }

  if (context.asJson) {
    io.stdout(`${JSON.stringify({ conversationId, ...(done ?? {}) }, null, 2)}\n`);
    return failed ? 1 : 0;
  }
  // A turn that answered without streaming text — a task, a sample — still said something; print what it wrote.
  if (!wrote && done !== undefined) {
    const ids = new Set(Array.isArray(done.messageIds) ? (done.messageIds as string[]) : []);
    const messages = ((done.timeline as { messages?: unknown[] } | undefined)?.messages ?? []) as {
      messageId?: string;
      role?: string;
      blocks?: MessageBlock[];
    }[];
    const said = messages
      .filter((message) => message.role !== "user" && message.messageId !== undefined && ids.has(message.messageId))
      .map((message) => messageBlocksAsText(message.blocks ?? []))
      .filter((line) => line !== "")
      .join("\n\n");
    if (said !== "") {
      io.stdout(said);
      wrote = true;
    }
  }
  if (wrote) io.stdout("\n");
  // Joined to the reply already being written: this message has no answer of its own, and printing nothing would read
  // as an empty answer to a script.
  if (done?.resolution === "steered") {
    io.stderr("clarkcant: this message joined the reply Clark is already writing; read the conversation for the answer\n");
  }
  return failed ? 1 : 0;
}

/**
 * MCP over stdio, for clients that launch a server as a process.
 *
 * Each line on stdin is one JSON-RPC message; it is posted to the node's `/mcp` and the answer, if there is one, is
 * written back as one line. The node does all the work, so this bridge holds no tools of its own and cannot drift
 * from the HTTP endpoint. Diagnostics go to stderr only, because stdout belongs to the protocol.
 */
async function bridgeMcp(context: { connection: Connection; io: CliIo; doFetch: typeof fetch }): Promise<number> {
  const { io, connection } = context;
  if (io.stdinLines === undefined) throw new CliError("mcp needs standard input");
  if (connection.token === undefined) {
    io.stderr("clarkcant mcp: no token found; every call will be refused. Set CLARKCANT_TOKEN or --data-dir.\n");
  }
  // Each line is forwarded without waiting for the one before it, so a `ping` or a cancellation is answered while a
  // long `ask_clark` is still running. Every response carries its own id, so the order they are written in is free.
  const pending = new Set<Promise<void>>();
  for await (const line of io.stdinLines()) {
    if (line.trim() === "") continue;
    const forwarded = forwardMcpLine(context, line).finally(() => pending.delete(forwarded));
    pending.add(forwarded);
  }
  await Promise.all(pending);
  return 0;
}

async function forwardMcpLine(context: { connection: Connection; io: CliIo; doFetch: typeof fetch }, line: string): Promise<void> {
  const { io, connection } = context;
  let id: unknown;
  try {
    const message = JSON.parse(line) as { id?: unknown };
    id = message.id ?? null;
  } catch {
    io.stdout(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "not valid JSON" } })}\n`);
    return;
  }
  try {
    const response = await context.doFetch(`${connection.url}/mcp`, {
      method: "POST",
      headers: {
        ...(connection.token === undefined ? {} : { authorization: `Bearer ${connection.token}` }),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: line,
    });
    // A call that asked for progress is answered as a stream: each event is one protocol message, passed on as it comes.
    if (response.ok && response.body !== null && (response.headers.get("content-type") ?? "").startsWith("text/event-stream")) {
      const decoder = new TextDecoder();
      let buffer = "";
      let answered = false;
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        const parsed = parseSseChunk(buffer + decoder.decode(chunk, { stream: true }));
        buffer = parsed.rest;
        for (const event of parsed.events) {
          const message = JSON.parse(event.data) as { id?: unknown };
          answered ||= message.id !== undefined && message.id !== null;
          io.stdout(`${JSON.stringify(message)}\n`);
        }
      }
      if (!answered) throw new Error("the stream ended before the answer");
      return;
    }
    const text = await response.text();
    if (response.status === 202 || text.trim() === "") return;
    if (response.ok) {
      let answer: unknown;
      try {
        answer = JSON.parse(text);
      } catch {
        const message = "the node answered with something other than JSON";
        if (id !== null) io.stdout(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32603, message } })}\n`);
        else io.stderr(`clarkcant mcp: ${message}\n`);
        return;
      }
      io.stdout(`${JSON.stringify(answer)}\n`);
      return;
    }
    // A refusal from the gateway itself (a wrong token, a node that is not there) becomes an error on this request.
    let message = `the node answered HTTP ${String(response.status)}`;
    try {
      const body = JSON.parse(text) as { message?: string; error?: { message?: string } };
      message = body.error?.message ?? body.message ?? message;
    } catch {
      // Keep the status line.
    }
    if (id !== null) io.stdout(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message } })}\n`);
    else io.stderr(`clarkcant mcp: ${message}\n`);
  } catch (cause) {
    const message = `could not reach the node at ${connection.url}: ${cause instanceof Error ? cause.message : String(cause)}`;
    if (id !== null) io.stdout(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message } })}\n`);
    else io.stderr(`clarkcant mcp: ${message}\n`);
  }
}
