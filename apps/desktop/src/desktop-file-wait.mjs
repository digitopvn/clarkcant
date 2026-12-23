/**
 * How long a file or a folder may take to answer.
 *
 * A drive on a network that is gone does not fail: the system goes on waiting for it, and what asked waits too. Nothing
 * can call such a question back, so it is left behind and its answer, if one still comes, is not used.
 */

/** Looking at a file or a folder: names, sizes, and up to eight megabytes for a digest. */
export const LOOK_MS = 10_000;
/** Reading a whole file of the largest size there is, also over a slow network. */
export const READ_MS = 30_000;

/**
 * Questions that may be left behind at once. Each holds one of the four threads Node reads files with until the system
 * gives up, so past this number the next one is turned away: otherwise this app could not read its own files either.
 */
const MAX_LEFT_BEHIND = 2;

/** What a question that was not answered in time is refused with. */
export class NoAnswer extends Error {
  code = "NO_ANSWER_IN_TIME";
}

/** @param {{ lookMs?: number, readMs?: number }} [limits] */
export function createFileWait({ lookMs = LOOK_MS, readMs = READ_MS } = {}) {
  let leftBehind = 0;
  /** @template T @param {number} ms @param {() => Promise<T>} ask @returns {Promise<T>} */
  const within = async (ms, ask) => {
    if (leftBehind >= MAX_LEFT_BEHIND) throw new NoAnswer();
    const asked = ask();
    let timer;
    try {
      return await Promise.race([
        asked,
        new Promise((_resolve, reject) => {
          timer = setTimeout(() => {
            leftBehind += 1;
            const back = () => (leftBehind -= 1);
            asked.then(back, back);
            reject(new NoAnswer());
          }, ms);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    /** @template T @param {() => Promise<T>} ask */
    look: (ask) => within(lookMs, ask),
    /** @template T @param {() => Promise<T>} ask */
    read: (ask) => within(readMs, ask),
  };
}
