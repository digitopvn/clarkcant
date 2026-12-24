/** Taking the one screenshot that needs the person's own sign-in, from their own screen, in the desktop app. */

export const MESSAGES_PROTECTED_SHOT_VI = {
  "shot.capture": "Chụp dashboard trên màn hình của tôi",
  "shot.hint": "Hãy tự đăng nhập và mở dashboard trước, rồi kéo khung quanh phần cần chụp. Ảnh chỉ dùng cho đúng lần chụp này.",
  "shot.permission": "Để chụp ở đây, hãy bật “Chụp một vùng màn hình”, “Giữ bản sao” và “Đưa vào tin nhắn” trong Cài đặt, mục “Từ máy của bạn”.",
  "shot.working": "Đang chờ bạn chọn vùng chụp…",
  "shot.taken": "Đã nhận ảnh dashboard. Hãy xem ảnh trong cuộc trò chuyện trước khi đính kèm.",
  "shot.expired": "Lần chụp này đã hết hạn. Hãy yêu cầu chụp lại từ đầu.",
  "shot.refused.other": "Clark chưa nhận ảnh này. Ảnh công khai vẫn giữ nguyên. Hãy chụp lại.",
  "shot.refused.unanswered": "Chưa rõ Clark đã nhận ảnh này chưa. Hãy xem cuộc trò chuyện trước khi chụp lại.",
  "shot.refused.CAPTURE_REFUSED": "Ảnh trống, trùng với ảnh đã có hoặc không đọc được. Hãy chụp lại phần dashboard.",
  "shot.refused.CAPTURE_EXPIRED": "Ảnh vừa chụp đã hết hạn. Hãy chụp lại.",
  "shot.refused.SHOT_TAKEN": "Đã có ảnh dashboard cho lần chụp này. Muốn đổi ảnh, hãy yêu cầu chụp lại từ đầu.",
} as const;

export const MESSAGES_PROTECTED_SHOT_EN: Record<keyof typeof MESSAGES_PROTECTED_SHOT_VI, string> = {
  "shot.capture": "Capture the dashboard from my screen",
  "shot.hint": "Sign in and open the dashboard yourself first, then drag a frame around the part to keep. The picture is used for this shot only.",
  "shot.permission": "To capture here, turn on “Take a picture of an area”, “Keep a copy” and “Put it in messages” under “From your computer” in Settings.",
  "shot.working": "Waiting for you to choose the area…",
  "shot.taken": "The dashboard picture arrived. Look at it in the conversation before attaching it.",
  "shot.expired": "This shot has expired. Ask for the screenshots again.",
  "shot.refused.other": "Clark did not take this picture. The public pictures are unchanged. Capture it again.",
  "shot.refused.unanswered": "It is not known whether Clark took this picture. Look at the conversation before capturing it again.",
  "shot.refused.CAPTURE_REFUSED": "The picture is blank, repeats another one or cannot be read. Capture the dashboard again.",
  "shot.refused.CAPTURE_EXPIRED": "That picture expired. Capture it again.",
  "shot.refused.SHOT_TAKEN": "This shot already has a dashboard picture. To replace it, ask for the screenshots again.",
};
