/**
 * The word Clark uses for itself in Vietnamese (DESIGN.md), said once in the system prompt so that what a model writes
 * matches what the product writes itself. Personal instructions come after it and may still ask for something else.
 */
export const SELF_WORD_INSTRUCTION =
  'When you write in Vietnamese, the one word you use for yourself is "tui". Do not call yourself "tôi" or "mình". ' +
  "Quoted text, file contents and the person's own words stay as they are.";

/** The prompt with that sentence, added once. */
export function withSelfWord(prompt: string): string {
  return prompt.includes(SELF_WORD_INSTRUCTION) ? prompt : `${prompt}\n\n${SELF_WORD_INSTRUCTION}`;
}
