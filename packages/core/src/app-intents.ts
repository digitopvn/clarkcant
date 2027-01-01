/**
 * Matching what a person said or typed to an application intent.
 *
 * ## Two rules, and why they are the whole design
 *
 * A sentence that is *shaped like a command to the application* and matches nothing is answered with
 * "I did not understand that" and **nothing happens** - it is not handed to the agent, because the
 * person asked the application to do something and letting a model improvise a guess at what they
 * meant is how a control channel becomes unpredictable.
 *
 * Every other sentence is not the registry's business. "How do I look at the settings of this host"
 * mentions settings and is a work request; it goes to the agent exactly as before. The test for this
 * distinction is `isAppCommandShaped`, it lives here, and both directions are tested - a registry
 * that quietly swallows real questions would be worse than no registry at all.
 *
 * ## Why it is a table and not a model call
 *
 * This decides whether something happens to the window the person is looking at. A provider that can
 * paraphrase its way to a different answer on a different day is not something anyone can reason
 * about, so matching is a deterministic lookup with no model in the path.
 *
 * ## Why accents are stripped instead of listed twice
 *
 * Speech transcription is inconsistent about tone marks, so every phrase would otherwise need an
 * accented and an unaccented spelling. Normalising both the sentence and the table removes the
 * duplicate: one entry matches what a person types and what a transcriber hands back.
 */

import {
  SETTINGS_TAB_LABELS,
  SETTINGS_TABS,
  SHELL_NAMES,
  SLASH_COMMAND_INTENTS,
  type AppIntent,
  type AppIntentDecision,
  type AppIntentEventDocument,
  type AppIntentKind,
  type AppIntentLocale,
  type AppIntentSource,
  type CanvasChangeStep,
  type CanvasRecall,
  type ColorScheme,
  type ConfirmationToken,
  type ConversationId,
  type Instant,
  type NoticeOperationId,
  type SettingsTab,
  type ShellName,
  type TypedSlashCommand,
  appIntentNotUnderstood,
  describeAppIntent,
  intentRequiresConfirmation,
  settingsTabLabelList,
  WORKSPACE_LIMITS,
} from "@clarkcant/contracts";
import { type Database, appendEvent } from "@clarkcant/storage";

import { asksForAgents } from "./agent-view-intents.ts";
import { asksForLibrary } from "./artifact-intents.ts";
import { canvasCommandIntent, matchCanvasIntent } from "./canvas-intents.ts";
import { matchTrayIntent, trayCommandIntent } from "./tray-intents.ts";
import { matchLensIntent } from "./lens-intents.ts";
import { matchPlaceIntent, saysAnotherPlaceWord } from "./place-intents.ts";
import { selfWordForms } from "./self-words.ts";

/**
 * Verbs a command to the application can open with, written **with** their tone marks.
 *
 * The tone marks are the point. Matching strips them so a transcriber that drops them still lands, but that same
 * stripping makes different words identical: "thu" (thu nhỏ, minimise) and "thủ" (thủ đô, capital) are one string
 * without marks, and a one-word test on the bare form turned "Thủ đô là Paris." into a refused command. So the
 * shape test reads the marks and the phrase table does not.
 *
 * Work verbs - đọc, xem, tóm tắt, thêm - are deliberately absent, and so is "về", which is a preposition as often as
 * it is a command: a sentence may begin with "Về việc đó thì..." and asking the agent about something must not be
 * refused. "về nhà" still works, through its own opener.
 */
const CONTROL_VERBS: readonly string[] = [
  "mở",
  "đóng",
  "thu",
  "phóng",
  "kéo",
  "kết",
  "thoát",
  "tắt",
  "đổi",
  "chuyển",
  "hiện",
  "khôi",
  "huỷ",
  "hủy",
  "dừng",
  "đính",
  "open",
  "close",
  "quit",
  "exit",
  "end",
  "go",
  "expand",
  "minimise",
  "minimize",
  "attach",
  "switch",
  "show",
  "hide",
  "minimal",
];

/**
 * The application's own furniture.
 *
 * A control verb on its own is not enough to call a sentence a command: "mở tài liệu giúp tôi" opens with mở and is
 * a work request. Requiring the sentence to be about one of these is what tells "mở cửa sổ trời" - a command the
 * registry does not know, which must be refused rather than guessed at - from a real request for work.
 *
 * "tệp" is deliberately not here: "mở tệp này giúp tôi" is work.
 *
 * "widget" is here because the library is the application's own furniture: "hiện widget lịch" and
 * "show the calendar widget" name something the shell owns, and without this noun neither sentence
 * could be shaped at all. The cost is that an unknown widget sentence is refused rather than handed
 * to the agent, which is the same trade the rest of this table already makes: a sentence shaped like
 * a command to the shell is never guessed at.
 */
const APP_NOUNS: readonly string[] = [
  "cua so",
  "window",
  "settings",
  "cai dat",
  "tab",
  "ung dung",
  "app",
  "phien thoai",
  "thanh voice",
  "man hinh",
  "full screen",
  "fullscreen",
  "trang chu",
  "widget",
];

/** A command is short. A long sentence that opens with a verb is prose, not a command. */
const APP_COMMAND_MAX_WORDS = 8;

/**
 * Phrase table, unaccented.
 *
 * Order does not matter: matching takes the longest phrase that appears, so "thu nho toi thieu"
 * cannot be stolen by the shorter "thu nho". Relying on table order for that would make the table's
 * meaning depend on where a line sits.
 */
const PHRASES: readonly {
  phrase: string;
  kind: AppIntentKind;
  wholeSentence?: true;
  opener?: string;
  /** For `notice.act`: which of the node's notice actions the sentence asks for. The notice itself the node names. */
  noticeAction?: NoticeOperationId;
}[] = [
  // Ending the voice session.
  { phrase: "ket thuc phien thoai", kind: "voice.end" },
  { phrase: "ket thuc phien", kind: "voice.end" },
  { phrase: "dung phien thoai", kind: "voice.end" },
  { phrase: "tat phien thoai", kind: "voice.end" },
  { phrase: "dong phien thoai", kind: "voice.end" },
  { phrase: "end the voice", kind: "voice.end" },
  { phrase: "end voice", kind: "voice.end" },

  // Starting one.
  { phrase: "mo phien thoai", kind: "voice.open" },
  { phrase: "bat dau phien thoai", kind: "voice.open" },
  { phrase: "start voice", kind: "voice.open" },
  { phrase: "start the voice", kind: "voice.open" },

  // Back to the conversation already open, without leaving it - distinct from nav.home below.
  { phrase: "ve cuoc tro chuyen", kind: "nav.conversation" },
  { phrase: "quay lai cuoc tro chuyen", kind: "nav.conversation", opener: "quay lai cuoc" },
  { phrase: "dong lai xem tro chuyen", kind: "nav.conversation" },
  { phrase: "back to the conversation", kind: "nav.conversation" },
  { phrase: "back to conversation", kind: "nav.conversation" },

  // The configured model pool's hotkey, spoken.
  { phrase: "chuyen sang model tiep theo", kind: "model.cycle" },
  { phrase: "doi sang model khac", kind: "model.cycle" },
  { phrase: "switch to the next model", kind: "model.cycle" },
  { phrase: "cycle the model", kind: "model.cycle" },

  // The window.
  { phrase: "mo rong cua so", kind: "window.expand" },
  { phrase: "phong to cua so", kind: "window.expand" },
  { phrase: "expand the window", kind: "window.expand" },
  { phrase: "hien lai cua so", kind: "window.expand" },

  { phrase: "thu nho xuong thanh tac vu", kind: "window.minimise" },
  { phrase: "thu nho cua so xuong", kind: "window.minimise" },
  { phrase: "thu nho cua so", kind: "window.minimise" },
  { phrase: "thu nho xuong", kind: "window.minimise" },
  { phrase: "minimise the window", kind: "window.minimise" },
  { phrase: "minimize the window", kind: "window.minimise" },

  { phrase: "thu nho toi thieu", kind: "window.minimal" },
  { phrase: "thu ve thanh voice", kind: "window.minimal" },
  { phrase: "thu gon ve thanh voice", kind: "window.minimal" },
  { phrase: "thanh voice toi gian", kind: "window.minimal" },
  { phrase: "minimal bar", kind: "window.minimal" },
  { phrase: "shrink to the voice bar", kind: "window.minimal" },
  { phrase: "collapse to the voice bar", kind: "window.minimal" },
  // The whole screen, and back. "thoat toan man hinh" is longer than "toan man hinh", so leaving wins.
  { phrase: "toan man hinh", kind: "window.fullscreen" },
  // Longer than "phong to cua so", which would otherwise take "phóng to cửa sổ ra toàn màn hình" to expand.
  { phrase: "ra toan man hinh", kind: "window.fullscreen" },
  { phrase: "full screen", kind: "window.fullscreen" },
  { phrase: "fullscreen", kind: "window.fullscreen" },
  { phrase: "thoat toan man hinh", kind: "window.windowed" },
  { phrase: "thoat che do toan man hinh", kind: "window.windowed" },
  { phrase: "exit full screen", kind: "window.windowed" },
  { phrase: "exit fullscreen", kind: "window.windowed" },

  // Settings, navigation, files.
  { phrase: "mo phan cai dat", kind: "settings.open" },
  { phrase: "mo bang cai dat", kind: "settings.open" },
  { phrase: "mo cai dat", kind: "settings.open" },
  { phrase: "mo settings", kind: "settings.open" },
  { phrase: "open settings", kind: "settings.open" },

  { phrase: "ve man hinh bat dau", kind: "nav.home" },
  { phrase: "ve trang chu", kind: "nav.home" },
  { phrase: "ve nha", kind: "nav.home" },
  { phrase: "go back home", kind: "nav.home" },
  { phrase: "go home", kind: "nav.home" },

  // Its opener is three words: "mở hộp" alone also opens "mở hộp thư email của tôi", a request for the
  // agent, and see the note on COMMAND_OPENERS for what a too-broad opener does to such a sentence.
  { phrase: "mo hop thoai chon tep", kind: "composer.attach", opener: "mo hop thoai" },
  { phrase: "chon tep dinh kem", kind: "composer.attach" },
  { phrase: "dinh kem tep", kind: "composer.attach" },
  { phrase: "attach a file", kind: "composer.attach" },
  { phrase: "attach file", kind: "composer.attach" },

  { phrase: "thoat ung dung", kind: "app.quit" },
  { phrase: "thoat app", kind: "app.quit" },
  { phrase: "dong ung dung", kind: "app.quit" },
  { phrase: "dong app", kind: "app.quit" },
  { phrase: "quit the app", kind: "app.quit" },
  { phrase: "quit app", kind: "app.quit" },
  { phrase: "exit the app", kind: "app.quit" },

  // The widget library. Opening the catalogue is one request; naming a widget in it is another.
  //
  // These phrases shape through the control-verb-plus-noun rule rather than through the opener rule:
  // see the note on COMMAND_OPENERS. "thư viện widget" is deliberately absent, because without an
  // opening verb it is not command-shaped and a phrase that can never be reached is a lie in a table.
  { phrase: "mo thu vien widget", kind: "widgets.open" },
  { phrase: "widget library", kind: "widgets.open" },
  { phrase: "widget gallery", kind: "widgets.open" },
  { phrase: "hien widget", kind: "widgets.show" },
  { phrase: "show widget", kind: "widgets.show" },

  // The inbox. Whole-sentence only - see WHOLE_SENTENCE_POLITE. "hộp thư" and "inbox" are not app nouns,
  // because a person also has an email inbox: "open my gmail inbox" and "mở hộp thư email" are requests for
  // work, and a noun here would have made them command-shaped and then refused. Only the bare request,
  // said as the whole sentence, means this application's inbox.
  { phrase: "mo hop thu", kind: "inbox.open", wholeSentence: true },
  { phrase: "xem hop thu", kind: "inbox.open", wholeSentence: true },
  { phrase: "mo thong bao", kind: "inbox.open", wholeSentence: true },
  { phrase: "xem thong bao", kind: "inbox.open", wholeSentence: true },
  { phrase: "open inbox", kind: "inbox.open", wholeSentence: true },
  { phrase: "open the inbox", kind: "inbox.open", wholeSentence: true },
  { phrase: "open my inbox", kind: "inbox.open", wholeSentence: true },
  { phrase: "show inbox", kind: "inbox.open", wholeSentence: true },
  { phrase: "show my inbox", kind: "inbox.open", wholeSentence: true },
  { phrase: "open notifications", kind: "inbox.open", wholeSentence: true },
  { phrase: "show notifications", kind: "inbox.open", wholeSentence: true },
  // Asking about the newest notice is the inbox's "Ask Clark" said aloud: the same notice reference, the same prompt.
  // Whole-sentence for the reason above; "xử lý thông báo mới nhất" is here because handling one starts with Clark
  // reading it, and whatever it then does still goes through the tools and policy every turn does.
  { phrase: "hoi clark ve thong bao moi nhat", kind: "inbox.ask", wholeSentence: true },
  { phrase: "hoi ve thong bao moi nhat", kind: "inbox.ask", wholeSentence: true },
  { phrase: "xu ly thong bao moi nhat", kind: "inbox.ask", wholeSentence: true },
  { phrase: "ask clark about the latest notification", kind: "inbox.ask", wholeSentence: true },
  { phrase: "ask about the latest notification", kind: "inbox.ask", wholeSentence: true },
  { phrase: "ask clark about the latest notice", kind: "inbox.ask", wholeSentence: true },
  { phrase: "handle the latest notification", kind: "inbox.ask", wholeSentence: true },
  { phrase: "xu ly notification moi nhat", kind: "inbox.ask", wholeSentence: true },
  // A notice's own actions, said or typed: the inbox's buttons reached by a sentence, carried out through the same node
  // route (`POST /inbox/notices/:id/actions/:action`). Whole-sentence for the reason above. The words name the action and
  // never the notice: the node picks it (the newest notice, or for an action on what a notice is about the newest one
  // that offers it now), names it in the read-back, and refuses when there is none.
  { phrase: "danh dau thong bao moi nhat da doc", kind: "notice.act", noticeAction: "mark-read", wholeSentence: true },
  { phrase: "danh dau da doc thong bao moi nhat", kind: "notice.act", noticeAction: "mark-read", wholeSentence: true },
  { phrase: "mark the latest notification read", kind: "notice.act", noticeAction: "mark-read", wholeSentence: true },
  { phrase: "mark the latest notification as read", kind: "notice.act", noticeAction: "mark-read", wholeSentence: true },
  { phrase: "mark the latest notice as read", kind: "notice.act", noticeAction: "mark-read", wholeSentence: true },
  { phrase: "danh dau thong bao moi nhat chua doc", kind: "notice.act", noticeAction: "mark-unread", wholeSentence: true },
  { phrase: "danh dau chua doc thong bao moi nhat", kind: "notice.act", noticeAction: "mark-unread", wholeSentence: true },
  { phrase: "mark the latest notification unread", kind: "notice.act", noticeAction: "mark-unread", wholeSentence: true },
  { phrase: "mark the latest notification as unread", kind: "notice.act", noticeAction: "mark-unread", wholeSentence: true },
  { phrase: "mark the latest notice as unread", kind: "notice.act", noticeAction: "mark-unread", wholeSentence: true },
  { phrase: "bo thong bao moi nhat", kind: "notice.act", noticeAction: "dismiss", wholeSentence: true },
  { phrase: "an thong bao moi nhat", kind: "notice.act", noticeAction: "dismiss", wholeSentence: true },
  { phrase: "dismiss the latest notification", kind: "notice.act", noticeAction: "dismiss", wholeSentence: true },
  { phrase: "dismiss the latest notice", kind: "notice.act", noticeAction: "dismiss", wholeSentence: true },
  // The Undo a dismissal's read-back promises, said or typed: the notice most recently dismissed, while it still can be.
  { phrase: "hoan tac bo thong bao", kind: "notice.act", noticeAction: "restore", wholeSentence: true },
  { phrase: "hoan tac viec bo thong bao", kind: "notice.act", noticeAction: "restore", wholeSentence: true },
  { phrase: "undo dismissing the notification", kind: "notice.act", noticeAction: "restore", wholeSentence: true },
  { phrase: "undo dismissing the notice", kind: "notice.act", noticeAction: "restore", wholeSentence: true },
  { phrase: "hoan thong bao moi nhat", kind: "notice.act", noticeAction: "snooze", wholeSentence: true },
  { phrase: "hoan thong bao moi nhat mot tieng", kind: "notice.act", noticeAction: "snooze", wholeSentence: true },
  { phrase: "snooze the latest notification", kind: "notice.act", noticeAction: "snooze", wholeSentence: true },
  { phrase: "snooze the latest notice", kind: "notice.act", noticeAction: "snooze", wholeSentence: true },
  { phrase: "dua thong bao da hoan tro lai", kind: "notice.act", noticeAction: "unsnooze", wholeSentence: true },
  { phrase: "bring back the snoozed notification", kind: "notice.act", noticeAction: "unsnooze", wholeSentence: true },
  { phrase: "bring back the snoozed notice", kind: "notice.act", noticeAction: "unsnooze", wholeSentence: true },
  { phrase: "chay lai viec nen bi loi", kind: "notice.act", noticeAction: "retry", wholeSentence: true },
  { phrase: "chay lai viec nen do", kind: "notice.act", noticeAction: "retry", wholeSentence: true },
  { phrase: "retry the failed background work", kind: "notice.act", noticeAction: "retry", wholeSentence: true },
  { phrase: "retry that background task", kind: "notice.act", noticeAction: "retry", wholeSentence: true },
  { phrase: "retry background task do", kind: "notice.act", noticeAction: "retry", wholeSentence: true },
  { phrase: "cai ban cap nhat moi nhat", kind: "notice.act", noticeAction: "update", wholeSentence: true },
  { phrase: "cap nhat theo thong bao moi nhat", kind: "notice.act", noticeAction: "update", wholeSentence: true },
  { phrase: "install the latest update", kind: "notice.act", noticeAction: "update", wholeSentence: true },
  { phrase: "bat cac phan moi", kind: "notice.act", noticeAction: "turn-on-parts", wholeSentence: true },
  { phrase: "bat phan moi", kind: "notice.act", noticeAction: "turn-on-parts", wholeSentence: true },
  { phrase: "turn on the new parts", kind: "notice.act", noticeAction: "turn-on-parts", wholeSentence: true },
  { phrase: "turn on new parts", kind: "notice.act", noticeAction: "turn-on-parts", wholeSentence: true },
  { phrase: "bo qua phien ban nay", kind: "notice.act", noticeAction: "skip-version", wholeSentence: true },
  { phrase: "skip this version", kind: "notice.act", noticeAction: "skip-version", wholeSentence: true },
  { phrase: "skip that version", kind: "notice.act", noticeAction: "skip-version", wholeSentence: true },
  { phrase: "hoi lai cau hoi da het han", kind: "notice.act", noticeAction: "ask-again", wholeSentence: true },
  { phrase: "hoi lai cau hoi vua het han", kind: "notice.act", noticeAction: "ask-again", wholeSentence: true },
  { phrase: "ask the expired question again", kind: "notice.act", noticeAction: "ask-again", wholeSentence: true },
  // Closing it is going back to the conversation, which is what closing any surface over it already means.
  { phrase: "dong hop thu", kind: "nav.conversation", wholeSentence: true },
  { phrase: "close the inbox", kind: "nav.conversation", wholeSentence: true },
  { phrase: "close inbox", kind: "nav.conversation", wholeSentence: true },

  // Stopping the reply that is being written. Whole-sentence only: "dừng lại" and "stop" open far too many
  // requests for work ("dừng lại ở bước build rồi sửa lỗi", "stop the nginx container") to be claimed as openers,
  // and a noun would make those command-shaped and then refused. Said on its own, it means this conversation's turn.
  // Never the bare word: without tone marks "dừng" is also "đúng", the most common one-word answer there is.
  { phrase: "dung lai", kind: "turn.stop", wholeSentence: true },
  { phrase: "just show the icon", kind: "window.orb", wholeSentence: true },
  { phrase: "show just the icon", kind: "window.orb", wholeSentence: true },
  { phrase: "show only the icon", kind: "window.orb", wholeSentence: true },
  { phrase: "orb mode", kind: "window.orb", wholeSentence: true },
  { phrase: "switch to orb mode", kind: "window.orb", wholeSentence: true },
  { phrase: "shrink to the orb", kind: "window.orb", wholeSentence: true },
  { phrase: "collapse to the orb", kind: "window.orb", wholeSentence: true },
  { phrase: "chi hien bieu tuong", kind: "window.orb", wholeSentence: true },
  { phrase: "chi hien icon", kind: "window.orb", wholeSentence: true },
  { phrase: "chi hien orb", kind: "window.orb", wholeSentence: true },
  { phrase: "che do orb", kind: "window.orb", wholeSentence: true },
  { phrase: "thu ve orb", kind: "window.orb", wholeSentence: true },
  { phrase: "thu nho thanh orb", kind: "window.orb", wholeSentence: true },
  { phrase: "shrink the window", kind: "window.minimal", wholeSentence: true },
  { phrase: "pop the chart out into its own window", kind: "widget.detach", wholeSentence: true },
  { phrase: "pop the calendar out into its own window", kind: "widget.detach", wholeSentence: true },
  { phrase: "pop the table out into its own window", kind: "widget.detach", wholeSentence: true },
  { phrase: "pop the widget out into its own window", kind: "widget.detach", wholeSentence: true },
  { phrase: "pop this out into its own window", kind: "widget.detach", wholeSentence: true },
  { phrase: "pop it out into its own window", kind: "widget.detach", wholeSentence: true },
  { phrase: "pop out the chart", kind: "widget.detach", wholeSentence: true },
  { phrase: "pop out the calendar", kind: "widget.detach", wholeSentence: true },
  { phrase: "pop out the table", kind: "widget.detach", wholeSentence: true },
  { phrase: "pop out the widget", kind: "widget.detach", wholeSentence: true },
  { phrase: "pop it out", kind: "widget.detach", wholeSentence: true },
  { phrase: "pop this out", kind: "widget.detach", wholeSentence: true },
  { phrase: "pop the widget out", kind: "widget.detach", wholeSentence: true },
  { phrase: "detach the widget", kind: "widget.detach", wholeSentence: true },
  { phrase: "detach this widget", kind: "widget.detach", wholeSentence: true },
  { phrase: "tach widget ra cua so rieng", kind: "widget.detach", wholeSentence: true },
  { phrase: "tach ra cua so rieng", kind: "widget.detach", wholeSentence: true },
  { phrase: "mo widget trong cua so rieng", kind: "widget.detach", wholeSentence: true },
  { phrase: "dua widget ra cua so rieng", kind: "widget.detach", wholeSentence: true },
  { phrase: "stop everything", kind: "work.stop-all", wholeSentence: true },
  { phrase: "stop all work", kind: "work.stop-all", wholeSentence: true },
  { phrase: "stop all tasks", kind: "work.stop-all", wholeSentence: true },
  { phrase: "stop all active tasks", kind: "work.stop-all", wholeSentence: true },
  { phrase: "emergency stop", kind: "work.stop-all", wholeSentence: true },
  { phrase: "dung khan cap", kind: "work.stop-all", wholeSentence: true },
  { phrase: "ngung tat ca", kind: "work.stop-all", wholeSentence: true },
  { phrase: "ngung het", kind: "work.stop-all", wholeSentence: true },
  { phrase: "ngung tat ca cong viec", kind: "work.stop-all", wholeSentence: true },
  { phrase: "dung tat ca viec dang chay", kind: "work.stop-all", wholeSentence: true },
  { phrase: "xoa hoi thoai nay", kind: "conversation.delete", wholeSentence: true },
  { phrase: "xoa cuoc tro chuyen nay", kind: "conversation.delete", wholeSentence: true },
  { phrase: "delete this conversation", kind: "conversation.delete", wholeSentence: true },
  { phrase: "delete the conversation", kind: "conversation.delete", wholeSentence: true },
  { phrase: "ngung lai", kind: "turn.stop", wholeSentence: true },
  { phrase: "dung tra loi", kind: "turn.stop", wholeSentence: true },
  { phrase: "dung viet", kind: "turn.stop", wholeSentence: true },
  { phrase: "stop", kind: "turn.stop", wholeSentence: true },
  { phrase: "stop it", kind: "turn.stop", wholeSentence: true },
  { phrase: "stop now", kind: "turn.stop", wholeSentence: true },
  { phrase: "stop generating", kind: "turn.stop", wholeSentence: true },
  { phrase: "stop writing", kind: "turn.stop", wholeSentence: true },
  // The person's answer to an effect whose outcome nobody observed: the inbox's two buttons, said or typed. Whole
  // sentence only, so "nó đã có hiệu lực từ năm ngoái chưa?" is a question for the agent. Which effect is not in the
  // words: the node names the one that is waiting, and refuses when there is none or more than one.
  { phrase: "da co hieu luc", kind: "effect.confirmed", wholeSentence: true },
  { phrase: "no da co hieu luc", kind: "effect.confirmed", wholeSentence: true },
  { phrase: "da co hieu luc roi", kind: "effect.confirmed", wholeSentence: true },
  { phrase: "no da co hieu luc roi", kind: "effect.confirmed", wholeSentence: true },
  { phrase: "viec do da co hieu luc", kind: "effect.confirmed", wholeSentence: true },
  { phrase: "ghi nhan da co hieu luc", kind: "effect.confirmed", wholeSentence: true },
  { phrase: "it took effect", kind: "effect.confirmed", wholeSentence: true },
  { phrase: "that took effect", kind: "effect.confirmed", wholeSentence: true },
  { phrase: "it went through", kind: "effect.confirmed", wholeSentence: true },
  { phrase: "chua co hieu luc", kind: "effect.failed", wholeSentence: true },
  { phrase: "no chua co hieu luc", kind: "effect.failed", wholeSentence: true },
  { phrase: "viec do chua co hieu luc", kind: "effect.failed", wholeSentence: true },
  { phrase: "ghi nhan chua co hieu luc", kind: "effect.failed", wholeSentence: true },
  { phrase: "it did not take effect", kind: "effect.failed", wholeSentence: true },
  { phrase: "it didn't take effect", kind: "effect.failed", wholeSentence: true },
  { phrase: "that did not take effect", kind: "effect.failed", wholeSentence: true },
  { phrase: "it did not go through", kind: "effect.failed", wholeSentence: true },
  { phrase: "it didn't go through", kind: "effect.failed", wholeSentence: true },
  // The tools a person saved from mini-apps. Whole sentence only: "save this as a tool for the team" is a request about
  // the tool, not only for the form. A sentence that goes on to name one is read by `matchSavedTool`.
  { phrase: "mo cong cu da luu", kind: "tools.open", wholeSentence: true },
  { phrase: "xem cong cu da luu", kind: "tools.open", wholeSentence: true },
  { phrase: "mo cac cong cu da luu", kind: "tools.open", wholeSentence: true },
  { phrase: "xem cac cong cu da luu", kind: "tools.open", wholeSentence: true },
  { phrase: "cong cu da luu", kind: "tools.open", wholeSentence: true },
  { phrase: "open saved tools", kind: "tools.open", wholeSentence: true },
  { phrase: "open my saved tools", kind: "tools.open", wholeSentence: true },
  { phrase: "show saved tools", kind: "tools.open", wholeSentence: true },
  { phrase: "show my saved tools", kind: "tools.open", wholeSentence: true },
  { phrase: "my saved tools", kind: "tools.open", wholeSentence: true },
  { phrase: "luu thanh cong cu", kind: "tools.save", wholeSentence: true },
  { phrase: "luu cai nay thanh cong cu", kind: "tools.save", wholeSentence: true },
  { phrase: "luu widget nay thanh cong cu", kind: "tools.save", wholeSentence: true },
  { phrase: "luu mini-app nay thanh cong cu", kind: "tools.save", wholeSentence: true },
  { phrase: "luu lam cong cu", kind: "tools.save", wholeSentence: true },
  { phrase: "save as a tool", kind: "tools.save", wholeSentence: true },
  { phrase: "save this as a tool", kind: "tools.save", wholeSentence: true },
  { phrase: "save this widget as a tool", kind: "tools.save", wholeSentence: true },
  { phrase: "save this mini-app as a tool", kind: "tools.save", wholeSentence: true },
];

/**
 * Courtesy a whole-sentence command may end with, in the bare spelling.
 *
 * A whole-sentence phrase is recognised only when it is the entire request, so "mở hộp thư" opens the inbox and
 * "mở hộp thư email của tôi" goes to the agent. These endings are the ones that do not change what was asked.
 */
const WHOLE_SENTENCE_POLITE: readonly string[] = [" giup toi", " cho toi", " cua toi", " di", " nhe", " nha", " please", " for me"]
  .flatMap(selfWordForms);

/** The request with punctuation and courtesy trimmed off its end, for comparing against a whole-sentence phrase. */
function wholeSentenceOf(bare: string): string {
  let sentence = bare.replace(/[.!?,;:]+$/g, "").trim();
  for (let changed = true; changed; ) {
    changed = false;
    for (const ending of WHOLE_SENTENCE_POLITE) {
      if (sentence.endsWith(ending)) {
        sentence = sentence.slice(0, -ending.length).trim();
        changed = true;
      }
    }
  }
  return sentence;
}

function wholeSentenceMatch(bare: string): { phrase: string; kind: AppIntentKind; noticeAction?: NoticeOperationId } | undefined {
  const sentence = wholeSentenceOf(bare);
  return PHRASES.find((entry) => entry.wholeSentence === true && entry.phrase === sentence);
}

/**
 * Names for a tab beyond its visible labels: the singular, a word people use for what the tab holds, and the word a
 * tab used to be called.
 */
const TAB_EXTRA_WORDS: Record<SettingsTab, readonly string[]> = {
  experience: [],
  ai: ["model", "models"],
  control: [],
  // "cong cu" moved here with the tab: Extensions & Widgets is where the capability list now lives, and a word
  // that still pointed at a tab named Tools would send somebody to a screen that no longer exists.
  extensions: ["extension", "cong cu"],
  devices: ["device"],
  memory: ["ghi nho"],
  developer: [],
};

/** A label or a typed tab name in the bare spelling, with "&" read as a space: "AI & Định tuyến" is "ai dinh tuyen". */
function bareTabName(text: string): string {
  return normaliseIntentText(text.replace(/&/g, " "));
}

/**
 * The names of a tab's label in both languages: the whole label, and each part of it either side of "&", so
 * "Thiết bị & Giọng nói" is named by "thiet bi giong noi", "thiet bi" and "giong noi".
 */
function labelNames(tab: SettingsTab): string[] {
  return Object.values(SETTINGS_TAB_LABELS[tab]).flatMap((label) => [
    bareTabName(label),
    ...label.split("&").map(bareTabName),
  ]);
}

/**
 * Every name of every Settings tab, longest first so "trai nghiem" is not read as "ai".
 *
 * Derived from the labels the panel draws, so a word on a tab is always a name of that tab and a tab relabelled
 * later is found by its new words without anyone remembering to list them here.
 */
const TAB_WORDS: readonly { word: string; tab: SettingsTab }[] = SETTINGS_TABS.flatMap((tab) =>
  [...new Set([...labelNames(tab), ...TAB_EXTRA_WORDS[tab]])].map((word) => ({ word, tab })),
).sort((a, b) => b.word.length - a.word.length);

/** Text that asks to change tabs. Present without a tab name, the request is refused rather than guessed. */
const TAB_INTENT_MARKERS: readonly string[] = [
  " tab ",
  "sang tab",
  "doi tab",
  "chuyen tab",
  "tab settings",
];

/**
 * The two words a known command opens with, in the bare spelling, plus the ways a tab change can open.
 *
 * Derived from the table rather than listed again, so a phrase added below cannot be one the shape test then refuses
 * to look at. Two words rather than one is what keeps "thủ đô" out while letting "thu nhỏ" in.
 *
 * The widget phrases are excluded on purpose, and the reason is a regression this derivation caused once.
 * A phrase's first two words become an opener that the shape test accepts for *any* sentence starting with
 * them, so "thu vien widget" contributed the opener "thu vien" and "mo thu vien widget" contributed "mo thu".
 * After that, "thư viện ảnh" and "mở thư viện ảnh" - requests for work, not commands to the shell - were
 * command-shaped, matched no phrase, and were refused with "tôi chưa hiểu câu lệnh đó" instead of reaching
 * the agent. The gallery journey in apps/web/e2e/widget.spec.ts caught it.
 *
 * A phrase whose first two words are too common to claim declares a longer `opener` instead: "mo hop" from
 * "mo hop thoai chon tep" made "mở hộp thư email của tôi" command-shaped in the same way.
 *
 * Excluding them costs nothing: the widget sentences are shaped by the control-verb-plus-noun rule, because
 * "widget" is in APP_NOUNS and "mở"/"hiện"/"show" are in CONTROL_VERBS. Deriving openers only from phrases
 * whose first two words are genuinely command-like is the property that matters here.
 */
const COMMAND_OPENERS: readonly string[] = [
  ...new Set(
    PHRASES.filter(
      (entry) => entry.kind !== "widgets.open" && entry.kind !== "widgets.show" && entry.wholeSentence !== true,
    ).map(
      (entry) => entry.opener ?? entry.phrase.split(" ").slice(0, 2).join(" "),
    ),
  ),
  "mo tab",
  "doi sang",
  "chuyen sang",
  "doi tab",
  "chuyen tab",
  "switch to",
  "sang tab",
];

/** Whether a phrase appears as whole words. "tab" must not be found inside another word. */
function containsPhrase(words: readonly string[], phrase: string): boolean {
  const parts = phrase.split(" ");
  return words.some((_, start) => parts.every((part, offset) => words[start + offset] === part));
}

// Derived from the tabs that exist and named by their labels, so a tab added later is named in the refusal without
// anyone remembering to update a sentence, in the words the panel shows. A refusal that listed a tab which is not
// there, or by an id the person never sees, would send them looking for it.
function tabRefusal(locale: AppIntentLocale): string {
  return locale === "en"
    ? `I am not sure which tab you want to open. The tabs available are: ${settingsTabLabelList("en")}.`
    : `Tui chưa rõ bạn muốn mở tab nào. Các tab đang có: ${settingsTabLabelList("vi")}.`;
}

/**
 * Lowercase, strip tone marks, collapse whitespace.
 *
 * `đ` is not a combining mark, so it survives NFD and needs its own replacement.
 */
export function normaliseIntentText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Whether a sentence is shaped like a command to the application.
 *
 * Opening verb plus a word limit. The limit is what separates "mo cai dat" from a paragraph that
 * happens to start with "mo", and the verb list is what separates a command from a question about
 * the application's settings.
 */
export function isAppCommandShaped(text: string): boolean {
  const spoken = text.toLowerCase().replace(/\s+/g, " ").trim();
  if (spoken === "") return false;
  const spokenWords = spoken.split(" ");
  if (spokenWords.length > APP_COMMAND_MAX_WORDS) return false;

  // "Vẽ màn hình chính" asks for a drawing, and only its bare spelling is the command to go back there.
  if (saysAnotherPlaceWord(text)) return false;

  const bare = normaliseIntentText(text);
  // 0. It is, in its entirety, one of the phrases that only count as a command when said on their own.
  if (wholeSentenceMatch(bare) !== undefined) return true;

  // 1. It opens the way a known command opens. Compared without tone marks, so a transcription that dropped them
  // still lands here, and two words long, so an ordinary word that happens to share a bare spelling does not.
  if (COMMAND_OPENERS.some((opener) => bare === opener || bare.startsWith(`${opener} `))) return true;

  // 2. It opens with a control verb *and* is about the application's own furniture. Both halves are load-bearing:
  // the verb alone refuses "mở tài liệu giúp tôi", and the noun alone would catch every question that mentions
  // Settings. The verb is read with its tone marks because without them it is a different word.
  const first = spokenWords[0] ?? "";
  return CONTROL_VERBS.includes(first) && namesTheApp(bare);
}

const namesTheApp = (bare: string): boolean => {
  const words = bare.replace(/[.!?,;:]+/g, " ").split(" ");
  return APP_NOUNS.some((noun) => containsPhrase(words, noun));
};

/**
 * What a sentence asks of the application. `unplaced` marks the refusal of a sentence shaped like a command that names
 * none, as opposed to one that named a command it could not finish (a tab that does not exist). It stays on the match:
 * a resolution and the wire carry only the sentence.
 */
export type AppIntentMatch =
  | { kind: "intent"; intent: AppIntent }
  | { kind: "refused"; say: string; unplaced?: true };

function findTab(normalised: string): SettingsTab | undefined {
  // Only look after the word "tab" when it is there, so "mo settings cua model nay" is not read as a
  // request to switch to the models tab.
  const marker = normalised.indexOf(" tab ");
  // Whole words only: a name found inside a longer word is not that name, so "invoice" does not open the Voice tab
  // and "cài đặt" does not open AI.
  const words = bareTabName(marker === -1 ? normalised : normalised.slice(marker + 1))
    .replace(/[.!?,;:]+/g, " ")
    .split(" ")
    .filter((word) => word !== "");
  return TAB_WORDS.find((entry) => containsPhrase(words, entry.word))?.tab;
}

/**
 * The Settings tab a whole name names, such as the argument of `/settings ai`, `/settings bộ nhớ` or
 * `/settings AI & Routing`.
 *
 * Exact rather than a search inside a sentence, as `findTab` is: an argument is only the name of a tab, so anything
 * else is a tab that does not exist and is refused by name instead of guessed. "tab ai" is read as "ai".
 */
export function settingsTabNamed(text: string): SettingsTab | undefined {
  const name = bareTabName(text).replace(/^tab /u, "");
  return TAB_WORDS.find((entry) => entry.word === name)?.tab;
}

/**
 * What `/new` says, sent as a message or while a reply is still being written. `replying` is whether Clark is still
 * answering in the conversation being left: that reply is not stopped, and the sentence says where it goes on.
 */
export function newConversationReadBack(locale: AppIntentLocale, replying: boolean): string {
  if (locale === "en") {
    return replying
      ? "Started a new conversation. Clark is still finishing the reply in the previous one, which is kept; reopen it any time with /sessions."
      : "Started a new conversation. The previous one is kept; reopen it any time with /sessions.";
  }
  return replying
    ? "Đã mở cuộc trò chuyện mới. Clark vẫn đang viết nốt câu trả lời ở cuộc trước, cuộc đó vẫn được giữ; mở lại bất cứ lúc nào bằng /sessions."
    : "Đã mở cuộc trò chuyện mới. Cuộc trước vẫn được giữ; mở lại bất cứ lúc nào bằng /sessions.";
}

/**
 * The app intent a host slash command stands for, when it is one: `/settings` opens Settings, `/settings <tab>` opens
 * it on that tab, `/new` goes to the start screen for a fresh conversation, and `/tools` opens the tools the person saved
 * (`/tools <name>`: on that one) or the form that saves one (`/tools save`).
 *
 * The node's one reading of these commands. A command sent as a message and one sent while a reply is still being
 * written both reach the host's decision through here, so they open the same thing and write the same audit record.
 * A tab that does not exist is refused by name, listing the tabs by the labels the panel shows. Any other command is
 * not an app intent (`undefined`): it is answered in the conversation, as a message.
 *
 * A command that stands for one intent whatever follows it (`/new`) is read from `SLASH_COMMAND_INTENTS`, the copy the
 * page also reads to go home at once on `/new` during a reply, so the two cannot mean different things.
 */
export function slashCommandAppIntent(
  typed: TypedSlashCommand,
  locale: AppIntentLocale,
  options?: { savedToolTargets?: () => readonly SavedToolTarget[]; trayItems?: number | undefined },
): AppIntentMatch | undefined {
  const fixed = SLASH_COMMAND_INTENTS[typed.command];
  if (fixed !== undefined) return { kind: "intent", intent: { kind: fixed } };
  switch (typed.command) {
    case "settings": {
      if (typed.argument === "") return { kind: "intent", intent: { kind: "settings.open" } };
      const tab = settingsTabNamed(typed.argument);
      if (tab !== undefined) return { kind: "intent", intent: { kind: "settings.tab", tab } };
      const named = typed.argument.slice(0, 60);
      return {
        kind: "refused",
        say:
          locale === "en"
            ? `Settings has no tab "${named}". Tabs: ${settingsTabLabelList("en")}. Type /settings to open Settings.`
            : `Cài đặt không có mục “${named}”. Các mục: ${settingsTabLabelList("vi")}. Gõ /settings để mở Cài đặt.`,
      };
    }
    case "layout":
      return layoutCommandIntent(typed.argument, locale);
    case "canvas":
      return { kind: "intent", intent: canvasCommandIntent(typed.argument) };
    case "memory":
      return { kind: "intent", intent: { kind: "settings.tab", tab: "memory" } };
    case "tray":
      return trayCommandIntent(typed.argument, options?.trayItems, locale);
    case "tools": {
      if (typed.argument === "") return { kind: "intent", intent: { kind: "tools.open" } };
      if (["save", "luu"].includes(normaliseIntentText(typed.argument))) return { kind: "intent", intent: { kind: "tools.save" } };
      return savedToolNamed(typed.argument, options?.savedToolTargets?.() ?? [], locale);
    }
    default:
      return undefined;
  }
}

/** `/layout stage` or `/layout classic` changes the layout; `/layout` alone opens the Settings tab where the choice is. */
function layoutCommandIntent(argument: string, locale: AppIntentLocale): AppIntentMatch {
  if (argument === "") return { kind: "intent", intent: { kind: "settings.tab", tab: "experience" } };
  const words = normaliseIntentText(argument);
  const shell = SHELL_NAMES.find((name) => SHELL_PHRASES[name].includes(words) || (name === "stage" && words === "orb stage"));
  if (shell !== undefined) return { kind: "intent", intent: { kind: "shell.select", shell } };
  const named = argument.slice(0, 60);
  return {
    kind: "refused",
    say:
      locale === "en"
        ? `There is no layout "${named}". Layouts: stage, classic. Type /layout stage or /layout classic.`
        : `Không có bố cục “${named}”. Các bố cục: sân khấu (stage), cổ điển (classic). Gõ /layout stage hoặc /layout classic.`,
  };
}

/**
 * A saved tool a spoken or typed command can name.
 *
 * Injected by the runtime for the reason `WidgetTarget` is: which tools a person saved is the node's knowledge. Read only
 * once a sentence asks for a saved tool by name, so an ordinary message does not list them.
 */
export interface SavedToolTarget {
  toolId: string;
  name: string;
}

/** The openings after which the rest of a sentence is the name of a saved tool, in the bare spelling. */
const SAVED_TOOL_OPENERS: readonly string[] = [
  "mo cong cu da luu ",
  "mo lai cong cu da luu ",
  "xem cong cu da luu ",
  "open my saved tool ",
  "open the saved tool ",
  "open saved tool ",
  "show my saved tool ",
];

/**
 * Openings that say "tool" and not "saved". They mean a saved tool only when the person has one that fits: "open the
 * tool for merging PDFs" is a request to Clark, and must not be answered with "you have no such tool".
 */
const TOOL_OPENERS: readonly string[] = ["mo cong cu ", "mo lai cong cu ", "open the tool ", "open my tool ", "open tool "];
/** "Open the site survey tool", where the name stands before the word. */
const NAME_BEFORE_TOOL = /^open (?:my|the) (.+) tool$/u;

/** Words around a request that change nothing about it, in the bare spelling. */
const ASKED_KINDLY = /^(?:(?:(?:hey )?clark(?: oi)?|hay|lam on|giup (?:toi|minh|tui)|please|can you|could you)[, ]+)*(?:cho (?:toi|minh|tui) (?=xem |mo ))?/u;
const SAID_KINDLY = /(?:,? (?:giup (?:toi|minh|tui|em)|nhe|nha|di|a|please|for me))+$/u;
/** "Lưu bảng này thành công cụ", "keep this as a tool": what is shown is kept, whatever it is called. */
const SAVE_THIS = new RegExp(
  "^(?:(?:luu|giu)(?: lai)?(?: (?:(?:cai|bang|ban|widget|mini-app|bieu do) (?:nay|do)|no))?(?: lai)? (?:thanh|lam)(?: mot)? cong cu(?: de (?:dung|xai) lai)?|luu(?: lai)? cong cu nay"
  + "|(?:save|keep) (?:this|it|that)(?: (?:table|widget|mini-app|view|chart))? as (?:a|my)(?: reusable)? tool(?: (?:i can|to) reuse)?|save this tool)$", "u",
);
const SHOW_SAVED = new RegExp(
  "^(?:(?:mo|xem)(?: giup (?:toi|minh|tui))? (?:(?:cac|nhung) )?cong cu (?:(?:toi|minh|tui) )?da luu|(?:open|show)(?: me)? (?:my saved tools|the saved tools|(?:the )?tools i(?:'ve| have)? saved))$", "u",
);

/** How many tools a question offers. The rest are found by typing more of the name. */
const MAX_TOOL_CHOICES = 50;

/** A name as it is compared: bare spelling, without the quotes a person or a transcript may put around it. */
function bareToolName(text: string): string {
  return normaliseIntentText(text.replace(/["'“”‘’«»]/gu, " ")).replace(/[.!?,;:]+$/gu, "").trim();
}

/** The tools a name fits: those called exactly that, otherwise those whose name holds the words together, otherwise in any order. */
function savedToolsFitting(asked: string, targets: readonly SavedToolTarget[]): readonly SavedToolTarget[] {
  const wanted = bareToolName(asked);
  if (wanted === "") return [];
  const names = targets.map((target) => ({ target, words: bareToolName(target.name).split(" ") }));
  const tiers: ((words: readonly string[]) => boolean)[] = [
    (words) => words.join(" ") === wanted,
    (words) => containsPhrase(words, wanted),
    (words) => wanted.split(" ").every((word) => words.includes(word)),
  ];
  for (const fits of tiers) {
    const found = names.filter(({ words }) => fits(words));
    if (found.length > 0) return found.map(({ target }) => target);
  }
  return [];
}

/** One tool opens. Several that fit are a question with those tools in it, because opening one of them would be a guess. */
function openOrAsk(asked: string, fitting: readonly SavedToolTarget[]): AppIntentMatch | undefined {
  const [first] = fitting;
  if (first === undefined) return undefined;
  if (fitting.length === 1) return { kind: "intent", intent: { kind: "tools.open", savedToolId: first.toolId, savedToolName: first.name } };
  const tools = fitting.slice(0, MAX_TOOL_CHOICES).map(({ toolId, name }) => ({ savedToolId: toolId, name }));
  return { kind: "intent", intent: { kind: "tools.open", savedToolChoice: { asked: asked.trim().slice(0, 80).trim(), tools } } };
}

/** The saved tool a name means, or a question when it fits several. None is refused by name, saying how to see the ones there are. */
export function savedToolNamed(asked: string, targets: readonly SavedToolTarget[], locale: AppIntentLocale): AppIntentMatch {
  const match = openOrAsk(asked, savedToolsFitting(asked, targets));
  if (match !== undefined) return match;
  const named = asked.trim().slice(0, 80);
  return {
    kind: "refused",
    say:
      locale === "en"
        ? `You have no saved tool called “${named}”, so nothing was opened. Type /tools to see the ones you saved.`
        : `Bạn chưa lưu công cụ nào tên “${named}”, nên tui chưa mở gì cả. Gõ /tools để xem các công cụ đã lưu.`,
  };
}

/** "Mở công cụ đã lưu <tên>", "open my saved tool <name>": the tool a sentence names, or `undefined` when it names none. */
function matchSavedTool(text: string, targets: () => readonly SavedToolTarget[], locale: AppIntentLocale): AppIntentMatch | undefined {
  const said = normaliseIntentText(text).replace(/[.!?]+$/gu, "");
  if (wholeSentenceMatch(said) !== undefined) return undefined;
  const lead = ASKED_KINDLY.exec(said)?.[0] ?? "";
  const bare = said.slice(lead.length).replace(SAID_KINDLY, "");
  if (SAVE_THIS.test(bare)) return { kind: "intent", intent: { kind: "tools.save" } };
  if (SHOW_SAVED.test(bare)) return { kind: "intent", intent: { kind: "tools.open" } };
  // The bare spelling has a word for every word that was typed, so the name is read from the words after the opening.
  const first = lead === "" ? 0 : lead.trim().split(" ").length;
  const words = text.trim().split(/\s+/u).slice(first, first + bare.split(" ").length);
  const after = (opener: string): string[] => words.slice(opener.trim().split(" ").length);
  const saved = SAVED_TOOL_OPENERS.find((candidate) => bare.startsWith(candidate));
  const plain = TOOL_OPENERS.find((candidate) => bare.startsWith(candidate));
  const named = saved !== undefined ? after(saved) : plain !== undefined ? after(plain) : NAME_BEFORE_TOOL.test(bare) ? words.slice(2, -1) : [];
  // A name is short. A longer rest is a request that happens to open the same way, and belongs to the agent.
  if (named.length === 0 || named.length > 12) return undefined;
  const asked = named.join(" ").replace(/[.!?]+$/gu, "");
  return saved === undefined ? openOrAsk(asked, savedToolsFitting(asked, targets())) : savedToolNamed(asked, targets(), locale);
}

function looksLikeTabRequest(normalised: string): boolean {
  const padded = ` ${normalised} `;
  return TAB_INTENT_MARKERS.some((marker) => padded.includes(marker)) || normalised.startsWith("tab ");
}

/**
 * Match a sentence.
 *
 * `undefined` means "this is not the registry's business" and the caller continues as before.
 * `refused` means "this was shaped like a command and I will not guess" and the caller answers
 * without acting and without an agent turn.
 */
/**
 * A widget a spoken or typed command can name.
 *
 * The runtime builds this table from the canonical catalogue and injects it here, rather than
 * `core` importing the catalogue: `packs/data-canvas/sample.ts` imports `@clarkcant/core`, so the
 * other direction would be a dependency cycle, and this keeps the matcher free of any knowledge of
 * which widgets exist while still resolving them deterministically.
 */
export interface WidgetTarget {
  phrase: string;
  definitionId?: string;
  family?: string;
}

function findWidgetTarget(bare: string, targets: readonly WidgetTarget[]): WidgetTarget | undefined {
  const words = bare.split(" ");
  // Longest phrase first, so "thư viện ảnh" is not stolen by a shorter "ảnh".
  const sorted = [...targets].sort((a, b) => b.phrase.length - a.phrase.length);
  for (const target of sorted) {
    if (containsPhrase(words, normaliseIntentText(target.phrase))) return target;
  }
  return undefined;
}

/**
 * A theme a spoken or typed command can name: a display name or id, and the reference it draws.
 *
 * Injected by the runtime from the node's theme registry, for the reason `WidgetTarget` is: which themes exist is the
 * node's knowledge, and the matcher stays a deterministic table. Only themes the node can draw are offered, so a
 * sentence can never choose one the registry would refuse.
 */
export interface ThemeTarget {
  phrase: string;
  themeRef: string;
  name: string;
}

/**
 * Verbs an appearance command opens with, in the bare spelling.
 *
 * Bare, unlike `CONTROL_VERBS`, so a typed "doi giao dien sang Dusk" works: a bare verb that is another word with its
 * marks ("đợi", "bắt") is harmless here, because the sentence must also be about the look and made only of words the
 * appearance vocabulary accounts for.
 */
const APPEARANCE_VERBS: readonly string[] = [
  "doi",
  "chuyen",
  "bat",
  "mo",
  "xem",
  "hien",
  "dat",
  "khoi",
  "cho",
  "switch",
  "change",
  "turn",
  "open",
  "show",
  "reset",
  "set",
  "go",
  // Not "make", "create" or "build": "make a dark theme" is a request for work, not a change of scheme.
];

/**
 * What makes a sentence about the look of the application, in the bare spelling.
 *
 * "chủ đề" alone is absent on purpose: it is also "topic", and "chuyển sang chủ đề khác" is a person changing the
 * subject. It counts only together with a theme's own name, which the target check below requires anyway.
 */
const APPEARANCE_NOUNS: readonly string[] = [
  "giao dien",
  "theme",
  "themes",
  "appearance",
  "dark mode",
  "light mode",
  "che do toi",
  "che do sang",
  "nen toi",
  "nen sang",
  "chu de giao dien",
];

const APPEARANCE_RESET_PHRASES: readonly string[] = [
  "dat lai giao dien",
  "khoi phuc giao dien",
  "reset giao dien",
  "giao dien mac dinh",
  "reset the theme",
  "reset theme",
  "reset the appearance",
  "reset appearance",
  "default theme",
  "default appearance",
];

const APPEARANCE_GALLERY_PHRASES: readonly string[] = [
  "thu vien giao dien",
  "danh sach giao dien",
  "cac giao dien",
  "danh sach chu de giao dien",
  "cac chu de giao dien",
  "theme gallery",
  "themes gallery",
  "theme list",
  "list of themes",
  "available themes",
];

/**
 * Every word an appearance command may be made of, in the bare spelling, besides the name of a theme.
 *
 * An appearance sentence is claimed only when each of its words is accounted for, by this list or by the theme it
 * names. People ask for work about themes all the time - "switch my vscode theme to dark", "đổi giao diện trang
 * WordPress sang tối" - and a word this list does not know ("vscode", "wordpress", "trang") is what says the sentence
 * is about something other than Clark's own window. Such a sentence is left to the agent, never refused.
 */
const APPEARANCE_VOCABULARY: ReadonlySet<string> = new Set([
  // Verbs and particles.
  ..."doi chuyen bat mo xem hien dat khoi phuc lai cho sang qua ve thanh dung su theo".split(" "),
  ..."switch change turn open show reset set go use put back to the a an into on my please me for follow".split(" "),
  // The nouns of the look itself.
  ..."giao dien chu de che do nen mau toi he thong tu dong mac dinh danh sach thu vien cac".split(" "),
  ..."theme themes appearance mode dark light system automatic default gallery list of available color colour scheme".split(" "),
  // Courtesy.
  ..."giup minh tui nhe nha di voi ban ho".split(" "),
]);

function accountedFor(bareWords: readonly string[], target: ThemeTarget | undefined): boolean {
  const named = new Set(target === undefined ? [] : normaliseIntentText(target.phrase).split(" "));
  return bareWords.every((word) => word === "" || APPEARANCE_VOCABULARY.has(word) || named.has(word));
}

/**
 * Dark, light or the system's choice.
 *
 * Vietnamese is read with its tone marks: without them "tối" (dark) is "tôi" (I) and "sáng" (light) is "sang" (to), so
 * "chuyển giao diện sang tối" would read as light. A transcript that dropped the marks still lands through the
 * unambiguous "chế độ tối" and "nền sáng" forms.
 */
function colorSchemeOf(spokenWords: readonly string[], bareWords: readonly string[]): ColorScheme | undefined {
  // Typed without any marks, a sentence that ends on the word is as clear: nobody stops at "… giao dien toi" meaning "tôi".
  const unmarked = spokenWords.join(" ") === bareWords.join(" ") ? bareWords.join(" ") : "";
  const dark = spokenWords.includes("tối") || containsAny(bareWords, ["dark", "che do toi", "nen toi"]) || /(?:sang|giao dien) toi$/.test(unmarked);
  const light = spokenWords.includes("sáng") || containsAny(bareWords, ["light", "che do sang", "nen sang"]) || /sang(?: giao dien)? sang$/.test(unmarked);
  const system = containsAny(bareWords, ["he thong", "system", "tu dong", "automatic"]);
  const named = [dark ? "dark" : undefined, light ? "light" : undefined, system ? "system" : undefined].filter(
    (scheme): scheme is ColorScheme => scheme !== undefined,
  );
  // Two schemes in one sentence is a question, not a command: "sáng hay tối?" is not answered by guessing.
  return named.length === 1 ? named[0] : undefined;
}

function containsAny(words: readonly string[], phrases: readonly string[]): boolean {
  return phrases.some((phrase) => containsPhrase(words, phrase));
}

/**
 * The theme a sentence names, if any.
 *
 * A theme whose whole name is words of the appearance vocabulary is never matched by name: an installed theme called
 * "Dark" or "Light Mode" would otherwise take "switch to dark mode" away from the scheme it has always meant. The
 * built-in phrase wins; that theme is still chosen from the picker or by the agent, which checks it by reference.
 */
function findThemeTarget(bareWords: readonly string[], targets: readonly ThemeTarget[]): ThemeTarget | undefined {
  // Longest first, so a theme called "Dusk Pro" is not taken by one called "Dusk".
  const sorted = [...targets].sort((a, b) => b.phrase.length - a.phrase.length);
  return sorted.find((target) => {
    const phrase = normaliseIntentText(target.phrase);
    if (phrase === "" || phrase.split(" ").every((word) => APPEARANCE_VOCABULARY.has(word))) return false;
    return containsPhrase(bareWords, phrase);
  });
}

/** The verbs a layout command opens with, bare. "dùng" is read with its marks instead: bare "dung" is also "stop". */
const SHELL_VERBS: readonly string[] = ["doi", "chuyen", "bat", "mo", "switch", "change", "use", "go", "turn", "set"];

/** The words that make a sentence about how the app is laid out, rather than about a stage or a classic of anything. */
const SHELL_NOUNS: readonly string[] = ["bo cuc", "giao dien", "che do", "man hinh", "kieu", "layout", "interface", "view", "shell", "mode", "orb stage"];

const SHELL_PHRASES: Readonly<Record<ShellName, readonly string[]>> = {
  stage: ["san khau", "stage"],
  classic: ["co dien", "classic"],
};

/** Every word a layout command may be made of. A word outside it ("phim", "website") says the sentence is about something else. */
const SHELL_VOCABULARY: ReadonlySet<string> = new Set([
  ...SHELL_VERBS,
  ...[...SHELL_NOUNS, ...SHELL_PHRASES.stage, ...SHELL_PHRASES.classic].flatMap((phrase) => phrase.split(" ")),
  ..."dung sang qua ve thanh lai cho toi minh tui giup nhe nha di voi".split(" "),
  ..."please to the back a me my into on".split(" "),
]);

const SHELL_COMMAND_MAX_WORDS = 10;

/**
 * A command that changes the layout, or `undefined` when the sentence is not one.
 *
 * It needs a verb, the name of one layout and a word for the layout itself, and nothing outside the vocabulary. A sentence
 * that only mentions a stage or a classic is left to the rest of the matcher and to the agent, which holds the same
 * `shell.select` action.
 */
function matchShell(text: string): AppIntent | undefined {
  const spoken = text.toLowerCase().replace(/[.!?,;:]+/g, " ").replace(/\s+/g, " ").trim().split(" ");
  const bare = normaliseIntentText(text).replace(/[.!?,;:]+/g, " ").replace(/\s+/g, " ").trim().split(" ");
  if (bare.length > SHELL_COMMAND_MAX_WORDS) return undefined;
  if (spoken[0] !== "dùng" && !SHELL_VERBS.includes(bare[0] ?? "")) return undefined;
  if (!containsAny(bare, SHELL_NOUNS) || !bare.every((word) => SHELL_VOCABULARY.has(word))) return undefined;
  // "Orb stage" names the stage layout. Any other sentence about the Orb is about the Orb itself, which also has a
  // Classic look, so it is not taken as a layout command.
  if (bare.filter((word) => word === "orb").length > bare.join(" ").split("orb stage").length - 1) return undefined;
  const named = SHELL_NAMES.filter((shell) => containsAny(bare, SHELL_PHRASES[shell]));
  // Both names in one sentence is a question about the two, not a choice of one.
  const shell = named.length === 1 ? named[0] : undefined;
  return shell === undefined ? undefined : { kind: "shell.select", shell };
}

/**
 * An appearance command, or `undefined` when the sentence is not one.
 *
 * Claimed only when it resolves to a concrete intent. "giao diện" is also the ordinary word for an interface, so
 * "mở giao diện quản trị WordPress" is a request for work: a sentence that merely mentions it is left to the rest of
 * the matcher rather than refused here. `targets` is read only once a sentence is about the look at all, which keeps
 * the registry out of every other message.
 */
function matchAppearance(text: string, targets: () => readonly ThemeTarget[]): AppIntent | undefined {
  const spokenWords = text.toLowerCase().replace(/[.!?,;:]+/g, " ").replace(/\s+/g, " ").trim().split(" ");
  const bareWords = normaliseIntentText(text).replace(/[.!?,;:]+/g, " ").replace(/\s+/g, " ").trim().split(" ");
  if (bareWords.length > APP_COMMAND_MAX_WORDS || !APPEARANCE_VERBS.includes(bareWords[0] ?? "")) return undefined;
  if (!containsAny(bareWords, APPEARANCE_NOUNS) && !containsPhrase(bareWords, "chu de")) return undefined;

  const target = findThemeTarget(bareWords, targets());
  if (!accountedFor(bareWords, target)) return undefined;
  if (containsAny(bareWords, APPEARANCE_RESET_PHRASES)) return { kind: "appearance.reset" };
  if (containsAny(bareWords, APPEARANCE_GALLERY_PHRASES)) return { kind: "appearance.open-theme-gallery" };
  if (target !== undefined) return { kind: "appearance.set-theme", themeRef: target.themeRef, themeName: target.name };
  // "chủ đề" on its own is a topic, not a look: a scheme needs one of the appearance nouns.
  if (!containsAny(bareWords, APPEARANCE_NOUNS)) return undefined;
  const colorScheme = colorSchemeOf(spokenWords, bareWords);
  return colorScheme === undefined ? undefined : { kind: "appearance.set-color-scheme", colorScheme };
}

export function matchAppIntent(
  text: string,
  options?: {
    widgetTargets?: readonly WidgetTarget[];
    /** The themes a sentence may name; see `ThemeTarget`. A getter, read only for a sentence about the look. */
    themeTargets?: () => readonly ThemeTarget[];
    /** Whether something on the canvas answers a description; asked only for a sentence that goes back to something. */
    canvasRecall?: CanvasRecall;
    /** The tools the person saved; see `SavedToolTarget`. A getter, read only for a sentence that names one. */
    savedToolTargets?: () => readonly SavedToolTarget[];
    /** How many things the page said its context tray holds. Short words about the tray are only read while it holds some. */
    trayItems?: number | undefined;
    locale?: AppIntentLocale;
  },
): AppIntentMatch | undefined {
  const shell = matchShell(text);
  if (shell !== undefined) return { kind: "intent", intent: shell };
  const appearance = matchAppearance(text, options?.themeTargets ?? (() => []));
  if (appearance !== undefined) return { kind: "intent", intent: appearance };
  const tray = matchTrayIntent(text, options?.trayItems, options?.locale ?? "vi");
  if (tray !== undefined) return tray;
  const canvas = matchCanvasIntent(text, options?.canvasRecall);
  if (canvas !== undefined) return { kind: "intent", intent: canvas };
  const lens = matchLensIntent(text);
  if (lens !== undefined) return { kind: "intent", intent: lens };
  const savedTool = matchSavedTool(text, options?.savedToolTargets ?? (() => []), options?.locale ?? "vi");
  if (savedTool !== undefined) return savedTool;
  const place = matchPlaceIntent(text, normaliseIntentText(text), settingsTabNamed);
  if (place !== undefined) return { kind: "intent", intent: place };
  if (asksForLibrary(normaliseIntentText(text))) return { kind: "intent", intent: { kind: "artifacts.open" } };
  if (asksForAgents(normaliseIntentText(text))) return { kind: "intent", intent: { kind: "agents.open" } };
  if (!isAppCommandShaped(text)) return undefined;
  const normalised = normaliseIntentText(text);
  const locale = options?.locale ?? "vi";

  // A tab change is checked before anything else: "mo cai dat tab cong cu" also contains "mo cai dat",
  // and the more specific request is the one the person meant.
  if (looksLikeTabRequest(normalised)) {
    const tab = findTab(normalised);
    if (tab === undefined) return { kind: "refused", say: tabRefusal(locale) };
    return { kind: "intent", intent: { kind: "settings.tab", tab } };
  }

  // A widget sentence is resolved against the catalogue before the phrase table, because which
  // widget was named is more specific than the fact that the sentence is about widgets at all.
  if (containsPhrase(normalised.split(" "), "widget")) {
    const target = findWidgetTarget(normalised, options?.widgetTargets ?? []);
    if (target !== undefined) {
      return {
        kind: "intent",
        intent: {
          kind: "widgets.show",
          ...(target.definitionId === undefined ? {} : { definitionId: target.definitionId }),
          ...(target.family === undefined ? {} : { family: target.family }),
        },
      };
    }
  }

  const whole = wholeSentenceMatch(normalised);
  // "Đúng tất cả việc đang chạy" reads as the stop once the marks are gone. Written with them, it is not one.
  if (whole?.kind === "work.stop-all" && /(?:^|\s)(?:đúng|dùng)(?:\s|$)/u.test(text.normalize("NFC").toLowerCase())) return undefined;
  if (whole !== undefined) {
    // A notice action names which action and never which notice; the node fills that in (see the phrases above).
    return { kind: "intent", intent: { kind: whole.kind, ...(whole.noticeAction === undefined ? {} : { noticeAction: whole.noticeAction }) } };
  }

  const matched = [...PHRASES]
    .filter((entry) => entry.wholeSentence !== true)
    .sort((a, b) => b.phrase.length - a.phrase.length)
    .find((entry) => normalised.includes(entry.phrase));
  if (matched === undefined) {
    // It opened the way a command does and names nothing of the app's own: "đổi sang biểu đồ tròn" is work, and Clark's.
    if (!namesTheApp(normalised)) return undefined;
    return { kind: "refused", say: appIntentNotUnderstood(locale), unplaced: true };
  }
  return { kind: "intent", intent: { kind: matched.kind } };
}

function decisionFor(
  intent: AppIntent,
  mintConfirmationToken: () => ConfirmationToken,
  locale: AppIntentLocale,
): AppIntentDecision {
  if (intentRequiresConfirmation(intent.kind)) {
    return {
      kind: "needs-confirmation",
      intent,
      readBack: describeAppIntent(intent, locale),
      confirmationToken: mintConfirmationToken(),
    };
  }
  return { kind: "intent", intent, requiresConfirmation: false, readBack: describeAppIntent(intent, locale) };
}

export type AppIntentResolution = AppIntentDecision | { kind: "none" };

/**
 * The one decision function.
 *
 * A click already knows what it wants (`intent`); a typed or spoken command has to be matched
 * (`text`). Both come out of here in the same shape, which is what stops the three sources from
 * growing three sets of rules.
 *
 * `locale` defaults to Vietnamese, the product's own language, so an existing caller that has not
 * been touched to pass one keeps getting exactly the sentences it got before.
 */
export function resolveAppIntent(input: {
  text?: string;
  intent?: AppIntent;
  mintConfirmationToken: () => ConfirmationToken;
  widgetTargets?: readonly WidgetTarget[];
  themeTargets?: () => readonly ThemeTarget[];
  canvasRecall?: CanvasRecall;
  savedToolTargets?: () => readonly SavedToolTarget[];
  trayItems?: number | undefined;
  locale?: AppIntentLocale;
}): AppIntentResolution {
  const locale = input.locale ?? "vi";
  if (input.intent !== undefined) {
    return decisionFor(input.intent, input.mintConfirmationToken, locale);
  }
  const match = matchAppIntent(input.text ?? "", {
    ...(input.widgetTargets === undefined ? {} : { widgetTargets: input.widgetTargets }),
    ...(input.themeTargets === undefined ? {} : { themeTargets: input.themeTargets }),
    ...(input.canvasRecall === undefined ? {} : { canvasRecall: input.canvasRecall }),
    ...(input.savedToolTargets === undefined ? {} : { savedToolTargets: input.savedToolTargets }),
    trayItems: input.trayItems,
    locale,
  });
  if (match === undefined) return { kind: "none" };
  if (match.kind === "refused") return { kind: "refused", say: match.say };
  return decisionFor(match.intent, input.mintConfirmationToken, locale);
}

export interface AppIntentAuditDeps {
  db: Database;
  nodeId: string;
  now: () => Instant;
  newId: (prefix: string) => string;
}

/** What was done to which things, and none of the names or words that were written. */
function whatWasChanged(steps: readonly CanvasChangeStep[]): Pick<AppIntentEventDocument, "canvasDid" | "canvasItemIds"> {
  const touched = [...new Set(steps.flatMap((step) => ("items" in step ? step.items : step.do === "open" || step.do === "note" ? [step.item] : [])))];
  return { canvasDid: steps.map((step) => step.do), ...(touched.length === 0 ? {} : { canvasItemIds: touched.slice(0, WORKSPACE_LIMITS.itemsPerScene) }) };
}

/**
 * Record that an intent was acted on.
 *
 * One event kind for all three sources, carrying `source`, `kind` and `confirmed` - so "was this
 * clicked or heard" is answerable from the log alone. The sentence itself is not stored: the audit
 * needs to know what was done, not to keep a recording of what someone said.
 */
export function recordAppIntentEvent(
  deps: AppIntentAuditDeps,
  input: {
    intent: AppIntent;
    source: AppIntentSource;
    confirmed: boolean;
    conversationId?: ConversationId;
  },
): number {
  const document: AppIntentEventDocument = {
    kind: input.intent.kind,
    ...(input.intent.tab === undefined ? {} : { tab: input.intent.tab }),
    // Recorded so the audit can answer which widget was shown, not only that the library opened.
    ...(input.intent.definitionId === undefined ? {} : { definitionId: input.intent.definitionId }),
    ...(input.intent.family === undefined ? {} : { family: input.intent.family }),
    ...(input.intent.modelAlias === undefined ? {} : { modelAlias: input.intent.modelAlias }),
    ...(input.intent.orbProfile === undefined ? {} : { orbProfile: input.intent.orbProfile }),
    ...(input.intent.shell === undefined ? {} : { shell: input.intent.shell }),
    ...(input.intent.effectId === undefined ? {} : { effectId: input.intent.effectId }),
    ...(input.intent.noticeId === undefined ? {} : { noticeId: input.intent.noticeId }),
    ...(input.intent.noticeAction === undefined ? {} : { noticeAction: input.intent.noticeAction }),
    ...(input.intent.inboxTarget === undefined ? {} : { inboxTarget: input.intent.inboxTarget }),
    ...(input.intent.themeRef === undefined ? {} : { themeRef: input.intent.themeRef }),
    ...(input.intent.colorScheme === undefined ? {} : { colorScheme: input.intent.colorScheme }),
    ...(input.intent.canvasItemId === undefined ? {} : { canvasItemId: input.intent.canvasItemId }),
    ...(input.intent.canvasItemIds === undefined ? {} : { canvasItemIds: input.intent.canvasItemIds }),
    ...(input.intent.canvasSteps === undefined ? {} : whatWasChanged(input.intent.canvasSteps)),
    ...(input.intent.savedToolId === undefined ? {} : { savedToolId: input.intent.savedToolId }),
    ...(input.intent.savedToolChoice === undefined ? {} : { savedToolChoiceIds: input.intent.savedToolChoice.tools.map((tool) => tool.savedToolId) }),
    ...(input.intent.savedToolSource === undefined ? {} : { savedToolSource: input.intent.savedToolSource }),
    source: input.source,
    confirmed: input.confirmed,
  };
  return appendEvent(deps.db, {
    eventId: deps.newId("evt"),
    kind: "app.intent",
    stream: "app.intent",
    nodeId: deps.nodeId,
    ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
    document,
    occurredAt: deps.now(),
  });
}
