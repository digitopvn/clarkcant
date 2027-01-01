import { z } from "zod";

import { THINKING_LEVELS, executionModeSchema } from "./preferences.ts";
import { instantSchema } from "./primitives.ts";
import { skillReachSchema } from "./skill-evolution.ts";

/**
 * The commands a person can type after `/` in the composer.
 *
 * Each one is answered by the host, in the conversation, as an agent message carrying a widget: nothing about the
 * application is hidden behind a screen of its own, and nothing needs one. `/sessions` lists the work running in the
 * background and the conversations before this one, `/login` and `/logout` sign in to and out of AI providers,
 * `/thinking` sets how hard the next turn thinks, `/background` runs a request beside the conversation, `/new`
 * starts a conversation of its own while keeping this one, `/changelog` shows what this version of Clark changed
 * (`/changelog 1.4`: what changed after 1.4), `/report` files a bug report or a feature request on ClarkCant itself
 * (`/report bug …`, `/report feature …`; alone, it brings up the Feedback Composer), and `/develop` lets the person
 * choose a folder to develop a widget from live in the conversation (`/develop <folder>`: that folder; `/develop forget`:
 * the folders Clark may develop in because the person chose them, to take one back), and `/settings` opens the existing
 * Settings dialog over the conversation (`/settings ai`: on that tab), through the same `settings.open` and `settings.tab`
 * app intents the header's gear and "open settings" reach.
 * `/layout stage` or `/layout classic` changes how the app is laid out, through the same `shell.select` app intent a
 * sentence and the Settings control reach; `/layout` alone opens Settings where the choice is.
 * `/model` brings up the model picker: every provider and model this node can run, which one is in use, which providers
 * are signed in, and a choice that changes nothing until the person confirms it (`/model <words>`: the picker, searching
 * for those words).
 * `/canvas` opens the canvas (`/canvas beside`: beside the chat), and what follows it is either one of the canvas's own
 * actions (`/canvas overview`, `/canvas arrange`, `/canvas undo`…) or words about something on it, which it goes to
 * (`/canvas ảnh hồi nãy`): the same app intents a sentence, a click and Clark reach.
 * `/tools` opens the tools the person saved (`/tools <name>`: on that one), and `/tools save` opens the form that saves
 * the newest mini-app here as one, through the same `tools.open` and `tools.save` app intents a click reaches.
 * `/library` opens what the person and Clark made, through the same `artifacts.open` app intent "open my documents"
 * reaches.
 * `/agents` opens the coding agents’ work, through the same `agents.open` app intent "show my agents" reaches.
 * `/tray` changes what the person has brought to the composer: `/tray attach`, `/tray remove 2`, `/tray pin 1`,
 * `/tray clear`. The same app intents a press and a sentence reach; the files themselves stay where they are.
 *
 * `/usage` shows what this conversation's model session has used and the 5-hour and weekly subscription limits the
 * providers themselves reported, each with its source and time; a figure nobody reported is named unknown.
 *
 * `/processes` lists the work running or waiting now, each with a Stop button and a way to its conversation.
 * `/automations` lists what happens on its own, each with what it last did, and pauses, resumes or removes it.
 * `/projects` lists the projects Clark has indexed and the folders it may work in. `/inbox` and `/memory` open the
 * inbox and the Memory settings, through the same app intents a sentence and a click reach.
 *
 * `/terminal` opens a shell of the person's own in the conversation (`/terminal <folder>`: in that folder), and only for
 * what the person typed or said themselves. `/voice` starts voice through the same `voice.open` app intent the button
 * reaches.
 *
 * `/policy` lists the permissions the person asked to have remembered, each with a button that revokes it.
 *
 * `/improvements` lists what keeps going wrong, with how often and what might help. It only reads; nothing is changed.
 * The list is read when the card is drawn and is not stored in the message, so it never outlives its records.
 *
 * `/skills` lists the skills kept under revisions, with buttons to try, use, undo or report a version.
 *
 * `/capabilities <words>` lists what is already known here that could help with those words (`/capabilities`: all of
 * it), each with where it came from and whether it is ready: the same query Clark's own `find_capabilities` asks.
 *
 * The node is the one place that decides what a command means; the composer offers the same list after `/`, so a
 * command is something a person can find rather than something they have to know.
 */
export const SLASH_COMMANDS = [
  "new",
  "sessions",
  "login",
  "logout",
  "thinking",
  "background",
  "changelog",
  "report",
  "develop",
  "settings",
  "layout",
  "model",
  "canvas",
  "tools",
  "tray",
  "library",
  "agents",
  "policy",
  "usage",
  "capabilities",
  "processes",
  "automations",
  "projects",
  "inbox",
  "memory",
  "improvements",
  "terminal",
  "voice",
  "skills",
] as const;
export const slashCommandSchema = z.enum(SLASH_COMMANDS);
export type SlashCommand = z.infer<typeof slashCommandSchema>;

/**
 * Whole sentences, typed or spoken, that ask for one of the list commands. Only a whole sentence counts: "show my
 * projects from last week" is for Clark to read, not a command.
 */
const LIST_SENTENCES: readonly (readonly [SlashCommand, RegExp])[] = [
  [
    "processes",
    /^(?:(?:show|list|open)(?: me)?(?: my| the)? (?:processes|running work|running jobs)|what(?: is|'s) running(?: now)?|(?:mở|xem|hiện|liệt kê)(?: các| danh sách)? (?:tiến trình|việc đang chạy)|(?:có )?việc gì đang chạy)$/u,
  ],
  ["automations", /^(?:(?:show|list|open)(?: me)?(?: my| the)? automations|(?:mở|xem|hiện|liệt kê)(?: các| danh sách)? (?:việc tự động|tự động hóa))$/u],
  [
    "improvements",
    // Only an explicit request for the list: "what could go better?" belongs to whatever is being discussed.
    /^(?:(?:show|list|open)(?: me)?(?: my| the)? improvement suggestions|(?:mở|xem|hiện|liệt kê)(?: các| danh sách)? đề xuất cải thiện)$/u,
  ],
  ["terminal", /^(?:open(?: me)?(?: a| the| a new| new)? terminal|mở(?: một| cho (?:tui|tôi|mình))? (?:terminal|cửa sổ dòng lệnh)(?: mới)?)$/u],
  // Lists only: "what do you remember about my sister" is a question for Clark.
  ["memory", /^(?:(?:show|list)(?: me)?(?: my| the| your)? memor(?:y|ies)|what do you remember about me|(?:xem|hiện|liệt kê)(?: các| danh sách)? (?:ghi nhớ|trí nhớ)(?: của (?:bạn|clark))?)$/u],
  [
    "policy",
    /^(?:(?:show|list|open)(?: me)?(?: my| the)? (?:saved |remembered )?(?:permissions|policy)|(?:mở|xem|hiện|liệt kê)(?: các| danh sách)? (?:quyền đã nhớ|quyền đã lưu|chính sách quyền))$/u,
  ],
  ["projects", /^(?:(?:show|list|open)(?: me)?(?: my| the)? projects|(?:mở|xem|hiện|liệt kê)(?: các| danh sách)? dự án(?: của (?:tui|tôi|mình))?)$/u],
];

/** The list command a whole sentence asks for, if it is one of them. */
export function sentenceSlashCommand(text: string): TypedSlashCommand | undefined {
  const words = text.normalize("NFC").trim().toLowerCase().replace(/[.!?…]+$/u, "").replace(/\s+/gu, " ");
  const found = LIST_SENTENCES.find(([, pattern]) => pattern.test(words));
  return found === undefined ? undefined : { command: found[0], argument: "" };
}

/** A command as typed: its name, and whatever followed it, trimmed. */
export interface TypedSlashCommand {
  command: SlashCommand;
  argument: string;
}

/**
 * The command a message is, if it is one.
 *
 * Only a message that starts with one of the names above, followed by the end or by whitespace: `/newsletter ideas` is
 * a sentence, and `/sessions` in the middle of one is a sentence too. Case is ignored in the name, never in what follows.
 */
export function parseSlashCommand(text: string): TypedSlashCommand | undefined {
  const match = /^\/([a-z]+)(?:\s+([\s\S]*))?$/iu.exec(text.trim());
  if (match === null) return undefined;
  const name = (match[1] ?? "").toLowerCase();
  const parsed = slashCommandSchema.safeParse(name);
  return parsed.success ? { command: parsed.data, argument: (match[2] ?? "").trim() } : undefined;
}

const idSchema = z.string().min(1).max(160);

/**
 * What a button on a command card does, as a closed set.
 *
 * A card names an action and never a route or a callback: the page carries it out through the same capability its own
 * control uses — the preference Settings writes, the conversation the inbox opens, the sign-in the provider runs — so a
 * click on a card and a click in Settings cannot drift apart.
 */
export const commandCardActionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("open-conversation"), conversationId: idSchema }),
  z.strictObject({ kind: z.literal("new-conversation") }),
  /** `null` goes back to the model's own default. */
  z.strictObject({ kind: z.literal("set-thinking"), level: z.enum(THINKING_LEVELS).nullable() }),
  /** Starts the provider's own sign-in, in the card: a browser page, a code to type, or a key to paste. */
  z.strictObject({ kind: z.literal("provider-sign-in"), providerId: idSchema, method: z.enum(["oauth", "api_key"]) }),
  z.strictObject({ kind: z.literal("provider-sign-out"), providerId: idSchema }),
  /**
   * Starts a live widget dev session for a folder, as the person, through the person-only `POST /widget-dev/sessions`.
   * `root` is the folder the card names: the one Clark suggested, the command's argument, or a stopped session's folder.
   * Without it the page asks the person for one: the OS folder dialog on the desktop when the node runs on the same
   * machine, and a typed path otherwise. A card never starts a session by itself; only the person's press does, and
   * the folder they start is one Clark may then develop in as well.
   */
  z.strictObject({ kind: z.literal("develop-folder"), root: z.string().min(1).max(1000).optional() }),
  /**
   * Takes back the person's choice of a folder, through the person-only `POST /widget-dev/chosen-folders/forget`: Clark
   * may no longer start sessions in it, or in the folders inside it, unless another folder Clark may use holds it (the
   * answer names that one). Sessions and what they run are left as they are.
   */
  z.strictObject({ kind: z.literal("develop-folder-forget"), root: z.string().min(1).max(1000) }),
  /** Takes back a remembered permission, through `DELETE /permission-grants/{grantId}`. It only ever narrows. */
  z.strictObject({ kind: z.literal("revoke-permission"), grantId: idSchema }),
  /**
   * Switches how much Clark does before asking, through the person-only `PUT /preferences/execution.mode`. Only a
   * press on this card writes it: no model, widget or program can.
   */
  z.strictObject({ kind: z.literal("set-execution-mode"), mode: executionModeSchema }),
  /** Stops one piece of running or waiting work, through `POST /work/{workId}/cancel`, as the panel's Stop does. */
  z.strictObject({ kind: z.literal("stop-work"), workId: idSchema }),
  /**
   * One thing done to a tracked skill, through the person-only `POST /skill-revisions`. `consentedReach` is what the row
   * said this revision adds, so the press is the person's consent to exactly that.
   */
  z.strictObject({
    kind: z.literal("skill-revision"),
    action: z.enum(["try", "promote", "stop-trial", "rollback", "report-failure"]),
    skillName: z.string().min(1).max(200),
    revisionId: z.string().regex(/^[0-9a-f]{64}$/u).optional(),
    consentedReach: skillReachSchema.optional(),
  }),
  /** Opens the editor for a new version of a tracked skill, by sending `/skills edit <name>`. It changes nothing. */
  z.strictObject({ kind: z.literal("skill-edit"), skillName: z.string().min(1).max(200) }),
  /** Pauses, resumes or removes an automation, through `POST /automations/{intentId}/state`. */
  z.strictObject({
    kind: z.literal("set-automation"),
    intentId: idSchema,
    state: z.enum(["active", "paused", "removed"]),
    /** Set on a Pause the card cannot undo, so no Resume is offered after it. */
    resumable: z.literal(false).optional(),
  }),
]);
export type CommandCardAction = z.infer<typeof commandCardActionSchema>;

/**
 * The widget a slash command answers with.
 *
 * Host-owned: the node builds it from what it holds — the work it runs, the conversations it stores, the providers pi
 * can sign in to — and never accepts one from a model, a widget or a pack. A row is a thing, with what is true of it
 * now and at most a few things that can be done to it; `current` marks the one in use, so a list of choices says which
 * is chosen without the person having to remember.
 *
 * Messages are never rewritten, so a card is what was true when the command ran. What a press then did is the page's to
 * say, beside the button, and is not written back into the card.
 */
export const commandCardSchema = z.strictObject({
  type: z.literal("command-card"),
  owner: z.literal("host"),
  cardId: z.string().min(1).max(128),
  command: slashCommandSchema,
  title: z.string().min(1).max(300),
  detail: z.string().min(1).max(2000).optional(),
  rows: z
    .array(
      z.strictObject({
        rowId: z.string().min(1).max(160),
        label: z.string().min(1).max(300),
        note: z.string().min(1).max(500).optional(),
        badge: z
          .strictObject({
            text: z.string().min(1).max(60),
            tone: z.enum(["neutral", "active", "success", "warning", "danger"]),
          })
          .optional(),
        current: z.boolean().optional(),
        actions: z
          .array(
            z.strictObject({
              actionId: z.string().min(1).max(64),
              label: z.string().min(1).max(60),
              tone: z.enum(["primary", "neutral", "danger"]).optional(),
              action: commandCardActionSchema,
            }),
          )
          .max(4),
      }),
    )
    .max(60),
  /** Said instead of rows when there is nothing to list, so an empty card still answers the command. */
  empty: z.string().min(1).max(500).optional(),
  /**
   * A host-owned control the page draws below the rows from what the node holds when it is drawn, rather than from a
   * list frozen into the message. `model` is the model picker: the node's catalogue, the model in use, which providers
   * are signed in, and a choice applied through `POST /model` only once the person confirms it. `query` is what the
   * picker searches for first (`/model <words>`). A record of the card, without the page's handlers, draws no picker.
   * `improvements` is the list `GET /improvements` answers with, read the same way. `skill-editor` writes and tests a
   * new version of one skill through `POST /skill-revisions`.
   */
  picker: z
    .discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("model"), query: z.string().min(1).max(200).optional() }),
      z.strictObject({ kind: z.literal("improvements") }),
      z.strictObject({
        kind: z.literal("skill-editor"),
        skillName: z.string().min(1).max(200),
        hypothesisId: z.string().min(1).max(400).optional(),
      }),
    ])
    .optional(),
  updatedAt: instantSchema,
});
export type CommandCard = z.infer<typeof commandCardSchema>;

/** A provider pi can sign in to, as `GET /providers/auth` lists it. Never the credential, only whether there is one. */
export const providerAuthEntrySchema = z.strictObject({
  providerId: idSchema,
  name: z.string().min(1).max(200),
  oauth: z.strictObject({ label: z.string().min(1).max(200), subscription: z.boolean() }).optional(),
  apiKey: z.boolean(),
  configured: z.boolean(),
  source: z.enum(["stored", "runtime", "environment", "models_json", "fallback"]).optional(),
});
export type ProviderAuthEntryView = z.infer<typeof providerAuthEntrySchema>;

export const providerSignInMethodSchema = z.enum(["oauth", "api_key"]);

/**
 * A sign-in in progress, as the card that started it follows it.
 *
 * `prompt` is what the provider is asking now; the answer goes back through `POST /providers/sign-ins/:id/answer` and
 * is never part of this view, so a secret typed into the card is not something any later read can return.
 */
export const providerSignInViewSchema = z.strictObject({
  signInId: idSchema,
  providerId: idSchema,
  method: providerSignInMethodSchema,
  state: z.enum(["running", "waiting", "done", "failed", "cancelled"]),
  events: z
    .array(
      z.union([
        z.strictObject({ type: z.enum(["info", "progress"]), message: z.string().max(2000) }),
        z.strictObject({ type: z.literal("auth_url"), url: z.url(), instructions: z.string().max(2000).optional() }),
        z.strictObject({ type: z.literal("device_code"), userCode: z.string().max(200), verificationUri: z.url() }),
      ]),
    )
    .max(10),
  prompt: z
    .union([
      z.strictObject({
        type: z.enum(["text", "secret", "manual_code"]),
        message: z.string().max(2000),
        placeholder: z.string().max(200).optional(),
      }),
      z.strictObject({
        type: z.literal("select"),
        message: z.string().max(2000),
        options: z
          .array(z.strictObject({ id: z.string().max(200), label: z.string().max(200), description: z.string().max(500).optional() }))
          .max(30),
      }),
    ])
    .optional(),
  error: z.string().max(1000).optional(),
});
export type ProviderSignInView = z.infer<typeof providerSignInViewSchema>;