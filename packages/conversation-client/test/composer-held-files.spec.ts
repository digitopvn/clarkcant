import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ConversationComposerBar, type ConversationComposerBarProps } from "../src/ConversationComposerBar.tsx";
import { LocaleProvider } from "../src/i18n/locale-context.tsx";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";

/** What the composer says about a file that is only in this browser, before any of it goes to the node. */

type Chips = ConversationComposerBarProps["chips"];

const LOCAL: Chips[number] = { id: "chip_1", filename: "rieng.txt", mime: "text/plain", sizeBytes: 2048, state: "local", localText: "nội dung riêng" };
const AGAIN: Chips[number] = { id: "chip_2", filename: "so-lieu.csv", mime: "text/csv", sizeBytes: 10, state: "again" };
const CHECKING: Chips[number] = { id: "chip_3", filename: "anh.png", mime: "image/png", sizeBytes: 10, state: "checking" };

function draw(
  chips: Chips,
  { locale = "en", destination = true, maybeHere = false }: { locale?: "vi" | "en"; destination?: boolean; maybeHere?: boolean } = {},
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
    draft: "đọc giúp",
    setDraft: () => undefined,
    placeholder: "",
    busy: false,
    onSubmit: () => undefined,
    onStop: () => undefined,
    onOpenVoice: () => undefined,
    modelAlias: undefined,
    modelNote: "",
    error: undefined,
    messages: [],
    ...(destination ? { destination: { label: "home-server", maybeHere, upload: () => undefined } } : {}),
  };
  const t = (key: MessageKey) => CATALOGS[locale][key];
  return renderToStaticMarkup(
    createElement(LocaleProvider, { value: { locale, setLocale: () => undefined, t }, children: createElement(ConversationComposerBar, props) }),
  );
}

function sendButton(html: string): string {
  const match = /<button[^>]*data-send="true"[^>]*>/u.exec(html);
  expect(match).not.toBeNull();
  return match?.[0] ?? "";
}

describe("a file that is only in this browser", () => {
  it.each(["en", "vi"] as const)("shows where it would go, how much of it and for what, before anything is sent, in %s", (locale) => {
    const words = CATALOGS[locale];
    const html = draw([LOCAL], { locale });
    expect(html).toContain(words["webAccess.files.title"].replaceAll("'", "&#x27;"));
    expect(html).toContain('data-transfer-destination="home-server"');
    expect(html).toContain(words["webAccess.files.uploadTo"].replace("{size}", "2 KB").replace("{node}", "home-server"));
    // Running something is a different thing from sending a file, and happens somewhere else than here.
    expect(html).toContain(words["webAccess.files.runOn"].replace("{node}", "home-server"));
    expect(html).toContain("nội dung riêng");
    // The button that sends the message says that it sends the file too.
    expect(sendButton(html)).toContain(words["webAccess.files.sendWithUpload"].replace("{count}", "1").replace("{node}", "home-server"));
  });

  it("does not call the node another computer when the page may be on the same one", () => {
    // A page at a loopback address is on the node's own computer, or at the near end of a tunnel to it.
    expect(draw([LOCAL])).toContain("not on this device");
    const html = draw([LOCAL], { maybeHere: true });
    expect(html).toContain("home-server");
    expect(html).not.toContain("not on this device");
  });

  it("offers to pick a remembered file again, and holds the message until then", () => {
    const html = draw([AGAIN]);
    expect(html).toContain(CATALOGS.en["webAccess.files.again"].replaceAll("'", "&#x27;"));
    expect(html).toContain("data-attachment-pick-again");
    expect(sendButton(html)).toMatch(/ disabled=""/u);
    // Nothing of it is here to upload.
    expect(html).not.toContain("data-transfer-pending");
  });

  it("offers to cancel an upload by the file's name while it runs", () => {
    expect(draw([CHECKING])).toContain('aria-label="Cancel uploading anh.png"');
    expect(draw([CHECKING])).not.toContain("data-transfer-pending");
  });

  it("says none of this in an app on the node's own computer", () => {
    const html = draw([{ ...LOCAL, state: "ready", attachmentId: "att_1" }], { destination: false });
    expect(html).not.toContain("data-transfer");
  });
});
