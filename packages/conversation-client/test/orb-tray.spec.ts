import type { DesktopContextRef } from "@clarkcant/contracts";
import { describe, expect, it } from "vitest";

import type { TimelineMessage } from "../src/api.ts";
import { attachmentReducer, type AttachmentChip } from "../src/attachments.ts";
import { runAppIntent, type AppIntentHost } from "../src/app-intents.ts";
import { MESSAGES_ORB_TRAY_EN, MESSAGES_ORB_TRAY_VI } from "../src/i18n/messages-orb-tray.ts";
import { orbAnswer } from "../src/orb-tray/orb-answer.tsx";
import { rememberTray, rowsMeant, rowsWhenSaid, severalMeant, sourceApps, trayRows, type DrawnTray } from "../src/orb-tray/tray-rows.ts";

const chip = (id: string, over: Partial<AttachmentChip> = {}): AttachmentChip => ({ id, filename: `${id}.png`, mime: "image/png", sizeBytes: 10, state: "ready", attachmentId: `att_${id}`, ...over });
const ref = (handle: string, over: object = {}): DesktopContextRef =>
  ({ handle, kind: "file", label: `${handle}.png`, mimeType: "image/png", source: { app: "Files" }, sizeBytes: 10, ...over }) as unknown as DesktopContextRef;

describe("what the tray holds", () => {
  it("counts what is attached before what is only suggested, and a thing being attached once", () => {
    const rows = trayRows([chip("a", { source: { way: "desktop", app: "Files", handle: "h1" }, state: "checking" }), chip("b")], [ref("h1"), ref("h2")]);
    expect(rows.map(({ state, key }) => [state, key])).toEqual([["attached", "a"], ["attached", "b"], ["suggested", "h2"]]);
  });

  it("keeps a thing whose copy failed as a suggestion to try again, and does not list the failed copy beside it", () => {
    const failed = chip("a", { source: { way: "desktop", handle: "h1" }, state: "failed", reason: "full" });
    expect(trayRows([failed], [ref("h1")]).map(({ key }) => key)).toEqual(["h1"]);
    expect(trayRows([failed], []).map(({ key }) => key)).toEqual(["a"]);
  });

  it("takes the number on a thing for the thing, and never guesses when the words can mean two", () => {
    const rows = trayRows([chip("text", { mime: "text/plain" }), chip("a"), chip("b")], [ref("h1")]);
    const meant = (command: Parameters<typeof rowsMeant>[1], among = rows) => rowsMeant(among, command).map(({ key }) => key);
    expect(meant({ trayPosition: 2, trayThing: "item" })).toEqual(["a"]);
    expect(meant({ trayPosition: -1 })).toEqual(["h1"]);
    expect(meant({ trayPosition: 9 })).toEqual([]);
    expect(meant({})).toEqual([]);
    expect(meant({}, rows.slice(0, 1))).toEqual(["text"]);
    // "Picture 2" is the one with a 2 on it.
    expect(meant({ trayPosition: 2, trayThing: "picture", trayNumbered: true })).toEqual(["a"]);
    // "The second picture" is that one or the second of the pictures.
    expect(meant({ trayPosition: 2, trayThing: "picture" })).toEqual(["a", "b"]);
    // "Picture 1" has a 1 on a text beside it: the text, or the first of the pictures.
    expect(meant({ trayPosition: 1, trayThing: "picture", trayNumbered: true })).toEqual(["text", "a"]);
    // "The first picture" is no text.
    expect(meant({ trayPosition: 1, trayThing: "picture" })).toEqual(["a"]);
    expect(meant({ trayPosition: -1, trayThing: "picture" })).toEqual(["h1"]);
    // One thing it can be is not a guess, and pictures alone are counted as they are numbered.
    expect(meant({ trayPosition: 2, trayThing: "picture", trayNumbered: true }, trayRows([chip("a"), chip("pdf", { mime: "application/pdf" })], []))).toEqual(["pdf"]);
    expect(meant({ trayPosition: 2, trayThing: "picture" }, trayRows([chip("a"), chip("b")], []))).toEqual(["b"]);
    expect(meant({ trayPosition: 2, trayThing: "picture" }, trayRows([chip("a"), chip("pdf", { mime: "application/pdf" })], []))).toEqual([]);
  });

  it("takes several by their numbers or by their order, all of them or none, and never guesses between the two", () => {
    const [text, a, b, c] = [chip("text", { mime: "text/plain" }), chip("a"), chip("b"), chip("c")];
    const meant = (command: Parameters<typeof severalMeant>[1], ...chips: AttachmentChip[]) => {
      const rows = severalMeant(trayRows(chips, []), command);
      return Array.isArray(rows) ? rows.map(({ key }: { key: string }) => key) : rows;
    };
    const numbered = { trayThing: "picture", trayNumbered: true } as const;
    expect(meant({ trayPositions: [2, 3], ...numbered }, a!, b!, c!)).toEqual(["b", "c"]);
    expect(meant({ trayPositions: [2, 3], ...numbered }, text!, a!, b!, c!)).toEqual(["a", "b"]);
    expect(meant({ trayPositions: [2, 9], ...numbered }, a!, b!, c!)).toBeUndefined();
    expect(meant({ trayPositions: [1, 3], trayThing: "item" }, text!, a!, b!)).toEqual(["text", "b"]);
    // A 1 on a text, and a first and a second picture beside it.
    expect(meant({ trayPositions: [1, 2], ...numbered }, text!, a!, b!)).toBe("unclear");
    expect(meant({ trayPositions: [1, 2], trayThing: "picture" }, text!, a!, b!)).toEqual(["a", "b"]);
    expect(meant({ trayPositions: [2, 3], trayThing: "picture" }, text!, a!, b!, c!)).toBe("unclear");
    expect(meant({ trayPositions: [-1, -2], trayThing: "picture" }, a!, b!, text!)).toEqual(["b", "a"]);
    expect(meant({ trayPositions: [-1, -2], trayThing: "item" }, a!, b!, text!)).toEqual(["text", "b"]);
    // A second place that only the numbers can fill: the 1 on a text is still not guessed at, as for one place.
    expect(meant({ trayPositions: [1, 2], ...numbered }, text!, a!)).toBe("unclear");
    // With no picture of that number the number drawn on the thing is what it is called by.
    expect(meant({ trayPositions: [2, 3], ...numbered }, a!, text!, chip("d", { mime: "text/plain" }))).toEqual(["text", "d"]);
  });

  it("does not count or number files that were refused in a crowd", () => {
    const refused = Array.from({ length: 200 }, (_, index) => chip(`no${String(index)}`, { state: "failed", reason: "type" }));
    expect(trayRows([...refused, chip("a")], [ref("h1")]).map(({ key }) => key)).toEqual(["a", "h1"]);
  });

  it("names each application once", () => {
    expect(sourceApps(trayRows([chip("a", { source: { way: "desktop", app: "Files" } }), chip("b")], [ref("h1"), ref("h2", { source: { app: "Editor" } })]))).toEqual(["Files", "Editor"]);
  });
});

describe("the tray a sentence is about", () => {
  const at = (drawn: readonly DrawnTray[], now: DrawnTray["rows"], when: number | undefined) =>
    rowsWhenSaid(drawn, now, when)?.map(({ then, now: row }) => [then.key, row?.key]);

  it("is the one that was drawn when it began, with nothing moved up into a gone thing's place", () => {
    const before = trayRows([], [ref("h1"), ref("h2"), ref("h3")]);
    const after = trayRows([], [ref("h2"), ref("h3"), ref("h4")]);
    const drawn = rememberTray(rememberTray([], { at: 1_000, rows: before }), { at: 3_000, rows: after });
    expect(at(drawn, after, 2_000)).toEqual([["h1", undefined], ["h2", "h2"], ["h3", "h3"]]);
    expect(at(drawn, after, 3_500)).toEqual([["h2", "h2"], ["h3", "h3"], ["h4", "h4"]]);
    expect(at(drawn, after, undefined)).toEqual([["h2", "h2"], ["h3", "h3"], ["h4", "h4"]]);
  });

  it("knows a thing that has been attached since as the same thing", () => {
    const before = trayRows([], [ref("h1"), ref("h2")]);
    const after = trayRows([chip("b", { source: { way: "desktop", handle: "h2" } })], [ref("h1")]);
    const drawn = rememberTray(rememberTray([], { at: 0, rows: before }), { at: 10, rows: after });
    expect(at(drawn, after, 5)).toEqual([["h1", "h1"], ["h2", "b"]]);
  });

  it("is not known for a sentence older than what is remembered, and no later one is taken for it", () => {
    const [first, second, third] = [trayRows([], [ref("h1"), ref("h2")]), trayRows([], [ref("h2"), ref("h3")]), trayRows([], [ref("h3")])];
    let drawn = rememberTray([], { at: 0, rows: first });
    drawn = rememberTray(drawn, { at: 10_000, rows: second });
    expect(at(drawn, second, 5_000)).toEqual([["h1", undefined], ["h2", "h2"]]);
    drawn = rememberTray(drawn, { at: 40_000, rows: third });
    expect(at(drawn, third, 5_000)).toBeUndefined();
    expect(at(drawn, third, 15_000)).toEqual([["h2", undefined], ["h3", "h3"]]);
  });

  it("is remembered only for as long as a sentence takes", () => {
    const one = trayRows([], [ref("h1")]);
    let drawn = rememberTray([], { at: 0, rows: [] });
    drawn = rememberTray(drawn, { at: 1_000, rows: one });
    expect(rememberTray(drawn, { at: 2_000, rows: one })).toEqual(drawn);
    drawn = rememberTray(drawn, { at: 60_000, rows: [] });
    expect(drawn.map(({ at: when }) => when)).toEqual([1_000, 60_000]);
  });
});

describe("a pinned file", () => {
  it("stays for the next message when the one that carried it is sent, and goes once it is unpinned", () => {
    const pinned = attachmentReducer([chip("a"), chip("b")], { type: "pin", ids: ["a"], pinned: true });
    const sent = attachmentReducer(pinned, { type: "sent", chipIds: ["a", "b"] });
    expect(sent.map(({ id }) => id)).toEqual(["a"]);
    const unpinned = attachmentReducer(sent, { type: "pin", ids: ["a"], pinned: false });
    expect(attachmentReducer(unpinned, { type: "sent", chipIds: ["a"] })).toEqual([]);
  });
});

describe("a tray command", () => {
  const decision = (intent: object) => ({ kind: "intent", readBack: "Đang bỏ", intent }) as never;

  it("reaches the one tray with the place it named, and says what the tray answered", async () => {
    const asked: unknown[] = [];
    const host = { tray: async (command: unknown) => (asked.push(command), "Đã bỏ") } as unknown as AppIntentHost;
    expect(await runAppIntent(decision({ kind: "tray.remove", trayPosition: 2, trayThing: "picture", trayNumbered: true }), host)).toEqual({ ran: true, say: "Đã bỏ" });
    expect(asked).toEqual([{ kind: "tray.remove", trayPosition: 2, trayThing: "picture", trayNumbered: true }]);
  });

  it("carries several places as they are, and one from before several could be named is asked which it means", async () => {
    const asked: Record<string, unknown>[] = [];
    const host = { tray: async (command: Record<string, unknown>) => (asked.push(command), "Đã bỏ") } as unknown as AppIntentHost;
    await runAppIntent(decision({ kind: "tray.remove", trayPositions: [2, 3], trayExcept: "item", trayThing: "picture" }), host);
    expect(asked).toEqual([{ kind: "tray.remove", trayPositions: [2, 3], trayExcept: "item", trayThing: "picture" }]);
    // Such a page reads only `trayPosition`, and takes something out unasked only where the tray holds a single thing.
    const before = { trayPosition: (asked[0] as { trayPosition?: 1 }).trayPosition, trayThing: "picture" } as const;
    expect(rowsMeant(trayRows([chip("a"), chip("b"), chip("c")], []), before)).toEqual([]);
  });

  it("is refused in words where there is no tray, and when an agent asks", async () => {
    expect((await runAppIntent(decision({ kind: "tray.clear" }), {} as AppIntentHost)).ran).toBe(false);
    const host = { tray: () => "never" } as unknown as AppIntentHost;
    const answer = await runAppIntent({ ...(decision({ kind: "tray.attach" }) as object), controlId: "ctl_1" } as never, host);
    expect(answer.ran).toBe(false);
  });
});

describe("what the Orb shows of an answer", () => {
  const message = (messageId: string, role: TimelineMessage["role"], ...blocks: Record<string, unknown>[]): TimelineMessage => ({ messageId, role, blocks, createdAt: "" });
  const question = (questionId: string) => ({ type: "question-card", questionId });

  it("is the newest card since it was opened, without the words already in the caption", () => {
    const messages = [message("m1", "assistant", question("q1")), message("m2", "user", { type: "text" }), message("m3", "assistant", { type: "text" }, question("q2"))];
    expect(orbAnswer(messages, "m1", [])).toMatchObject({ messageId: "m3", blocks: [question("q2")] });
  });

  it("is an older question only while the conversation still waits on it", () => {
    const messages = [message("m1", "assistant", question("q1"))];
    expect(orbAnswer(messages, "m1", [])?.messageId).toBe("m1");
    expect(orbAnswer(messages, "m1", ["q1"])).toBeUndefined();
    expect(orbAnswer([...messages, message("m2", "user", { type: "text" })], "m2", [])).toBeUndefined();
  });

  it("is a turn that could not be answered, with the button that puts it right, until anything newer is written", () => {
    const stuck = { type: "system-card", owner: "host", subject: "capability", status: "blocked" };
    const messages = [message("m1", "user", { type: "text" }), message("m2", "assistant", { type: "text" }, stuck)];
    expect(orbAnswer(messages, "m1", [])).toMatchObject({ messageId: "m2", blocks: [stuck] });
    expect(orbAnswer(messages, "m2", [])).toBeUndefined();
    expect(orbAnswer([...messages, message("m3", "user", { type: "text" })], "m1", [])).toBeUndefined();
    expect(orbAnswer([message("m1", "assistant", { ...stuck, status: "done" })], undefined, [])).toBeUndefined();
  });

  it("leaves a mini-app to the chat and the canvas", () => {
    expect(orbAnswer([message("m1", "assistant", { type: "surface" })], undefined, [])).toBeUndefined();
  });
});

it("has the same words to fill in, in both languages", () => {
  const slots = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((found) => found[1]).sort();
  for (const key of Object.keys(MESSAGES_ORB_TRAY_VI) as (keyof typeof MESSAGES_ORB_TRAY_VI)[]) {
    expect(slots(MESSAGES_ORB_TRAY_EN[key]), key).toEqual(slots(MESSAGES_ORB_TRAY_VI[key]));
  }
});
