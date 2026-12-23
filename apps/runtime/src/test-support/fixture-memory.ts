import type { MemoryReader } from "../memory-reader.ts";

/** Words that make the scripted reader point at a sentence. */
const LASTING = /\b(?:always|prefer|we use|decided)\b|(?:luôn|thích|quyết định)/iu;
/** Long enough for a browser journey to see a check running and to stop it. */
const READING_MS = 600;

/**
 * A scripted reader for the background check: it points at sentences with a lasting-sounding word in them.
 *
 * It is not a model and says nothing about how well one would choose. What it proposes still passes every rule the node
 * applies to a real answer, so a journey shows those rules and the screens, not the judgement.
 */
export function createMemoryFixture(): MemoryReader {
  return {
    available: () => true,
    async read({ prompt, signal, onCost }) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, READING_MS);
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new Error("stopped"));
        }, { once: true });
      });
      onCost({ model: "fixture/reader", tokens: 640, costUsd: 0.0004 });
      const keep = [...prompt.matchAll(/^(s\d+) (".*")$/gmu)].flatMap(([, sentence, quoted]) => {
        const text = JSON.parse(quoted!) as string;
        return LASTING.test(text) ? [{ sentence, quote: text.slice(0, 40), kind: "preference" }] : [];
      });
      return JSON.stringify({ keep: [...keep, { sentence: "s1", quote: "never said by anyone", kind: "preference" }] });
    },
  };
}
