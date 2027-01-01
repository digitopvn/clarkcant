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
  // Skill revisions (`/skills`, the skill editor).
  DRAFT_UNREADABLE: "Mô hình không trả về bản nháp kèm tình huống thử đọc được. Bản đang dùng vẫn giữ nguyên; hãy thử lại hoặc tự viết.",
  DRAFT_FAILED: "Chưa viết xong bản nháp. Bản đang dùng vẫn giữ nguyên; hãy thử lại.",
  NO_MODEL: "Chưa có mô hình nào để viết nháp. Bạn vẫn có thể tự sửa.",
  EVALUATION_FAILED: "Chưa chạy xong phần thử. Bản đang dùng vẫn giữ nguyên; hãy thử lại.",
  BAD_EVALUATION: "Tình huống thử hoặc kết quả chạy không đúng định dạng nên không chấm được.",
  SKILL_TOO_LARGE: "Kỹ năng này quá dài để làm việc đó ở đây.",
  UNKNOWN_SKILL: "Node này không có kỹ năng tên đó.",
  UNKNOWN_HYPOTHESIS: "Nhận xét đó về kỹ năng không còn nữa.",
  UNKNOWN_REVISION: "Không có bản thử đó.",
  NOT_TRACKED: "Kỹ năng này chưa có bản nào đang dùng.",
  UNCHANGED: "Nội dung này chính là bản đang dùng.",
  STALE_BASE: "Bản đang dùng đã đổi từ lúc bản mới được đề xuất. Hãy viết lại từ bản hiện tại.",
  PREVIOUSLY_REGRESSED: "Bản này đã thử và kém hơn; hãy viết bản khác.",
  ROLLED_BACK: "Bạn đã quay lại từ bản này; hãy viết bản khác.",
  NOT_PROVEN: "Chưa có lần thử nào cho thấy bản này tốt hơn bản đang dùng.",
  REACH_NOT_CONSENTED: "Bản mới dùng nhiều hơn bản đang dùng và bạn chưa đồng ý phần thêm đó.",
  CANARY_OPEN: "Một bản khác của kỹ năng này đang được dùng thử.",
  NO_CANARY: "Bản này không còn đang được dùng thử.",
  CANARY_NOT_HEALTHY: "Bản dùng thử chưa có đủ lần chạy tốt.",
  NO_PREVIOUS_REVISION: "Không có bản cũ hơn để quay lại.",
  NO_USE: "Chưa ghi nhận lần nào dùng bản đang phục vụ.",
  NOT_THE_OWNER: "Chỉ chủ của node này mới làm được việc đó.",
  BLOB_MISSING: "Dữ liệu của tệp này không còn trên node.",
};
