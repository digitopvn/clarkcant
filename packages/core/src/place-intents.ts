/**
 * Asking for a place in the app: "vào cài đặt đi", "take me to the settings page", "mở chợ tiện ích".
 *
 * The phrase table in `app-intents.ts` knows a command by its exact words, so an article or another verb was enough to
 * be told that the sentence was not understood. Here a sentence is read by its parts: a way of asking to go somewhere,
 * and a place. Every word has to belong to one of them. "Cài đặt của máy chủ này" has words left over, so it is about
 * something else and is left to Clark.
 */

import type { AppIntent, SettingsTab } from "@clarkcant/contracts";

/** What may come before the asking without changing it. */
const LEAD = /^(?:clark oi|nay clark|hey clark|clark|please|lam on|hay|can you|could you|would you|i want to|i would like to|i'd like to|toi muon|minh muon|tui muon|cho toi|cho minh|cho tui|giup toi|giup minh|giup tui) (?=.)/;
/** What may come after it. */
const COURTESY = / (?:giup toi|giup minh|giup tui|cho toi|cho minh|cho tui|len|ra|di|nhe|nha|voi|please|for me|now)$/;

/** Ways of asking to see a place. "Xem" alone is work ("xem cài đặt của máy chủ này"); asked to be shown, it is a place. */
const GO = /^(?:mo ra|mo|vao|di toi|di den|chuyen den|chuyen toi|hien|open up|open|show me|show|go to|take me to|bring up|pull up|let me see) (?=.)/;
const SHOWN = /^(?:cho toi xem|cho minh xem|cho tui xem) (?=.)/;
/** Ways of asking to return to one. */
const BACK = /^(?:quay ve|quay lai|tro ve|tro lai|ve|go back to|back to|return to|take me back to) (?=.)/;

/** The part of the app a name is for: "phần cài đặt", "the settings page". */
const PART_BEFORE = /^(?:the|my|clark's|phan|bang|trang|man hinh|muc|cac) (?=.)/;
const PART_AFTER = / (?:page|screen|panel|cua clark|cua toi|cua minh|cua tui)$/;

const SETTINGS = /^(?:cai dat|settings|preferences)$/;
const NAMED_TAB = /^(?:cai dat (?<vi>.+)|(?<en>.+) settings)$/;
const LIBRARY = /^(?:cho|kho|cua hang|thu vien) (?:tien ich|widget)$|^(?:marketplace|widget (?:library|store|marketplace))$/;
const NOTICES = /^(?:thong bao|notifications)$/;
const START = /^(?:man hinh (?:chinh|dau|dau tien|bat dau)|(?:home|start) screen|start)$/;
const CHAT = /^(?:cuoc tro chuyen|(?:khung |o |phan )?chat|conversation)$/;

/** "Vẽ màn hình chính" is work: without its marks, to draw is spelled like "về", going back. So are to dream and "chất". */
const ANOTHER_WORD = /(?<!\p{L})(?:vẽ|vẻ|mơ|chất)(?!\p{L})/iu;

/** Whether the sentence is written with a word that only looks like one of a command once its marks are gone. */
export const saysAnotherPlaceWord = (text: string): boolean => ANOTHER_WORD.test(text.normalize("NFC"));

function without(text: string, part: RegExp): string {
  let rest = text;
  for (let next = rest.replace(part, ""); next !== rest; next = rest.replace(part, "")) rest = next;
  return rest;
}

/** `bare` is `text` without marks and capitals; `tabNamed` knows the names of the Settings tabs. */
export function matchPlaceIntent(text: string, bare: string, tabNamed: (name: string) => SettingsTab | undefined): AppIntent | undefined {
  if (saysAnotherPlaceWord(text)) return undefined;
  const sentence = bare.replace(/[.!?,;:]+/g, " ").replace(/\s+/g, " ").trim();
  const asked = without(SHOWN.test(sentence) ? sentence : without(sentence, LEAD), COURTESY);
  const verb = [SHOWN, BACK, GO].find((shape) => shape.test(asked));
  if (verb === undefined) return undefined;
  const named = asked.replace(verb, "").replace(/^(?:the|my) /, "");
  if (START.test(named)) return { kind: "nav.home" };

  const place = without(without(named, PART_AFTER), PART_BEFORE);
  if (CHAT.test(place)) return { kind: "nav.conversation" };
  if (SETTINGS.test(place)) return { kind: "settings.open" };
  if (LIBRARY.test(place)) return { kind: "widgets.open" };
  if (NOTICES.test(place)) return { kind: "inbox.open" };
  // A tab is named by Settings around it, or called a part: "bộ nhớ" alone is also what a machine has.
  const { vi, en } = NAMED_TAB.exec(place)?.groups ?? {};
  const tab = tabNamed(vi ?? en ?? (named.startsWith("phan ") ? place : ""));
  return tab === undefined ? undefined : { kind: "settings.tab", tab };
}
