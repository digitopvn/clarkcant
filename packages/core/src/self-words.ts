/**
 * People call themselves "tôi", "mình" or "tui", and Clark listens for all three (it only says "tui", DESIGN.md).
 *
 * For phrase lists in the bare spelling where every "toi" means the speaker. A list where "toi" can also mean "tối" (dark)
 * or "tới" (to) writes its forms out instead.
 */
export function selfWordForms(phrase: string): string[] {
  const me = /(?<![a-z])toi(?![a-z])/gu;
  return me.test(phrase) ? [phrase, phrase.replace(me, "minh"), phrase.replace(me, "tui")] : [phrase];
}
