/**
 * Settings, "Backups": copying what the node keeps, and how to go back to a copy.
 *
 * Split from `messages.ts` for the same reason as the other `messages-*` files: parallel edits do not collide. Spread
 * into `MESSAGES_VI` / `MESSAGES_EN` there. Key prefix is `settings.backup.`.
 */

export const MESSAGES_BACKUP_VI = {
  "settings.backup.heading": "Sao lưu",
  "settings.backup.intro":
    "Chép lại mọi thứ Clark giữ: hội thoại, việc, cài đặt, khoá và tệp bạn đã gửi. Nên sao lưu trước khi cập nhật Clark. Bản sao nằm trên máy chạy Clark và đọc được, nên hãy giữ riêng cho mình.",
  "settings.backup.make": "Sao lưu ngay",
  "settings.backup.making": "Đang sao lưu…",
  "settings.backup.loading": "Đang tìm các bản sao lưu…",
  "settings.backup.none": "Chưa có bản sao lưu nào.",
  "settings.backup.unlisted": "Chưa đọc được danh sách bản sao lưu. Mở lại Cài đặt để thử lại.",
  "settings.backup.made": "Đã sao lưu xong ({size}).",
  "settings.backup.unread": "{count} tệp hoặc thư mục không sao chép được nên không có trong bản sao.",
  "settings.backup.failed": "Không sao lưu được. Dữ liệu của bạn vẫn nguyên. Hãy xem máy chạy Clark còn đủ chỗ trống không rồi thử lại.",
  "settings.backup.running": "Clark đang tạo một bản sao lưu rồi. Chờ xong rồi mở lại Cài đặt để xem.",
  "settings.backup.newest": "Bản mới nhất: {when}, {size}",
  "settings.backup.older": "Còn {count} bản cũ hơn trong cùng thư mục.",
  "settings.backup.back": "Quay lại bản này",
  "settings.backup.backHow": "Tắt Clark, rồi chạy lệnh này trên máy chạy Clark. Những gì có sau bản sao được giữ riêng, không bị xoá.",
} as const;

export const MESSAGES_BACKUP_EN = {
  "settings.backup.heading": "Backups",
  "settings.backup.intro":
    "Copy everything Clark keeps: conversations, tasks, settings, keys and the files you sent. Worth doing before you update Clark. The copy stays on the computer running Clark in readable form, so keep it to yourself.",
  "settings.backup.make": "Back up now",
  "settings.backup.making": "Backing up…",
  "settings.backup.loading": "Looking for backups…",
  "settings.backup.none": "No backup yet.",
  "settings.backup.unlisted": "The list of backups could not be read. Reopen Settings to try again.",
  "settings.backup.made": "Backed up ({size}).",
  "settings.backup.unread": "{count} files or folders could not be copied, so they are not in it.",
  "settings.backup.failed": "The backup did not work. Your data is unchanged. Check that the computer running Clark has free space, then try again.",
  "settings.backup.running": "Clark is making a backup already. Reopen Settings when it is done.",
  "settings.backup.newest": "Newest: {when}, {size}",
  "settings.backup.older": "{count} older in the same folder.",
  "settings.backup.back": "Go back to this one",
  "settings.backup.backHow": "Stop Clark, then run this command on the computer running Clark. What came after the backup is kept apart, not deleted.",
} as const satisfies Record<keyof typeof MESSAGES_BACKUP_VI, string>;
