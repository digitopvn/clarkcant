/** Words for what a sentence was taken to point at, and why. */

export const MESSAGES_TURN_TARGETS_VI = {
  "turn.meant": "Clark hiểu là “{name}”: {why}.",
  "turn.unnamed": "mục chưa có tên",
  "turn.choose": "Chọn số {number}: {name}",
  "turn.answer": "số {number}",
  "turn.why.named": "đúng tên bạn gọi",
  "turn.why.pressed": "bạn vừa bấm vào",
  "turn.why.pinned": "đang đính kèm tin nhắn",
  "turn.why.selected": "đang được chọn",
  "turn.why.open": "đang mở",
  "turn.why.place": "đúng chỗ lúc bạn bắt đầu nói",
  "turn.why.before": "bạn xem lúc nãy",
  "turn.why.answered": "bạn vừa trả lời",
} as const;

export const MESSAGES_TURN_TARGETS_EN: Record<keyof typeof MESSAGES_TURN_TARGETS_VI, string> = {
  "turn.meant": "Clark understood “{name}”: {why}.",
  "turn.unnamed": "an item without a name",
  "turn.choose": "Choose number {number}: {name}",
  "turn.answer": "number {number}",
  "turn.why.named": "it has the name you said",
  "turn.why.pressed": "you just pressed it",
  "turn.why.pinned": "it is attached to the message",
  "turn.why.selected": "it is selected",
  "turn.why.open": "it is open",
  "turn.why.place": "it was there when you began",
  "turn.why.before": "you looked at it before",
  "turn.why.answered": "you just answered",
};
