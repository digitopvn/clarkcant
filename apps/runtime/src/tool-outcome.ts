/**
 * A tool call that did not do what was asked, as the model reads it.
 *
 * One shape for every refusal that uses it: the sentence first, then one line a model can act on without reading the
 * sentence — a stable code, whether the same call can succeed if sent again, and what to do instead. `isError` is what
 * the adapter hands the SDK, so the call is recorded as failed rather than as an answer.
 */
export interface ToolFailureInput {
  /** Stable, upper snake case. */
  code: string;
  message: string;
  /** Whether sending the same call again, unchanged, could succeed. */
  retryable: boolean;
  nextAction: string;
}

export function toolFailure(input: ToolFailureInput): { text: string; isError: true } {
  return {
    text: `${input.message}\n[status=error code=${input.code} retryable=${String(input.retryable)} nextAction=${input.nextAction}]`,
    isError: true,
  };
}

/**
 * More than one folder could be meant, or none was found. The finder's own sentence is the person's, so the model is
 * told in its own language, with the choices.
 */
export function folderUnclear(where: string, options: readonly string[], done: string): { text: string; isError: true } {
  const choices = options.length === 0 ? "" : ` It could be: ${options.join(", ")}.`;
  return refused("FOLDER_AMBIGUOUS", `No single approved folder matches "${where}".${choices} ${done}`, "Ask the user which folder, then call again with `where` or `cwd`.");
}

/** `toolFailure` in one line, for the common case where sending the same call again would not help. */
export function refused(code: string, message: string, nextAction: string, retryable = false): { text: string; isError: true } {
  return toolFailure({ code, message, retryable, nextAction });
}
