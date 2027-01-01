/**
 * Application control intents.
 *
 * One shape for the things a person can ask the application to do to itself, shared by the three
 * ways they can ask: typing it in the composer, clicking a control, and saying it out loud. The
 * point of a single shape is that there is then a single executor, so "open Settings by voice" and
 * "open Settings by clicking" cannot drift apart into two behaviours that happen to look alike.
 *
 * ## Why the confirmation token is in the contract
 *
 * Quitting the application is the one intent that can lose someone's work, so it is never
 * executable on the strength of a single request. The decision that comes back for it carries a
 * token instead of an executable intent, and only the confirm route turns that token into
 * permission. Putting the token in the shared schema is what stops a source from being able to skip
 * the gate: a caller that wants to act on a quit has to hold a token that some node minted, and the
 * token is single-use.
 *
 * ## What an intent is not
 *
 * An intent does not carry free text to run, a path, or a command. Every kind below is a fixed
 * capability of the shell itself, and the parameter space is one enumerated tab. That is deliberate:
 * this is the vocabulary of a control channel, not a scripting surface, and nothing here can be
 * widened from the outside by putting more words into a sentence.
 */

import { z } from "zod";

import { CANVAS_STEPS_MAX, canvasChangeSchema } from "./canvas-steps.ts";
import { TRAY_INTENT_KINDS, trayItemsSchema, trayPositionSchema, trayPositionsSchema, trayThingSchema, type TrayPosition, type TrayThing } from "./context-tray.ts";
import { lensIdSchema, lensNumbersSchema, sayNumbers } from "./context-lens.ts";
import { capabilityRefSchema } from "./grants.ts";
import { NOTICE_DISMISS_UNDO_WINDOW_MS, type NoticeOperationId, inboxTargetSchema, noticeOperationIdSchema } from "./inbox.ts";
import { ORB_PROFILE_LABELS, SHELL_LABELS, orbProfileSchema, shellNameSchema } from "./preferences.ts";
import { sceneItemIdSchema } from "./primitives.ts";
import type { SlashCommand } from "./slash-commands.ts";
import { colorSchemeSchema, themeRefSchema, type ColorScheme } from "./themes.ts";
import { photoEditsSchema } from "./voice.ts";
import { WORKSPACE_LIMITS } from "./workspace.ts";

/**
 * The kinds.
 *
 * Issue #17 says "all 8 command groups" and then lists nine things to do. Nine kinds implement the
 * list; the count in the prose is the thing that is wrong, and it is named here rather than quietly
 * matched to whichever number was easier. The two widget kinds bring it to eleven.
 *
 * A widget target is not a scripting surface. `definitionId` reuses the capability-ref grammar
 * (`namespace.name@major`) and `family` is a bare catalog family word, so the parameter space stays
 * a pair of enumerated-looking identifiers rather than free text: opening the library is a view
 * action, and nothing in it can be widened by saying more words.
 */
export const APP_INTENT_KINDS = [
  "voice.end",
  "voice.open",
  "window.expand",
  "window.minimise",
  "window.minimal",
  "window.fullscreen",
  "window.windowed",
  "window.orb",
  "widget.detach",
  "work.stop-all",
  "settings.open",
  "settings.tab",
  "nav.home",
  "nav.conversation",
  "composer.attach",
  "app.quit",
  "widgets.open",
  "widgets.show",
  "model.cycle",
  "model.select",
  "inbox.open",
  "inbox.ask",
  "turn.stop",
  "conversation.delete",
  "orb.select",
  "shell.select",
  "effect.confirmed",
  "effect.failed",
  "notice.act",
  "appearance.set-theme",
  "appearance.set-color-scheme",
  "appearance.reset",
  "appearance.open-theme-gallery",
  "canvas.open",
  "canvas.add",
  "canvas.focus",
  "canvas.select",
  "canvas.overview",
  "canvas.arrange",
  "canvas.group",
  "canvas.remove",
  "canvas.undo-layout",
  "canvas.back",
  "canvas.ungroup",
  "canvas.undo",
  "canvas.redo",
  "canvas.view",
  "canvas.change",
  "lens.open",
  "lens.choose",
  "lens.divide",
  "lens.undo",
  "lens.close",
  "tools.open",
  "tools.save",
  "artifacts.open",
  "agents.open",
  "photo.edit",
  ...TRAY_INTENT_KINDS,
] as const;

export const appIntentKindSchema = z.enum(APP_INTENT_KINDS);
export type AppIntentKind = z.infer<typeof appIntentKindSchema>;

/**
 * The kinds only the person may ask for: deleting a conversation, resolving an unobserved effect, choosing by the numbers
 * on their screen, since what is chosen is what "these" means next, or changing what is in their context tray, since
 * attaching is what lets a model see a thing.
 *
 * "It took effect" decides what a task may report about itself, so it is the person's the way an approval is. The node
 * refuses these from the agent's own sources (`agent`, `voice-agent`), `control_app` does not offer them, the page's
 * executor refuses one that carries an agent's `controlId`, and the route it finally calls is person-only
 * (`isPersonOnlyRoute`). Four checks rather than one, because each surface is reachable on its own.
 *
 * Taking things off the canvas, and changing what is on it, is not among them. Clark does that when a person asks for it,
 * as `canvas.change` and without asking back, because it is one step to undo. What it must never be is somebody else's
 * idea: `control_app`, which knows whose turn it is, refuses it in a turn of background work, a widget's button, a paired
 * computer, a program or a coding agent, and no request can bring its own steps.
 */
export const PERSON_ONLY_APP_INTENT_KINDS: readonly AppIntentKind[] = [
  "effect.confirmed",
  "effect.failed",
  "conversation.delete",
  "work.stop-all",
  "lens.open",
  "lens.choose",
  "lens.divide",
  "lens.undo",
  "lens.close",
  ...TRAY_INTENT_KINDS,
];

export function isPersonOnlyAppIntent(kind: AppIntentKind): boolean {
  return PERSON_ONLY_APP_INTENT_KINDS.includes(kind);
}

/**
 * The tabs Settings can be opened at.
 *
 * `memory` is deliberately **not** here yet. The plan's contract listed it in anticipation of the Memory tab, but
 * listing a tab that does not exist would let "open the Memory tab" be understood, read back and then show nothing
 * - which is worse than being told the command cannot be done. Stage C adds the tab and this list together, so the
 * two cannot disagree.
 */
export const SETTINGS_TABS = ["experience", "ai", "control", "extensions", "devices", "memory", "developer"] as const;
export const settingsTabSchema = z.enum(SETTINGS_TABS);
export type SettingsTab = z.infer<typeof settingsTabSchema>;

/**
 * Where a request came from.
 *
 * Recorded on every audit event. It is the field that answers "did a person click this or did the
 * microphone hear something that sounded like it", which is the first question anyone asks after an
 * application does something surprising.
 */
/**
 * `"agent"` marks a request the main model made through a tool call, and `"voice-agent"` one the
 * model answering a spoken sentence made, rather than one a person typed (`"chat"`), clicked or said
 * (`"voice"`). Kept in the same enum as the others rather than a separate `origin` field, because
 * every caller of this schema already switches on `source` and a second field would let the two
 * disagree - an "agent" request whose `source` still said "chat" would be audited as if a person had
 * asked for it. The five values are the five answers the audit has to be able to give.
 */
export const appIntentSourceSchema = z.enum(["chat", "click", "voice", "agent", "voice-agent"]);
export type AppIntentSource = z.infer<typeof appIntentSourceSchema>;

/** A configured model-pool profile alias, as `@clarkcant/core`'s model pool names it. */
export const modelAliasSchema = z.string().min(1).max(80);
export type ModelAlias = z.infer<typeof modelAliasSchema>;

/** A catalog family word, as `widget-catalog` names it. */
export const widgetFamilySchema = z
  .string()
  .min(2)
  .max(40)
  .regex(/^[a-z][a-z0-9-]*$/, { error: "must be a catalog family name" });
export type WidgetFamily = z.infer<typeof widgetFamilySchema>;

/** Where the canvas opens: beside the chat, or in its place. A window too narrow for two uses the second. */
export const CANVAS_PLACES = ["beside", "instead"] as const;
export const canvasPlaceSchema = z.enum(CANVAS_PLACES);
export type CanvasPlace = z.infer<typeof canvasPlaceSchema>;

/** How the view of the canvas changes: nearer, further away, or along to one side. Nothing on it moves. */
export const CANVAS_VIEWS = ["in", "out", "left", "right", "up", "down"] as const;
export const canvasViewSchema = z.enum(CANVAS_VIEWS);
export type CanvasView = z.infer<typeof canvasViewSchema>;

/** What a person said about the item they want to go back to: matched against what is on the canvas, never run. */
export const canvasQuerySchema = z.string().trim().min(1).max(200);

/** Items on the canvas, by their own ids: what an action is done to, once it is known which. */
export const canvasItemIdsSchema = z.array(sceneItemIdSchema).min(1).max(WORKSPACE_LIMITS.itemsPerScene);

/** Which of its fields each canvas action may carry: one item, some items, or the words for them. */
function canvasTargetFits(intent: { kind: AppIntentKind; canvasQuery?: string | undefined; canvasItemId?: string | undefined; canvasItemIds?: readonly string[] | undefined; canvasTitle?: string | undefined }): boolean {
  const { kind, canvasQuery, canvasItemId, canvasItemIds, canvasTitle } = intent;
  if (kind === "canvas.focus") return canvasItemIds === undefined;
  if (canvasItemId !== undefined) return false;
  if (kind === "canvas.select") return (canvasQuery === undefined) !== (canvasItemIds === undefined) && (canvasTitle === undefined || canvasItemIds !== undefined);
  if (canvasQuery !== undefined) return false;
  if (kind === "canvas.remove") return canvasItemIds !== undefined;
  if (kind === "canvas.group") return canvasTitle === undefined;
  return canvasItemIds === undefined && canvasTitle === undefined;
}

/** A saved tool, as `tools.open` names one: its id, and the name a read-back says. */
export const savedToolIdSchema = z.string().min(1).max(160);
export const appIntentSavedToolNameSchema = z.string().trim().min(1).max(200);

/** Saved tools that fit the same words. The person picks one; none is opened for them. */
export const savedToolChoiceSchema = z.strictObject({
  asked: z.string().trim().min(1).max(200),
  tools: z.array(z.strictObject({ savedToolId: savedToolIdSchema, name: appIntentSavedToolNameSchema })).min(2).max(50),
});
export type SavedToolChoice = z.infer<typeof savedToolChoiceSchema>;

/** A theme's display name as a read-back carries it: the same bound a theme document's `displayName` has. */
export const appIntentThemeNameSchema = z.string().trim().min(1).max(80);

/**
 * The two widget kinds.
 *
 * The four appearance kinds change how the whole window looks — the theme, the colour scheme, both back to Clark
 * Default and System, or the list of themes to choose from. Each is a preference write any Settings control can make
 * and undo, so none asks for confirmation; which theme a reference draws is checked by the node's registry, not here.
 *
 * `widgets.open` opens the library on the catalogue; `widgets.show` opens it on a particular widget
 * or family. Neither carries anything executable, which is why neither needs confirmation: the worst
 * an unwanted one can do is show a catalogue the person can close.
 */
export const appIntentSchema = z
  .strictObject({
    kind: appIntentKindSchema,
    /** The node binds deletion to the conversation in which the person asked, never a name parsed from prose. */
    conversationId: z.string().min(1).max(128).optional(),
    /** Minted only after the person answers a policy question; the deletion capability spends it once. */
    deletionPermit: z.uuid().optional(),
    tab: settingsTabSchema.optional(),
    definitionId: capabilityRefSchema.optional(),
    family: widgetFamilySchema.optional(),
    /** Carried only by `model.select`, naming a profile from the configured pool - never a bare provider/model string. */
    modelAlias: modelAliasSchema.optional(),
    /**
     * Carried only by `orb.select`: one of the orb's named profiles, the same closed set the `orb.profile` preference
     * accepts. A name, never a colour or a shader value, so this channel cannot carry anything the Settings buttons
     * could not.
     */
    orbProfile: orbProfileSchema.optional(),
    /** Carried only by `shell.select`: the layout to switch to, the same closed set the `experience.shell` preference accepts. */
    shell: shellNameSchema.optional(),
    /**
     * Carried only by `effect.confirmed` and `effect.failed`: the one effect the node found waiting for the person's
     * answer when it understood the sentence. Filled in by the node, never taken from the words, so a sentence can only
     * answer the effect the node itself named in the read-back.
     */
    effectId: z.string().min(1).max(128).optional(),
    /**
     * Carried only by `notice.act`: the notice, and which of the node's own notice actions to take on it
     * (`NOTICE_OPERATION_IDS`). The notice is named by the node, never read from the words: a sentence such as "dismiss
     * the latest notification" is resolved to the newest notice that offers that action now, and the read-back names it.
     */
    noticeId: z.string().min(1).max(128).optional(),
    noticeAction: noticeOperationIdSchema.optional(),
    /**
     * Carried only by `inbox.open`, and only optionally: the notice or waiting item the inbox should open on, as an OS or
     * web notification's click names it (`inboxTargetSchema`). An id, never anything the person would read.
     */
    inboxTarget: inboxTargetSchema.optional(),
    /**
     * Carried only by `appearance.set-theme`: the theme to draw, as the `experience.themeRef` preference names it. A
     * reference, never a document: what it draws is whatever the node's registry holds under it, checked there.
     */
    themeRef: themeRefSchema.optional(),
    /**
     * Carried only by `appearance.set-theme`, beside `themeRef`: the theme's display name, for the read-back. Filled in
     * by the node from its registry, never taken from the words or a click, so a read-back names the theme that will
     * actually be drawn.
     */
    themeName: appIntentThemeNameSchema.optional(),
    /** Carried only by `appearance.set-color-scheme`: System, Light or Dark. */
    colorScheme: colorSchemeSchema.optional(),
    /**
     * The words the person used for what is on the canvas.
     *
     * With `canvas.focus`, one item ("ảnh hồi nãy"). The node checks that they settle what is meant. When only
     * one thing can be meant it says which in `canvasItemId`, with its name for the read-back; otherwise the screen
     * picks, because it alone knows what the person had open before. Without either, the item already selected is meant.
     *
     * With `canvas.select`, and required there, any number of items: "tất cả ảnh", or the numbers the screen shows beside
     * them, "2 đến 5 trừ 3". The screen reads them, because the numbers are its own.
     */
    canvasQuery: canvasQuerySchema.optional(),
    canvasItemId: sceneItemIdSchema.optional(),
    canvasTitle: z.string().trim().min(1).max(200).optional(),
    /**
     * The items themselves, when they are already known: what was pressed, or what "cái bên trái" was when the sentence
     * began. `canvas.remove` always carries them, so nothing is ever taken off the canvas by a description alone;
     * `canvas.select` carries them in place of words, and `canvas.group` in place of what is selected.
     */
    canvasItemIds: canvasItemIdsSchema.optional(),
    /**
     * The person corrected what they had just asked for: "Xóa ảnh biển." and then "à nhầm, ảnh núi". What that sentence did
     * on the canvas is taken back first. Filled in by the node, never by a request.
     */
    canvasInstead: z.literal(true).optional(),
    /** Carried only by `canvas.undo`: bring back what was removed last, whatever was done after that. */
    canvasRemoval: z.literal(true).optional(),
    /** Carried only by `canvas.open`. Left out, the canvas opens where this device had it last. */
    canvasPlace: canvasPlaceSchema.optional(),
    /** Carried by `canvas.view`, and by nothing else. */
    canvasView: canvasViewSchema.optional(),
    /** What `canvas.change` does, in order. Its ids are ones the node has just found on the canvas. */
    canvasSteps: canvasChangeSchema.optional(),
    /**
     * Carried only by `lens.choose`: the whole choice as it is after this, and the set of numbers it was said of. The
     * page takes it only while that set is up and every one of these still stands. `lens.divide` may carry both, with one
     * number, to put a grid over that thing; without them it is the one thing that is chosen.
     */
    lensId: lensIdSchema.optional(),
    lensNumbers: lensNumbersSchema.optional(),
    /**
     * Carried only by `tools.open`, and only optionally: the saved tool to open the list on. The node checks it is one the
     * person has, and fills in the name beside it, so a read-back never names a tool that is not there. Opening one shows
     * it; it reads no data and allows nothing.
     */
    savedToolId: savedToolIdSchema.optional(),
    savedToolName: appIntentSavedToolNameSchema.optional(),
    /**
     * Carried only by `tools.open`, in place of one tool: the words fit several, so the list opens on those and the
     * read-back asks which one. Filled in by the node from the tools the person has.
     */
    savedToolChoice: savedToolChoiceSchema.optional(),
    /** Carried only by `tools.save`: the mini-app meant, pressed under or open when it was said. Without it, the newest one. */
    savedToolSource: z.string().min(1).max(128).optional(),
    /**
     * Carried by `photo.edit`, and by nothing else: what to do to the photo that is open, or to the one photo beside the
     * composer, in the same typed form a spoken or a typed sentence about it becomes. It changes a preview on this page
     * only, as one step to undo, and marking what to remove still waits for the person.
     */
    photoEdits: photoEditsSchema.optional(),
    /**
     * Carried only by a `tray.` kind: which thing in the tray, by its place there. Required to take one out; left out,
     * attaching and pinning are about everything they can be about.
     */
    trayPosition: trayPositionSchema.optional(),
    /**
     * Carried only by `tray.remove`, in place of `trayPosition`: several things at once, "bỏ ảnh 2 và 3". A page from before
     * this reads a removal that names no place, and asks which one. One thing is therefore always said as `trayPosition`.
     */
    trayPositions: trayPositionsSchema.optional(),
    /** These are the ones that stay, "bỏ hết trừ ảnh đầu", and this is what goes: every other thing, or every other picture. */
    trayExcept: trayThingSchema.optional(),
    trayThing: trayThingSchema.optional(),
    /** The place was said as the number drawn on the thing: "ảnh 2", not "ảnh thứ hai". */
    trayNumbered: z.literal(true).optional(),
  })
  .refine((intent) => (intent.kind === "photo.edit") === (intent.photoEdits !== undefined && intent.photoEdits[0]?.kind !== "clarify"), {
    message: "photo.edit says what to change in the photo, and nothing else can",
    path: ["photoEdits"],
  })
  .refine((intent) => (intent.kind.startsWith("tray.") && intent.kind !== "tray.clear") || intent.trayPosition === undefined, {
    message: "only a tray command about one thing may say which one",
    path: ["trayPosition"],
  })
  .refine((intent) => intent.kind !== "tray.remove" || (intent.trayPosition === undefined) !== (intent.trayPositions === undefined), {
    message: "tray.remove must say which thing to take out, or which things",
    path: ["trayPosition"],
  })
  .refine((intent) => (intent.kind === "tray.remove" && (intent.trayPositions?.length ?? 0) > (intent.trayExcept === undefined ? 1 : 0)) || (intent.trayPositions ?? intent.trayExcept) === undefined, {
    message: "only tray.remove may name several things, and one thing goes in trayPosition",
    path: ["trayPositions"],
  })
  .refine((intent) => (intent.trayPosition ?? intent.trayPositions) !== undefined || (intent.trayThing === undefined && intent.trayNumbered === undefined), {
    message: "what a thing in the tray is called goes with its place",
    path: ["trayThing"],
  })
  .refine((intent) => intent.kind === "tools.open" || (intent.savedToolId === undefined && intent.savedToolName === undefined && intent.savedToolChoice === undefined), {
    message: "only tools.open may name a saved tool",
    path: ["savedToolId"],
  })
  .refine((intent) => intent.savedToolId === undefined || intent.savedToolChoice === undefined, {
    message: "tools.open names one saved tool or asks which of several, not both",
    path: ["savedToolChoice"],
  })
  .refine((intent) => intent.kind === "tools.save" || intent.savedToolSource === undefined, {
    message: "only tools.save may name the mini-app to save",
    path: ["savedToolSource"],
  })
  .refine((intent) => intent.canvasInstead === undefined || ["canvas.focus", "canvas.select", "canvas.group", "canvas.remove"].includes(intent.kind), {
    message: "only an action on something on the canvas may take the last one back",
    path: ["canvasInstead"],
  })
  .refine((intent) => intent.canvasRemoval === undefined || intent.kind === "canvas.undo", {
    message: "only canvas.undo may ask for the last removal",
    path: ["canvasRemoval"],
  })
  .refine((intent) => intent.kind === "canvas.open" || intent.canvasPlace === undefined, {
    message: "only canvas.open may say where the canvas opens",
    path: ["canvasPlace"],
  })
  .refine((intent) => (intent.kind === "canvas.view") === (intent.canvasView !== undefined), {
    message: "canvas.view says how the view changes, and nothing else can",
    path: ["canvasView"],
  })
  .refine((intent) => (intent.kind === "canvas.change") === (intent.canvasSteps !== undefined), {
    message: "canvas.change says what to do in canvasSteps, and nothing else can",
    path: ["canvasSteps"],
  })
  .refine((intent) => {
    const [set, numbers] = [intent.lensId !== undefined, intent.lensNumbers !== undefined];
    if (intent.kind === "lens.choose") return set && numbers;
    return intent.kind === "lens.divide" ? set === numbers && (intent.lensNumbers?.length ?? 1) === 1 : !set && !numbers;
  }, {
    message: "lens.choose says which numbers of which set, lens.divide may say one, and nothing else can",
    path: ["lensNumbers"],
  })
  .refine((intent) => canvasTargetFits(intent), {
    message: "canvas.focus may name one item, canvas.select items or words for them, canvas.remove items, canvas.group items, and nothing else can",
    path: ["canvasQuery"],
  })
  .refine((intent) => intent.kind === "conversation.delete" || (intent.conversationId === undefined && intent.deletionPermit === undefined), {
    message: "only conversation.delete may carry a conversation or deletion permit",
    path: ["conversationId"],
  })
  .refine((intent) => intent.kind !== "appearance.set-theme" || intent.themeRef !== undefined, {
    message: "appearance.set-theme must name the theme to switch to",
    path: ["themeRef"],
  })
  .refine((intent) => intent.kind === "appearance.set-theme" || (intent.themeRef === undefined && intent.themeName === undefined), {
    message: "only appearance.set-theme may name a theme",
    path: ["themeRef"],
  })
  .refine((intent) => intent.kind !== "appearance.set-color-scheme" || intent.colorScheme !== undefined, {
    message: "appearance.set-color-scheme must name System, Light or Dark",
    path: ["colorScheme"],
  })
  .refine((intent) => intent.kind === "appearance.set-color-scheme" || intent.colorScheme === undefined, {
    message: "only appearance.set-color-scheme may name a colour scheme",
    path: ["colorScheme"],
  })
  .refine((intent) => intent.kind !== "settings.tab" || intent.tab !== undefined, {
    message: "settings.tab must name the tab to change to",
    path: ["tab"],
  })
  .refine(
    (intent) =>
      intent.kind === "widgets.show" || (intent.definitionId === undefined && intent.family === undefined),
    {
      message: "only widgets.show may name a widget or a family",
      path: ["definitionId"],
    },
  )
  .refine((intent) => intent.kind !== "model.select" || intent.modelAlias !== undefined, {
    message: "model.select must name the configured profile to switch to",
    path: ["modelAlias"],
  })
  .refine((intent) => intent.kind === "model.select" || intent.modelAlias === undefined, {
    message: "only model.select may name a model alias",
    path: ["modelAlias"],
  })
  .refine((intent) => intent.kind !== "orb.select" || intent.orbProfile !== undefined, {
    message: "orb.select must name the orb profile to switch to",
    path: ["orbProfile"],
  })
  .refine((intent) => intent.kind === "orb.select" || intent.orbProfile === undefined, {
    message: "only orb.select may name an orb profile",
    path: ["orbProfile"],
  })
  .refine((intent) => intent.kind !== "shell.select" || intent.shell !== undefined, {
    message: "shell.select must name the layout to switch to",
    path: ["shell"],
  })
  .refine((intent) => intent.kind === "shell.select" || intent.shell === undefined, {
    message: "only shell.select may name a layout",
    path: ["shell"],
  })
  .refine((intent) => (intent.kind !== "effect.confirmed" && intent.kind !== "effect.failed") || intent.effectId !== undefined, {
    message: "an answer about an effect must name the effect it answers",
    path: ["effectId"],
  })
  .refine((intent) => intent.kind === "effect.confirmed" || intent.kind === "effect.failed" || intent.effectId === undefined, {
    message: "only an answer about an effect may name one",
    path: ["effectId"],
  })
  .refine((intent) => intent.kind !== "notice.act" || (intent.noticeId !== undefined && intent.noticeAction !== undefined), {
    message: "notice.act must name the notice and the action to take on it",
    path: ["noticeId"],
  })
  .refine((intent) => intent.kind === "notice.act" || (intent.noticeId === undefined && intent.noticeAction === undefined), {
    message: "only notice.act may name a notice or a notice action",
    path: ["noticeId"],
  })
  .refine((intent) => intent.kind === "inbox.open" || intent.inboxTarget === undefined, {
    message: "only inbox.open may name where the inbox opens",
    path: ["inboxTarget"],
  });
export type AppIntent = z.infer<typeof appIntentSchema>;

/**
 * The intents never executable from a single request: quitting, and an answer about an effect, which cannot be changed
 * once recorded. The node turns a sentence answering an effect into its own question (spoken) or into the inbox's
 * buttons (typed); see `answerAboutEffect` in the runtime.
 */
export const CONFIRMATION_REQUIRED_KINDS: readonly AppIntentKind[] = ["app.quit", "effect.confirmed", "effect.failed"];

export function intentRequiresConfirmation(kind: AppIntentKind): boolean {
  return CONFIRMATION_REQUIRED_KINDS.includes(kind);
}

/**
 * The typed slash commands that stand for one app intent whatever follows them: `/new` is going home, as the logo is.
 *
 * The one copy of that reading. The node resolves a typed command through it (`slashCommandAppIntent` in
 * `@clarkcant/core`), and the page reads it to go home at once on `/new` typed during a reply, before the node has
 * answered. Two copies would drift: were `/new` to gain an argument the node reads, a page reading its own copy would
 * still go home at once and drop it. A command whose meaning depends on its argument (`/settings <tab>`) is not here.
 */
export const SLASH_COMMAND_INTENTS: Readonly<Partial<Record<SlashCommand, AppIntentKind>>> = { new: "nav.home", library: "artifacts.open", agents: "agents.open", inbox: "inbox.open", voice: "voice.open" };

/** A single-use token, minted by the node, that turns a confirmed request into permission. */
export const confirmationTokenSchema = z.uuid();
export type ConfirmationToken = z.infer<typeof confirmationTokenSchema>;

export const confirmationDecisionSchema = z.enum(["granted", "denied"]);
export type ConfirmationDecision = z.infer<typeof confirmationDecisionSchema>;

/**
 * The UI language an app-intent read-back or refusal is said in.
 *
 * A bare `"vi" | "en"` rather than an import of `LocaleChoice` from `@clarkcant/conversation-client`:
 * `contracts` sits below the UI package in the dependency graph, and this schema has no business
 * depending on a React package's i18n catalog. The two types are kept in sync by the shared literal
 * values, not by an import.
 */
export type AppIntentLocale = "vi" | "en";

/** What the person is told when a command-shaped sentence matched nothing, in Vietnamese - kept for callers that have not adopted `appIntentNotUnderstood`. */
export const APP_INTENT_NOT_UNDERSTOOD =
  "Tui chưa hiểu câu lệnh đó, nên tui chưa làm gì cả. Bạn nói lại rõ hơn giúp tui nhé.";

const APP_INTENT_NOT_UNDERSTOOD_EN =
  "I did not understand that command, so I have not done anything. Please say it again more clearly.";

/** Locale-aware form of `APP_INTENT_NOT_UNDERSTOOD`. Defaults to Vietnamese, the product's own language. */
export function appIntentNotUnderstood(locale: AppIntentLocale = "vi"): string {
  return locale === "en" ? APP_INTENT_NOT_UNDERSTOOD_EN : APP_INTENT_NOT_UNDERSTOOD;
}

/**
 * What each Settings tab is called on screen, in each interface language.
 *
 * The one source of the labels: the panel draws its tab strip from these, a read-back and a refusal name a tab by
 * them, and the matcher accepts every word in them as that tab's name. A command names a tab the person is looking
 * at, so the words here are the words on screen; a second list would drift from the panel, and a person typing
 * the label they see would be told the tab does not exist.
 */
export const SETTINGS_TAB_LABELS = {
  experience: { vi: "Trải nghiệm", en: "Experience" },
  ai: { vi: "AI & Định tuyến", en: "AI & Routing" },
  control: { vi: "Kiểm soát", en: "Control" },
  extensions: { vi: "Tiện ích", en: "Extensions" },
  devices: { vi: "Thiết bị & Giọng nói", en: "Devices & Voice" },
  memory: { vi: "Bộ nhớ", en: "Memory" },
  developer: { vi: "Nhà phát triển", en: "Developer" },
} as const satisfies Record<SettingsTab, Record<AppIntentLocale, string>>;

/** Every Settings tab by its label in `locale`, in the panel's order: what a refusal lists. */
export function settingsTabLabelList(locale: AppIntentLocale): string {
  return SETTINGS_TABS.map((tab) => SETTINGS_TAB_LABELS[tab][locale]).join(", ");
}

/**
 * The read-back for a notice action, naming the notice by its title when the caller has it (the node does, once it has
 * resolved which notice a sentence means) and as "that notice" when it does not.
 */
export function describeNoticeAction(action: NoticeOperationId, locale: AppIntentLocale = "vi", title?: string): string {
  const en = locale === "en";
  const notice = noticeNamed(locale, title);
  switch (action) {
    case "mark-read":
      return en ? `Marking ${notice} as read.` : `Tui đánh dấu ${notice} là đã đọc nhé.`;
    case "mark-unread":
      return en ? `Marking ${notice} as unread.` : `Tui đánh dấu ${notice} là chưa đọc nhé.`;
    case "dismiss": {
      // True because the page keeps an Undo beside this sentence for the whole window, and "undo dismissing the
      // notification" restores it too; the node accepts the undo for exactly as long.
      const minutes = String(NOTICE_DISMISS_UNDO_WINDOW_MS / 60_000);
      return en
        ? `Dismissing ${notice}. You can undo this within ${minutes} minutes.`
        : `Tui bỏ ${notice} khỏi hộp thư nhé. Bạn có thể hoàn tác trong ${minutes} phút.`;
    }
    case "restore":
      return en ? `Undoing the dismissal of ${notice}.` : `Tui hoàn tác việc bỏ ${notice} nhé.`;
    case "snooze":
      return en ? `Snoozing ${notice} for an hour.` : `Tui hoãn ${notice} một tiếng nhé.`;
    case "unsnooze":
      return en ? `Bringing ${notice} back to the inbox.` : `Tui đưa ${notice} trở lại hộp thư nhé.`;
    case "suppress":
      return en ? `Stopping notifications like ${notice}.` : `Tui tắt báo cho loại thông báo như ${notice} nhé.`;
    case "unsuppress":
      return en ? `Notifying you again about notices like ${notice}.` : `Tui bật lại báo cho loại thông báo như ${notice} nhé.`;
    case "retry":
      return en ? `Running the background work in ${notice} again.` : `Tui chạy lại việc nền trong ${notice} nhé.`;
    case "update":
      return en ? `Installing the update ${notice} is about.` : `Tui cài bản cập nhật trong ${notice} nhé.`;
    case "skip-version":
      return en ? `Skipping the version ${notice} is about.` : `Tui bỏ qua phiên bản trong ${notice} nhé.`;
    case "turn-on-parts":
      return en ? `Turning on the new parts ${notice} is about.` : `Tui bật các phần mới trong ${notice} nhé.`;
    case "ask-again":
      return en ? `Asking the expired question in ${notice} again.` : `Tui hỏi lại câu hỏi đã hết hạn trong ${notice} nhé.`;
    default: {
      const unreachable: never = action;
      throw new Error(`no read-back sentence for notice action ${String(unreachable)}`);
    }
  }
}

/** A notice as a read-back names it: by its title when the node resolved one, as "that notice" when it did not. */
function noticeNamed(locale: AppIntentLocale, title: string | undefined): string {
  const en = locale === "en";
  if (title === undefined) return en ? "that notice" : "thông báo đó";
  return en ? `the notice “${title}”` : `thông báo “${title}”`;
}

/**
 * The question a spoken "install the latest update" is answered with. Installing puts new code on the machine and grants
 * it what its manifest asks for, so a sentence alone never installs: a spoken yes spends a single-use token, as it does
 * for quitting.
 */
export function askToConfirmNoticeUpdate(locale: AppIntentLocale = "vi", title?: string): string {
  const notice = noticeNamed(locale, title);
  return locale === "en"
    ? `Install the update in ${notice}? It adds new code and the permissions it asks for. Do you confirm?`
    : `Cài bản cập nhật trong ${notice}? Bản này thêm mã mới và các quyền nó yêu cầu. Bạn xác nhận chứ?`;
}

/**
 * What a typed "install the latest update" is answered with: the inbox opens on the notice, and its Update button is the
 * confirmation — the same place and the same press as installing it without a sentence.
 */
export function pointToNoticeUpdate(locale: AppIntentLocale = "vi", title?: string): string {
  const notice = noticeNamed(locale, title);
  return locale === "en"
    ? `To install the update in ${notice}, press “Update” on the notice in the inbox. Nothing is installed until you do.`
    : `Để cài bản cập nhật trong ${notice}, bạn bấm “Cập nhật” ở thông báo trong hộp thư. Chưa có gì được cài cho đến khi bạn bấm.`;
}

/** The same question for a spoken "turn on the new parts": turning them on installs code that was left out. */
export function askToConfirmNoticeParts(locale: AppIntentLocale = "vi", title?: string): string {
  const notice = noticeNamed(locale, title);
  return locale === "en"
    ? `Turn on the new parts in ${notice}? They add what the notice says they reach. Do you confirm?`
    : `Bật các phần mới trong ${notice}? Chúng được truy cập đúng như thông báo ghi. Bạn xác nhận chứ?`;
}

/** And the same for a typed one: the notice's own button is the confirmation. */
export function pointToNoticeParts(locale: AppIntentLocale = "vi", title?: string): string {
  const notice = noticeNamed(locale, title);
  return locale === "en"
    ? `To turn on the new parts in ${notice}, press “Turn on new parts” on the notice in the inbox. Nothing is turned on until you do.`
    : `Để bật các phần mới trong ${notice}, bạn bấm “Bật phần mới” ở thông báo trong hộp thư. Chưa có gì được bật cho đến khi bạn bấm.`;
}

/** The on-screen name of the profile an `orb.select` names; the refinements above guarantee there is one. */
function orbProfileLabel(intent: AppIntent): string {
  return ORB_PROFILE_LABELS[intent.orbProfile ?? "clark"];
}

/** The theme an `appearance.set-theme` names: its display name when the node filled one in, else its reference. */
function themeLabel(intent: AppIntent): string {
  return intent.themeName ?? intent.themeRef ?? "";
}

const COLOR_SCHEME_READ_BACK_VI: Record<ColorScheme, string> = {
  dark: "Tui chuyển giao diện sang nền tối nhé.",
  light: "Tui chuyển giao diện sang nền sáng nhé.",
  system: "Tui cho giao diện sáng hay tối theo hệ thống nhé.",
};

const COLOR_SCHEME_READ_BACK_EN: Record<ColorScheme, string> = {
  dark: "Switching the appearance to dark.",
  light: "Switching the appearance to light.",
  system: "Letting the system decide between light and dark.",
};

/** Up to three names, because the sentence is also read aloud, and how many more there are. The list on screen has them all. */
function namedTools(tools: SavedToolChoice["tools"], and: string, more: string): string {
  const names = tools.slice(0, 3).map(({ name }) => `“${name}”`);
  if (tools.length > 3) names.push(`${String(tools.length - 3)} ${more}`);
  return `${names.slice(0, -1).join(", ")} ${and} ${String(names.at(-1))}`;
}

/**
 * The sentence read back before the application acts, in Vietnamese.
 *
 * Said out loud for a spoken command and shown for a typed one, which is why it is a property of the
 * intent rather than of the voice path. A read-back is the whole confirmation mechanism for the eight
 * intents that do not ask: hearing "I am closing the window" is what lets someone stop it.
 */
function describeAppIntentVi(intent: AppIntent): string {
  switch (intent.kind) {
    case "conversation.delete":
      return "Xoá hội thoại này cùng tệp đính kèm và tệp widget. Không thể Hoàn tác. Bộ nhớ đã lưu và tài nguyên dùng chung được giữ lại.";
    case "voice.end":
      return "Tui kết thúc cuộc nói chuyện nhé.";
    case "voice.open":
      return "Tui mở phần nói chuyện nhé.";
    case "nav.conversation":
      return "Tui quay lại cuộc trò chuyện hiện tại nhé.";
    case "model.cycle":
      return "Tui chuyển sang model tiếp theo trong pool nhé. Thay đổi áp dụng từ lượt tiếp theo.";
    case "model.select":
      return `Tui chuyển sang model "${intent.modelAlias ?? ""}" nhé. Thay đổi áp dụng từ lượt tiếp theo.`;
    case "window.expand":
      return "Tui mở rộng cửa sổ nhé.";
    case "window.minimise":
      return "Tui thu nhỏ cửa sổ xuống thanh tác vụ nhé.";
    case "window.minimal":
      return "Tui thu cửa sổ về thanh voice nhé.";
    case "window.fullscreen":
      return "Tui phóng to cửa sổ ra toàn màn hình nhé.";
    case "window.windowed":
      return "Tui thoát toàn màn hình, trả cửa sổ về kích thước cũ nhé.";
    case "window.orb":
      return "Tui thu cửa sổ về biểu tượng Orb nhé.";
    case "widget.detach":
      return "Tui tách widget ra cửa sổ riêng nhé.";
    case "work.stop-all":
      return "Tui dừng khẩn cấp mọi việc đang chạy nhé. Việc mới sẽ chờ tới khi bạn cho chạy lại.";
    case "settings.open":
      return "Tui mở Cài đặt nhé.";
    case "settings.tab":
      return `Tui mở Cài đặt ở mục ${SETTINGS_TAB_LABELS[intent.tab ?? "experience"].vi} nhé.`;
    case "nav.home":
      return "Tui về màn hình bắt đầu nhé.";
    case "composer.attach":
      return "Tui mở hộp thoại chọn tệp nhé.";
    case "app.quit":
      return "Tui hiểu là bạn muốn thoát ứng dụng. Bạn xác nhận chứ?";
    case "widgets.open":
      return "Tui mở thư viện widget nhé.";
    case "widgets.show": {
      if (intent.definitionId !== undefined) return `Tui mở widget ${intent.definitionId} nhé.`;
      if (intent.family !== undefined) return `Tui mở thư viện widget ở nhóm ${intent.family} nhé.`;
      // Distinct from `widgets.open` on purpose: the existing suite asserts that every kind reads back
      // differently, and a person who asked for a widget and got "I am opening the library" should be
      // able to tell that the widget itself was not named.
      return "Tui mở thư viện widget để bạn chọn nhé.";
    }
    case "inbox.open":
      return intent.inboxTarget === undefined ? "Tui mở hộp thư nhé." : "Tui mở hộp thư ở mục đó nhé.";
    case "inbox.ask":
      return "Tui xem thông báo mới nhất rồi nói cho bạn nó nghĩa là gì nhé.";
    case "turn.stop":
      return "Tui dừng câu trả lời đang chạy nhé; phần đã viết vẫn được giữ lại.";
    case "orb.select":
      return `Tui đổi Orb sang kiểu ${orbProfileLabel(intent)} nhé.`;
    case "shell.select":
      return `Tui chuyển sang bố cục ${SHELL_LABELS[intent.shell ?? "classic"].vi} nhé.`;
    case "effect.confirmed":
      return "Tui ghi nhận là việc đang chờ đã có hiệu lực nhé.";
    case "effect.failed":
      return "Tui ghi nhận là việc đang chờ chưa có hiệu lực nhé.";
    case "notice.act":
      return describeNoticeAction(intent.noticeAction ?? "mark-read", "vi");
    case "appearance.set-theme":
      return themeLabel(intent) === ""
        ? "Tui đổi chủ đề giao diện nhé."
        : `Tui đổi giao diện sang chủ đề ${themeLabel(intent)} nhé.`;
    case "appearance.set-color-scheme":
      return COLOR_SCHEME_READ_BACK_VI[intent.colorScheme ?? "system"];
    case "appearance.reset":
      return "Tui đưa giao diện về mặc định nhé: chủ đề Clark Default, sáng hay tối theo hệ thống.";
    case "appearance.open-theme-gallery":
      return "Tui mở danh sách chủ đề giao diện nhé.";
    case "canvas.open":
      if (intent.canvasPlace === "beside") return "Tui mở canvas cạnh cuộc trò chuyện nhé.";
      return intent.canvasPlace === "instead" ? "Tui mở canvas toàn cửa sổ nhé." : "Tui mở canvas nhé.";
    case "canvas.add":
      return "Tui đưa kết quả này lên canvas nhé.";
    case "canvas.focus":
      return intent.canvasTitle === undefined ? "Tui đưa bạn tới mục đó trên canvas nhé." : `Tui đưa bạn tới “${intent.canvasTitle}” trên canvas nhé.`;
    case "canvas.select":
      return `Tui chọn ${intent.canvasTitle === undefined ? (intent.canvasQuery ?? someItems(intent, "vi")) : `“${intent.canvasTitle}”`} trên canvas nhé.`;
    case "canvas.remove":
      return `Tui bỏ ${intent.canvasTitle === undefined ? someItems(intent, "vi") : `“${intent.canvasTitle}”`} khỏi canvas nhé. Bạn hoàn tác được.`;
    case "canvas.overview":
      return "Tui thu canvas lại để bạn thấy toàn bộ nhé.";
    case "canvas.arrange":
      return "Tui sắp xếp lại canvas nhé. Mục đã ghim giữ nguyên chỗ, và bạn hoàn tác được.";
    case "canvas.group":
      return intent.canvasItemIds === undefined ? "Tui gom các mục đang chọn thành một nhóm nhé." : `Tui gom ${someItems(intent, "vi")} thành một nhóm nhé.`;
    case "canvas.undo-layout":
      return "Tui hoàn tác lần sắp xếp canvas gần nhất nhé.";
    case "canvas.back":
      return "Tui quay lại mục bạn vừa xem trên canvas nhé.";
    case "canvas.ungroup":
      return "Tui tách các mục đang chọn khỏi nhóm nhé. Bạn hoàn tác được.";
    case "canvas.undo":
      return "Tui hoàn tác thay đổi gần nhất của bạn trên canvas nhé.";
    case "canvas.redo":
      return "Tui làm lại thay đổi vừa hoàn tác trên canvas nhé.";
    case "canvas.view":
      return { in: "Tui phóng to canvas nhé.", out: "Tui thu nhỏ canvas nhé.", left: "Tui xem sang trái canvas nhé.", right: "Tui xem sang phải canvas nhé.", up: "Tui xem lên phía trên canvas nhé.", down: "Tui xem xuống phía dưới canvas nhé." }[intent.canvasView ?? "in"];
    case "canvas.change":
      return "Tui làm trên canvas đúng như bạn nói nhé. Bạn hoàn tác được.";
    case "lens.open":
      return "Tui đánh số những gì đang thấy trên màn hình nhé.";
    case "lens.choose":
      return intent.lensNumbers === undefined || intent.lensNumbers.length === 0 ? "Tui bỏ chọn hết nhé." : `Tui chọn số ${sayNumbers(intent.lensNumbers, "vi")} nhé.`;
    case "lens.divide":
      return intent.lensNumbers === undefined ? "Tui chia ô để bạn chọn từng phần nhé." : `Tui chia ô số ${sayNumbers(intent.lensNumbers, "vi")} để bạn chọn từng phần nhé.`;
    case "lens.undo":
      return "Tui quay lại lựa chọn ngay trước đó nhé.";
    case "lens.close":
      return "Tui cất các số đi nhé.";
    case "tools.open": {
      if (intent.savedToolChoice !== undefined) {
        const { asked, tools } = intent.savedToolChoice;
        return `Có ${String(tools.length)} công cụ đã lưu hợp với “${asked}”: ${namedTools(tools, "và", "công cụ khác")}. Bạn muốn mở cái nào?`;
      }
      return intent.savedToolName === undefined ? "Tui mở các công cụ bạn đã lưu nhé." : `Tui mở công cụ đã lưu “${intent.savedToolName}” nhé.`;
    }
    case "tools.save":
      return `Tui mở phần lưu widget ${intent.savedToolSource === undefined ? "mới nhất ở đây" : "này"} thành công cụ nhé. Chưa có gì được lưu cho đến khi bạn bấm Lưu.`;
    case "artifacts.open":
      return "Tui mở thư viện những gì bạn và Clark đã tạo nhé.";
    case "agents.open":
      return "Tui mở phần xem agent lập trình nhé.";
    case "photo.edit":
      return "Tui chỉnh ảnh nhé.";
    case "tray.attach":
      return intent.trayPosition === undefined ? "Tui đính kèm những gì đang có trong khay nhé." : `Tui đính kèm ${trayPlace(intent, "vi")} nhé.`;
    case "tray.remove":
      if (intent.trayExcept !== undefined) return `Tui bỏ hết ${intent.trayExcept === "picture" ? "ảnh " : ""}khỏi khay, trừ ${trayPlaces(intent, "vi")} nhé. Các tệp gốc vẫn nguyên.`;
      return intent.trayPositions === undefined
        ? `Tui bỏ ${trayPlace(intent, "vi")} khỏi khay nhé. Tệp gốc vẫn nguyên.`
        : `Tui bỏ ${trayPlaces(intent, "vi")} khỏi khay nhé. Các tệp gốc vẫn nguyên.`;
    case "tray.clear":
      return "Tui dọn trống khay nhé. Các tệp gốc vẫn nguyên.";
    case "tray.pin":
      return intent.trayPosition === undefined
        ? "Tui ghim những gì đã đính kèm để chúng đi cùng cả các tin nhắn sau nhé."
        : `Tui ghim ${trayPlace(intent, "vi")} để đi cùng cả các tin nhắn sau nhé.`;
    case "tray.unpin":
      return intent.trayPosition === undefined ? "Tui bỏ ghim mọi thứ trong khay nhé." : `Tui bỏ ghim ${trayPlace(intent, "vi")} nhé.`;
    default: {
      // Every kind above returns, so this is unreachable today. It exists so that adding a tenth kind
      // without a sentence is a loud failure in a test rather than `undefined` read aloud by a voice.
      const unreachable: never = intent.kind;
      throw new Error(`no read-back sentence for app intent ${String(unreachable)}`);
    }
  }
}

/** "Ảnh 2", "ảnh thứ 2", "the last item": a place in the tray, as a number where it was said as one. */
function trayPlace(
  { trayPosition = 1, trayThing = "item", trayNumbered }: { trayPosition?: TrayPosition | undefined; trayThing?: TrayThing | undefined; trayNumbered?: true | undefined },
  locale: AppIntentLocale,
): string {
  const thing = locale === "en" ? trayThing : trayThing === "picture" ? "ảnh" : "mục";
  if (trayPosition === -1) return locale === "en" ? `the last ${thing}` : `${thing} cuối`;
  const place = String(trayPosition);
  if (trayThing === "item" || trayNumbered === true) return `${thing} ${place}`;
  if (trayPosition === 1) return locale === "en" ? `the first ${thing}` : `${thing} đầu tiên`;
  return locale === "vi" ? `${thing} thứ ${place}` : `the ${nth(trayPosition)} ${thing}`;
}

const nth = (place: number): string => `${String(place)}${place % 100 >= 11 && place % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][place % 10] ?? "th")}`;

/** "Ảnh 2 và 3", "2 ảnh cuối", "the first 2 pictures": several places, said as one thing where they are one. */
function trayPlaces(
  { trayPositions = [], trayThing = "item", trayNumbered }: Pick<AppIntent, "trayPositions" | "trayThing" | "trayNumbered">,
  locale: AppIntentLocale,
): string {
  const [only = 1, ...more] = trayPositions;
  if (more.length === 0 && only >= -1) return trayPlace({ trayPosition: only as TrayPosition, trayThing, trayNumbered }, locale);
  const thing = locale === "en" ? `${trayThing}s` : trayThing === "picture" ? "ảnh" : "mục";
  const count = trayPositions.length;
  const inOrder = trayPositions.map(Math.abs).sort((a, b) => a - b).every((place, index) => place === index + 1);
  if (inOrder && trayPositions.every((place) => place < 0)) return locale === "en" ? `the last ${String(count)} ${thing}` : `${String(count)} ${thing} cuối`;
  if (trayPositions.every((place) => place > 0)) {
    if (trayThing === "item" || trayNumbered === true) return `${thing} ${sayNumbers(trayPositions, locale)}`;
    if (inOrder) return locale === "en" ? `the first ${String(count)} ${thing}` : `${String(count)} ${thing} đầu`;
  }
  const each = trayPositions.map((place) => {
    if (place >= -1) return trayPlace({ trayPosition: place as TrayPosition, trayThing, trayNumbered }, locale);
    return locale === "en" ? `the ${nth(-place)} ${trayThing} from the end` : `${thing} thứ ${String(-place)} từ cuối lên`;
  });
  const end = each.pop() ?? "";
  return each.length === 0 ? end : `${each.join(", ")} ${locale === "en" ? "and" : "và"} ${end}`;
}

/** The English translation of `describeAppIntentVi`, kind for kind, same structure. */
function describeAppIntentEn(intent: AppIntent): string {
  switch (intent.kind) {
    case "conversation.delete":
      return "Delete this conversation, its attachments and widget files. There is no Undo. Saved memory and shared resources are kept.";
    case "voice.end":
      return "Ending the voice conversation.";
    case "voice.open":
      return "Starting a voice conversation.";
    case "nav.conversation":
      return "Going back to the current conversation.";
    case "model.cycle":
      return "Switching to the next model in the pool. The change applies from the next turn.";
    case "model.select":
      return `Switching to model "${intent.modelAlias ?? ""}". The change applies from the next turn.`;
    case "window.expand":
      return "Expanding the window.";
    case "window.minimise":
      return "Minimising the window to the taskbar.";
    case "window.minimal":
      return "Shrinking the window to the voice bar.";
    case "window.fullscreen":
      return "Making the window full screen.";
    case "window.windowed":
      return "Leaving full screen and restoring the previous window size.";
    case "window.orb":
      return "Shrinking the window to just the Orb.";
    case "widget.detach":
      return "Popping the widget out into its own window.";
    case "work.stop-all":
      return "Stopping all work now. New work waits until you resume it.";
    case "settings.open":
      return "Opening Settings.";
    case "settings.tab":
      return `Opening Settings on the ${SETTINGS_TAB_LABELS[intent.tab ?? "experience"].en} tab.`;
    case "nav.home":
      return "Going back to the start screen.";
    case "composer.attach":
      return "Opening the file picker.";
    case "app.quit":
      return "I understand you want to quit the app. Do you confirm?";
    case "widgets.open":
      return "Opening the widget library.";
    case "widgets.show": {
      if (intent.definitionId !== undefined) return `Opening the ${intent.definitionId} widget.`;
      if (intent.family !== undefined) return `Opening the widget library on the ${intent.family} group.`;
      return "Opening the widget library for you to choose.";
    }
    case "inbox.open":
      return intent.inboxTarget === undefined ? "Opening your inbox." : "Opening your inbox at that item.";
    case "inbox.ask":
      return "Looking at your latest notice and saying what it means.";
    case "turn.stop":
      return "Stopping the reply in progress; what it already wrote is kept.";
    case "orb.select":
      return `Switching the Orb to the ${orbProfileLabel(intent)} style.`;
    case "shell.select":
      return `Switching to the ${SHELL_LABELS[intent.shell ?? "classic"].en} layout.`;
    case "effect.confirmed":
      return "Recording that the waiting action took effect.";
    case "effect.failed":
      return "Recording that the waiting action did not take effect.";
    case "notice.act":
      return describeNoticeAction(intent.noticeAction ?? "mark-read", "en");
    case "appearance.set-theme":
      return themeLabel(intent) === ""
        ? "Changing the theme."
        : `Switching the appearance to the ${themeLabel(intent)} theme.`;
    case "appearance.set-color-scheme":
      return COLOR_SCHEME_READ_BACK_EN[intent.colorScheme ?? "system"];
    case "appearance.reset":
      return "Resetting the appearance: Clark Default, with light or dark following the system.";
    case "appearance.open-theme-gallery":
      return "Opening the list of themes.";
    case "canvas.open":
      if (intent.canvasPlace === "beside") return "Opening the canvas beside the chat.";
      return intent.canvasPlace === "instead" ? "Opening the canvas in the whole window." : "Opening the canvas.";
    case "canvas.add":
      return "Putting this result on the canvas.";
    case "canvas.focus":
      return intent.canvasTitle === undefined ? "Going to that item on the canvas." : `Going to “${intent.canvasTitle}” on the canvas.`;
    case "canvas.select":
      return `Selecting ${intent.canvasTitle === undefined ? (intent.canvasQuery ?? someItems(intent, "en")) : `“${intent.canvasTitle}”`} on the canvas.`;
    case "canvas.remove":
      return `Taking ${intent.canvasTitle === undefined ? someItems(intent, "en") : `“${intent.canvasTitle}”`} off the canvas. You can undo this.`;
    case "canvas.overview":
      return "Zooming the canvas out so you can see everything.";
    case "canvas.arrange":
      return "Tidying the canvas. Pinned items stay where they are, and you can undo this.";
    case "canvas.group":
      return intent.canvasItemIds === undefined ? "Putting the selected items in one group." : `Putting ${someItems(intent, "en")} in one group.`;
    case "canvas.undo-layout":
      return "Undoing the last canvas layout.";
    case "canvas.back":
      return "Going back to the item you had open before on the canvas.";
    case "canvas.ungroup":
      return "Taking the selected items out of their group. You can undo this.";
    case "canvas.undo":
      return "Undoing your last change on the canvas.";
    case "canvas.redo":
      return "Redoing the change you just undid on the canvas.";
    case "canvas.view":
      return { in: "Zooming in on the canvas.", out: "Zooming out on the canvas.", left: "Looking further left on the canvas.", right: "Looking further right on the canvas.", up: "Looking further up on the canvas.", down: "Looking further down on the canvas." }[intent.canvasView ?? "in"];
    case "canvas.change":
      return "Doing that on the canvas. You can undo it.";
    case "lens.open":
      return "Numbering what is on the screen.";
    case "lens.choose":
      return intent.lensNumbers === undefined || intent.lensNumbers.length === 0 ? "Clearing the choice." : `Choosing ${intent.lensNumbers.length === 1 ? "number" : "numbers"} ${sayNumbers(intent.lensNumbers, "en")}.`;
    case "lens.divide":
      return intent.lensNumbers === undefined ? "Putting a grid over it, so you can choose a part." : `Putting a grid over number ${sayNumbers(intent.lensNumbers, "en")}, so you can choose a part.`;
    case "lens.undo":
      return "Going back to the choice before this one.";
    case "lens.close":
      return "Putting the numbers away.";
    case "tools.open": {
      if (intent.savedToolChoice !== undefined) {
        const { asked, tools } = intent.savedToolChoice;
        return `${String(tools.length)} of your saved tools fit “${asked}”: ${namedTools(tools, "and", "more")}. Which one should I open?`;
      }
      return intent.savedToolName === undefined ? "Opening your saved tools." : `Opening your saved tool “${intent.savedToolName}”.`;
    }
    case "tools.save":
      return `Opening the form that saves ${intent.savedToolSource === undefined ? "the newest widget here" : "this widget"} as a tool. Nothing is saved until you press Save.`;
    case "artifacts.open":
      return "Opening the library of what you and Clark made.";
    case "agents.open":
      return "Opening the coding agents view.";
    case "photo.edit":
      return "Editing the photo.";
    case "tray.attach":
      return intent.trayPosition === undefined ? "Attaching what is in the tray." : `Attaching ${trayPlace(intent, "en")}.`;
    case "tray.remove":
      if (intent.trayExcept !== undefined) return `Taking ${intent.trayExcept === "picture" ? "every picture" : "everything"} out of the tray except ${trayPlaces(intent, "en")}. The original files are untouched.`;
      return intent.trayPositions === undefined
        ? `Taking ${trayPlace(intent, "en")} out of the tray. The original file is untouched.`
        : `Taking ${trayPlaces(intent, "en")} out of the tray. The original files are untouched.`;
    case "tray.clear":
      return "Emptying the tray. The original files are untouched.";
    case "tray.pin":
      return intent.trayPosition === undefined
        ? "Pinning what is attached, so it goes with your next messages too."
        : `Pinning ${trayPlace(intent, "en")}, so it goes with your next messages too.`;
    case "tray.unpin":
      return intent.trayPosition === undefined ? "Unpinning everything in the tray." : `Unpinning ${trayPlace(intent, "en")}.`;
    default: {
      const unreachable: never = intent.kind;
      throw new Error(`no read-back sentence for app intent ${String(unreachable)}`);
    }
  }
}

/** "2 mục đó", "those 2 items": how many a canvas action is about when it is not one with a name. */
function someItems(intent: AppIntent, locale: AppIntentLocale): string {
  const count = intent.canvasItemIds?.length ?? 0;
  if (locale === "vi") return count > 1 ? `${String(count)} mục đó` : count === 1 ? "mục đó" : "các mục đó";
  return count > 1 ? `those ${String(count)} items` : count === 1 ? "that item" : "those items";
}

/**
 * The sentence read back before the application acts.
 *
 * Locale-aware, defaulting to Vietnamese: an existing caller that has not been touched to pass a
 * locale keeps behaving exactly as before, while a caller that knows the UI language can now get the
 * matching sentence.
 */
export function describeAppIntent(intent: AppIntent, locale: AppIntentLocale = "vi"): string {
  if (intent.canvasRemoval === true) return locale === "en" ? "Bringing back what was removed last." : "Tui lấy lại mục vừa xoá nhé.";
  const said = locale === "en" ? describeAppIntentEn(intent) : describeAppIntentVi(intent);
  return intent.canvasInstead === undefined ? said : `${locale === "en" ? "Undoing that." : "Tui hoàn tác việc vừa rồi."} ${said}`;
}

/**
 * What a node answers a request with.
 *
 * `intent` is the only member that may be acted on, and the client's executor accepts nothing else -
 * so the gate is in the type, not in a comment telling callers to be careful.
 */
/** Names one agent-issued app-control action, so the page that ran it can say what happened to it. */
export const hostControlIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/, { error: "must be a host-control id" });

export const appIntentDecisionSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("intent"),
    intent: appIntentSchema,
    requiresConfirmation: z.literal(false),
    readBack: z.string(),
    /**
     * Present only on a decision the agent issued through `control_app`. The page reports what its
     * executor did under this id (`POST /app-intents/host-control/:controlId`), which is what lets the
     * tool tell the model "done" or "failed" instead of "sent".
     */
    controlId: hostControlIdSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("needs-confirmation"),
    intent: appIntentSchema,
    readBack: z.string(),
    confirmationToken: confirmationTokenSchema,
  }),
  z.strictObject({
    kind: z.literal("refused"),
    say: z.string(),
  }),
]);
export type AppIntentDecision = z.infer<typeof appIntentDecisionSchema>;

/**
 * The answer to "does this sentence map to an application intent at all".
 *
 * Distinct from `refused`, and the distinction is the point: `none` means "not my business, carry on
 * as before", while `refused` means "this was shaped like a command and I will not guess". A caller
 * that collapsed the two would either block real questions or act on guesses.
 */
export const appIntentNoneSchema = z.strictObject({ kind: z.literal("none") });
export type AppIntentNone = z.infer<typeof appIntentNoneSchema>;

export const appIntentResolutionSchema = z.union([appIntentDecisionSchema, appIntentNoneSchema]);
export type AppIntentResolution = z.infer<typeof appIntentResolutionSchema>;

/** Why a confirmation was not honoured. Kept separate from the decision so a route can pick a status. */export const APP_INTENT_CONFIRMATION_FAILURES = [
  "CONFIRMATION_NOT_FOUND",
  "CONFIRMATION_EXPIRED",
  "CONFIRMATION_ALREADY_USED",
] as const;
export const appIntentConfirmationFailureSchema = z.enum(APP_INTENT_CONFIRMATION_FAILURES);
export type AppIntentConfirmationFailure = z.infer<typeof appIntentConfirmationFailureSchema>;

/** The instance of a mini-app on the asking screen. The node looks it up among the person's own before it means anything. */
export const openMiniAppSchema = z.string().min(1).max(128);

/** The request body for `POST /app-intents`. Either free text to match, or an intent a click already knows. */
export const appIntentRequestSchema = z
  .strictObject({
    text: z.string().min(1).optional(),
    kind: appIntentKindSchema.optional(),
    tab: settingsTabSchema.optional(),
    /** Carried so a click can name a widget; a spoken sentence gets its target from the matcher. */
    definitionId: capabilityRefSchema.optional(),
    family: widgetFamilySchema.optional(),
    /** Carried so a click or an agent tool call can name a configured model-pool profile directly. */
    modelAlias: modelAliasSchema.optional(),
    /** Carried so a click can name the orb profile an `orb.select` switches to. */
    orbProfile: orbProfileSchema.optional(),
    /** Carried so a click can name the layout a `shell.select` switches to. */
    shell: shellNameSchema.optional(),
    /** Carried so a request that already knows the notice can name it for `notice.act`; the node checks it is offered. */
    noticeId: z.string().min(1).max(128).optional(),
    noticeAction: noticeOperationIdSchema.optional(),
    /** Carried so a notification's click can open the inbox on what it was about. */
    inboxTarget: inboxTargetSchema.optional(),
    /** Carried so a click can name the theme an `appearance.set-theme` draws. The node fills in its name. */
    themeRef: themeRefSchema.optional(),
    /** Carried so a click can name the scheme an `appearance.set-color-scheme` switches to. */
    colorScheme: colorSchemeSchema.optional(),
    /** Carried so a click can name what a `canvas.focus` goes to, by its id or in words. */
    canvasQuery: canvasQuerySchema.optional(),
    canvasItemId: sceneItemIdSchema.optional(),
    /** Carried so a click can name what a `canvas.remove`, `canvas.select` or `canvas.group` is done to. */
    canvasItemIds: canvasItemIdsSchema.optional(),
    /** Carried so a click can say where a `canvas.open` opens. */
    canvasPlace: canvasPlaceSchema.optional(),
    /** Carried so a click can say how a `canvas.view` changes what is seen. */
    canvasView: canvasViewSchema.optional(),
    /** Carried so a click can name the saved tool a `tools.open` shows. The node checks it and fills in its name. */
    savedToolId: savedToolIdSchema.optional(),
    /** Carried so the press under a mini-app can name it for `tools.save`. */
    savedToolSource: z.string().min(1).max(128).optional(),
    /** Carried with a sentence: how many things the page's tray holds, so short words about it are read as about it. */
    trayItems: trayItemsSchema.optional(),
    /** Carried so a press in the tray can say which thing it is about. */
    trayPosition: trayPositionSchema.optional(),
    /** The same for several things, and for everything but these. */
    trayPositions: trayPositionsSchema.optional(),
    trayExcept: trayThingSchema.optional(),
    /** The mini-app the person has open or selected, which is what "save this as a tool" is about. Nothing else reads it. */
    openMiniApp: openMiniAppSchema.optional(),
    conversationId: z.string().min(1).max(128).optional(),
    source: appIntentSourceSchema,
  })
  .refine((body) => body.text !== undefined || body.kind !== undefined, {
    message: "a request needs either text to match or a kind already decided",
  });
export type AppIntentRequest = z.infer<typeof appIntentRequestSchema>;

/** The request body for `POST /app-intents/confirm`. */
export const appIntentConfirmRequestSchema = z.strictObject({
  confirmationToken: confirmationTokenSchema,
  decision: confirmationDecisionSchema,
  conversationId: z.string().min(1).max(128).optional(),
});
export type AppIntentConfirmRequest = z.infer<typeof appIntentConfirmRequestSchema>;

/**
 * The request body for `POST /app-intents/host-control/:controlId`: what the page's one executor
 * (`runAppIntent`) did with an agent-issued decision. `say` is the read-back when it ran and the
 * reason when it did not, the same sentence the page shows.
 */
export const hostControlReportSchema = z.strictObject({
  ran: z.boolean(),
  say: z.string().max(2000),
  /** The screen that ran it, so that only its next "hoàn tác" or "à nhầm" is read as being about this. */
  clientId: z.string().min(1).max(128).optional(),
});
export type HostControlReport = z.infer<typeof hostControlReportSchema>;

/** The audit document appended for every intent that was acted on. */
export const appIntentEventDocumentSchema = z.strictObject({
  kind: appIntentKindSchema,
  tab: settingsTabSchema.optional(),
  /** Recorded so the audit can answer *which* widget was shown, not only that the library opened. */
  definitionId: capabilityRefSchema.optional(),
  family: widgetFamilySchema.optional(),
  /** Recorded so the audit can answer which profile a `model.select` switched to. */
  modelAlias: modelAliasSchema.optional(),
  /** Recorded so the audit can answer which orb an `orb.select` switched to. */
  orbProfile: orbProfileSchema.optional(),
  /** Recorded so the audit can answer which layout a `shell.select` chose. */
  shell: shellNameSchema.optional(),
  /** Recorded so the audit can answer which effect a sentence was understood to answer. */
  effectId: z.string().min(1).max(128).optional(),
  /** Recorded so the audit can answer which notice was acted on, and how. */
  noticeId: z.string().min(1).max(128).optional(),
  noticeAction: noticeOperationIdSchema.optional(),
  /** Recorded so the audit can answer what a notification's click opened the inbox on. */
  inboxTarget: inboxTargetSchema.optional(),
  /** Recorded so the audit can answer which theme an `appearance.set-theme` drew. */
  themeRef: themeRefSchema.optional(),
  /** Recorded so the audit can answer which scheme an `appearance.set-color-scheme` chose. */
  colorScheme: colorSchemeSchema.optional(),
  /** Recorded so the audit can answer which item a `canvas.focus` went to. The words used for it are not kept. */
  canvasItemId: sceneItemIdSchema.optional(),
  /** Recorded so the audit can answer which items were taken off, chosen or grouped by name or by a press. */
  canvasItemIds: canvasItemIdsSchema.optional(),
  /** Recorded so the audit can answer what a `canvas.change` did, in order. Names and words written there are not kept. */
  canvasDid: z.array(z.string().min(1).max(20)).max(CANVAS_STEPS_MAX).optional(),
  /** Recorded so the audit can answer which saved tool a `tools.open` showed, or which ones it asked about. */
  savedToolId: savedToolIdSchema.optional(),
  savedToolChoiceIds: z.array(savedToolIdSchema).max(50).optional(),
  /** Recorded so the audit can answer which mini-app a `tools.save` was about. */
  savedToolSource: z.string().min(1).max(128).optional(),
  source: appIntentSourceSchema,
  confirmed: z.boolean(),
});
export type AppIntentEventDocument = z.infer<typeof appIntentEventDocumentSchema>;
