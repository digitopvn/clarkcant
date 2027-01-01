/**
 * How long a frame's message is as JSON, refused when it is not JSON or is longer than `limit`.
 *
 * A frame's message arrives as a structured clone, which can hold what JSON cannot: `JSON.stringify` writes a 200 MB
 * buffer as `{}`, so its length alone bounds nothing. Only JSON values (and dates, which JSON writes as text) are
 * counted, and the count stops as soon as it passes the limit, before anything is serialised.
 */
export function frameMessageSize(value: unknown, limit: number): number | "not-json" | "too-large" {
  let left = limit;
  const walk = (item: unknown, depth: number): "not-json" | "too-large" | undefined => {
    if (typeof item === "string") left -= item.length + 2;
    else if (item === null || item === undefined || typeof item === "number" || typeof item === "boolean") left -= 1;
    else if (typeof item !== "object" || depth > MAX_DEPTH) return "not-json";
    else if (Array.isArray(item)) {
      // Counted first: a sparse array can claim any length.
      if (item.length > left) return "too-large";
      for (const entry of item) {
        left -= 1;
        const problem = walk(entry, depth + 1);
        if (problem !== undefined) return problem;
      }
    } else {
      const tag = Object.prototype.toString.call(item);
      if (tag === "[object Date]") left -= 26;
      else if (tag !== "[object Object]") return "not-json";
      else {
        for (const [key, entry] of Object.entries(item)) {
          left -= key.length + 3;
          const problem = walk(entry, depth + 1);
          if (problem !== undefined) return problem;
        }
      }
    }
    return left < 0 ? "too-large" : undefined;
  };
  const problem = walk(value, 0);
  if (problem !== undefined) return problem;
  const length = JSON.stringify(value)?.length ?? 0;
  return length > limit ? "too-large" : length;
}

/** Deeper than any message a host reads, and shallow enough that a cycle ends. */
const MAX_DEPTH = 64;
