import { z } from "zod";

/**
 * A value that really is any JSON: a widget's own state, a webhook sender's payload, what a tool answered.
 *
 * Marked, so the spec check can tell it from a shape somebody forgot to write: every other schema in the published
 * document has to say what it holds.
 */
export const anyJson = z.unknown().meta({ "x-any-json": true, description: "Any JSON value" });

/** A JSON object whose members are whatever its writer put there. */
export const jsonObject = z.record(z.string(), anyJson);

/** Bytes carried inside a JSON body. */
export const base64Bytes = z.string().meta({ contentEncoding: "base64" });
