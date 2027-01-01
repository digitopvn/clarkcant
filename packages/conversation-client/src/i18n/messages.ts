/**
 * The UI string catalog: one key per translated chrome string, both languages declared together.
 *
 * `MESSAGES_VI` is the source of truth for the key set — Vietnamese is the product's default
 * language — and `MESSAGES_EN` is checked against it with `satisfies Record<MessageKey, string>`.
 * Dropping an `en` key, or misspelling one, is a `tsc` error rather than a runtime fallback: a
 * missing translation would otherwise render as a blank label, which is worse than a build failure
 * nobody can miss.
 *
 * Only default, visible chrome belongs here — composer, timeline chrome, settings, error copy,
 * voice controls, marketplace headings. Agent output is never translated: it is the model's own
 * words, in whatever language the conversation is in, and this catalog has no opinion about it.
 */

import { SETTINGS_TAB_LABELS } from "@clarkcant/contracts";

import type { LocaleChoice } from "./locale.ts";
import { MESSAGES_THEMES_EN, MESSAGES_THEMES_VI } from "./messages-themes.ts";
import { MESSAGES_CANVAS_EN, MESSAGES_CANVAS_VI } from "./messages-canvas.ts";
import { MESSAGES_CANVAS_CHANGE_EN, MESSAGES_CANVAS_CHANGE_VI } from "./messages-canvas-change.ts";
import { MESSAGES_BACKUP_EN, MESSAGES_BACKUP_VI } from "./messages-backup.ts";
import { MESSAGES_CHANGELOG_EN, MESSAGES_CHANGELOG_VI } from "./messages-changelog.ts";
import { MESSAGES_COMPOSITION_EN, MESSAGES_COMPOSITION_VI } from "./messages-composition.ts";
import { MESSAGES_CREDENTIALS_EN, MESSAGES_CREDENTIALS_VI } from "./messages-credentials.ts";
import { MESSAGES_DECISION_PROVIDER_EN, MESSAGES_DECISION_PROVIDER_VI } from "./messages-decision-provider.ts";
import { MESSAGES_DESKTOP_CONTEXT_EN, MESSAGES_DESKTOP_CONTEXT_VI } from "./messages-desktop-context.ts";
import { MESSAGES_INBOX_EN, MESSAGES_INBOX_VI } from "./messages-inbox.ts";
import { MESSAGES_INTENTS_EN, MESSAGES_INTENTS_VI } from "./messages-intents.ts";
import { MESSAGES_MACHINES_EN, MESSAGES_MACHINES_VI } from "./messages-machines.ts";
import { MESSAGES_PROTECTED_SHOT_EN, MESSAGES_PROTECTED_SHOT_VI } from "./messages-protected-shot.ts";
import { MESSAGES_MEMORY_EN, MESSAGES_MEMORY_VI } from "./messages-memory.ts";
import { MESSAGES_PHOTO_SERVICE_EN, MESSAGES_PHOTO_SERVICE_VI } from "./messages-photo-service.ts";
import { MESSAGES_PROVIDERS_EN, MESSAGES_PROVIDERS_VI } from "./messages-providers.ts";
import { MESSAGES_MODEL_PICKER_EN, MESSAGES_MODEL_PICKER_VI } from "./messages-model-picker.ts";
import { MESSAGES_SAVED_TOOLS_EN, MESSAGES_SAVED_TOOLS_VI } from "./messages-saved-tools.ts";
import { MESSAGES_DASHBOARD_EN, MESSAGES_DASHBOARD_VI } from "./messages-dashboard.ts";
import { MESSAGES_AGENT_VIEW_EN, MESSAGES_AGENT_VIEW_VI } from "./messages-agent-view.ts";
import { MESSAGES_ARTIFACT_LIBRARY_EN, MESSAGES_ARTIFACT_LIBRARY_VI } from "./messages-artifact-library.ts";
import { MESSAGES_SETTINGS_VI, MESSAGES_SETTINGS_EN } from "./messages-settings.ts";
import { MESSAGES_SHELL_EN, MESSAGES_SHELL_VI } from "./messages-shell.ts";
import { MESSAGES_SURFACE_STATUS_EN, MESSAGES_SURFACE_STATUS_VI } from "./messages-surface-status.ts";
import { MESSAGES_TIMELINE_EN, MESSAGES_TIMELINE_VI } from "./messages-timeline.ts";
import { MESSAGES_STAGE_EN, MESSAGES_STAGE_VI } from "./messages-stage.ts";
import { MESSAGES_DIFF_REVIEW_EN, MESSAGES_DIFF_REVIEW_VI } from "./messages-diff-review.ts";
import { MESSAGES_LENS_EN, MESSAGES_LENS_VI } from "./messages-lens.ts";
import { MESSAGES_ORB_TRAY_EN, MESSAGES_ORB_TRAY_VI } from "./messages-orb-tray.ts";
import { MESSAGES_TURN_TARGETS_EN, MESSAGES_TURN_TARGETS_VI } from "./messages-turn-targets.ts";
import { MESSAGES_SCREENS_EN, MESSAGES_SCREENS_VI } from "./messages-screens.ts";
import { MESSAGES_WEB_ACCESS_EN, MESSAGES_WEB_ACCESS_VI } from "./messages-web-access.ts";

export const MESSAGES_VI = {
  ...MESSAGES_THEMES_VI,
  ...MESSAGES_CANVAS_VI,
  ...MESSAGES_CANVAS_CHANGE_VI,
  ...MESSAGES_BACKUP_VI,
  ...MESSAGES_CHANGELOG_VI,
  ...MESSAGES_COMPOSITION_VI,
  ...MESSAGES_CREDENTIALS_VI,
  ...MESSAGES_DECISION_PROVIDER_VI,
  ...MESSAGES_DESKTOP_CONTEXT_VI,
  ...MESSAGES_ORB_TRAY_VI,
  ...MESSAGES_INBOX_VI,
  ...MESSAGES_INTENTS_VI,
  ...MESSAGES_MEMORY_VI,
  ...MESSAGES_PHOTO_SERVICE_VI,
  ...MESSAGES_PROVIDERS_VI,
  ...MESSAGES_MODEL_PICKER_VI,
  ...MESSAGES_SAVED_TOOLS_VI,
  ...MESSAGES_ARTIFACT_LIBRARY_VI,
  ...MESSAGES_AGENT_VIEW_VI,
  ...MESSAGES_SCREENS_VI,
  ...MESSAGES_SETTINGS_VI,
  ...MESSAGES_SHELL_VI,
  ...MESSAGES_TIMELINE_VI,
  ...MESSAGES_SURFACE_STATUS_VI,
  ...MESSAGES_TURN_TARGETS_VI,
  ...MESSAGES_LENS_VI,
  ...MESSAGES_WEB_ACCESS_VI,
  ...MESSAGES_MACHINES_VI,
  ...MESSAGES_PROTECTED_SHOT_VI,
  ...MESSAGES_STAGE_VI,
  ...MESSAGES_DIFF_REVIEW_VI,
  ...MESSAGES_DASHBOARD_VI,
  "settings.title": "Cài đặt",
  "settings.description": "Vài tuỳ chọn. Mọi thứ khác nằm trong hội thoại.",
  "settings.done": "Xong",
  "settings.tabs.group": "Nhóm cài đặt",
  // The tab labels come from the contract, so the names a command accepts and a refusal lists are these words.
  "settings.tab.experience": SETTINGS_TAB_LABELS.experience.vi,
  "settings.tab.ai": SETTINGS_TAB_LABELS.ai.vi,
  "settings.tab.control": SETTINGS_TAB_LABELS.control.vi,
  "settings.tab.extensions": SETTINGS_TAB_LABELS.extensions.vi,
  "settings.tab.devices": SETTINGS_TAB_LABELS.devices.vi,
  "settings.tab.memory": SETTINGS_TAB_LABELS.memory.vi,
  "settings.tab.developer": SETTINGS_TAB_LABELS.developer.vi,
  "settings.language.heading": "Ngôn ngữ",
  "settings.language.description": "Ngôn ngữ giao diện. Áp dụng ngay, và giữ nguyên sau khi tải lại.",
  "settings.language.vi": "Tiếng Việt",
  "settings.language.en": "English",
  "control.instructions": "Chỉ dẫn",
  "composer.attach": "Đính kèm",
  "composer.camera": "Chụp ảnh",
  "composer.input": "Nhập tin nhắn",
  "composer.tooLong": "Tin nhắn dài quá mức tối đa {limit} ký tự nên chưa gửi được. Nội dung vẫn còn nguyên ở đây; hãy rút ngắn hoặc đính kèm thành tệp.",
  "composer.tooLong.length": "Hiện có {length} ký tự.",
  "composer.placeholder": "Nhắn gì cũng được…",
  "composer.voice": "Nói bằng giọng nói",
  "composer.send": "Gửi",
  "composer.stop": "Dừng trả lời (Esc)",
  "marketplace.heading": "Thư viện Widget",
  "voice.unmute": "Bật micro",
  "voice.mute": "Tắt micro",
  "voice.quietReplies": "Tắt tiếng Clark",
  "voice.expand": "Mở rộng",
  "voice.collapse": "Thu gọn",
  "voice.end": "Kết thúc",
  "composer.placeholder.1": "có cập nhật gì mới không?",
  "composer.placeholder.2": "cần làm gì hôm nay?",
  "composer.placeholder.3": "phân tích các commit gần nhất",
} as const;

export type MessageKey = keyof typeof MESSAGES_VI;

export const MESSAGES_EN = {
  ...MESSAGES_THEMES_EN,
  ...MESSAGES_CANVAS_EN,
  ...MESSAGES_CANVAS_CHANGE_EN,
  ...MESSAGES_BACKUP_EN,
  ...MESSAGES_CHANGELOG_EN,
  ...MESSAGES_COMPOSITION_EN,
  ...MESSAGES_CREDENTIALS_EN,
  ...MESSAGES_DECISION_PROVIDER_EN,
  ...MESSAGES_DESKTOP_CONTEXT_EN,
  ...MESSAGES_ORB_TRAY_EN,
  ...MESSAGES_INBOX_EN,
  ...MESSAGES_INTENTS_EN,
  ...MESSAGES_MEMORY_EN,
  ...MESSAGES_PHOTO_SERVICE_EN,
  ...MESSAGES_PROVIDERS_EN,
  ...MESSAGES_MODEL_PICKER_EN,
  ...MESSAGES_SAVED_TOOLS_EN,
  ...MESSAGES_ARTIFACT_LIBRARY_EN,
  ...MESSAGES_AGENT_VIEW_EN,
  ...MESSAGES_SCREENS_EN,
  ...MESSAGES_SETTINGS_EN,
  ...MESSAGES_SHELL_EN,
  ...MESSAGES_TIMELINE_EN,
  ...MESSAGES_SURFACE_STATUS_EN,
  ...MESSAGES_TURN_TARGETS_EN,
  ...MESSAGES_LENS_EN,
  ...MESSAGES_WEB_ACCESS_EN,
  ...MESSAGES_MACHINES_EN,
  ...MESSAGES_PROTECTED_SHOT_EN,
  ...MESSAGES_STAGE_EN,
  ...MESSAGES_DIFF_REVIEW_EN,
  ...MESSAGES_DASHBOARD_EN,
  "settings.title": "Settings",
  "settings.description": "A few preferences. Everything else lives in the conversation.",
  "settings.done": "Done",
  "settings.tabs.group": "Settings group",
  "settings.tab.experience": SETTINGS_TAB_LABELS.experience.en,
  "settings.tab.ai": SETTINGS_TAB_LABELS.ai.en,
  "settings.tab.control": SETTINGS_TAB_LABELS.control.en,
  "settings.tab.extensions": SETTINGS_TAB_LABELS.extensions.en,
  "settings.tab.devices": SETTINGS_TAB_LABELS.devices.en,
  "settings.tab.memory": SETTINGS_TAB_LABELS.memory.en,
  "settings.tab.developer": SETTINGS_TAB_LABELS.developer.en,
  "settings.language.heading": "Language",
  "settings.language.description": "The interface language. Applies immediately, and stays after reload.",
  "settings.language.vi": "Tiếng Việt",
  "settings.language.en": "English",
  "control.instructions": "Instructions",
  "composer.attach": "Attach",
  "composer.camera": "Take a photo",
  "composer.input": "Message input",
  "composer.tooLong": "This message is over the limit of {limit} characters, so it cannot be sent yet. Your text is all here; shorten it or attach it as a file.",
  "composer.tooLong.length": "It has {length} characters now.",
  "composer.placeholder": "Message anything…",
  "composer.voice": "Speak by voice",
  "composer.send": "Send",
  "composer.stop": "Stop the reply (Esc)",
  "marketplace.heading": "Widget Library",
  "voice.unmute": "Turn mic on",
  "voice.mute": "Turn mic off",
  "voice.quietReplies": "Mute replies",
  "voice.expand": "Expand",
  "voice.collapse": "Collapse",
  "voice.end": "End",
  "composer.placeholder.1": "any updates?",
  "composer.placeholder.2": "what needs doing today?",
  "composer.placeholder.3": "analyze the latest commits",
} as const satisfies Record<MessageKey, string>;

export const CATALOGS: Record<LocaleChoice, Record<MessageKey, string>> = {
  vi: MESSAGES_VI,
  en: MESSAGES_EN,
};
