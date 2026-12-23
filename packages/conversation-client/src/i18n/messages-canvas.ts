/** Canvas strings: the view itself, its list, its editors and what it announces. */

export const MESSAGES_CANVAS_VI = {
  "shell.intent.notCanvas": "Bản dựng này không có canvas để mở, nên tôi chưa làm gì cả.",
} as const;

export const MESSAGES_CANVAS_EN = {
  "shell.intent.notCanvas": "This build has no canvas to open, so nothing happened.",
} as const satisfies Record<keyof typeof MESSAGES_CANVAS_VI, string>;
