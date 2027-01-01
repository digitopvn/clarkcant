/**
 * How much one message may carry, in UTF-16 units (what `String.length` counts).
 *
 * A longer message is refused whole, never cut: the part past a cut is gone while the person believes it was sent. The
 * node holds this line, and the composer says so before sending.
 */
export const MESSAGE_TEXT_MAX_CHARS = 20_000;

/** The longest description `/report` can put in a report's draft. */
export const REPORT_DESCRIPTION_MAX_CHARS = 4_000;
