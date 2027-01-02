import {
  type PersistentIntent,
  type AppIntentDecision,
  type ChangelogCard,
  type CommandCard,
  type FeedbackCard,
  type FeedbackKind,
  type Instant,
  type MessageBlock,
  type PermissionGrant,
  type Principal,
  type TurnOrigin,
  FEEDBACK_REPOSITORY,
  type SlashCommand,
  type TypedSlashCommand,
  THINKING_LEVELS,
  appIntentNotUnderstood,
  type SkillReach,
  type IntentRun,
  terminalSessionCardSchema,
  isTerminal,
  messageRecordSchema,
} from "@clarkcant/contracts";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { listAutomations, listPermissionGrants, readExecutionPolicy, readThinkingLevel, writeRegisteredPreference } from "@clarkcant/core";
import { appendAuditEvent, appendMessage, getConversation, getTask, listConversations, listProjects, nextMessageSequence } from "@clarkcant/storage";

import { type PageNow, preferredAppIntentLocale } from "../app-intents.ts";
import { conversationLabel } from "../composer-suggestions.ts";
import { type FeedbackHandoff, handFeedbackToAgent, handImprovementToAgent, startCoreImprovement, type CoreImprovementRefusal } from "../core-improvement.ts";
import { readImprovements, dismissImprovement, IMPROVEMENT_WINDOW_DAYS, restoreImprovements } from "../improvements.ts";
import { startBackgroundWork, typedAppIntent } from "../routes/conversations.ts";
import { type NodeServices } from "../services.ts";
import { type WorkView, nodeWork } from "../work-supervisor.ts";
import { CHANGELOG_FALLBACK_URL, changelogCard, readChangelog } from "./changelog.ts";
import { composeFeedback, feedbackComposeCard } from "./product-feedback.ts";
import { usageCardBody } from "./usage-card.ts";
import { capabilityRow } from "./capability-rows.ts";
import { skillStatuses } from "../skill-revisions.ts";
import { instantWords, scheduleWords, scheduleZone } from "../schedule-words.ts";
import { terminalCard } from "../terminal-tools.ts";
import { queryCapabilityGraph } from "../capability-graph.ts";
import { boundProjectRequest } from "../scheduled-project-scope.ts";

/**
 * The host's answers to the composer's slash commands.
 *
 * Each command is answered in the conversation, as an agent message: a sentence, and where there is something to look
 * at or choose, a host-owned card (`command-card`) whose buttons carry out the choice through the same capability the
 * rest of the app uses. Nothing here opens a screen of its own, and no model is asked: a command is the person telling
 * the app something, which the app can answer at once and exactly.
 */

type Locale = "vi" | "en";
type SlashServices = Pick<NodeServices, "runtime" | "conductor" | "serviceHost" | "skills" | "extensions" | "codingAgents" | "taskDispatch" | "search" | "turnControl" | "providerAuth" | "currentModel" | "feedbackGithub" | "widgetDev" | "model" | "modelCatalogue" | "usage" | "projects" | "terminals" | "skillModel">;

export interface SlashCommandAnswer {
  text: string;
  card?: CommandCard | FeedbackCard | ChangelogCard;
  /** Host-owned blocks after the card, such as the approval card a report waits on when the policy asks first. */
  extraBlocks?: MessageBlock[];
  /** Present when the page has something to do as well, such as `/new` leaving for a fresh conversation. */
  appIntent?: AppIntentDecision;
}

const NOTES: Record<SlashCommand, Record<Locale, string>> = {
  new: { vi: "Mở cuộc trò chuyện mới, giữ lại cuộc này", en: "Start a new conversation and keep this one" },
  sessions: { vi: "Việc đang chạy ngầm và các cuộc trò chuyện trước", en: "Background work and earlier conversations" },
  login: { vi: "Đăng nhập vào một dịch vụ AI", en: "Sign in to an AI service" },
  logout: { vi: "Đăng xuất khỏi một dịch vụ AI", en: "Sign out of an AI service" },
  thinking: { vi: "Đặt mức suy nghĩ cho lượt sau", en: "Set how hard the next turn thinks" },
  background: { vi: "Chạy một yêu cầu ở chế độ nền", en: "Run a request in the background" },
  changelog: { vi: "Phiên bản này của Clark có gì mới", en: "What this version of Clark changed" },
  report: { vi: "Báo lỗi hoặc đề xuất tính năng cho ClarkCant", en: "Report a bug or request a feature for ClarkCant" },
  develop: { vi: "Phát triển widget từ một thư mục bạn chọn", en: "Develop a widget from a folder you choose" },
  settings: { vi: "Mở Cài đặt, hoặc mở ở một mục: /settings ai", en: "Open Settings, or open it on a tab: /settings ai" },
  layout: { vi: "Đổi bố cục: /layout stage hoặc /layout classic", en: "Change the layout: /layout stage or /layout classic" },
  model: { vi: "Chọn model trả lời từ tin nhắn sau", en: "Choose the model that answers from your next message" },
  canvas: { vi: "Mở canvas, hoặc đi tới một mục: /canvas ảnh hồi nãy", en: "Open the canvas, or go to something on it: /canvas budget table" },
  tools: { vi: "Mở công cụ đã lưu, hoặc lưu widget mới nhất: /tools save", en: "Open your saved tools, or save the newest widget: /tools save" },
  tray: { vi: "Đổi những gì sẽ đi cùng tin nhắn: /tray remove 2, /tray clear", en: "Change what goes with your message: /tray remove 2, /tray clear" },
  library: { vi: "Mở thư viện những gì bạn và Clark đã tạo", en: "Open the library of what you and Clark made" },
  agents: { vi: "Xem các agent lập trình đang làm gì", en: "See what your coding agents are doing" },
  processes: { vi: "Việc đang chạy hoặc đang chờ, kèm nút Dừng", en: "What is running or waiting, with Stop" },
  automations: { vi: "Việc tự động: tạm dừng, chạy lại hoặc xoá", en: "Automations: pause, resume or remove" },
  projects: { vi: "Dự án đã lập chỉ mục và thư mục được phép", en: "Indexed projects and approved folders" },
  inbox: { vi: "Mở hộp thư", en: "Open the inbox" },
  memory: { vi: "Mở phần Bộ nhớ", en: "Open Memory" },
  usage: { vi: "Xem mức dùng và giới hạn của nhà cung cấp", en: "See usage and provider limits" },
  policy: { vi: "Xem và thu hồi các quyền đã nhớ", en: "See and revoke remembered permissions" },
  improvements: { vi: "Xem việc gì hay trục trặc và nên đổi gì", en: "See what keeps going wrong and what might help" },
  terminal: { vi: "Mở terminal trong cuộc trò chuyện: /terminal <thư mục>", en: "Open a terminal in the conversation: /terminal <folder>" },
  voice: { vi: "Bật giọng nói", en: "Start voice" },
  skills: { vi: "Xem phiên bản kỹ năng: dùng thử, áp dụng, quay lại", en: "See skill versions: try, use or undo one" },
  capabilities: { vi: "Xem thứ gì đang có có thể giúp: /capabilities lịch", en: "See what is here that could help: /capabilities calendar" },
};

/** What the composer's picker says beside a command, in the person's language. */
export function slashCommandNote(command: SlashCommand, locale: Locale): string {
  return NOTES[command][locale];
}

export function slashCommandBlocks(answer: SlashCommandAnswer): MessageBlock[] {
  return [
    { type: "text", format: "plain", content: answer.text, streaming: false },
    ...(answer.card === undefined ? [] : [answer.card as MessageBlock]),
    ...(answer.extraBlocks ?? []),
  ];
}

export async function answerSlashCommand(
  services: SlashServices,
  principal: Principal,
  /** `origin` is who the words came from; absent reads as not the person, so nothing that needs them runs. */
  input: { conversationId: string; typed: TypedSlashCommand; at: () => Instant; origin?: TurnOrigin } & PageNow,
): Promise<SlashCommandAnswer> {
  const deps = { db: services.runtime.db, now: input.at };
  const principalId = services.runtime.identity.ownerPrincipalId;
  const locale = preferredAppIntentLocale(deps, principalId);
  const say = (vi: string, en: string): string => (locale === "vi" ? vi : en);
  const card = (command: SlashCommand, fields: Omit<CommandCard, "type" | "owner" | "cardId" | "command" | "updatedAt">): CommandCard => ({
    type: "command-card",
    owner: "host",
    cardId: services.conductor.newId("card"),
    command,
    updatedAt: input.at(),
    ...fields,
  });
  const { command, argument } = input.typed;

  switch (command) {
    case "new":
      return appIntentAnswer(services, input, locale);

    case "sessions":
      return sessionsAnswer(services, input.conversationId, say, card);

    case "thinking": {
      const current = readThinkingLevel(deps, principalId);
      if (argument === "") {
        const levels = [null, ...THINKING_LEVELS] as const;
        return {
          text: say(
            `Mức suy nghĩ hiện tại: ${current ?? "tự động (model dùng mức mặc định của nó)"}. Chọn mức cho các lượt sau.`,
            `Thinking level now: ${current ?? "auto (the model uses its own default)"}. Choose one for the turns that follow.`,
          ),
          card: card("thinking", {
            title: say("Mức suy nghĩ", "Thinking level"),
            detail: say(
              "Mức cao hơn nghĩ kỹ hơn nhưng chậm và tốn hơn. Model không hỗ trợ một mức sẽ dùng mức gần nhất nó có.",
              "Higher levels think harder but are slower and cost more. A model without a level uses the nearest one it has.",
            ),
            rows: levels.map((level) => ({
              rowId: level ?? "default",
              // Auto is no level at all: nothing is sent, and the model thinks at its own default.
              label: level ?? say("Tự động (mặc định của model)", "Auto (model default)"),
              ...((level ?? undefined) === current ? { current: true } : {}),
              actions:
                (level ?? undefined) === current
                  ? []
                  : [{ actionId: "choose", label: say("Chọn", "Choose"), action: { kind: "set-thinking" as const, level } }],
            })),
          }),
        };
      }
      const wanted = argument.toLowerCase();
      const level = ["auto", "default", "tự động", "tu dong", "mặc định", "mac dinh"].includes(wanted)
        ? null
        : (THINKING_LEVELS as readonly string[]).includes(wanted)
          ? (wanted as (typeof THINKING_LEVELS)[number])
          : undefined;
      if (level === undefined) {
        return {
          text: say(
            `Không có mức suy nghĩ “${argument}”. Các mức: ${THINKING_LEVELS.join(", ")}, hoặc auto để model tự dùng mức mặc định. Gõ /thinking để chọn từ danh sách.`,
            `There is no thinking level "${argument}". Levels: ${THINKING_LEVELS.join(", ")}, or auto for the model's own default. Type /thinking to choose from a list.`,
          ),
        };
      }
      const written = writeRegisteredPreference(deps, { principalId, key: "ai.thinkingLevel", value: level });
      if (!written.ok) return { text: say(`Không đổi được mức suy nghĩ: ${written.message}`, `Could not change the thinking level: ${written.message}`) };
      return {
        text:
          level === null
            ? say(
                "Đã đặt mức suy nghĩ về tự động: từ lượt sau, model dùng mức mặc định của nó.",
                "Thinking is back to auto: from the next turn, the model uses its own default.",
              )
            : say(`Đã đặt mức suy nghĩ ${level}, từ lượt sau.`, `Thinking level set to ${level} from the next turn.`),
      };
    }

    case "background": {
      if (argument === "") {
        return {
          text: say(
            "Gõ yêu cầu sau lệnh, ví dụ: /background tóm tắt các thay đổi tuần này. Việc chạy ở chế độ nền, kết quả báo lại ở đây.",
            "Type the request after the command, for example: /background summarise this week's changes. It runs in the background and reports back here.",
          ),
        };
      }
      const started = startBackgroundWork(services, principal, input.at, input.conversationId, argument);
      if ("refusal" in started) return { text: started.refusal };
      appendAuditEvent(services.runtime.db, {
        auditId: services.conductor.newId("audit"),
        principalId,
        nodeId: services.runtime.identity.nodeId,
        kind: "interaction",
        summary: "started a background request from /background",
        outcome: "done",
        ref: started.sessionId,
        at: input.at(),
      });
      return {
        text:
          started.state === "queued"
            ? say(
                `Đã xếp việc nền vào hàng chờ${started.position === undefined ? "" : ` (thứ ${started.position})`}; nó sẽ chạy khi có chỗ và báo kết quả ở đây. Xem bằng /sessions.`,
                `Queued the background request${started.position === undefined ? "" : ` (position ${started.position})`}; it runs when a slot frees and reports back here. See it with /sessions.`,
              )
            : say(
                "Đã bắt đầu việc nền; kết quả sẽ báo ở đây. Bạn cứ tiếp tục trò chuyện. Xem bằng /sessions.",
                "Started the background request; the result will be reported here. Carry on with the conversation. See it with /sessions.",
              ),
      };
    }

    case "login":
    case "logout":
      return providersAnswer(services, command, say, card);

    case "changelog":
      return changelogAnswer(services, argument, say, input.at);
    case "report":
      return reportAnswer(services, input.conversationId, argument, input.at, say);
    case "develop":
      return developAnswer(services, argument, locale, say);
    case "settings":
    case "layout":
    case "canvas":
    case "tools":
    case "tray":
    case "library":
    case "agents":
    case "inbox":
    case "memory":
    case "voice":
      return appIntentAnswer(services, input, locale);
    case "terminal":
      return terminalAnswer(services, input, say);
    case "model":
      return modelAnswer(services, argument, say, card);
    case "usage": {
      const { text, ...body } = await usageCardBody({ db: services.runtime.db, conversationId: input.conversationId, port: services.usage, locale, at: input.at() });
      return { text, card: card("usage", body) };
    }
    case "policy":
      return policyAnswer(services, input.at, say, card);
    case "capabilities":
      return capabilitiesAnswer(services, input.typed.argument, input.at, locale, say, card);
    case "processes":
      return processesAnswer(services, input.conversationId, say, card);
    case "automations":
      return automationsAnswer(services, input.conversationId, locale, say, card);
    case "projects":
      return projectsAnswer(services, say, card);
    case "improvements":
      return argument === ""
        ? improvementsAnswer(say, card)
        : (skillFindingAnswer(services, input, say, card, locale) ??
          (await agentHandoffAnswer(services, principal, input, say, locale)) ??
          (await feedbackHandoffAnswer(services, principal, input, say)) ??
          changeImprovements(services, principal, input, say, locale));
    case "skills": {
      const edit = /^edit\s+(\S+)(?:\s+(\S+))?$/iu.exec(input.typed.argument);
      return edit === null ? skillsAnswer(services, say, card) : skillEditorAnswer(edit[1] ?? "", edit[2], say, card);
    }
  }
}

/**
 * `/settings`, `/settings <tab>`, `/canvas`, `/tools`, `/tools <name>`, `/tools save`, `/tray <action>` and `/new`: the
 * commands that are app intents.
 *
 * `/settings` opens the Settings the header's gear opens, `/settings <tab>` opens it on that tab, and `/new` leaves
 * for a fresh conversation. The answer is the host's own decision, made by the same `decideAppIntent` that "open
 * settings" typed or spoken reaches, so it is read the same way, writes the same audit record, and the page runs it
 * through the same executor onto the same dialog: no second screen, nothing a model chose, and the conversation and
 * the draft stay where they were. A tab that does not exist opens nothing and is refused by name, listing the tabs by
 * their labels. `/new` reads back the same sentence on both paths, saying where the conversation being left is kept.
 */
function appIntentAnswer(
  services: SlashServices,
  input: { conversationId: string; typed: TypedSlashCommand; at: () => Instant } & PageNow,
  locale: Locale,
): SlashCommandAnswer {
  const typed = `/${input.typed.command} ${input.typed.argument}`.trim();
  const decision = typedAppIntent(services, input.conversationId, typed, input.at, input);
  switch (decision.kind) {
    case "refused":
      return { text: decision.say };
    case "intent":
      return { text: decision.readBack, appIntent: decision };
    default:
      // Neither command asks first, and both are app intents; anything else would be a decision this answer cannot
      // carry out, so it says so rather than claiming the screen changed.
      return { text: appIntentNotUnderstood(locale) };
  }
}

/**
 * `/terminal`: a shell of the person's own, drawn in the conversation by the same host card `POST /terminals` writes.
 * Opening one runs nothing, so no policy decides it; what keeps it theirs is that only their own words open it.
 */
async function terminalAnswer(
  services: SlashServices,
  input: { conversationId: string; typed: TypedSlashCommand; origin?: TurnOrigin },
  say: Say,
): Promise<SlashCommandAnswer> {
  if (input.origin !== "person") {
    return { text: say("Chỉ chính bạn mới mở được terminal. Chưa mở gì.", "Only you can open a terminal. Nothing was opened.") };
  }
  const named = input.typed.argument.replace(/^~(?=$|[\\/])/u, homedir());
  const cwd = named === "" ? homedir() : resolve(homedir(), named);
  const opened = await services.terminals.open({ cwd, conversationId: input.conversationId });
  if (!opened.ok) {
    return { text: say(`Không mở được terminal: ${opened.reason}`, `Couldn't open a terminal: ${opened.reasonEn}`) };
  }
  const card = terminalSessionCardSchema.parse(terminalCard(services.conductor.newId, opened.info, {}));
  return { text: say("Đã mở terminal trong cuộc trò chuyện.", "Opened a terminal in the conversation."), extraBlocks: [card as MessageBlock] };
}

/** The rows of `/policy` that say which mode is in force, and offer the other two to the person's press. */
function modeRows(services: SlashServices, say: Say): CommandCard["rows"] {
  const policy = readExecutionPolicy(
    { db: services.runtime.db, now: services.conductor.now },
    services.runtime.identity.ownerPrincipalId,
  );
  // While everything is refused no mode decides anything, so none is shown as in force and none is offered.
  if (policy.prohibition === "all") {
    return [{
      rowId: "mode-deny",
      label: say("Từ chối mọi việc đang bật", "Deny everything is on"),
      note: say("Mọi việc có tác động đều bị từ chối. Tắt trong Cài đặt → Kiểm soát.", "Every effect is refused. Turn it off in Settings → Control."),
      current: true,
      actions: [],
    }];
  }
  const modes = [
    ["autonomous", say("Tự chủ", "Autonomous"), say("Làm luôn; chỉ hỏi khi có rủi ro đáng kể.", "Acts; asks only when a risk is material.")],
    ["guarded", say("Có rào chắn", "Guarded"), say("Rào chắn xem xét trước những loại việc bạn đã chọn.", "Guardrails judge the classes you chose first.")],
    ["ask", say("Hỏi trước", "Ask first"), say("Hỏi bạn trước mỗi việc có tác động.", "Asks you before every effect.")],
  ] as const;
  return modes.map(([mode, label, note]) => ({
    rowId: `mode-${mode}`,
    label,
    note,
    ...(mode === policy.mode
      ? { current: true, actions: [] }
      : { actions: [{ actionId: "switch", label: say("Chuyển", "Switch"), tone: "neutral" as const, action: { kind: "set-execution-mode" as const, mode } }] }),
  }));
}

/**
 * `/policy`: the mode in force, switched with a press, and the permissions remembered for the person, each revoked with
 * a press. Nothing is granted from here: a permission is only ever remembered from the approval card of its effect.
 */
function policyAnswer(services: SlashServices, at: () => Instant, say: Say, card: CardOf): SlashCommandAnswer {
  const grants = listPermissionGrants(services.runtime.db, services.runtime.identity.ownerPrincipalId, at());
  const covered = (subject: PermissionGrant["subject"]): string => {
    if (subject.kind === "capability") return say(`Công cụ ${subject.capabilityRef}, với bất kỳ người nhận hay nội dung nào`, `The ${subject.capabilityRef} tool, with any recipient or content`);
    return subject.words.join(" ");
  };
  const modes = modeRows(services, say);
  const shown = grants.slice(0, 60 - modes.length);
  return {
    text:
      (modes[0]?.rowId === "mode-deny"
        ? say("“Từ chối mọi việc” đang bật: mọi việc có tác động đều bị từ chối. ", "Deny everything is on: every effect is refused. ")
        : "") +
      (grants.length === 0
        ? say("Chưa nhớ quyền nào, nên mọi việc cần hỏi vẫn được hỏi.", "No permissions are remembered, so everything that needs asking is still asked.")
        : say(
            `Đang nhớ ${grants.length} quyền. Bấm “Thu hồi” để lần sau được hỏi lại.`,
            `${grants.length} remembered permission${grants.length === 1 ? "" : "s"}. Press "Revoke" to be asked again next time.`,
          )),
    card: card("policy", {
      title: say("Chế độ và quyền đã nhớ", "Mode and saved permissions"),
      ...(grants.length > shown.length
        ? { detail: say(`Hiện ${shown.length} quyền đầu; xem tất cả trong Cài đặt → Kiểm soát.`, `Showing the first ${shown.length}; see all in Settings → Control.`) }
        : {}),
      rows: [...modes, ...shown.map((grant) => ({
        rowId: grant.grantId,
        label: clip(covered(grant.subject), 300),
        note: clip(
          [
            ...(grant.subject.kind === "command" ? [grant.subject.root] : []),
            grant.scope === "session"
              ? say("trong một cuộc trò chuyện, tối đa 12 giờ", "one conversation, at most 12 hours")
              : say("luôn cho phép", "always"),
          ].join(" · "),
          500,
        ),
        actions: [{ actionId: "revoke", label: say("Thu hồi", "Revoke"), tone: "danger" as const, action: { kind: "revoke-permission" as const, grantId: grant.grantId } }],
      }))],
    }),
  };
}

/**
 * `/model` and `/model <words>`: the model picker, as a host-owned card. Nothing is chosen here, and opening the card
 * changes nothing: the page draws the picker from the node's catalogue and sign-ins when it is shown, and a choice goes
 * through `POST /model`, checked against the catalogue, only once the person confirms it.
 */
function modelAnswer(services: SlashServices, argument: string, say: Say, card: CardOf): SlashCommandAnswer {
  if (services.modelCatalogue === undefined) {
    return {
      text: say(
        "Clark không có danh sách model để chọn, nên chưa đổi được model ở đây. Không có gì bị thay đổi.",
        "Clark has no list of models to choose from, so the model cannot be changed here. Nothing was changed.",
      ),
    };
  }
  const current = services.currentModel?.() ?? services.model ?? undefined;
  const query = argument.slice(0, 200);
  return {
    text:
      current === undefined
        ? say(
            "Clark chưa có model nào để trả lời. Chọn một model bên dưới; không có gì thay đổi cho tới khi bạn xác nhận.",
            "Clark has no model to answer with yet. Choose one below; nothing changes until you confirm.",
          )
        : say(
            `Model đang dùng: ${current.provider}/${current.id}. Chọn model khác bên dưới; không có gì thay đổi cho tới khi bạn xác nhận.`,
            `Model in use: ${current.provider}/${current.id}. Choose another below; nothing changes until you confirm.`,
          ),
    card: card("model", {
      title: say("Chọn model", "Choose a model"),
      detail: say(
        "Model bạn chọn trả lời từ tin nhắn tiếp theo. Model của nhà cung cấp chưa đăng nhập thì chưa dùng được: đăng nhập bằng /login trước.",
        "The model you choose answers from your next message. A signed-out provider's models cannot be used yet: sign in with /login first.",
      ),
      rows: [],
      picker: { kind: "model", ...(query === "" ? {} : { query }) },
    }),
  };
}

/**
 * `/develop`, `/develop <folder>` and `/develop forget`: the card the person chooses a folder to develop a widget from, or
 * takes a choice back on. Nothing starts here;
 * a press on the card starts the session through the person-only route, as the person.
 */
function developAnswer(services: SlashServices, argument: string, locale: Locale, say: Say): SlashCommandAnswer {
  if (services.widgetDev === undefined) {
    return {
      text: say(
        "Bản Clark này không có phần phát triển widget, nên chưa phát triển được widget từ một thư mục ở đây.",
        "This build of Clark has no widget development, so a widget cannot be developed from a folder here.",
      ),
    };
  }
  // `/develop forget`: the folders Clark may develop in because the person chose them, each with a way to take that back.
  // A folder is always an absolute path, so the word never names one.
  if (argument.toLowerCase() === "forget") {
    const chosen = services.widgetDev.marked().length;
    return {
      text:
        chosen === 0
          ? say("Bạn chưa chọn thư mục nào cho Clark, nên không có gì để thu hồi.", "You have not chosen any folder for Clark, so there is nothing to forget.")
          : say(
              "Đây là những thư mục Clark được phát triển vì bạn đã chọn chúng. Bấm “Thu hồi” ở thư mục nào thì Clark không tự làm việc ở đó nữa, trừ khi nó nằm trong một thư mục khác Clark vẫn được dùng.",
              "These are the folders Clark may develop in because you chose them. Press \"Forget\" on one and Clark no longer works there on its own, unless it lies inside another folder Clark may still use.",
            ),
      card: services.widgetDev.folderCard({ locale, only: "chosen" }),
    };
  }
  return {
    text:
      argument === ""
        ? say(
            "Chọn thư mục chứa widget. Clark sẽ theo dõi nó, dựng lại mỗi lần bạn lưu và hiện widget ngay tại đây.",
            "Choose the folder that holds the widget. Clark watches it, rebuilds on every save and shows the widget right here.",
          )
        : say(
            "Bấm “Phát triển thư mục này” để Clark bắt đầu theo dõi thư mục đó, hoặc chọn một thư mục khác.",
            "Press \"Develop this folder\" to have Clark start watching it, or choose another folder.",
          ),
    card: services.widgetDev.folderCard({ ...(argument === "" ? {} : { proposed: argument }), locale }),
  };
}

/** `/changelog` and `/changelog 1.4`: the release notes embedded with this build, as the host-owned card. */
function changelogAnswer(services: SlashServices, argument: string, say: Say, at: () => Instant): SlashCommandAnswer {
  const answer = readChangelog({ since: argument });
  if (!answer.ok) {
    const typed = argument.slice(0, 60);
    return answer.code === "invalid-version"
      ? {
          text: say(
            `"${typed}" không phải số phiên bản. Thử /changelog 1.4, hoặc /changelog để xem tất cả.`,
            `"${typed}" is not a version. Try /changelog 1.4, or /changelog for everything.`,
          ),
        }
      : { text: changelogUnavailableText(answer, say) };
  }
  const { view } = answer;
  const coverage =
    view.notesCover === undefined
      ? ""
      : say(
          ` Ghi chú này dừng ở commit ${view.notesCover.commit.slice(0, 7)} (${view.notesCover.date}); bản checkout này có thể có thay đổi mới hơn chưa được liệt kê.`,
          ` These notes go up to commit ${view.notesCover.commit.slice(0, 7)} (${view.notesCover.date}); this checkout may include later changes that are not listed.`,
        );
  const installed =
    view.installed.channel === "source"
      ? say(`Bạn đang chạy Clark ${view.installed.version} từ mã nguồn.`, `You are running Clark ${view.installed.version} from source.`) + coverage
      : say(
          `Bạn đang dùng Clark ${view.installed.version}, kênh ${view.installed.channel}.`,
          `You are on Clark ${view.installed.version}, ${view.installed.channel} channel.`,
        );
  const what =
    view.since === undefined
      ? say("Đây là ghi chú phát hành đi kèm bản này.", "Here are the release notes that came with this build.")
      : view.releases.length === 0
        ? say(`Bản này không ghi nhận phiên bản nào sau ${view.since}.`, `This build records no release after ${view.since}.`)
        : say(`Đây là những gì thay đổi sau ${view.since}.`, `Here is what changed after ${view.since}.`);
  return { text: `${installed} ${what}`, card: changelogCard(view, { cardId: services.conductor.newId("card"), at: at() }) };
}

/** The kind a `/report` argument starts with, and the words after it. */
export function reportArgument(argument: string): { kind?: FeedbackKind; text: string } {
  const match = /^(bug|lỗi|loi|feature|feat|tính năng|tinh nang)(?=\s|$)\s*/iu.exec(argument.trim());
  if (match === null) return { text: argument.trim() };
  const word = (match[1] ?? "").toLowerCase();
  const kind: FeedbackKind = word === "bug" || word === "lỗi" || word === "loi" ? "bug" : "feature";
  return { kind, text: argument.trim().slice(match[0].length).trim() };
}

/**
 * `/report`: alone, or with only a kind, the Feedback Composer; with a kind and words, the report prepared through the
 * same service as every other way of reporting and shown as it would be filed. Nothing is sent: the person's Create
 * issue on that card files it. Words without a kind open the composer with them, so the person picks Bug or Feature
 * rather than Clark guessing.
 */
async function reportAnswer(
  services: SlashServices,
  conversationId: string,
  argument: string,
  at: () => Instant,
  say: Say,
): Promise<SlashCommandAnswer> {
  const { kind, text } = reportArgument(argument);
  if (kind === undefined || text === "") {
    return {
      text: say(
        "Kể Clark nghe lỗi bạn gặp hoặc tính năng bạn muốn. Bạn xem trước đúng những gì sẽ được chia sẻ trước khi tạo issue.",
        "Tell Clark about the bug you hit or the feature you want. You see exactly what will be shared before the issue is created.",
      ),
      card: feedbackComposeCard(services, {
        ...(kind === undefined ? {} : { kind }),
        ...(text === "" ? {} : { description: text }),
        source: "slash",
        at,
      }),
    };
  }
  const composed = await composeFeedback(services, {
    request: { kind, description: text, source: "slash", includeDiagnostics: true },
    conversationId,
    at,
  });
  if (!composed.ok) return { text: composed.text };
  const [draft, ...rest] = composed.blocks;
  return { text: composed.text, card: draft as FeedbackCard, extraBlocks: rest };
}

type Say = (vi: string, en: string) => string;

/**
 * Why `/changelog` has no notes to show, what is untouched and how to recover. A missing file comes back with setup; a
 * file that is present but unreadable or off its contract is part of the checkout, so updating the checkout replaces it.
 */
export function changelogUnavailableText(answer: { message: string; missing: boolean }, say: Say): string {
  const preserved = say(
    "Không có gì bị thay đổi: hội thoại và cài đặt vẫn nguyên, Clark vẫn chạy bình thường.",
    "Nothing was changed: your conversation and settings are as they were, and Clark keeps working.",
  );
  const recover = answer.missing
    ? say(
        `Chạy lại bước cài đặt sẽ khôi phục tệp ghi chú; trong lúc đó, lịch sử thay đổi có tại ${CHANGELOG_FALLBACK_URL}.`,
        `Running setup again restores the notes file; until then, the change history is at ${CHANGELOG_FALLBACK_URL}.`,
      )
    : say(
        `Tệp ghi chú có ở đó nhưng không đọc được; cập nhật bản checkout (git pull) sẽ thay nó. Trong lúc đó, lịch sử thay đổi có tại ${CHANGELOG_FALLBACK_URL}.`,
        `The notes file is there but unreadable; updating the checkout (git pull) replaces it. Until then, the change history is at ${CHANGELOG_FALLBACK_URL}.`,
      );
  return `${say("Không đọc được ghi chú phát hành đi kèm bản này", "Could not read the release notes that came with this build")}: ${answer.message}. ${preserved} ${recover}`;
}
type CardOf = (command: SlashCommand, fields: Omit<CommandCard, "type" | "owner" | "cardId" | "command" | "updatedAt">) => CommandCard;
type Row = CommandCard["rows"][number];

const WORK_BADGE: Record<string, { vi: string; en: string; tone: NonNullable<Row["badge"]>["tone"] }> = {
  running: { vi: "đang chạy", en: "running", tone: "active" },
  queued: { vi: "đang chờ", en: "queued", tone: "neutral" },
  done: { vi: "đã xong", en: "done", tone: "success" },
  failed: { vi: "không xong", en: "failed", tone: "danger" },
  stopped: { vi: "đã dừng", en: "stopped", tone: "warning" },
  interrupted: { vi: "bị ngắt", en: "interrupted", tone: "warning" },
};

/** Stop, offered only for work that can still be stopped. */
function stopActions(view: WorkView, say: Say): Row["actions"] {
  return view.state === "running" || view.state === "queued"
    ? [{ actionId: "stop", label: say("Dừng", "Stop"), tone: "danger", action: { kind: "stop-work", workId: view.workId } }]
    : [];
}

const clip = (value: string, max: number): string => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

const WORK_KIND: Record<WorkView["kind"], { vi: string; en: string }> = {
  background: { vi: "Việc nền", en: "Background" },
  command: { vi: "Lệnh", en: "Command" },
  task: { vi: "Tác vụ", en: "Task" },
  terminal: { vi: "Terminal", en: "Terminal" },
  job: { vi: "Cài đặt gói", en: "Package job" },
};

/** `/processes`: everything running or waiting on this node, from the same list the header mark and `/sessions` read. */
function processesAnswer(services: SlashServices, currentId: string, say: Say, card: CardOf): SlashCommandAnswer {
  const work = nodeWork().list();
  const rows: Row[] = work.slice(0, 60).map((view) => {
    const badge = view.idle === true ? { vi: "đang rảnh", en: "idle", tone: "neutral" as const } : WORK_BADGE[view.state];
    const conversation = view.conversationId === undefined ? undefined : getConversation(services.runtime.db, view.conversationId);
    return {
      rowId: `work:${view.workId}`.slice(0, 160),
      label: clip(view.title || say("(chưa có tiêu đề)", "(untitled)"), 300),
      note: [say(WORK_KIND[view.kind].vi, WORK_KIND[view.kind].en), view.agent, shortTime(view.startedAt)].filter((part) => part !== undefined).join(" · "),
      ...(badge === undefined ? {} : { badge: { text: say(badge.vi, badge.en), tone: badge.tone } }),
      actions: [
        ...stopActions(view, say),
        ...(conversation === undefined || view.conversationId === currentId || view.conversationId === undefined
          ? []
          : [{ actionId: "open", label: say("Mở trò chuyện", "Open conversation"), tone: "primary" as const, action: { kind: "open-conversation" as const, conversationId: view.conversationId } }]),
      ],
    };
  });
  return {
    text:
      rows.length === 0
        ? say("Không có việc gì đang chạy.", "Nothing is running.")
        : say(`${work.length} việc đang chạy hoặc đang chờ. Đóng thẻ này không dừng việc nào.`, `${work.length} running or waiting. Leaving this card stops nothing.`),
    card: card("processes", { title: say("Việc đang chạy", "Running work"), rows, empty: say("Không có việc gì đang chạy.", "Nothing is running.") }),
  };
}

const RUN_WORDS: Record<IntentRun["state"], { vi: string; en: string }> = {
  pending: { vi: "đang chờ", en: "waiting" },
  started: { vi: "đã bắt đầu", en: "started" },
  reminded: { vi: "đã nhắc", en: "reminded" },
  failed: { vi: "không xong", en: "failed" },
  skipped: { vi: "đã bỏ qua", en: "skipped" },
};

const DELIVERY_WORDS = {
  succeeded: { vi: "kết quả xong", en: "successes" },
  report: { vi: "báo cáo", en: "reports" },
} as const;

/** The run time limit and the Inbox narrowing kept on an automation, in words. */
function limitWords(intent: PersistentIntent, locale: Locale, say: Say): string[] {
  const limit = intent.do.kind === "task" ? intent.envelope?.budget?.maxWallClockMs : undefined;
  const tokens = intent.do.kind === "task" ? intent.envelope?.budget?.maxTokens : undefined;
  const inbox = intent.envelope?.deliveryTargets?.find((target) => target.kind === "inbox");
  // Failures and questions always reach the Inbox, so they are said whatever was chosen.
  const chosen = (["succeeded", "report"] as const).filter((on) => inbox?.on.includes(on)).map((on) => DELIVERY_WORDS[on][locale]);
  const kept = new Intl.ListFormat(locale, { type: "conjunction" }).format([...chosen, say("lỗi", "failures"), say("câu hỏi", "questions")]);
  return [
    ...(limit === undefined ? [] : [say(`Mỗi lượt dừng sau ${String(limit / 60_000)} phút`, `Each run stops after ${String(limit / 60_000)} min`)]),
    ...(tokens === undefined ? [] : [say(`Mỗi lượt dùng tối đa ${tokens.toLocaleString("vi")} token`, `Each run uses at most ${tokens.toLocaleString("en")} tokens`)]),
    ...(inbox === undefined ? [] : [say(`Hộp thư chỉ nhận ${kept}`, `Inbox gets only ${kept}`)]),
  ];
}

/** `/automations`: what happens on its own, what each last did, and pause, resume or remove. */
function automationsAnswer(services: SlashServices, currentId: string, locale: Locale, say: Say, card: CardOf): SlashCommandAnswer {
  const { db } = services.runtime;
  const nodeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const listed = listAutomations({ db }, services.runtime.identity.ownerPrincipalId, { recentRuns: 1 }).filter(
    (entry) => entry.intent.state !== "removed",
  );
  const rows: Row[] = listed.slice(0, 60).map(({ intent, recentRuns }) => {
    const paused = intent.state === "paused";
    const last = recentRuns[0];
    // A schedule with no time left, whose last run is no longer waiting, has nothing to pause.
    const spent = !paused && intent.schedule !== undefined && intent.nextFireAt === undefined && last !== undefined && last.state !== "pending";
    // "started" stays on the run for good; whether the work is still going is the task's to say.
    const task = spent && last.state === "started" ? getTask(db, last.taskId) : undefined;
    const unfinished = task !== undefined && !isTerminal(task.state);
    const over = spent && !unfinished;
    const state = paused ? ("active" as const) : ("paused" as const);
    // A scheduled project edit resumes only while the message that asked for it can still be read as the owner's.
    const resumable = intent.localProjectRequest === undefined ||
      boundProjectRequest({ db, nodeId: services.runtime.identity.nodeId }, intent.conversationId, intent.principalId, intent.localProjectRequest.messageId);
    const why = say(
      "Không chạy lại được từ đây: không còn đọc được tin nhắn đã yêu cầu việc này. Hãy nhờ Clark đặt lại.",
      "Cannot be resumed here: the message that asked for it can no longer be read. Ask Clark to set it up again.",
    );
    // Times are read in the zone the schedule was written in; without one, in this node's own.
    const when = intent.schedule === undefined ? [] : [
      scheduleWords(intent.schedule, locale, nodeZone, paused ? undefined : intent.nextFireAt),
      ...(paused || intent.nextFireAt === undefined
        ? []
        : [say("Lần tới: ", "Next run: ") + instantWords(intent.nextFireAt, scheduleZone(intent.schedule, nodeZone), locale)]),
    ];
    const lastRun = last === undefined
      ? say("Chưa chạy lần nào", "Has not run yet")
      : say(
          `Lần cuối: ${RUN_WORDS[last.state].vi}, ${instantWords(last.createdAt, scheduleZone(intent.schedule, nodeZone), locale)}`,
          `Last run: ${RUN_WORDS[last.state].en}, ${instantWords(last.createdAt, scheduleZone(intent.schedule, nodeZone), locale)}`,
        );
    return {
      rowId: intent.intentId,
      label: clip(intent.summary, 300),
      note: clip([...when, ...limitWords(intent, locale, say), lastRun, ...(resumable ? [] : [why])].join(" · "), 500),
      badge: paused ? { text: say("tạm dừng", "paused"), tone: "warning" } : unfinished ? { text: say("chưa xong", "not finished"), tone: "neutral" } : over ? { text: say("đã xong", "finished"), tone: "neutral" } : { text: say("đang bật", "on"), tone: "success" },
      actions: [
        ...(spent || (paused && !resumable)
          ? []
          : [{ actionId: "toggle", label: paused ? say("Chạy lại", "Resume") : say("Tạm dừng", "Pause"), tone: "primary" as const, action: { kind: "set-automation" as const, intentId: intent.intentId, state, ...(resumable ? {} : { resumable: false as const }) } }]),
        { actionId: "remove", label: say("Xoá", "Remove"), tone: "danger", action: { kind: "set-automation", intentId: intent.intentId, state: "removed" } },
        ...(intent.conversationId === currentId || getConversation(db, intent.conversationId) === undefined
          ? []
          : [{ actionId: "open", label: say("Mở trò chuyện", "Open conversation"), action: { kind: "open-conversation" as const, conversationId: intent.conversationId } }]),
      ],
    };
  });
  const empty = say("Chưa có việc tự động nào. Nói với Clark điều bạn muốn tự diễn ra.", "No automations yet. Tell Clark what you want to happen on its own.");
  return {
    text: rows.length === 0 ? empty : say(`${listed.length} việc tự động.`, `${listed.length} automation${listed.length === 1 ? "" : "s"}.`),
    card: card("automations", { title: say("Việc tự động", "Automations"), rows, empty }),
  };
}

/** `/projects`: the folders Clark may work in and the projects it has indexed there. Read only. */
function projectsAnswer(services: SlashServices, say: Say, card: CardOf): SlashCommandAnswer {
  const projects = listProjects(services.runtime.db, services.runtime.identity.nodeId, 60);
  const roots = services.projects.roots();
  const rows: Row[] = projects.map((project) => ({
    rowId: project.projectId.slice(0, 160),
    label: clip(project.name, 300),
    note: clip(project.path, 500),
    actions: [],
  }));
  return {
    text:
      rows.length === 0
        ? say("Chưa lập chỉ mục dự án nào.", "No projects are indexed yet.")
        : say(`${rows.length} dự án gần đây nhất.`, `${rows.length} most recent project${rows.length === 1 ? "" : "s"}.`),
    card: card("projects", {
      title: say("Dự án", "Projects"),
      ...(roots.length === 0 ? {} : { detail: clip(say(`Thư mục được phép: ${roots.join(", ")}`, `Approved folders: ${roots.join(", ")}`), 2000) }),
      rows,
      empty: say("Chưa lập chỉ mục dự án nào.", "No projects are indexed yet."),
    }),
  };
}

/**
 * `/improvements`: what the host noticed recurring in its own records. The message keeps none of it: the card reads the
 * list when it is drawn, so deleting the records it came from deletes it here too. The card has no buttons on purpose: a
 * proposal changes nothing. Acting on one is the person's own `/improvements work <id>`.
 */
function improvementsAnswer(say: Say, card: CardOf): SlashCommandAnswer {
  return {
    text: say("Đây là danh sách những gì nhận thấy có thể làm tốt hơn, nếu có.", "This lists anything noticed that could work better."),
    card: card("improvements", {
      title: say("Điều có thể làm tốt hơn", "What could work better"),
      detail: say("Đây chỉ là đề xuất. Chưa có gì được thay đổi.", "These are suggestions only. Nothing has been changed."),
      rows: [],
      picker: { kind: "improvements" },
      empty: say("Danh sách được đọc khi mở trong ứng dụng.", "The list is read when this is open in the app."),
    }),
  };
}

/**
 * `/improvements dismiss <id>` and `/improvements restore`: the person stops being shown a finding, or sees the dismissed
 * ones again. Like `work`, only their own message does it. Anything else is handled as `work`.
 */
function changeImprovements(
  services: SlashServices,
  principal: Principal,
  input: { conversationId: string; typed: TypedSlashCommand; at: () => Instant; origin?: TurnOrigin },
  say: Say,
  locale: Locale,
): SlashCommandAnswer {
  const asked = /^(?:(dismiss)\s+(\S.*)|(restore))$/iu.exec(input.typed.argument);
  if (asked === null) return workOnImprovement(services, principal, input, say, locale);
  if (input.origin !== "person" || principal.principalId !== services.runtime.identity.ownerPrincipalId) {
    return { text: say("Chỉ chủ máy mới đổi được danh sách này, bằng tin nhắn của chính họ. Chưa đổi gì.", "Only the owner can change this list, with their own message. Nothing was changed.") };
  }
  const at = input.at();
  if (asked[3] !== undefined) {
    const count = restoreImprovements(services, at);
    return { text: count === 0
      ? say("Không có mục nào đang bị bỏ qua.", "Nothing is dismissed.")
      : say(`Đã cho hiện lại ${count} mục đã bỏ qua.`, `Showing ${count} dismissed item${count === 1 ? "" : "s"} again.`) };
  }
  const dismissed = dismissImprovement(services, { hypothesisId: asked[2] ?? "", at, locale });
  if (!dismissed.ok) {
    return { text: say("Danh sách hiện không có mục đó. Gõ /improvements để xem lại.", "The list has no such item now. Type /improvements to see it.") };
  }
  return { text: say(
    `Đã bỏ qua: ${dismissed.finding}\nMục này ẩn trong ${IMPROVEMENT_WINDOW_DAYS} ngày. Gõ /improvements restore để hiện lại.`,
    `Dismissed: ${dismissed.finding}\nIt stays hidden for ${IMPROVEMENT_WINDOW_DAYS} days. Type /improvements restore to show it again.`,
  ) };
}

/**
 * `/improvements work <id>`: the person asks for one finding to be worked on in ClarkCant's own repository.
 * Only their own message starts it: an agent or another program can read the list and cannot act on it.
 */
function workOnImprovement(
  services: SlashServices,
  principal: Principal,
  input: { conversationId: string; typed: TypedSlashCommand; at: () => Instant; origin?: TurnOrigin },
  say: Say,
  locale: Locale,
): SlashCommandAnswer {
  const ref = /^work\s+(\S.*)$/iu.exec(input.typed.argument)?.[1];
  if (ref === undefined) {
    return { text: say("Gõ /improvements để xem danh sách, hoặc /improvements work <id> để giao một mục.", "Type /improvements for the list, or /improvements work <id> to hand one over.") };
  }
  if (input.origin !== "person" || principal.principalId !== services.runtime.identity.ownerPrincipalId) {
    return { text: say("Chỉ chủ máy mới giao được việc này, bằng tin nhắn của chính họ. Chưa bắt đầu gì.", "Only the owner can start this, with their own message. Nothing was started.") };
  }
  const result = startCoreImprovement(services, { principal, conversationId: input.conversationId, ref, at: input.at(), locale });
  if (result.ok) {
    appendAuditEvent(services.runtime.db, {
      auditId: services.conductor.newId("audit"), principalId: principal.principalId, nodeId: services.runtime.identity.nodeId,
      kind: "interaction", summary: "started core improvement work from /improvements", outcome: "done", ref: result.taskId, at: input.at(),
    });
    return {
      text: say(
        `Đã giao việc: ${result.finding}\nNó làm trên bản sao riêng của ${result.path}, nhánh ${result.branch}, và được dặn mở pull request nháp. Nó được dặn không merge hay phát hành, và lệnh git, gh của nó bị giới hạn; đây không phải sandbox, nên hãy giữ branch protection cho main. Kết quả sẽ báo ở đây.`,
        `Handed over: ${result.finding}\nIt works on its own copy of ${result.path}, on branch ${result.branch}, and is asked to open a draft pull request. It is asked not to merge or release, and its git and gh commands are limited; this is not a sandbox, so keep branch protection on main. The result is reported here.`,
      ),
    };
  }
  return { text: improvementRefusalText(result, say) };
}

/** Why work on a finding could not start. */
function improvementRefusalText(result: { code: CoreImprovementRefusal; taskId?: string; paths?: string[] }, say: Say): string {
  const why: Record<CoreImprovementRefusal, string> = {
    "unknown-hypothesis": say("Danh sách hiện không có mục đó. Gõ /improvements để xem lại.", "The list has no such item now. Type /improvements to see it."),
    "no-checkout": say(`Chưa thấy bản clone nào của ${FEEDBACK_REPOSITORY} trong thư mục được phép.`, `No clone of ${FEEDBACK_REPOSITORY} was found in the approved folders.`),
    "several-checkouts": say(`Có nhiều bản clone của ${FEEDBACK_REPOSITORY}: ${result.paths?.join(", ") ?? ""}. Chỉ giữ một bản trong thư mục được phép.`, `There are several clones of ${FEEDBACK_REPOSITORY}: ${result.paths?.join(", ") ?? ""}. Keep one in the approved folders.`),
    "already-working": say(`Mục này đang được làm (${result.taskId ?? ""}).`, `This one is already being worked on (${result.taskId ?? ""}).`),
    unavailable: say("Máy này hiện không nhận được việc viết mã.", "This node cannot take code work right now."),
    "no-public-base": say(
      "Không tải được nhánh mặc định của origin, nên chưa bắt đầu gì.",
      "origin's default branch could not be fetched, so nothing was started.",
    ),
  };
  return why[result.code];
}

/**
 * `/skills edit <name>`: the editor for a new version. The card changes nothing by itself: every step in it is a press on
 * the person-only `POST /skill-revisions`.
 */
function skillEditorAnswer(skillName: string, hypothesisId: string | undefined, say: Say, card: CardOf): SlashCommandAnswer {
  return {
    text: say(`Viết phiên bản mới cho kỹ năng ${skillName}.`, `Write a new version of the ${skillName} skill.`),
    card: card("skills", {
      title: clip(say(`Phiên bản mới: ${skillName}`, `New version: ${skillName}`), 300),
      detail: say("Bản đang dùng không đổi cho đến khi bạn thử và áp dụng bản mới.", "The version in use stays until you try and use the new one."),
      rows: [],
      picker: { kind: "skill-editor", skillName: clip(skillName, 200), ...(hypothesisId === undefined ? {} : { hypothesisId: clip(hypothesisId, 400) }) },
      empty: say("Trình soạn mở trong ứng dụng. Trên dòng lệnh, dùng `clarkcant skills propose`.", "The editor opens in the app. From the command line, use `clarkcant skills propose`."),
    }),
  };
}

/**
 * `/improvements work <id> with <agent>`: the owner hands one finding to a coding agent installed here. Their command is
 * written down as their message first, since the agent's task is bound to words of theirs.
 */
async function agentHandoffAnswer(
  services: SlashServices,
  principal: Principal,
  input: { conversationId: string; typed: TypedSlashCommand; at: () => Instant; origin?: TurnOrigin },
  say: Say,
  locale: Locale,
): Promise<SlashCommandAnswer | undefined> {
  const asked = /^work\s+(\S.*)\s+with\s+(\S.*)$/iu.exec(input.typed.argument);
  if (asked === null) return undefined;
  const [, ref = "", named = ""] = asked;
  if (input.origin !== "person" || principal.principalId !== services.runtime.identity.ownerPrincipalId) {
    return { text: say("Chỉ chủ máy mới giao được việc này, bằng tin nhắn của chính họ. Chưa bắt đầu gì.", "Only the owner can start this, with their own message. Nothing was started.") };
  }
  const host = services.codingAgents;
  const wanted = named.trim().toLowerCase();
  const agent = host?.agents.find(({ adapter }) =>
    [adapter.runtimeId, adapter.displayName, ...adapter.spokenNames].some((name) => name.toLowerCase() === wanted));
  if (host === undefined || agent === undefined) {
    const known = host?.agents.map(({ adapter }) => adapter.displayName).join(", ") ?? "";
    return { text: say(
      `Không có công cụ viết mã tên “${named}” trên máy này.${known === "" ? "" : ` Đang biết: ${known}.`} Chưa bắt đầu gì.`,
      `There is no coding agent called “${named}” on this machine.${known === "" ? "" : ` Known: ${known}.`} Nothing was started.`,
    ) };
  }
  const own = recordOwnerCommand(services, input);
  const result = await handImprovementToAgent(services, {
    host, agent, conversationId: input.conversationId, messageId: own, ref, at: input.at(), locale,
  });
  if (!result.ok) {
    return { text: result.code === "agent-refused" ? result.why : improvementRefusalText(result, say) };
  }
  appendAuditEvent(services.runtime.db, {
    auditId: services.conductor.newId("audit"), principalId: principal.principalId, nodeId: services.runtime.identity.nodeId,
    kind: "interaction", summary: `handed core improvement work to ${agent.adapter.displayName} from /improvements`, outcome: "done", ref: result.taskId, at: input.at(),
  });
  const handed = say(
    `Đã giao cho ${agent.adapter.displayName}: ${result.finding}\nNó làm trên bản sao riêng của ${result.path}, nhánh ${result.branch}, bắt đầu từ nhánh mặc định của origin, nên commit chưa đẩy lên đó không nằm trong công việc. Khi nó xong, máy này đẩy nhánh đó và mở pull request nháp; nếu chế độ thực thi yêu cầu hỏi trước, bạn sẽ nhận thẻ duyệt lúc đó, còn nếu chính sách cấm thì không đẩy gì. Không có gì được merge hay phát hành.`,
    `Handed to ${agent.adapter.displayName}: ${result.finding}\nIt works on its own copy of ${result.path}, on branch ${result.branch}, starting from origin's default branch, so commits not pushed there are not part of it. When it finishes, this node pushes that branch and opens a draft pull request; if your execution mode asks first, you get an approval card then, and if your policy forbids it, nothing is pushed. Nothing is merged or released.`,
  );
  return { text: result.notice === undefined ? handed : `${handed}\n\n${result.notice}` };
}

/**
 * `/improvements fix <task> [with <agent>]`: the owner sends what reviewers and checks said about that task's pull
 * request back to a coding agent. Only their own message does it; nothing written on GitHub can start it.
 */
async function feedbackHandoffAnswer(
  services: SlashServices,
  principal: Principal,
  input: { conversationId: string; typed: TypedSlashCommand; at: () => Instant; origin?: TurnOrigin },
  say: Say,
): Promise<SlashCommandAnswer | undefined> {
  const asked = /^fix\s+(\S+)(?:\s+with\s+(\S.*))?$/iu.exec(input.typed.argument);
  if (asked === null) return undefined;
  const [, taskId = "", named] = asked;
  if (input.origin !== "person" || principal.principalId !== services.runtime.identity.ownerPrincipalId) {
    return { text: say("Chỉ chủ máy mới gửi được việc này, bằng tin nhắn của chính họ. Chưa bắt đầu gì.", "Only the owner can send this, with their own message. Nothing was started.") };
  }
  const host = services.codingAgents;
  if (host === undefined) return { text: say("Máy này không chạy công cụ viết mã.", "This node runs no coding agents.") };
  const own = recordOwnerCommand(services, input);
  // The pull request is read with the person's own `gh` sign-in or the token they gave it, as for publishing.
  const access = services.taskDispatch?.githubAccess?.();
  if (access === undefined) return { text: say("Máy này hiện không nhận được việc viết mã.", "This node cannot take code work right now.") };
  const result = await handFeedbackToAgent(services, {
    host, taskId, agent: named, conversationId: input.conversationId, messageId: own, at: input.at(), ...access,
  });
  if (!result.ok) {
    return { text: result.code === "agent-refused" ? result.why : feedbackRefusalText(result.code, taskId, say) };
  }
  appendAuditEvent(services.runtime.db, {
    auditId: services.conductor.newId("audit"), principalId: principal.principalId, nodeId: services.runtime.identity.nodeId,
    kind: "interaction", summary: `sent a pull request's review back to ${result.agent}`, outcome: "done", ref: result.taskId, at: input.at(),
  });
  const skipped = result.leftOut === 0 ? "" : say(
    ` ${String(result.leftOut)} mục đã được bỏ ra vì không xác nhận được người viết có quyền ghi vào kho.`,
    ` ${String(result.leftOut)} entr${result.leftOut === 1 ? "y" : "ies"} were left out: their authors could not be confirmed to have write access to the repository.`,
  );
  const sent = say(
    `Đã gửi cho ${result.agent}: ${String(result.entries)} nhận xét và ${String(result.failedChecks)} kiểm tra lỗi của ${result.url}.${skipped}\nNó làm ở mức hạn chế trên bản sao riêng, chỉ sửa tệp. Khi xong, bạn nhận thẻ duyệt đúng commit; chỉ khi bạn đồng ý mới đẩy lên nhánh ${result.branch}. Không có gì được merge hay phát hành.`,
    `Sent to ${result.agent}: ${String(result.entries)} review entr${result.entries === 1 ? "y" : "ies"} and ${String(result.failedChecks)} failed check(s) of ${result.url}.${skipped}\nIt works at the restricted setting on its own copy and only changes files. When it is done you get an approval card for the exact commit; only your yes pushes it to ${result.branch}. Nothing is merged or released.`,
  );
  return { text: result.notice === undefined ? sent : `${sent}\n\n${result.notice}` };
}

function feedbackRefusalText(code: Exclude<Extract<FeedbackHandoff, { ok: false }>["code"], "agent-refused">, taskId: string, say: Say): string {
  const why: Record<typeof code, string> = {
    "unknown-task": say(`Không thấy việc cải tiến đã xong nào tên ${taskId}. Chưa bắt đầu gì.`, `There is no finished improvement task called ${taskId}. Nothing was started.`),
    "no-agent": say("Nói công cụ viết mã nào: /improvements fix <task> with <tên>. Chưa bắt đầu gì.", "Say which coding agent: /improvements fix <task> with <name>. Nothing was started."),
    "no-checkout": say(`Cần đúng một bản clone của ${FEEDBACK_REPOSITORY} trong thư mục được phép. Chưa bắt đầu gì.`, `Exactly one clone of ${FEEDBACK_REPOSITORY} is needed in the approved folders. Nothing was started.`),
    "no-pull-request": say("Chưa thấy pull request nào của việc này. Chưa bắt đầu gì.", "This work has no pull request. Nothing was started."),
    closed: say("Pull request không còn mở. Chưa bắt đầu gì.", "The pull request is no longer open. Nothing was started."),
    unchecked: say("Không hỏi được GitHub, nên chưa bắt đầu gì.", "GitHub could not be asked, so nothing was started."),
    "nothing-said": say("Không có nhận xét nào của người có quyền ghi và không có kiểm tra lỗi. Chưa bắt đầu gì.", "There is no review by anyone who can write to the repository and no failed check. Nothing was started."),
    "no-branch": say("Không tải được nhánh từ origin, nên chưa bắt đầu gì.", "The branch could not be fetched from origin, so nothing was started."),
    "already-working": say("Đang có một lần sửa cho pull request này. Chưa bắt đầu thêm.", "A fix for this pull request is already running. No second one was started."),
  };
  return why[code];
}

/** The owner's typed command, kept as a message of theirs. */
function recordOwnerCommand(
  services: SlashServices,
  input: { conversationId: string; typed: TypedSlashCommand; at: () => Instant },
): string {
  const { db } = services.runtime;
  const messageId = services.conductor.newId("msg");
  appendMessage(db, messageRecordSchema.parse({
    messageId,
    conversationId: input.conversationId,
    role: "user",
    blocks: [{ type: "text", format: "markdown", content: `/${input.typed.command} ${input.typed.argument}`, streaming: false }],
    authorNodeId: services.runtime.identity.nodeId,
    authorPrincipalId: services.runtime.identity.ownerPrincipalId,
    surface: "composer",
    origin: "person",
    createdAt: input.at(),
    delivery: "accepted",
  }), nextMessageSequence(db, input.conversationId));
  return messageId;
}

/** `/improvements work <id>` on a finding about a skill: it is answered by writing a new version, not by code work. */
function skillFindingAnswer(
  services: SlashServices,
  input: { typed: TypedSlashCommand; at: () => Instant },
  say: Say,
  card: CardOf,
  locale: Locale,
): SlashCommandAnswer | undefined {
  const ref = /^work\s+(\S.*)$/iu.exec(input.typed.argument)?.[1];
  if (ref === undefined) return undefined;
  const finding = readImprovements(services, { at: input.at(), locale }).hypotheses.find((entry) => entry.hypothesisId === ref);
  return finding?.subject.kind === "skill" ? skillEditorAnswer(finding.subject.id, ref, say, card) : undefined;
}

/** `/skills`: the skills kept under revisions, and what the person can do with each now. */
async function skillsAnswer(services: SlashServices, say: Say, card: CardOf): Promise<SlashCommandAnswer> {
  const rows: Row[] = [];
  for (const skill of await skillStatuses(services)) {
    const trial = skill.canary;
    const actions: Row["actions"] = [];
    const press = (actionId: string, label: string, action: "try" | "promote" | "stop-trial" | "rollback" | "report-failure", revisionId?: string, consentedReach?: SkillReach, tone?: "primary" | "danger") =>
      actions.push({
        actionId,
        label,
        ...(tone === undefined ? {} : { tone }),
        action: { kind: "skill-revision", action, skillName: skill.skillName, ...(revisionId === undefined ? {} : { revisionId }), ...(consentedReach === undefined ? {} : { consentedReach }) },
      });
    const candidate = trial === undefined
      ? skill.candidates.find((entry) => entry.ready)
      : skill.candidates.find((entry) => entry.revisionId === trial.revisionId);
    const added = candidate === undefined ? [] : [...candidate.addedReach.tools, ...candidate.addedReach.networkHosts, ...candidate.addedReach.paths];
    if (!skill.setAside && candidate !== undefined) {
      if (trial === undefined) press("try", say("Dùng thử", "Try it"), "try", candidate.revisionId, candidate.addedReach, "primary");
      else if (trial.state === "healthy") press("promote", say("Áp dụng", "Use it"), "promote", candidate.revisionId, candidate.addedReach, "primary");
    }
    if (trial !== undefined) press("stop", say("Dừng thử", "Stop trial"), "stop-trial");
    if (skill.canRollback) press("back", say("Quay lại bản trước", "Go back"), "rollback", undefined, undefined, "danger");
    if (!skill.setAside && (trial !== undefined || skill.activeReason === "promoted")) press("wrong", say("Vừa bị sai", "It went wrong"), "report-failure");

    const state = skill.setAside
      ? say("Tệp kỹ năng đã được sửa nên đang dùng đúng tệp đó.", "The skill's file was changed, so that file is what is used.")
      : trial !== undefined
        ? say(`Đang dùng thử bản ${trial.revisionId.slice(0, 8)}, đã ghi nhận ${trial.outcomes} lần dùng.`, `Trying version ${trial.revisionId.slice(0, 8)}; ${trial.outcomes} use(s) recorded.`)
        : say(`Đang dùng bản ${skill.activeRevisionId.slice(0, 8)}.`, `Using version ${skill.activeRevisionId.slice(0, 8)}.`);
    const undone = skill.regressedRevisionId === undefined
      ? ""
      : say(` Bản ${skill.regressedRevisionId.slice(0, 8)} bị lỗi và đã được hoàn lại.`, ` Version ${skill.regressedRevisionId.slice(0, 8)} failed and was undone.`);
    const reach = added.length === 0 ? "" : say(` Bản mới dùng thêm: ${added.join(", ")}.`, ` The new version also reaches: ${added.join(", ")}.`);
    rows.push({
      rowId: clip(skill.skillName, 160),
      label: clip(skill.skillName, 300),
      // What a button consents to comes first, so clipping cannot hide it.
      note: clip(`${reach}${state}${undone}${skill.evaluationSpend.tokens === 0 ? "" : say(` Đánh giá đã dùng ${skill.evaluationSpend.tokens} token.`, ` Evaluations used ${skill.evaluationSpend.tokens} tokens.`)}`.trim(), 500),
      badge: skill.setAside
        ? { text: say("tệp đã sửa", "file changed"), tone: "warning" }
        : trial !== undefined
          ? { text: say("dùng thử", "on trial"), tone: "active" }
          : { text: skill.activeReason === "rolled-back" ? say("đã quay lại", "went back") : say("đang dùng", "in use"), tone: "success" },
      // A consent too long to show in full is given from the command line, where all of it is printed. A card row takes
      // four buttons: when all four are about the version in use, writing a new one is typed (`/skills edit <name>`),
      // rather than hiding "It went wrong", whose press is what tells the node the skill failed.
      actions: [
        ...(`${reach}`.length > 400 ? actions.filter((entry) => entry.actionId !== "try" && entry.actionId !== "promote") : actions).slice(0, 4),
        ...(skill.setAside ? [] : [{ actionId: "edit", label: say("Viết bản mới", "New version"), action: { kind: "skill-edit" as const, skillName: skill.skillName } }]),
      ].slice(0, 4),
    });
  }
  const empty = say(
    "Chưa theo dõi phiên bản kỹ năng nào. Dùng `clarkcant skills track <tên>` để bắt đầu.",
    "No skill is kept under versions yet. Start with `clarkcant skills track <name>`.",
  );
  return {
    text: rows.length === 0 ? empty : say(`${rows.length} kỹ năng có phiên bản.`, `${rows.length} skill${rows.length === 1 ? "" : "s"} with versions.`),
    card: card("skills", { title: say("Phiên bản kỹ năng", "Skill versions"), rows: rows.slice(0, 60), empty }),
  };
}

function sessionsAnswer(services: SlashServices, currentId: string, say: Say, card: CardOf): SlashCommandAnswer {
  const { db } = services.runtime;
  const untitled = say("(chưa có tiêu đề)", "(untitled)");
  const labelOf = (conversationId: string): string | undefined => {
    const conversation = getConversation(db, conversationId);
    if (conversation === undefined) return undefined;
    return conversationLabel(db, conversationId, conversation.title) || untitled;
  };
  const open = (conversationId: string): Row["actions"] =>
    conversationId === currentId
      ? []
      : [{ actionId: "open", label: say("Mở", "Open"), tone: "primary", action: { kind: "open-conversation", conversationId } }];

  const work: Row[] = nodeWork()
    .list({ includeFinished: true })
    .filter((view) => view.kind === "background")
    .slice(0, 12)
    .map((view) => {
      const badge = WORK_BADGE[view.state];
      const where = view.conversationId === undefined ? undefined : view.conversationId === currentId ? say("cuộc này", "this conversation") : labelOf(view.conversationId);
      return {
        rowId: `work:${view.workId}`,
        label: view.title || untitled,
        note: [say("Việc nền", "Background"), where, shortTime(view.startedAt)].filter((part) => part !== undefined).join(" · "),
        ...(badge === undefined ? {} : { badge: { text: say(badge.vi, badge.en), tone: badge.tone } }),
        actions: [
          ...stopActions(view, say),
          ...(view.conversationId === undefined || where === undefined ? [] : open(view.conversationId)),
        ],
      };
    });

  const answering = new Set(services.turnControl?.running() ?? []);
  const conversations: Row[] = listConversations(db, 16)
    .filter((conversationId) => conversationId !== currentId)
    .slice(0, 15)
    .flatMap((conversationId) => {
      const conversation = getConversation(db, conversationId);
      if (conversation === undefined) return [];
      return [
        {
          rowId: `conversation:${conversationId}`,
          label: conversationLabel(db, conversationId, conversation.title) || untitled,
          note: shortTime(conversation.updatedAt),
          ...(answering.has(conversationId) ? { badge: { text: say("đang trả lời", "answering"), tone: "active" as const } } : {}),
          actions: open(conversationId),
        },
      ];
    });

  const running = work.filter((row) => row.badge?.tone === "active").length + conversations.filter((row) => row.badge !== undefined).length;
  return {
    text:
      work.length + conversations.length === 0
        ? say("Chưa có việc nền hay cuộc trò chuyện nào khác.", "There is no background work or other conversation yet.")
        : say(
            `${running} việc đang chạy, ${conversations.length} cuộc trò chuyện trước. Bấm Mở để xem lại.`,
            `${running} running, ${conversations.length} earlier conversations. Press Open to look back at one.`,
          ),
    card: card("sessions", {
      title: say("Việc và trò chuyện", "Work and conversations"),
      rows: [...work, ...conversations],
      empty: say("Chưa có gì để mở lại.", "Nothing to reopen yet."),
    }),
  };
}

async function providersAnswer(services: SlashServices, command: "login" | "logout", say: Say, card: CardOf): Promise<SlashCommandAnswer> {
  const port = services.providerAuth;
  if (port === undefined) {
    return {
      text: say(
        "Bản Clark này không có phần đăng nhập, nên không có gì để đăng nhập hay đăng xuất ở đây.",
        "This build of Clark has no sign-in, so there is nothing to sign in to or out of here.",
      ),
    };
  }
  let providers;
  try {
    providers = await port.providerAuth();
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    return { text: say(`Không đọc được danh sách nhà cung cấp: ${reason}`, `Couldn't read the providers: ${reason}`) };
  }
  const sourceNote = (source: string | undefined): string | undefined => {
    switch (source) {
      case "stored":
        return say("Clark đã lưu", "Saved by Clark");
      case "environment":
        return say("Khoá lấy từ môi trường (.env hoặc shell)", "Key from the environment (.env or the shell)");
      case "runtime":
        return say("Khoá được trao lúc khởi động", "Key handed over at startup");
      case "models_json":
        return say("Khoá trong tệp cài đặt trên máy", "Key from a settings file on this computer");
      default:
        return undefined;
    }
  };

  if (command === "login") {
    const rows: Row[] = providers.slice(0, 60).map((provider) => {
      const actions: Row["actions"] = [];
      if (provider.oauth !== undefined) {
        actions.push({
          actionId: "oauth",
          label: provider.oauth.subscription ? say("Đăng nhập tài khoản", "Sign in with account") : say("Đăng nhập", "Sign in"),
          tone: "primary",
          action: { kind: "provider-sign-in", providerId: provider.providerId, method: "oauth" },
        });
      }
      if (provider.apiKey) {
        actions.push({
          actionId: "api_key",
          label: say("Dùng API key", "Use an API key"),
          tone: provider.oauth === undefined ? "primary" : "neutral",
          action: { kind: "provider-sign-in", providerId: provider.providerId, method: "api_key" },
        });
      }
      const note = provider.configured ? sourceNote(provider.source) : provider.oauth?.label;
      return {
        rowId: provider.providerId,
        label: provider.name,
        ...(note === undefined ? {} : { note }),
        badge: provider.configured
          ? { text: say("đã đăng nhập", "signed in"), tone: "success" as const }
          : { text: say("chưa đăng nhập", "signed out"), tone: "neutral" as const },
        actions,
      };
    });
    const signedIn = providers.filter((provider) => provider.configured).length;
    return {
      text: say(
        `${signedIn} nhà cung cấp đang đăng nhập. Chọn nhà cung cấp để đăng nhập; trang đăng nhập hoặc ô nhập khoá hiện ngay trong thẻ.`,
        `${signedIn} providers signed in. Choose one to sign in to; its sign-in page or key field opens right in the card.`,
      ),
      card: card("login", {
        title: say("Đăng nhập nhà cung cấp AI", "Sign in to an AI provider"),
        detail: say(
          "Khoá và mã bạn nhập được Clark lưu trên máy và không bao giờ hiện lại trong cuộc trò chuyện.",
          "Clark keeps the keys and codes you enter on its computer, and they never appear in the conversation.",
        ),
        rows,
        empty: say("Không có nhà cung cấp nào để đăng nhập.", "There are no providers to sign in to."),
      }),
    };
  }

  const rows: Row[] = providers
    .filter((provider) => provider.configured)
    .map((provider) => {
      const removable = provider.source === "stored";
      const note = removable
        ? sourceNote(provider.source)
        : provider.source === "environment"
          ? say("Khoá lấy từ môi trường; gỡ nó trong .env hoặc shell", "Key from the environment; remove it in .env or the shell")
          : say("Không phải Clark lưu, nên không gỡ được ở đây", "Not saved by Clark, so it cannot be removed here");
      return {
        rowId: provider.providerId,
        label: provider.name,
        ...(note === undefined ? {} : { note }),
        badge: { text: say("đã đăng nhập", "signed in"), tone: "success" as const },
        actions: removable
          ? [{ actionId: "sign-out", label: say("Đăng xuất", "Sign out"), tone: "danger" as const, action: { kind: "provider-sign-out" as const, providerId: provider.providerId } }]
          : [],
      };
    });
  return {
    text:
      rows.length === 0
        ? say("Chưa đăng nhập nhà cung cấp nào. Gõ /login để đăng nhập.", "No provider is signed in. Type /login to sign in.")
        : say(`${rows.length} nhà cung cấp đang đăng nhập. Chọn nhà cung cấp để đăng xuất.`, `${rows.length} providers signed in. Choose one to sign out of.`),
    card: card("logout", {
      title: say("Đăng xuất nhà cung cấp AI", "Sign out of an AI provider"),
      rows,
      empty: say("Chưa đăng nhập nhà cung cấp nào.", "No provider is signed in."),
    }),
  };
}

/** `2026-10-05 14:03` from an instant: enough to tell conversations apart, without a locale's clock. */
function shortTime(instant: string): string {
  return instant.slice(0, 16).replace("T", " ");
}

/** A command card's rows are bounded; what is past them is counted, not dropped in silence. */
const CAPABILITY_ROWS = 40;

/** `/capabilities [words]`: the capability graph's answer, as a card with nothing on it that grants or installs. */
async function capabilitiesAnswer(
  services: SlashServices,
  need: string,
  at: () => Instant,
  locale: Locale,
  say: (vi: string, en: string) => string,
  card: (command: SlashCommand, fields: Omit<CommandCard, "type" | "owner" | "cardId" | "command" | "updatedAt">) => CommandCard,
): Promise<SlashCommandAnswer> {
  const answer = await queryCapabilityGraph(services, { need, limit: CAPABILITY_ROWS }, at);
  const shown = answer.candidates.length;
  const state = {
    available: say("sẵn sàng", "ready"),
    "needs-enable": say("cần bật", "needs enabling"),
    "needs-connection": say("cần kết nối", "needs a connection"),
    "needs-acquisition": say("cần cài", "needs installing"),
    unavailable: say("chưa dùng được", "not usable now"),
  } as const;
  const incomplete = answer.providers.some((report) => report.state === "failed" || report.state === "timed-out" || report.note !== undefined);
  const detail = [
    ...(answer.matched > shown ? [say(`Còn ${String(answer.matched - shown)} mục nữa không hiện.`, `${String(answer.matched - shown)} more not shown.`)] : []),
    ...(incomplete ? [say("Một vài nguồn chưa trả lời, nên danh sách có thể thiếu.", "Some sources did not answer, so this may be incomplete.")] : []),
  ].join(" ");
  return {
    text:
      shown === 0
        ? say("Không thấy thứ gì đang có khớp với các từ đó.", "Nothing here matches those words.")
        : say(`Có ${String(answer.matched)} mục đang biết có thể giúp.`, `${String(answer.matched)} known things could help.`),
    card: card("capabilities", {
      title: say("Thứ có thể giúp", "What could help"),
      ...(detail === "" ? {} : { detail }),
      rows: answer.candidates.map((candidate) => ({
        rowId: candidate.candidateId,
        ...capabilityRow(candidate, locale),
        badge: { text: state[candidate.availability], tone: candidate.availability === "available" ? "success" : "neutral" },
        actions: [],
      })),
      ...(shown === 0 ? { empty: say("Thử từ khác, hoặc gõ /capabilities để xem tất cả.", "Try other words, or type /capabilities to see everything.") } : {}),
    }),
  };
}
