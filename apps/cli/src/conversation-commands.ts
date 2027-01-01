import { readFileSync } from "node:fs";

import {
  AGENT_SHELL_VARIABLE,
  type CapabilityGraphResponse,
  MACHINE_SURFACE_HEADER,
  type ImprovementsResponse,
  type InboxResponse,
  type SkillRevisionAnswer,
  type SkillStatus,
  type SkillStatusList,
  type MessageBlock,
  isHostWrittenMessage,
  messageBlocksAsText,
} from "@clarkcant/contracts";

/**
 * The commands that read a conversation page, the inbox and background work, and answer one of Clark's questions.
 *
 * Each is one request to a public route. None of them decides an approval: that is the person's, in the app.
 */

export interface CommandContext {
  rest: string[];
  flags: Map<string, string | true>;
  env: Readonly<Record<string, string | undefined>>;
  markedAncestor: () => boolean;
  call: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: unknown }>;
  expectOk: (result: { status: number; body: unknown }) => unknown;
  print: (value: unknown, text: () => string) => void;
  notice: (text: string) => void;
  refuse: (message: string) => never;
}

/** Repeated `--option` values are kept in one flag, separated by a character an option id cannot hold. */
export const OPTION_SEPARATOR = "\n";

const ANSWER_IS_YOURS =
  "a question Clark asks is for you to answer. This command was started by Clark, so nothing was sent to the node. " +
  "Answer it on its card in the app, or run clarkcant answer in a terminal of your own outside ClarkCant";

const value = (flags: Map<string, string | true>, name: string): string | undefined => {
  const found = flags.get(name);
  return typeof found === "string" ? found : undefined;
};

/**
 * A question card keeps the state it was asked in; what became of it is a later record naming the same question. The
 * text of a page says the later state, for the cards whose record is on that page.
 */
function withSettledQuestions<Message extends { blocks?: MessageBlock[] }>(messages: Message[]): Message[] {
  const decisions = new Map<string, string>();
  for (const block of messages.flatMap((message) => message.blocks ?? [])) {
    if (block.type !== "tool-activity") continue;
    const { questionId, decision } = block.args;
    if (typeof questionId === "string" && typeof decision === "string") decisions.set(questionId, decision);
  }
  return messages.map((message) => ({
    ...message,
    blocks: (message.blocks ?? []).map((block) => {
      const decision = block.type === "question-card" ? decisions.get(block.questionId) : undefined;
      return decision === undefined ? block : ({ ...block, status: decision } as MessageBlock);
    }),
  }));
}

/** `clarkcant read`: the newest page unless a page was asked for. */
export async function readCommand(context: CommandContext): Promise<number> {
  const { flags, rest } = context;
  const conversationId = rest[0];
  if (conversationId === undefined) context.refuse("read needs a conversation id: clarkcant read <conversationId>");

  const windowName = value(flags, "window");
  const after = value(flags, "after");
  const before = value(flags, "before");
  const limit = value(flags, "limit");
  if (windowName !== undefined && windowName !== "latest" && windowName !== "oldest") context.refuse("--window is latest or oldest");
  if ([windowName, after, before].filter((given) => given !== undefined).length > 1) {
    context.refuse("ask for one page: --window, --after or --before, not several");
  }

  const query = new URLSearchParams();
  // The node names only the newest window; the oldest page is the one after sequence 0.
  if (after !== undefined) query.set("after", after);
  else if (before !== undefined) query.set("before", before);
  else if (windowName === "oldest") query.set("after", "0");
  else query.set("window", "latest");
  if (limit !== undefined) query.set("limit", limit);

  const timeline = context.expectOk(
    await context.call("GET", `/conversations/${encodeURIComponent(conversationId)}/timeline?${query.toString()}`),
  ) as {
    messages?: { role?: string; blocks?: MessageBlock[]; hostWritten?: unknown }[];
    window?: { fromSequence?: number; toSequence?: number; hasOlder?: boolean; hasNewer?: boolean };
  };
  context.print(timeline, () =>
    withSettledQuestions(timeline.messages ?? [])
      // A message the host wrote so a turn could run is nobody's words, so it is never printed as "you".
      .map((message) =>
        isHostWrittenMessage(message)
          ? "(approved, Clark carries on)"
          : `${message.role === "user" ? "you" : "clark"}: ${messageBlocksAsText(message.blocks ?? [])}`,
      )
      .join("\n\n"),
  );
  // Said on stderr, so redirected output holds the conversation and nothing else.
  const page = timeline.window;
  if (page?.hasOlder === true && page.fromSequence !== undefined) context.notice(`older messages: --before ${String(page.fromSequence)}`);
  if (page?.hasNewer === true && page.toSequence !== undefined) context.notice(`newer messages: --after ${String(page.toSequence)}`);
  return 0;
}

/** `clarkcant inbox`: what waits for the person, then the notices. */
export async function inboxCommand(context: CommandContext): Promise<number> {
  const inbox = context.expectOk(await context.call("GET", "/inbox")) as InboxResponse;
  context.print(inbox, () => {
    const waiting = inbox.waiting.map((item) => {
      switch (item.kind) {
        case "question":
          return `question  ${item.conversationId} ${item.questionId}  ${item.prompt}`;
        case "command-approval":
        case "task-approval":
          return `approval  ${item.approvalId}  (decide it in the app)`;
        default:
          return `${item.kind}  (answer it in the app)`;
      }
    });
    const notices = inbox.notices.map(
      (notice) => `${notice.readAt === undefined ? "*" : " "} ${notice.noticeId}  ${notice.title}`,
    );
    return [
      waiting.length === 0 ? "Nothing is waiting for you." : `Waiting for you:\n${waiting.join("\n")}`,
      notices.length === 0 ? "No notices." : `Notices (* unread):\n${notices.join("\n")}`,
    ].join("\n\n");
  });
  return 0;
}

/** `clarkcant work [--all] [-c <id>]` and `clarkcant work stop <workId>`. */
export async function workCommand(context: CommandContext): Promise<number> {
  const { rest, flags } = context;
  if (rest[0] === "stop") {
    const workId = rest[1];
    if (workId === undefined) context.refuse("work stop needs a work id: clarkcant work stop <workId>");
    const stopped = context.expectOk(await context.call("POST", `/work/${encodeURIComponent(workId)}/cancel`)) as { outcome?: string };
    context.print(stopped, () => `${workId}  ${stopped.outcome ?? "asked to stop"}`);
    return 0;
  }
  if (rest[0] !== undefined) context.refuse("work takes no argument, or: clarkcant work stop <workId>");

  const query = new URLSearchParams();
  const conversationId = value(flags, "c") ?? value(flags, "conversation");
  if (conversationId !== undefined) query.set("conversationId", conversationId);
  if (flags.has("all")) query.set("includeFinished", "1");
  const suffix = query.size === 0 ? "" : `?${query.toString()}`;
  const listed = context.expectOk(await context.call("GET", `/work${suffix}`)) as { work: { workId: string; state: string; title: string }[] };
  context.print(listed, () =>
    listed.work.length === 0
      ? "No background work."
      : listed.work.map((item) => `${item.workId}  ${item.state}  ${item.title}`).join("\n"),
  );
  return 0;
}

/** `clarkcant answer <conversationId> <questionId> [text] [--option <id>]... [--yes|--no]`. */
export async function answerCommand(context: CommandContext): Promise<number> {
  const { rest, flags, env } = context;
  // Before anything is sent: Clark answering its own question would be a program speaking for the person.
  if ((env[AGENT_SHELL_VARIABLE] ?? "") !== "" || context.markedAncestor()) context.refuse(ANSWER_IS_YOURS);
  const [conversationId, questionId, ...words] = rest;
  if (conversationId === undefined || questionId === undefined) {
    context.refuse("answer needs the question: clarkcant answer <conversationId> <questionId> [text]");
  }
  if (flags.has("yes") && flags.has("no")) context.refuse("answer --yes or --no, not both");
  const text = words.join(" ").trim();
  const optionIds = value(flags, "option")?.split(OPTION_SEPARATOR);
  const confirmed = flags.has("yes") ? true : flags.has("no") ? false : undefined;
  if (text === "" && optionIds === undefined && confirmed === undefined) {
    context.refuse("answer needs something to say: text, --option <id>, --yes or --no");
  }
  const answered = context.expectOk(
    await context.call(
      "POST",
      `/conversations/${encodeURIComponent(conversationId)}/questions/${encodeURIComponent(questionId)}/answer`,
      {
        ...(text === "" ? {} : { text }),
        ...(optionIds === undefined ? {} : { optionIds }),
        ...(confirmed === undefined ? {} : { confirmed }),
      },
      // Marked as a program on the HTTP API, so the answer is never recorded as given on the card.
      { [MACHINE_SURFACE_HEADER]: "cli-api" },
    ),
  ) as { note?: string };
  context.print(answered, () => `Answered. Read the reply with: clarkcant read ${conversationId}`);
  return 0;
}

/** `clarkcant improvements`: what keeps going wrong and what might help. Reading it changes nothing. */
export async function improvementsCommand(context: CommandContext): Promise<number> {
  const answer = context.expectOk(await context.call("GET", "/improvements")) as ImprovementsResponse;
  context.print(answer, () =>
    [
      answer.hypotheses.length === 0
        ? `Nothing has recurred often enough in the last ${String(answer.windowDays)} days to suggest a change.`
        : answer.hypotheses.map((hypothesis) => `${hypothesis.finding}\n  ${hypothesis.proposedChange}`).join("\n"),
      ...(answer.dismissed === 0 ? [] : [`${String(answer.dismissed)} dismissed (type /improvements restore in the app to show them).`]),
    ].join("\n"),
  );
  return 0;
}

const SKILLS_ARE_YOURS = "changing which version of a skill is used is the person's: run this from your own terminal";

/** `clarkcant skills`: the skills kept under versions, and the person's actions on them. */
export async function skillsCommand(context: CommandContext): Promise<number> {
  const { rest, flags, env } = context;
  const [verb, skillName, argument] = rest;
  const describe = (skill: SkillStatus): string =>
    [
      `${skill.skillName}  using ${skill.activeRevisionId.slice(0, 12)} (${skill.activeReason})${skill.setAside ? "  [file changed: the file itself is used]" : ""}`,
      ...(skill.canary === undefined ? [] : [`  on trial ${skill.canary.revisionId.slice(0, 12)}: ${skill.canary.state}, ${String(skill.canary.outcomes)} use(s)`]),
      ...(skill.regressedRevisionId === undefined ? [] : [`  failed and undone: ${skill.regressedRevisionId.slice(0, 12)}`]),
      ...(skill.evaluationSpend.tokens === 0 ? [] : [`  evaluations used ${String(skill.evaluationSpend.tokens)} tokens ($${skill.evaluationSpend.costUsd.toFixed(4)})`]),
      ...skill.candidates.map((candidate) => {
        const added = [...candidate.addedReach.tools, ...candidate.addedReach.networkHosts, ...candidate.addedReach.paths];
        return `  candidate ${candidate.revisionId}: ${candidate.ready ? "ready" : (candidate.code ?? "not ready")}${added.length === 0 ? "" : `; also reaches ${added.join(", ")}`}`;
      }),
    ].join("\n");

  if (verb === undefined || verb === "list") {
    const listed = context.expectOk(await context.call("GET", "/skill-revisions")) as SkillStatusList;
    context.print(listed, () => (listed.skills.length === 0 ? "No skill is kept under versions yet." : listed.skills.map(describe).join("\n")));
    return 0;
  }
  if ((env[AGENT_SHELL_VARIABLE] ?? "") !== "" || context.markedAncestor()) context.refuse(SKILLS_ARE_YOURS);
  if (skillName === undefined) context.refuse(`skills ${verb} needs a skill name`);
  const needs = (what: string): string => argument ?? context.refuse(`skills ${verb} needs ${what}`);
  const fileText = (path: string): string => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return context.refuse(`${path} could not be read`);
    }
  };

  let body: Record<string, unknown>;
  switch (verb) {
    case "track":
      body = { action: "track", skillName };
      break;
    case "propose":
      body = { action: "propose", skillName, content: fileText(needs("the file with the new text")) };
      break;
    case "evaluate": {
      const [, , , suitePath] = rest;
      if (suitePath === undefined) context.refuse("skills evaluate needs <name> <revision> <suite.json>");
      let suite: unknown;
      try {
        suite = JSON.parse(fileText(suitePath));
      } catch {
        context.refuse(`${suitePath} is not JSON`);
      }
      body = { action: "evaluate", skillName, revisionId: needs("the revision"), suite };
      break;
    }
    case "try":
    case "promote": {
      const revisionId = needs("the revision");
      // Consent is to what the node says this revision adds, printed by `clarkcant skills`, and only when asked for.
      let consentedReach;
      if (flags.has("allow-new-reach")) {
        const listed = context.expectOk(await context.call("GET", "/skill-revisions")) as SkillStatusList;
        consentedReach = listed.skills.find((skill) => skill.skillName === skillName)?.candidates.find((entry) => entry.revisionId === revisionId)?.addedReach;
      }
      body = { action: verb, skillName, revisionId, ...(consentedReach === undefined ? {} : { consentedReach }) };
      break;
    }
    case "stop-trial":
    case "rollback":
    case "report-failure":
      body = { action: verb, skillName };
      break;
    default:
      return context.refuse("skills takes list, track, propose, evaluate, try, promote, stop-trial, rollback or report-failure");
  }
  const answer = context.expectOk(await context.call("POST", "/skill-revisions", body)) as SkillRevisionAnswer;
  context.print(answer, () =>
    [
      ...(answer.verdict === undefined ? [] : [`Evaluation: ${answer.verdict}`]),
      ...(answer.revisionId === undefined ? [] : [`Revision: ${answer.revisionId}`]),
      describe(answer.skill),
    ].join("\n"),
  );
  return 0;
}

/** `clarkcant capabilities [words…]`: what is already known on the node that could help, from the same query Clark asks. */
export async function capabilitiesCommand(context: CommandContext): Promise<number> {
  const need = context.rest.join(" ").trim();
  const limit = value(context.flags, "limit");
  const query = new URLSearchParams();
  if (need !== "") query.set("need", need);
  if (limit !== undefined) query.set("limit", limit);
  const asked = query.toString();
  const answer = context.expectOk(
    await context.call("GET", `/capabilities/graph${asked === "" ? "" : `?${asked}`}`),
  ) as CapabilityGraphResponse;
  context.print(answer, () => {
    const rows = answer.candidates.map(
      (candidate) => `${candidate.source}  ${candidate.form}  ${candidate.availability}  ${candidate.title}  (${candidate.provenance.origin}, ${candidate.provenance.trust})`,
    );
    const silent = answer.providers.filter((report) => report.state === "failed" || report.state === "timed-out" || report.note !== undefined);
    return [
      rows.length === 0 ? "Nothing known on this node matches." : rows.join("\n"),
      ...(answer.matched > rows.length ? [`${String(answer.matched - rows.length)} more not listed (--limit, at most 100).`] : []),
      ...silent.map((report) => `not complete: ${report.providerId.replace("dprov_", "")}: ${report.note ?? report.state}`),
    ].join("\n");
  });
  return 0;
}
