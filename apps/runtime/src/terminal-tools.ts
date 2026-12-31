import { resolve } from "node:path";

import { type ExecutionQuestion, decideExecution, decideWithGrants, guardrailCovers, recordEffectExecution } from "@clarkcant/core";
import { SECRET_SHAPES, type TurnOrigin, nowInstant } from "@clarkcant/contracts";
import type { ToolDefinition } from "@clarkcant/pi-adapter";

import { folderName, type CommandReach } from "./execution-scope.ts";
import { hostText } from "./host-text.ts";
import { decideGuardrailForCommand, scopesFor, type CommandToolDeps } from "./node-tools.ts";
import { containingRoot, preflightCommand, preflightFailure, type CommandEnvelope } from "./preflight.ts";
import { commandDigest } from "./run-command.ts";
import { stripControlCharacters } from "./terminal-output.ts";
import { COMMAND_LIMIT_REFUSAL } from "./turn-command-limit.ts";
import type { TerminalCommandRecord, TerminalInfo, TerminalRegistry } from "./terminal-sessions.ts";
import { refused } from "./tool-outcome.ts";

/**
 * The agent's side of the terminal: open one in the conversation, type a command into it, read what it printed.
 *
 * A command the agent types goes through the same gates `run_command` does — the host's preflight, the execution
 * policy, the guardrail — because a keystroke into a shell is exactly as effectful as a child process. What differs
 * is what "ask" means here: the command is **put on the prompt and not run**. The person sees the exact line in
 * their own terminal, and pressing Enter is the confirmation; nothing needs a second approval surface for it.
 *
 * What a person types themselves is theirs and passes through none of this.
 *
 * A terminal the agent opens is started inside one project's `ExecutionScope`, because what is typed into it later is
 * judged by the folder it is in and could otherwise go anywhere. A terminal with no scope is the person's: one they
 * opened, or one the agent opened for them with the whole machine. The agent may put a line on its prompt and never
 * presses Enter there.
 */

/** The card that puts a terminal into the conversation. */
export function terminalCard(
  newId: (prefix: string) => string,
  info: Pick<TerminalInfo, "terminalId" | "title" | "cwd">,
  extra: { prefill?: string; ran?: string },
): Record<string, unknown> {
  return {
    type: "terminal-session-card",
    owner: "host",
    cardId: newId("card"),
    terminalId: info.terminalId,
    title: info.title.slice(0, 300),
    cwd: info.cwd.slice(0, 1000),
    ...(extra.prefill === undefined ? {} : { prefill: extra.prefill.slice(0, 2000) }),
    ...(extra.ran === undefined ? {} : { ran: extra.ran.slice(0, 2000) }),
    createdAt: nowInstant(),
  };
}

/** How much of a command's output the model is handed: the end, where the result is. */
const OUTPUT_FOR_MODEL = 8_000;

/** The credential shapes, not the broad ones: a path or a hash in a command's output is what the model is there to read. */
const CREDENTIAL_SHAPES = SECRET_SHAPES.filter((shape) => ["jwt", "bearer", "prefixed-token", "named-secret"].includes(shape.label));

/**
 * Replace credential-shaped text before it reaches the model.
 *
 * A terminal holds whatever the person typed and printed too — an `export` of a key, a `cat` of a token file — and a
 * person typing into their own shell did not mean to hand that to a model provider.
 */
export function redactCredentials(text: string): string {
  let clean = text;
  for (const shape of CREDENTIAL_SHAPES) clean = clean.replace(new RegExp(shape.pattern.source, shape.pattern.flags), "[redacted]");
  return clean;
}

/** A command and what it printed, as the model is handed it. */
export function describeRecord(record: TerminalCommandRecord): string {
  const output = record.output.length > OUTPUT_FOR_MODEL ? record.output.slice(-OUTPUT_FOR_MODEL) : record.output;
  const cut = record.truncated || record.output.length > OUTPUT_FOR_MODEL ? " (end only)" : "";
  const status =
    record.endedAt === undefined
      ? "running"
      : record.exitCode === null
        ? "done, the shell reports no exit code"
        : `exit ${String(record.exitCode)}`;
  return redactCredentials(`$ ${record.command ?? "(unknown command)"} — ${status}\n\nOutput${cut}:\n${output === "" ? "(printed nothing)" : output}`);
}

type Gate =
  | { kind: "refuse"; answer: { text: string; isError: true } }
  | { kind: "prefill"; envelope: CommandEnvelope }
  | { kind: "execute"; envelope: CommandEnvelope; record: () => void };

/**
 * Decide what happens to one command the agent wants to type, in the directory the terminal runs in.
 *
 * The same order as `run_command`: the host's preflight first, then the resolver, then the guardrail on anything the
 * switches cover. A guardrail question has no card here — the agent carries it back as text — because the terminal
 * is already a surface the person can act in.
 */
async function gateCommand(
  deps: CommandToolDeps,
  input: { command: string; cwd: string; why: string; reach: CommandReach },
): Promise<Gate> {
  // A tab completes and a ^U erases once typed into a line editor, so the line that ran would not be the line judged.
  if (stripControlCharacters(input.command) !== input.command) {
    return { kind: "refuse", answer: refused("CONTROL_CHARACTERS", "The command holds control characters (tab, escape…), so it is not typed into the terminal.", "Write the command again with ordinary characters only.") };
  }
  const preflight = preflightCommand({
    command: input.command,
    cwd: input.cwd,
    resources: deps.resources(),
    fallbackCwd: deps.fallbackCwd(),
  });
  if (!preflight.ok) return { kind: "refuse", answer: preflightFailure(preflight, { cwd: input.cwd, roots: deps.resources().roots }) };
  if (preflight.envelope.kind !== "command") return { kind: "refuse", answer: refused("NOT_A_SHELL_COMMAND", "Only a shell command can be typed into a terminal.", "Use invoke_capability for a capability.") };
  const policy = deps.autonomy();
  const envelope = preflight.envelope;
  const origin = deps.origin?.();
  const question: ExecutionQuestion = {
    policy,
    action: { kind: "effect", category: envelope.effectCategory, operationDigest: commandDigest(envelope.command, envelope.cwd) },
    // As in `run_command`: the turn exists because the user acted. It lifts nothing a rule or a hard boundary denies.
    intent: origin === undefined ? { kind: "interactive" } : { kind: "interactive", origin },
    reach: input.reach.kind,
  };
  const memory = deps.grants?.();
  const conversationId = deps.effectAudit?.()?.conversationId;
  const decision = memory === undefined
    ? decideExecution(question)
    : decideWithGrants(
        { ...memory, ...(conversationId === undefined ? {} : { conversationId }) },
        question,
        { kind: "command", command: envelope.command, cwd: envelope.cwd },
      );
  if (decision.kind === "deny") {
    return {
      kind: "refuse",
      answer: refused("POLICY_DENIED", `Clark does not run this command: ${decision.reason}. Nothing was typed into the terminal.`, "Do not send it again; the user can change this in Settings → Control."),
    };
  }
  let guarded = envelope;
  if (guardrailCovers(policy, envelope)) {
    const judgment = await decideGuardrailForCommand(deps, { policy, envelope, why: input.why, reach: input.reach });
    if (judgment.kind === "refuse") {
      deps.audit?.({ summary: judgment.text, outcome: "refused", ...(origin === undefined ? {} : { origin }) });
      return { kind: "refuse", answer: judgment.answer };
    }
    if (judgment.kind === "ask") return { kind: "refuse", answer: refused("CLARIFICATION_NEEDED", `${judgment.question} Nothing was typed.`, "Ask the user that question, then call again with their answer in `why`.") };
    guarded = judgment.envelope;
  }
  if (decision.kind === "ask") return { kind: "prefill", envelope: guarded };
  return {
    kind: "execute",
    envelope: guarded,
    record: () => {
      const effectAudit = deps.effectAudit?.();
      if (effectAudit === undefined) return;
      recordEffectExecution(effectAudit.deps, {
        principalId: effectAudit.principalId,
        mode: policy.mode,
        decision,
        category: guarded.effectCategory,
        operationDigest: commandDigest(guarded.command, guarded.cwd),
        ...(effectAudit.conversationId === undefined ? {} : { conversationId: effectAudit.conversationId }),
        description: `terminal: ${guarded.command} — ${guarded.cwd}`,
        ...(origin === undefined ? {} : { origin }),
      });
    },
  };
}

/** The turn's origin for a trail entry, read when the entry is written. */
function originOf(deps: CommandToolDeps): { origin?: TurnOrigin } {
  const origin = deps.origin?.();
  return origin === undefined ? {} : { origin };
}

function auditOutcome(record: TerminalCommandRecord): "done" | "failed" {
  return record.exitCode === 0 ? "done" : "failed";
}

/** How far a terminal's shell can go: held to its project, or not held, which on a machine that could hold it is a choice. */
function reachOfTerminal(deps: CommandToolDeps, confined: boolean): CommandReach {
  if (confined) return { kind: "project", scope: () => "unconfined" };
  if (!scopesFor(deps).isolation().available) return { kind: "unisolated", terms: { unisolated: true }, scope: () => "unconfined" };
  return { kind: "wider", terms: { wholeMachine: true }, scope: () => "unconfined" };
}

export function createTerminalTools(
  input: CommandToolDeps & {
    terminals: TerminalRegistry;
    newCardId: (prefix: string) => string;
    conversationId?: string;
    resolveFolder?: (intent: string) => Promise<
      { status: "resolved"; cwd: string; relPath: string } | { status: "ask"; message: string; options: readonly string[] }
    >;
  },
): ToolDefinition[] {
  const restriction = input.commandsForbidden ? { commandsForbidden: input.commandsForbidden } : {};
  /** A terminal from another conversation is not this one's to type into or read. */
  const visible = (info: TerminalInfo): boolean =>
    info.conversationId === undefined || input.conversationId === undefined || info.conversationId === input.conversationId;

  const unavailable = async (): Promise<string | undefined> => {
    const availability = await input.terminals.availability();
    return availability.ok ? undefined : `A terminal cannot be opened on this machine: ${availability.reason}`;
  };

  const open: ToolDefinition = {
    name: "terminal_open",
    label: "Mở terminal",
    description:
      "Open an interactive terminal (a real shell) inside the conversation, in a working directory. The user can type " +
      "in it and use full-screen programs. Optionally put a command on its prompt: with `run: true` it is run when " +
      "this node's execution policy allows it, otherwise it is only prefilled and the user presses Enter. Use this " +
      "when the user wants a terminal, a shell, or to watch/interact with a command; use run_command for a one-shot " +
      "command whose output you only need to read. Pass a known full project name or saved alias directly in `where`. " +
      "The terminal sees that one project. When the user wants a shell for the whole machine, set `wholeMachine`: it is " +
      "theirs, and a command you put on its prompt waits for their Enter.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        cwd: { type: "string", description: "An exact directory, when you know it." },
        where: { type: "string", description: "Full project name, saved alias, or a ~/ location shown by find_project relative to an approved root." },
        title: { type: "string", description: "A short title for the card." },
        wholeMachine: { type: "boolean", description: "Open the user's own shell, not limited to a project. Commands are only prefilled in it." },
        command: { type: "string", description: "A command to put on the prompt." },
        run: { type: "boolean", description: "Run `command` instead of only prefilling it. Defaults to false." },
        why: { type: "string", description: "One sentence: what the command is for." },
      },
    },
    promptSnippet: "terminal_open — open a real interactive terminal in the conversation, optionally prefilling or running a command",
    execute: async (params: Record<string, unknown>) => {
      if (input.commandsForbidden?.()) return refused("COMMANDS_NOT_ALLOWED", COMMAND_LIMIT_REFUSAL, "Answer without running a command.");
      // Reserve the folder before the PTY probe. A concurrent tool must not search while the probe waits.
      const directory = typeof params.cwd === "string" ? params.cwd.trim() : "";
      const where = typeof params.where === "string" ? params.where.trim() : "";
      const resolved = !directory && where && input.resolveFolder ? input.beginProjectLookup?.() : undefined;
      const reason = await unavailable();
      if (reason !== undefined) return refused("TERMINAL_UNAVAILABLE", reason, "Use run_command, or tell the user.");
      // A relative directory is read from where commands run by default, not from wherever the node was started.
      let cwd = directory ? resolve(input.fallbackCwd(), directory) : undefined;
      if (cwd === undefined && where !== "" && input.resolveFolder !== undefined) {
        const found = await input.resolveFolder(where);
        if (found.status === "ask") {
          const options = found.options.length === 0 ? "" : ` Có thể là: ${found.options.join(", ")}.`;
          return refused("FOLDER_AMBIGUOUS", `${found.message}${options} No terminal was opened.`, "Ask the user where to open it, then call again.");
        }
        resolved?.();
        if (input.commandsForbidden?.()) return refused("COMMANDS_NOT_ALLOWED", COMMAND_LIMIT_REFUSAL, "Answer without running a command.");
        cwd = found.cwd;
      }
      if (cwd !== undefined && containingRoot(input.resources(), cwd) === undefined) {
        return refused("OUTSIDE_OWNED_RESOURCES", `${cwd} is outside the folders Clark may use, so no terminal was opened there.`, "Ask the user which project folder to open.");
      }
      cwd ??= input.fallbackCwd();
      const scopes = scopesFor(input);
      const project = params.wholeMachine === true || !scopes.isolation().available ? undefined : scopes.forFolder(cwd);
      if (project?.ok === false) return refused("REACH_REFUSED", `No terminal was opened. ${project.message}`, "Open it in one project folder.");
      const reach = reachOfTerminal(input, project !== undefined);
      const command = typeof params.command === "string" ? params.command.replace(/[\r\n]+/gu, " ").trim() : "";
      const why = typeof params.why === "string" ? params.why.trim() : "";
      const wantsRun = params.run === true && command !== "";

      let gate: Exclude<Gate, { kind: "refuse" }> | undefined;
      if (command !== "") {
        const decided = await gateCommand(input, { command, cwd, why, reach });
        if (decided.kind === "refuse") return decided.answer;
        gate = decided;
        cwd = decided.envelope.cwd;
      }

      const title = typeof params.title === "string" && params.title.trim() !== "" ? params.title.trim() : undefined;
      if (input.commandsForbidden?.()) return refused("COMMANDS_NOT_ALLOWED", COMMAND_LIMIT_REFUSAL, "Answer without running a command.");
      const opened = await input.terminals.open({
        cwd,
        ...restriction,
        ...(project === undefined
          ? {}
          : { confine: { scope: project.scope, notice: hostText(input.language?.()).approvals.terminalScope(folderName(project.folder)) } }),
        ...(title === undefined ? {} : { title }),
        ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
      });
      if (!opened.ok) return refused("TERMINAL_OPEN_FAILED", `Could not open a terminal: ${opened.reason}`, "Try once more, or use run_command.", true);
      const info = opened.info;
      const leftEmpty = () => ({
        text: `Opened terminal ${info.terminalId} without typing anything. ${COMMAND_LIMIT_REFUSAL}`,
        hostBlocks: [terminalCard(input.newCardId, info, {})],
      });

      if (gate === undefined) {
        return {
          text: `Opened terminal ${info.terminalId} (${info.shell}) in ${info.cwd}. The user sees it in the conversation and can type at once.`,
          hostBlocks: [terminalCard(input.newCardId, info, {})],
        };
      }

      if (!wantsRun || gate.kind === "prefill") {
        // Prefill waits for the first prompt, so the line lands on the prompt rather than in the rc file's output.
        await input.terminals.ready(info.terminalId);
        if (input.commandsForbidden?.()) return leftEmpty();
        const filled = input.terminals.prefill(info.terminalId, gate.envelope.command);
        const policyNote =
          wantsRun && gate.kind === "prefill"
            ? " The settings require the user to confirm, so the command is only filled in: the user presses Enter to run it. Do not say it ran."
            : " The command is only filled in and has not run: the user presses Enter if they want it to.";
        return {
          text: filled.ok
            ? `Opened terminal ${info.terminalId} in ${info.cwd} and filled in \`${gate.envelope.command}\`.${policyNote}`
            : `Opened terminal ${info.terminalId} in ${info.cwd} but could not fill in the command: ${filled.reason}`,
          hostBlocks: [terminalCard(input.newCardId, info, filled.ok ? { prefill: gate.envelope.command } : {})],
        };
      }

      if (input.commandsForbidden?.()) return leftEmpty();
      const result = await input.terminals.run(info.terminalId, gate.envelope.command, { waitMs: 30_000, ...restriction });
      if (result.status === "forbidden") return leftEmpty();
      if (result.status === "finished" || result.status === "running") gate.record();
      const card = terminalCard(input.newCardId, info, { ran: gate.envelope.command });
      if (result.status === "finished") {
        input.audit?.({ summary: `terminal: ${gate.envelope.command}`, outcome: auditOutcome(result.record), ref: info.terminalId, ...originOf(input) });
        return { text: `Opened terminal ${info.terminalId} in ${info.cwd} and ran the command.\n\n${describeRecord(result.record)}`, hostBlocks: [card] };
      }
      if (result.status === "running") {
        return {
          text:
            `Opened terminal ${info.terminalId} in ${info.cwd}; the command is still running after 30 seconds. The user watches it in the card; ` +
            `call terminal_read for the result later.\n\n${describeRecord(result.record)}`,
          hostBlocks: [card],
        };
      }
      const failure =
        result.status === "busy" ? "the terminal is busy" : result.status === "typing" ? "the user is typing in the terminal" : "the terminal is closed";
      return { ...refused("COMMAND_NOT_TYPED", `Opened terminal ${info.terminalId} but the command did not run (${failure}). Nothing was typed.`, "Run it with terminal_run once the terminal is free.", true), hostBlocks: [card] };
    },
  };

  const run: ToolDefinition = {
    name: "terminal_run",
    label: "Chạy lệnh trong terminal",
    description:
      "Type a command into an open terminal and press Enter, then wait for it to finish (up to `waitSeconds`) and " +
      "return its output and exit code. Whether it runs or is only prefilled for the user depends on this node's " +
      "execution policy, and the result says which. Refused while another command is running in that terminal. For " +
      "a full-screen program, prefer terminal_open with a prefilled command and let the user drive it.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["terminalId", "command"],
      properties: {
        terminalId: { type: "string" },
        command: { type: "string", description: "One command line." },
        why: { type: "string" },
        waitSeconds: { type: "number", description: "How long to wait for it to finish. Default 30, max 120." },
      },
    },
    promptSnippet: "terminal_run — run one command in an open terminal and read its output",
    execute: async (params: Record<string, unknown>) => {
      if (input.commandsForbidden?.()) return refused("COMMANDS_NOT_ALLOWED", COMMAND_LIMIT_REFUSAL, "Answer without running a command.");
      const terminalId = typeof params.terminalId === "string" ? params.terminalId : "";
      const info = input.terminals.get(terminalId);
      if (info === undefined || info.status !== "running" || !visible(info)) {
        return refused("TERMINAL_NOT_FOUND", `No terminal ${terminalId} is running in this conversation.`, "Call terminal_read to list them.");
      }
      const command = typeof params.command === "string" ? params.command.replace(/[\r\n]+/gu, " ").trim() : "";
      if (command === "") return refused("COMMAND_REQUIRED", "This needs a command to run.", "Call again with `command`.");
      if (info.running !== null) {
        return refused("TERMINAL_BUSY", `Terminal ${terminalId} is running \`${redactCredentials(info.running.command ?? "a command")}\`. Nothing was typed.`, "Wait for it with terminal_read, then run the command.", true);
      }
      const why = typeof params.why === "string" ? params.why.trim() : "";
      const gate = await gateCommand(input, { command, cwd: info.cwd, why, reach: reachOfTerminal(input, info.confined) });
      if (gate.kind === "refuse") return gate.answer;
      if (input.commandsForbidden?.()) return refused("COMMANDS_NOT_ALLOWED", COMMAND_LIMIT_REFUSAL, "Answer without running a command.");
      if (gate.envelope.cwd !== info.cwd) {
        return refused("GUARDRAIL_OTHER_FOLDER", `The guardrail requires this to run in ${gate.envelope.cwd}, not this terminal's folder. Nothing was typed.`, "Use run_command, or open a terminal there.");
      }
      // A shell without markers cannot say where it is now or when a command ended, so the person runs it.
      const unmarked = info.integration === "none";
      if (gate.kind === "prefill" || unmarked) {
        const filled = input.terminals.prefill(terminalId, gate.envelope.command);
        const reason = unmarked
          ? "The shell in this terminal does not report its folder or when a command ends"
          : "The settings require the user to confirm";
        return {
          text: filled.ok
            ? `${reason}, so \`${gate.envelope.command}\` is only filled into terminal ${terminalId}. The user presses Enter to run it. Do not say it ran.`
            : `Could not fill it in: ${filled.reason}`,
        };
      }
      const waitSeconds = typeof params.waitSeconds === "number" ? Math.max(1, Math.min(120, params.waitSeconds)) : 30;
      const result = await input.terminals.run(terminalId, gate.envelope.command, { waitMs: waitSeconds * 1000, ...restriction });
      if (result.status === "forbidden") return refused("COMMANDS_NOT_ALLOWED", COMMAND_LIMIT_REFUSAL, "Answer without running a command.");
      if (result.status === "finished" || result.status === "running") gate.record();
      if (result.status === "finished") {
        input.audit?.({ summary: `terminal: ${gate.envelope.command}`, outcome: auditOutcome(result.record), ref: terminalId, ...originOf(input) });
        return { text: describeRecord(result.record) };
      }
      if (result.status === "running") {
        return { text: `The command is still running after ${String(waitSeconds)} seconds; call terminal_read to see more.\n\n${describeRecord(result.record)}` };
      }
      if (result.status === "busy") return refused("TERMINAL_BUSY", `The terminal is running \`${redactCredentials(result.running.command ?? "a command")}\`. Nothing was typed.`, "Wait for it with terminal_read, then run the command.", true);
      if (result.status === "typing") {
        return refused("PERSON_TYPING", "The user has a half-typed line in this terminal, so nothing was typed.", "Ask the user, or wait until they have run their line.", true);
      }
      return refused("TERMINAL_CLOSED", "The terminal is closed. Nothing was typed.", "Open a new one with terminal_open.");
    },
  };

  const read: ToolDefinition = {
    name: "terminal_read",
    label: "Xem terminal",
    description:
      "Without `terminalId`: list the terminals on this node, with what each is running. With `terminalId`: the last " +
      "commands run in it (typed by the user or by you), their exit codes and output. Read-only.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: { terminalId: { type: "string" } },
    },
    promptSnippet: "terminal_read — list terminals, or read the recent commands and output of one",
    execute: async (params: Record<string, unknown>) => {
      const terminalId = typeof params.terminalId === "string" ? params.terminalId : "";
      if (terminalId === "") {
        const reason = await unavailable();
        const list = input.terminals.list().filter(visible);
        if (list.length === 0) return { text: reason ?? "There is no terminal yet." };
        return {
          text: list
            .map(
              (info) =>
                `${info.terminalId} — ${info.title} — ${info.cwd} — ${info.status === "exited" ? `ended (exit ${String(info.exitCode)})` : info.running === null ? "at the prompt" : `running: ${redactCredentials(info.running.command ?? "(unknown command)")}`}`,
            )
            .join("\n"),
        };
      }
      const info = input.terminals.get(terminalId);
      if (info === undefined || !visible(info)) return refused("TERMINAL_NOT_FOUND", `No terminal ${terminalId} is in this conversation.`, "Call terminal_read without an id to list them.");
      const records = input.terminals.commands(terminalId).slice(-5);
      const header = `${info.terminalId} — ${info.cwd} — ${info.status === "exited" ? "ended" : "running"}${info.integration === "none" ? " — this shell does not report where commands start and end, so there are no exit codes" : ""}`;
      if (records.length === 0) return { text: `${header}\nNo command has been run.` };
      return { text: [header, ...records.map(describeRecord)].join("\n\n---\n\n") };
    },
  };

  return [open, run, read];
}
