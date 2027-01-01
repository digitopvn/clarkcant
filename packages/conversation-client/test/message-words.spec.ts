import { describe, expect, it } from "vitest";

import { LOCALE_CHOICES, type LocaleChoice } from "../src/i18n/locale.ts";
import { CATALOGS } from "../src/i18n/messages.ts";

/**
 * What a person reads names Clark, their computer and their work, never the parts Clark is made of.
 *
 * A message that needs one of these words because the person is looking at that very part is allowed below, with the
 * reason. Anything else is reworded: "node" is the computer running Clark, a voice "session" is the conversation, a
 * tool id is what the tool does.
 */

const PARTS =
  "nodes?|runtime|sessions?|capabilit(?:y|ies)|hosts?|leases?|preflight|payloads?|manifests?|schemas?|instances?|workers?|jev|signals?|peers?|relay|mesh|daemon|endpoints?|backend|frontend|adapters?|registry";

/** English words a Vietnamese message has its own word for. */
const LEFT_IN_ENGLISH = "settings|providers?|polic(?:y|ies)|artifacts?|tokens?|prompts?|tasks?|digest|preview|repo(?:sitory|sitories)?";

/** `allow_peer_tasks`: the name a tool or a code has inside the program. */
const IDENTIFIER = "[a-z]+(?:_[a-z]+)+";

const INTERNAL: Readonly<Record<LocaleChoice, RegExp>> = {
  // `phiên` is a session; `phiên bản` is a version, which people do say.
  vi: new RegExp(`\\b(?:${PARTS}|${LEFT_IN_ENGLISH}|${IDENTIFIER})\\b|phiên(?! bản)`, "iu"),
  en: new RegExp(`\\b(?:${PARTS}|${IDENTIFIER})\\b`, "iu"),
};

/** A key, or the start of one when it ends with a dot, and why its messages may use such a word. */
const ALLOWED: Readonly<Record<string, string>> = {
  "settings.experience.themePicker.protected.lead": "signals here are things to see, such as the Stop button and the focus ring",
  "settings.experience.themePicker.fallback.protected": "signals here are things to see, such as the Stop button and the focus ring",
  "settings.developer.": "the developer page shows these very parts, by the names the docs and the command line use",
  "shell.dev.": "a developer reads these beside the widget they are building in a development session",
  "commandCard.develop.": "the card of /widget dev, which starts and stops development sessions",
  "widgets.lab.": "the inspector shows a widget's own declaration, field by field",
  "settings.decision.note.cloudflare": "Workers AI is a product's name, and Cloudflare calls its key an API token",
  "settings.decision.model.openrouter.note": "names a model exactly as OpenRouter spells it",
  "shell.onboarding.notConnectedExample": "an address to type, letter by letter",
  "blocks.patchReview.usage": "tokens are the unit a model's use is counted in",
  "artifacts.product": "the title of the Artifact mini-app, the name the owner asked for it by",
};

/** The words themselves: without what is filled in, `/commands`, and the names of environment variables. */
const spoken = (text: string): string =>
  text.replace(/\{[^}]*\}/gu, " ").replace(/(^|\s)\/[a-z-]+/gu, " ").replace(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/gu, " ");

const namesAPart = (locale: LocaleChoice, text: string): string | undefined => INTERNAL[locale].exec(spoken(text))?.[0];

const allowance = (key: string): string | undefined =>
  Object.keys(ALLOWED).find((entry) => (entry.endsWith(".") ? key.startsWith(entry) : key === entry));

describe("the words of the messages", () => {
  for (const locale of LOCALE_CHOICES) {
    it(`names no internal part in ${locale}`, () => {
      const naming = Object.entries(CATALOGS[locale]).flatMap(([key, text]) => {
        const word = allowance(key) === undefined ? namesAPart(locale, text) : undefined;
        return word === undefined ? [] : [`${key}: "${word}" in "${text}"`];
      });
      expect(naming).toEqual([]);
    });
  }

  it("allows only messages that still need it", () => {
    const needed = new Set(
      LOCALE_CHOICES.flatMap((locale) =>
        Object.entries(CATALOGS[locale]).flatMap(([key, text]) => (namesAPart(locale, text) === undefined ? [] : [allowance(key)])),
      ),
    );
    expect(Object.keys(ALLOWED).filter((entry) => !needed.has(entry))).toEqual([]);
  });

  it("tells a word of ours from one that only looks like it", () => {
    expect(namesAPart("vi", "Node này mới hơn")).toBe("Node");
    expect(namesAPart("vi", "Mở Settings để đổi")).toBe("Settings");
    expect(namesAPart("vi", "Phiên thoại đã kết thúc")).toBe("Phiên");
    expect(namesAPart("en", "Clark may not use allow_peer_tasks here")).toBe("allow_peer_tasks");
    expect(namesAPart("vi", "Đã có phiên bản mới")).toBeUndefined();
    expect(namesAPart("en", "Type /sessions, or set CLARKCANT_NODE_URL to {node}")).toBeUndefined();
  });
});
