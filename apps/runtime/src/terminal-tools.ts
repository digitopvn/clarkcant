import { resolve } from "node:path";

import { type ExecutionQuestion, decideExecution, decideWithGrants, guardrailCovers, recordEffectExecution } from "@clarkcant/core";
import { SECRET_SHAPES, type TurnOrigin, nowInstant } from "@clarkcant/contracts";
import type { ToolDefinition } from "@clarkcant/pi-adapter";

import { folderName, type CommandReach } from "./execution-scope.ts";
import { hostText } from "./host-text.ts";
import { decideGuardrailForCommand, scopesFor, type CommandToolDeps } from "./node-tools.ts";
import { containingRoot, preflightCommand, type CommandEnvelope } from "./preflight.ts";
import { commandDigest } from "./run-command.ts";
import { stripControlCharacters } from "./terminal-output.ts";
import { COMMAND_LIMIT_REFUSAL } from "./turn-command-limit.ts";
import type { TerminalCommandRecord, TerminalInfo, TerminalRegistry } from "./terminal-sessions.ts";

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
  const cut = record.truncated || record.output.length > OUTPUT_FOR_MODEL ? " (chỉ phần cuối)" : "";
  const status =
    record.endedAt === undefined
      ? "đang chạy"
      : record.exitCode === null
        ? "đã xong, shell không báo exit code"
        : `exit ${String(record.exitCode)}`;
  return redactCredentials(`$ ${record.command ?? "(không rõ lệnh)"} — ${status}\n\nOutput${cut}:\n${output === "" ? "(không in gì)" : output}`);
}

type Gate =
  | { kind: "refuse"; text: string }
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
    return { kind: "refuse", text: "Lệnh có ký tự điều khiển (tab, escape…), nên không gõ vào terminal. Viết lại lệnh chỉ bằng ký tự thường." };
  }
  const preflight = preflightCommand({
    command: input.command,
    cwd: input.cwd,
    resources: deps.resources(),
    fallbackCwd: deps.fallbackCwd(),
  });
  if (!preflight.ok) return { kind: "refuse", text: preflight.message };
  if (preflight.envelope.kind !== "command") return { kind: "refuse", text: "Chỉ gõ được lệnh shell vào terminal." };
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
      text: `Clark không chạy lệnh này: ${decision.reason}. Không có gì được gõ vào terminal. Người dùng đổi lại trong Cài đặt → Kiểm soát nếu muốn.`,
    };
  }
  let guarded = envelope;
  if (guardrailCovers(policy, envelope)) {
    const judgment = await decideGuardrailForCommand(deps, { policy, envelope, why: input.why, reach: input.reach });
    if (judgment.kind === "refuse") {
      deps.audit?.({ summary: judgment.text, outcome: "refused", ...(origin === undefined ? {} : { origin }) });
      return { kind: "refuse", text: judgment.text };
    }
    if (judgment.kind === "ask") return { kind: "refuse", text: `${judgment.question} Hỏi người dùng rồi đề xuất lại. Chưa có gì được gõ.` };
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
    return availability.ok ? undefined : `Không mở được terminal trên máy này: ${availability.reason}`;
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
      if (input.commandsForbidden?.()) return { text: COMMAND_LIMIT_REFUSAL };
      // Reserve the folder before the PTY probe. A concurrent tool must not search while the probe waits.
      const directory = typeof params.cwd === "string" ? params.cwd.trim() : "";
      const where = typeof params.where === "string" ? params.where.trim() : "";
      const resolved = !directory && where && input.resolveFolder ? input.beginProjectLookup?.() : undefined;
      const reason = await unavailable();
      if (reason !== undefined) return { text: reason };
      // A relative directory is read from where commands run by default, not from wherever the node was started.
      let cwd = directory ? resolve(input.fallbackCwd(), directory) : undefined;
      if (cwd === undefined && where !== "" && input.resolveFolder !== undefined) {
        const found = await input.resolveFolder(where);
        if (found.status === "ask") {
          const options = found.options.length === 0 ? "" : ` Có thể là: ${found.options.join(", ")}.`;
          return { text: `${found.message}${options} Hỏi người dùng muốn mở ở đâu rồi gọi lại.` };
        }
        resolved?.();
        if (input.commandsForbidden?.()) return { text: COMMAND_LIMIT_REFUSAL };
        cwd = found.cwd;
      }
      if (cwd !== undefined && containingRoot(input.resources(), cwd) === undefined) {
        return { text: `${cwd} nằm ngoài các thư mục Clark được dùng, nên không mở terminal ở đó. Hỏi người dùng thư mục dự án cần mở.` };
      }
      cwd ??= input.fallbackCwd();
      const scopes = scopesFor(input);
      const project = params.wholeMachine === true || !scopes.isolation().available ? undefined : scopes.forFolder(cwd);
      if (project?.ok === false) return { text: project.message };
      const reach = reachOfTerminal(input, project !== undefined);
      const command = typeof params.command === "string" ? params.command.replace(/[\r\n]+/gu, " ").trim() : "";
      const why = typeof params.why === "string" ? params.why.trim() : "";
      const wantsRun = params.run === true && command !== "";

      let gate: Exclude<Gate, { kind: "refuse" }> | undefined;
      if (command !== "") {
        const decided = await gateCommand(input, { command, cwd, why, reach });
        if (decided.kind === "refuse") return { text: decided.text };
        gate = decided;
        cwd = decided.envelope.cwd;
      }

      const title = typeof params.title === "string" && params.title.trim() !== "" ? params.title.trim() : undefined;
      if (input.commandsForbidden?.()) return { text: COMMAND_LIMIT_REFUSAL };
      const opened = await input.terminals.open({
        cwd,
        ...restriction,
        ...(project === undefined
          ? {}
          : { confine: { scope: project.scope, notice: hostText(input.language?.()).approvals.terminalScope(folderName(project.folder)) } }),
        ...(title === undefined ? {} : { title }),
        ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
      });
      if (!opened.ok) return { text: `Không mở được terminal: ${opened.reason}` };
      const info = opened.info;
      const leftEmpty = () => ({
        text: `Opened terminal ${info.terminalId} without typing anything. ${COMMAND_LIMIT_REFUSAL}`,
        hostBlocks: [terminalCard(input.newCardId, info, {})],
      });

      if (gate === undefined) {
        return {
          text: `Đã mở terminal ${info.terminalId} (${info.shell}) trong ${info.cwd}. Người dùng thấy nó trong hội thoại và có thể gõ ngay.`,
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
            ? " Cài đặt yêu cầu người dùng xác nhận, nên lệnh chỉ được điền sẵn: người dùng nhấn Enter để chạy. Đừng nói là đã chạy."
            : " Lệnh chỉ được điền sẵn, chưa chạy: người dùng nhấn Enter nếu muốn chạy.";
        return {
          text: filled.ok
            ? `Đã mở terminal ${info.terminalId} trong ${info.cwd} và điền sẵn \`${gate.envelope.command}\`.${policyNote}`
            : `Đã mở terminal ${info.terminalId} trong ${info.cwd} nhưng không điền sẵn được lệnh: ${filled.reason}`,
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
        return { text: `Đã mở terminal ${info.terminalId} trong ${info.cwd} và chạy lệnh.\n\n${describeRecord(result.record)}`, hostBlocks: [card] };
      }
      if (result.status === "running") {
        return {
          text:
            `Đã mở terminal ${info.terminalId} trong ${info.cwd} và lệnh vẫn đang chạy sau 30 giây. Người dùng xem trực tiếp trong thẻ; ` +
            `gọi terminal_read để xem kết quả sau.\n\n${describeRecord(result.record)}`,
          hostBlocks: [card],
        };
      }
      const failure =
        result.status === "busy" ? "terminal đang bận" : result.status === "typing" ? "người dùng đang gõ trong terminal" : "terminal đã đóng";
      return { text: `Đã mở terminal ${info.terminalId} nhưng không chạy được lệnh (${failure}). Không có gì được gõ.`, hostBlocks: [card] };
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
      if (input.commandsForbidden?.()) return { text: COMMAND_LIMIT_REFUSAL };
      const terminalId = typeof params.terminalId === "string" ? params.terminalId : "";
      const info = input.terminals.get(terminalId);
      if (info === undefined || info.status !== "running" || !visible(info)) {
        return { text: `Không có terminal ${terminalId} đang chạy trong hội thoại này. Gọi terminal_read để xem danh sách.` };
      }
      const command = typeof params.command === "string" ? params.command.replace(/[\r\n]+/gu, " ").trim() : "";
      if (command === "") return { text: "Cần một lệnh để chạy." };
      if (info.running !== null) {
        return { text: `Terminal ${terminalId} đang chạy \`${redactCredentials(info.running.command ?? "một lệnh")}\`. Chờ nó xong (terminal_read) rồi chạy lệnh mới.` };
      }
      const why = typeof params.why === "string" ? params.why.trim() : "";
      const gate = await gateCommand(input, { command, cwd: info.cwd, why, reach: reachOfTerminal(input, info.confined) });
      if (gate.kind === "refuse") return { text: gate.text };
      if (input.commandsForbidden?.()) return { text: COMMAND_LIMIT_REFUSAL };
      if (gate.envelope.cwd !== info.cwd) {
        return { text: `Guardrail yêu cầu chạy trong ${gate.envelope.cwd}, khác thư mục của terminal này. Không có gì được gõ; dùng run_command hoặc mở terminal ở đó.` };
      }
      // A shell without markers cannot say where it is now or when a command ended, so the person runs it.
      const unmarked = info.integration === "none";
      if (gate.kind === "prefill" || unmarked) {
        const filled = input.terminals.prefill(terminalId, gate.envelope.command);
        const reason = unmarked
          ? "Shell trong terminal này không báo thư mục hiện tại và lúc lệnh kết thúc"
          : "Cài đặt yêu cầu người dùng xác nhận";
        return {
          text: filled.ok
            ? `${reason}, nên \`${gate.envelope.command}\` chỉ được điền sẵn trong terminal ${terminalId}. Người dùng nhấn Enter để chạy. Đừng nói là đã chạy.`
            : `Không điền sẵn được: ${filled.reason}`,
        };
      }
      const waitSeconds = typeof params.waitSeconds === "number" ? Math.max(1, Math.min(120, params.waitSeconds)) : 30;
      const result = await input.terminals.run(terminalId, gate.envelope.command, { waitMs: waitSeconds * 1000, ...restriction });
      if (result.status === "forbidden") return { text: COMMAND_LIMIT_REFUSAL };
      if (result.status === "finished" || result.status === "running") gate.record();
      if (result.status === "finished") {
        input.audit?.({ summary: `terminal: ${gate.envelope.command}`, outcome: auditOutcome(result.record), ref: terminalId, ...originOf(input) });
        return { text: describeRecord(result.record) };
      }
      if (result.status === "running") {
        return { text: `Lệnh vẫn đang chạy sau ${String(waitSeconds)} giây; gọi terminal_read để xem tiếp.\n\n${describeRecord(result.record)}` };
      }
      if (result.status === "busy") return { text: `Terminal đang chạy \`${redactCredentials(result.running.command ?? "một lệnh")}\`. Không có gì được gõ.` };
      if (result.status === "typing") {
        return { text: "Người dùng đang gõ dở một dòng lệnh trong terminal này, nên không có gì được gõ. Hỏi người dùng hoặc chờ họ chạy xong dòng đó." };
      }
      return { text: "Terminal đã đóng. Không có gì được gõ." };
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
        if (list.length === 0) return { text: reason ?? "Chưa có terminal nào." };
        return {
          text: list
            .map(
              (info) =>
                `${info.terminalId} — ${info.title} — ${info.cwd} — ${info.status === "exited" ? `đã kết thúc (exit ${String(info.exitCode)})` : info.running === null ? "ở prompt" : `đang chạy: ${redactCredentials(info.running.command ?? "(không rõ lệnh)")}`}`,
            )
            .join("\n"),
        };
      }
      const info = input.terminals.get(terminalId);
      if (info === undefined || !visible(info)) return { text: `Không có terminal ${terminalId} trong hội thoại này.` };
      const records = input.terminals.commands(terminalId).slice(-5);
      const header = `${info.terminalId} — ${info.cwd} — ${info.status === "exited" ? "đã kết thúc" : "đang chạy"}${info.integration === "none" ? " — shell này không báo điểm bắt đầu/kết thúc lệnh, nên exit code không có" : ""}`;
      if (records.length === 0) return { text: `${header}\nChưa có lệnh nào được chạy.` };
      return { text: [header, ...records.map(describeRecord)].join("\n\n---\n\n") };
    },
  };

  return [open, run, read];
}
