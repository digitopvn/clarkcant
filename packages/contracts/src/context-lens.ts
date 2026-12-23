import { z } from "zod";

/**
 * Numbers drawn on what is on the screen, for a person to choose by: "đánh số lên", then "lấy từ 3 tới 8 trừ số 6".
 *
 * A number belongs to one thing for as long as the numbers are up. It never moves to another, and once its thing is out
 * of sight or has changed it stops counting, so what a person says is only ever about what they saw it on. Choosing one
 * does nothing by itself: what is done with it afterwards is asked for, decided and allowed on its own.
 */

/** Two digits are as many as anyone reads off a screen. */
export const LENS_NUMBER_MAX = 99;

export const lensIdSchema = z.string().regex(/^lens_[A-Za-z0-9-]{8,64}$/, { error: "must be the id of a set of numbers" });
export const lensNumberSchema = z.int().min(1).max(LENS_NUMBER_MAX);
/** The whole choice as it is after this, in order. Empty takes the choice back. */
export const lensNumbersSchema = z
  .array(lensNumberSchema)
  .max(LENS_NUMBER_MAX)
  .refine((numbers) => new Set(numbers).size === numbers.length, { error: "names the same number twice" });

/** "3 đến 8, 11 và 14": the numbers there are or that were chosen, short enough to be said. */
export function sayNumbers(numbers: Iterable<number>, locale: "vi" | "en"): string {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const said: string[] = [];
  for (let at = 0; at < sorted.length; ) {
    let last = at;
    while (sorted[last + 1] === (sorted[last] ?? 0) + 1) last += 1;
    // Two in a row are said one by one: "3 và 4", not "3 đến 4".
    if (last - at < 2) last = at;
    said.push(last === at ? String(sorted[at]) : `${String(sorted[at])} ${locale === "en" ? "to" : "đến"} ${String(sorted[last])}`);
    at = last + 1;
  }
  const end = said.pop() ?? "";
  return said.length === 0 ? end : `${said.join(", ")} ${locale === "en" ? "and" : "và"} ${end}`;
}
