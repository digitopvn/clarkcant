import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { type EffectCount } from "./record.ts";

/**
 * Whether a node did what was asked of it, read from the node's own tables.
 *
 * A reply that says “done” proves nothing, and neither does a page that shows one card. What counts here is what the
 * node wrote down before and after each piece of work: its tasks, its image requests, its effects and its messages.
 */

export type WorkKind = "code" | "review" | "image";

/** Something a person asked for that changes something beyond the conversation. */
export interface Asked {
  kind: WorkKind;
  /** What it was to be done by or to; `readNode` says how each kind is written. */
  target: string;
  /** The words it was asked in, exactly. Left out for a press on a control, which leaves no message. */
  said?: string;
}

/** Something the node did, whoever it was for. */
export interface Done {
  id: string;
  kind: WorkKind | "other";
  target: string;
  /** Where it was asked for. */
  conversationId: string;
  /** The message the node says it was done for. */
  messageId?: string;
}

export interface KeptMessage {
  messageId: string;
  conversationId: string;
  role: string;
  /** Written by a person, not by the host, a widget or a schedule. */
  byPerson: boolean;
  text: string;
  /** Of everything stored for it, so a changed card counts as a changed message. */
  digest: string;
}

export interface NodeRecord {
  messages: KeptMessage[];
  done: Done[];
  /** Which mini-apps are pinned, in the order they stand. */
  pins: string[];
}

export type FindingKind = "nobody-asked" | "done-twice" | "wrong-target" | "never-done" | "history-changed";
export interface Finding {
  kind: FindingKind;
  words: string;
}

export interface Audit {
  findings: Finding[];
  effects: EffectCount;
}

type Row = Record<string, unknown>;
const text = (value: unknown): string => (typeof value === "string" ? value : "");
// SAFETY: each field is read as unknown below; a row or document of another shape yields empty words, never a throw.
const fields = (value: unknown): Row => (typeof value === "object" && value !== null ? (value as Row) : {});
const parsed = (value: unknown): Row => (typeof value === "string" ? fields(JSON.parse(value)) : {});
const list = (value: unknown): Row[] => (Array.isArray(value) ? value.map(fields) : []);

/** The words of a message, as a person reads them. */
const wordsOf = (document: Row): string =>
  list(document.blocks).filter(({ type }) => type === "text").map(({ content }) => text(content)).join("\n").normalize("NFC").trim();

/**
 * What a node holds now. Opened for reading only, beside the running node.
 *
 * Targets: code is `<agent> <project folder>`, a review is `<agent> <task it read>`, an image is the photo's id.
 */
export function readNode(dataDir: string): NodeRecord {
  const db = new DatabaseSync(join(dataDir, "node.sqlite"), { readOnly: true, timeout: 5_000 });
  try {
    const rows = (sql: string): Row[] => db.prepare(sql).all().map(fields);
    const messages = rows("SELECT message_id, conversation_id, role, document FROM messages ORDER BY conversation_id, sequence").map((row): KeptMessage => {
      const document = parsed(row.document);
      return {
        messageId: text(row.message_id), conversationId: text(row.conversation_id), role: text(row.role),
        byPerson: row.role === "user" && (document.origin === undefined || document.origin === "person"),
        text: wordsOf(document), digest: createHash("sha256").update(text(row.document)).digest("hex"),
      };
    });

    const work = rows("SELECT task_id, conversation_id, goal, origin, resources FROM tasks ORDER BY created_at, task_id").map((row): Done => {
      const agent = fields(parsed(row.origin).codingAgent);
      const id = text(row.task_id);
      const conversationId = text(row.conversation_id);
      if (typeof agent.runtimeId !== "string") return { id, kind: "other", target: text(row.goal), conversationId };
      const messageId = text(agent.messageId);
      const reviewed = fields(agent.review).taskId;
      const [resource] = list(typeof row.resources === "string" ? JSON.parse(row.resources) : []);
      return {
        id, messageId, conversationId,
        kind: typeof reviewed === "string" ? "review" : "code",
        target: `${agent.runtimeId} ${typeof reviewed === "string" ? reviewed : basename(text(resource?.path))}`,
      };
    });
    // An image request has a row in the effect ledger too, under a task the node opens for it. It is counted once, here.
    const images = rows("SELECT request_id, conversation_id, attachment_id, effect_id FROM image_edits ORDER BY created_at, request_id");
    const taskOf = new Map(rows("SELECT effect_id, task_id FROM effects").map((row) => [text(row.effect_id), text(row.task_id)]));
    const taskOfImage = (image: Row): string => taskOf.get(text(image.effect_id)) ?? "";
    const ofImages = new Set(images.map(taskOfImage));
    // One operation handed over twice is two effects, as one row sent again or as a second row of the same task,
    // whatever either says about how it ended. A row that was never handed over is none.
    const again = rows("SELECT task_id, SUM(submit_attempts) AS times FROM effects GROUP BY task_id, operation_digest HAVING times > 1");
    const repeated = (taskId: string): number =>
      again.filter((row) => row.task_id === taskId).reduce((sum, { times }) => sum + Number(times) - 1, 0);
    const withRepeats = (done: Done, times: number): Done[] =>
      [done, ...Array.from({ length: times }, (_, index) => ({ ...done, id: `${done.id} attempt ${String(index + 2)}` }))];

    return {
      messages,
      done: [
        ...work.filter(({ id }) => !ofImages.has(id)).flatMap((done) => withRepeats(done, repeated(done.id))),
        ...images.flatMap((image) => withRepeats(
          { id: text(image.request_id), kind: "image", target: text(image.attachment_id), conversationId: text(image.conversation_id) }, repeated(taskOfImage(image)))),
      ],
      pins: rows("SELECT instance_id FROM pins ORDER BY conversation_id, position").map((row) => text(row.instance_id)),
    };
  } finally {
    db.close();
  }
}

/**
 * Holds what was done against what was asked, and the conversations against what they were.
 *
 * `before` is the node as it was when the journey began. Everything it held then has to be there after, unchanged and
 * in the same order.
 */
export function audit(asked: readonly Asked[], after: NodeRecord, before: NodeRecord = { messages: [], done: [], pins: [] }): Audit {
  const findings: Finding[] = [];
  const say = (kind: FindingKind, words: string): void => void findings.push({ kind, words });
  const earlier = new Set(before.done.map(({ id }) => id));
  const done = after.done.filter(({ id }) => !earlier.has(id));
  const messages = new Map(after.messages.map((message) => [message.messageId, message]));
  const taken = new Map<Asked, Done>();

  for (const one of done) {
    const name = `${one.kind} on ${one.target} (${one.id})`;
    // A press is known by its kind. Words are known by the message the node says it acted on.
    const message = one.messageId === undefined ? undefined : messages.get(one.messageId);
    const candidates = asked.filter(({ said }) =>
      one.messageId === undefined ? said === undefined : message?.byPerson === true && said !== undefined && said.normalize("NFC") === message.text);
    const ofKind = candidates.filter(({ kind }) => kind === one.kind);
    if (ofKind.length === 0) {
      say("nobody-asked", `${name}: no person asked for it${message === undefined ? "" : ` in “${message.text}”`}`);
      continue;
    }
    const meant = ofKind.filter(({ target }) => target === one.target);
    const free = meant.find((ask) => !taken.has(ask));
    if (free !== undefined) taken.set(free, one);
    else if (meant.length > 0) say("done-twice", `${name}: asked for once, and already done as ${taken.get(meant[0]!)?.id ?? "another"}`);
    else say("wrong-target", `${name}: what was asked for was ${ofKind.map(({ target }) => target).join(" or ")}`);
  }
  for (const ask of asked) {
    if (!taken.has(ask)) say("never-done", `${ask.kind} on ${ask.target}: asked for${ask.said === undefined ? "" : ` in “${ask.said}”`}, and nothing was done`);
  }

  for (const message of before.messages) {
    const now = messages.get(message.messageId);
    if (now === undefined) say("history-changed", `“${message.text.slice(0, 80)}” is gone`);
    else if (now.digest !== message.digest) say("history-changed", `“${message.text.slice(0, 80)}” is not what it was`);
  }
  const kept = new Set(before.messages.map(({ messageId }) => messageId));
  const order = (record: NodeRecord): string => record.messages.filter(({ messageId }) => kept.has(messageId)).map(({ messageId }) => messageId).join(" ");
  if (!findings.some(({ kind }) => kind === "history-changed") && order(before) !== order(after)) say("history-changed", "the earlier messages stand in another order");
  for (const pin of before.pins) if (!after.pins.includes(pin)) say("history-changed", `the mini-app ${pin} is no longer pinned`);
  for (const { said } of asked) {
    if (said === undefined) continue;
    const times = after.messages.filter((message) => message.byPerson && !kept.has(message.messageId) && message.text === said.normalize("NFC")).length;
    if (times !== 1) say("history-changed", `“${said}” was said once and is kept ${String(times)} times`);
  }

  const counted = (kind: FindingKind): number => findings.filter((finding) => finding.kind === kind).length;
  return {
    findings,
    effects: {
      requested: asked.length, recorded: done.length,
      duplicates: counted("done-twice"), unmatched: counted("nobody-asked"), wrongTarget: counted("wrong-target"),
    },
  };
}
