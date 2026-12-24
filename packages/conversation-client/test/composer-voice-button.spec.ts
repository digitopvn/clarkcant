import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ConversationComposerBar, type ConversationComposerBarProps } from "../src/ConversationComposerBar.tsx";
import { liveReferences } from "../src/composer-trigger.ts";
import { LocaleProvider } from "../src/i18n/locale-context.tsx";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";
import type { ChosenReference } from "../src/use-composer-references.ts";

function composer(
  locale: "en" | "vi",
  chips: ConversationComposerBarProps["chips"] = [],
  { draft = "", chosen = [], busy = false, voiceOpening = false }:
    { draft?: string; chosen?: ChosenReference[]; busy?: boolean; voiceOpening?: boolean } = {},
): string {
  const props: ConversationComposerBarProps = {
    composerWrap: createRef(),
    composerInput: createRef(),
    attachmentInput: createRef(),
    dragging: false,
    setDragging: () => undefined,
    addFiles: async () => undefined,
    chips,
    onMoveChip: () => undefined,
    onRemoveChip: () => undefined,
    draft,
    references: {
      chosen, live: liveReferences(draft, chosen), open: false, trigger: undefined, suggestions: [], failed: undefined,
      loading: false, activeIndex: 0, full: false, setActiveIndex: () => undefined, leave: () => undefined,
      setComposing: () => undefined, track: () => undefined, remove: () => undefined, choose: () => undefined,
      insert: () => "added", clear: () => undefined, onKeyDown: () => false,
    },
    setDraft: () => undefined,
    placeholder: "",
    busy,
    voiceOpening,
    onOpenVoiceWithProject: () => undefined,
    onSubmit: () => undefined,
    onStop: () => undefined,
    onOpenVoice: () => undefined,
    onOpenVoiceWithFiles: () => undefined,
    modelAlias: undefined,
    modelNote: "",
    error: undefined,
    messages: [],
  };
  const t = (key: MessageKey) => CATALOGS[locale][key];
  return renderToStaticMarkup(
    createElement(LocaleProvider, { value: { locale, setLocale: () => undefined, t }, children: createElement(ConversationComposerBar, props) }),
  );
}

/** The whole `<button>` carrying `data-voice-open`, attributes and contents. */
function voiceButton(html: string): string {
  const match = /<button(?:(?!<button)[\s\S])*?data-voice-open="true"[\s\S]*?<\/button>/u.exec(html);
  expect(match).not.toBeNull();
  return match?.[0] ?? "";
}

/**
 * The Voice Mode button beside the composer is a microphone, drawn as the same line icon the header's settings gear
 * and the inbox bell are, so it reads as "speak" rather than as a stray dot, and a screen reader still hears its name.
 */
describe("the composer's voice button", () => {
  const ready = { id: "chip_1", filename: "nháp.txt", mime: "text/plain", sizeBytes: 8, state: "ready", attachmentId: "att_z" } as const;
  const chosen: ChosenReference[] = [
    { key: "project:1", ref: { kind: "project", projectId: "proj_first", label: "Atlas" } },
    { key: "file:1", ref: { kind: "file", projectId: "proj_first", label: "Atlas/work.ts", path: "work.ts" } },
  ];

  it.each(["en", "vi"] as const)("offers a separate lookup beside one live project in %s", (locale) => {
    const draft = "Unsent text @Atlas ";
    const html = composer(locale, [], { draft, chosen });
    expect(html).toContain(CATALOGS[locale]["composer.references.voiceProject"]);
    expect(html).toContain('data-voice-project-open="true" aria-description="@Atlas"');
    expect(html).not.toContain("proj_first");
    expect(voiceButton(html)).toBe(voiceButton(composer(locale)));
    for (const guard of [{ busy: true }, { voiceOpening: true }]) {
      expect(composer(locale, [], { draft, chosen, ...guard })).toMatch(/data-voice-project-open="true"[^>]*disabled/u);
    }
  });

  it("needs an actual project chip on its own, without files or other live references", () => {
    expect(composer("en", [], { draft: "@Atlas" })).not.toContain("data-voice-project-open");
    for (const draft of ["", "@Atlas/work.ts", "@Atlas @Atlas/work.ts"]) {
      expect(composer("en", [], { draft, chosen })).not.toContain("data-voice-project-open");
    }
    expect(composer("en", [ready], { draft: "@Atlas", chosen })).not.toContain("data-voice-project-open");
  });

  it.each(["en", "vi"] as const)("offers an explicit voice action beside ready files in %s", (locale) => {
    expect(composer(locale)).not.toContain("data-voice-attachments-open");
    const html = composer(locale, [ready, { ...ready, id: "chip_2", attachmentId: "att_a", filename: "b.txt" }]);
    expect(html).toContain(CATALOGS[locale]["composer.attachments.voiceMany"].replace("{count}", "2"));
    expect(html).toContain(CATALOGS[locale]["composer.attachments.pickWhileSpeaking"]);
    expect(html).toContain('aria-description="nháp.txt, b.txt"');
    expect(html).toMatch(/data-voice-attachments-open="true"[^>]*aria-description=/u);
    expect(voiceButton(html)).toBe(voiceButton(composer(locale)));
  });

  it.each(["en", "vi"] as const)("names the order controls and leaves a single file uncluttered in %s", (locale) => {
    expect(composer(locale, [ready])).not.toContain("cc-chip-move");
    expect(composer(locale, [ready])).not.toContain("data-voice-picks-open");
    expect(composer(locale, [ready, { ...ready, id: "chip_2" }])).not.toContain("data-voice-picks-open");
    const html = composer(locale, [ready, { ...ready, id: "chip_2", filename: "b.png", attachmentId: "att_b" }]);
    expect(html).toContain(CATALOGS[locale]["composer.attachments.order"]);
    expect(html).toContain(CATALOGS[locale]["composer.attachments.earlier"].replace("{name}", "b.png"));
    expect(html).toContain(CATALOGS[locale]["composer.attachments.later"].replace("{name}", ready.filename));
  });

  it.each(["failed", "checking"] as const)("requires every chip to be ready when another is %s", (state) => {
    const html = composer("en", [ready, { ...ready, id: "chip_2", state }]);
    expect(html).toMatch(/data-voice-attachments-open="true"[^>]*disabled/u);
    expect(html).not.toContain("data-voice-picks-open");
    // A file that failed waits for the person, so they are told; one still being checked settles by itself.
    expect(html.includes(CATALOGS.en["composer.attachments.voiceWaits"])).toBe(state === "failed");
  });

  it.each(["en", "vi"] as const)("says once how many files were refused and why, and keeps their names behind it, in %s", (locale) => {
    const refused = (id: number, reason: string) => ({ id: `no_${String(id)}`, filename: `cài-${String(id)}.exe`, mime: "", sizeBytes: 2, state: "failed", reason } as const);
    const html = composer(locale, [ready, ...Array.from({ length: 192 }, (_, id) => refused(id, id < 190 ? "type" : "size"))]);
    expect(html.match(/data-attachment-chip=/gu)).toHaveLength(1);
    expect(html).toContain(CATALOGS[locale]["shell.attachment.refusedMany"].replace("{count}", "192"));
    expect(html).toContain(`<summary>${CATALOGS[locale]["shell.attachment.refusedReason"].replace("{count}", "190").replace("{reason}", "type")}</summary>`);
    expect(html.match(/<details/gu)).toHaveLength(2);
    expect(html).not.toContain("<details open");
    expect(html).toContain("cài-191.exe");
    // The files that are here can be talked about.
    expect(html).not.toMatch(/data-voice-attachments-open="true"[^>]*disabled/u);
  });

  it.each(["en", "vi"] as const)("is a microphone icon named by its label in %s", (locale) => {
    const button = voiceButton(composer(locale));
    const label = CATALOGS[locale]["composer.voice"];

    expect(button).toContain('type="button"');
    expect(button).toContain('class="cc-icon-btn"');
    expect(button).toContain(`aria-label="${label}"`);
    expect(button).toContain(`title="${label}"`);

    const icon = /<svg[^>]*>/u.exec(button)?.[0] ?? "";
    expect(icon).toContain('data-icon="microphone"');
    expect(icon).toContain('class="cc-icon"');
    expect(icon).toContain('aria-hidden="true"');
    expect(icon).toContain('stroke="currentColor"');
    // The same box as the header's line icons, so the row of composer buttons stays even.
    expect(icon).toContain('width="15"');
    expect(icon).toContain('height="15"');
    expect(icon).toContain('viewBox="0 0 24 24"');
    // Nothing but the icon inside: the name comes from the label, not from visible text a reader would hear twice.
    expect(button.replace(/<svg[\s\S]*<\/svg>/u, "").replace(/<[^>]+>/gu, "").trim()).toBe("");
  });

  it("no longer draws the old glyph anywhere in the composer", () => {
    expect(composer("en")).not.toContain("◉");
  });
});
