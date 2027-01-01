/**
 * What a refused or failed request says in Vietnamese, by the code the node or this app gave it.
 *
 * There is no English table: the English sentence is the one the node (or this app) wrote with the refusal, which is
 * usually more specific than a sentence chosen by code could be. A code belongs here only when the code alone says what
 * failed; any other code keeps the node's own sentence unchanged: what it explained (which file, which
 * rule) matters more than the language it was written in.
 */

export const GATEWAY_ERRORS_VI: Readonly<Record<string, string>> = {
  // Written by this app.
  NODE_NOT_ANSWERING: "Node chưa trả lời kịp. Kiểm tra kết nối rồi thử lại.",
  NODE_VIEW_UNREADABLE: "Ứng dụng này không đọc được câu trả lời của node; có thể node đang chạy bản mới hơn. Hãy cập nhật ứng dụng.",
  MALFORMED_RESPONSE: "Node trả lời không đúng định dạng nên không đọc được. Tải lại để xem trạng thái thật trước khi thử lại.",
  MALFORMED_FRAME: "Dữ liệu node gửi về bị hỏng giữa chừng. Tải lại cuộc trò chuyện để xem phần đã lưu.",
  STREAM_INCOMPLETE: "Kết nối bị đứt trước khi câu trả lời xong. Phần đã lưu vẫn còn trên node; tải lại để xem.",
  STREAM_UNAVAILABLE: "Node không gửi nội dung nào để đọc. Hãy thử lại.",
  IMAGE_UNAVAILABLE: "Không đọc được ảnh này.",
  ATTACHMENT_UNAVAILABLE: "Không đọc được tệp đính kèm này.",
  PREVIEW_UNAVAILABLE: "Không xem được ảnh chụp này.",
  PREVIEW_EXPIRED: "Ảnh chụp đã hết hạn. Hãy chụp lại.",
  TABLE_VIEW_REFUSED: "Node không nhận bản xem bảng này.",
  APP_INTENT_REFUSED: "Node từ chối lệnh này. Chưa có gì thay đổi.",
  DELETE_UNCONFIRMED: "Chưa xác nhận được là đã xoá. Tải lại cuộc trò chuyện trước khi thử lại.",
  // Written by the node.
  UNAUTHENTICATED: "Phiên đăng nhập không còn hợp lệ. Hãy đăng nhập lại.",
  INVALID_SCHEMA: "Node không nhận dữ liệu của yêu cầu này. Chưa có gì thay đổi.",
  METHOD_NOT_ALLOWED: "Node này không hỗ trợ thao tác đó. Có thể hai bên đang chạy phiên bản khác nhau.",
  NOT_FOUND: "Không tìm thấy mục này trên node; có thể nó đã bị xoá.",
  RESOURCE_NOT_FOUND: "Không tìm thấy mục này trên node; có thể nó đã bị xoá.",
  CONVERSATION_NOT_FOUND: "Không tìm thấy cuộc trò chuyện này; có thể nó đã bị xoá.",
  SESSION_NOT_FOUND: "Không tìm thấy phiên làm việc này; có thể nó đã kết thúc.",
  WORK_NOT_FOUND: "Không tìm thấy công việc này; có thể nó đã kết thúc.",
  JOB_NOT_FOUND: "Không tìm thấy công việc này; có thể nó đã kết thúc.",
  QUESTION_CLOSED: "Câu hỏi này đã đóng, không nhận câu trả lời nữa.",
  QUESTION_NOT_FOUND: "Không tìm thấy câu hỏi này.",
  APPROVAL_REQUIRED: "Việc này cần bạn duyệt trước khi chạy.",
  APPROVAL_FORGED: "Yêu cầu duyệt này không khớp với yêu cầu gốc nên bị từ chối. Chưa có gì chạy.",
  APPROVAL_PAYLOAD_UNREADABLE: "Không đọc được nội dung cần duyệt nên không duyệt được. Chưa có gì chạy.",
  EMERGENCY_STOPPED: "Đang dừng khẩn cấp nên việc này chưa được thực hiện. Bấm “Cho chạy lại” trên thanh báo đã dừng rồi thử lại.",
  REVISION_MISMATCH: "Nội dung này đã thay đổi trên node. Chưa có gì được ghi đè; hãy xem bản mới rồi thử lại.",
  DIGEST_MISMATCH: "Nội dung không khớp với bản đã được kiểm tra nên không được dùng.",
  IMAGE_TOO_LARGE: "Ảnh quá lớn.",
  BLOB_MISSING: "Dữ liệu của tệp này không còn trên node.",
};
