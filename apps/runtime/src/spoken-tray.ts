import { voiceTraySchema } from "@clarkcant/contracts";

/**
 * The page's context tray, as one live voice session knows it.
 *
 * Every session is told how much the tray holds, so "bỏ ảnh thứ hai" is read as about the tray only while there is
 * something in it. Which files are attached is followed only by a session the person opened to speak about them: the
 * ordinary microphone never carries a file, whatever a page sends.
 */
export class SpokenTray {
  items: number | undefined;
  #follows = false;
  /** Files a sentence already took and the node has not stored a message for yet. They never go with a second sentence. */
  readonly #taken = new Set<string>();

  /** The session was opened with files, so taking one out of the tray takes it out of the next sentence too. */
  follow(): void {
    this.#follows = true;
  }

  take(attachmentIds: readonly string[]): void {
    for (const id of attachmentIds) this.#taken.add(id);
  }

  /** The message that carries them is stored. A pinned one may now go with the next. */
  used(attachmentIds: readonly string[]): void {
    for (const id of attachmentIds) this.#taken.delete(id);
  }

  /** Reads a `tray` frame. Answers with the files the next sentence carries, or `undefined` when that does not change. */
  read(frame: Record<string, unknown>): string[] | undefined {
    const tray = voiceTraySchema.safeParse(frame).data;
    if (tray === undefined) return undefined;
    this.items = tray.items;
    return this.#follows ? tray.attachmentIds?.filter((id) => !this.#taken.has(id)) : undefined;
  }
}
