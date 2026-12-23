/**
 * The words of the dialogs and the picker that ask the person for access to their desktop.
 *
 * They live in the main process and not in the page, because they are what the person agrees to: a page that could word
 * the question could also misword it. The page only says which of the two languages it is showing.
 */

const EN = {
  allow: "Allow",
  cancel: "Cancel",
  "grant.title": "Allow Clark on this computer",
  "grant.read": "Let Clark see what you point at?",
  "grant.read.detail":
    "Only when you ask: the files or text you have selected in another app, files you choose or drop, and the newest pictures in one folder you approve. The name of that app and the title of its window come along.\n\n{shortcut} then opens Clark with your current selection. Clark never watches the clipboard or your typing. You can turn this off in Settings at any time.",
  "grant.capture": "Let Clark take pictures of parts of your screen?",
  "grant.capture.detail":
    "Each picture is one rectangle, and you draw or confirm it every time. Your system hands over whole displays to make it; everything outside the rectangle is thrown away on this computer.\n\nClark also reads the names, titles and places of your open windows, to offer them in a list and to check what is in the picture. You can turn this off in Settings at any time.",
  "grant.storage": "Let Clark keep copies of what you bring in?",
  "grant.storage.detail":
    "Files, text and pictures you bring in can then be saved to a file you choose. Attaching them to a message also needs permission to send. You can turn this off in Settings at any time.",
  "grant.export": "Let what you bring in go into your messages?",
  "grant.export.detail":
    "You still choose each item. Once it is in a message, the AI model that answers can see it, and that model may run on another company's servers. You can turn this off in Settings at any time.",
  "uncover.title": "Apps Clark never looks at",
  "uncover.message": "Let Clark look at {apps} again?",
  "uncover.detail":
    "You keep this out today: Clark reads nothing you select there, and takes no picture with one of its windows in it. If you allow it, both become possible again whenever you ask Clark to look.",
  "uncover.confirm": "Take off the list",
  "capture.title": "Take a picture of your screen",
  "capture.message": "Take a picture of {width} × {height} pixels?",
  "capture.window": "From: {window}",
  "capture.apps": "In the picture: {apps}",
  "capture.read.one": "Your system hands over the whole display. Everything outside the rectangle is thrown away on this computer.",
  "capture.read.many": "Your system hands over all {count} displays. Everything outside the rectangle is thrown away on this computer.",
  "capture.confirm": "Take picture",
  "files.title": "Choose files for Clark",
  "folder.title": "Choose your screenshots folder",
  "save.title": "Save a copy",
  "picker.title": "Choose an area of the screen",
  "picker.help": "Drag over the area. Or use the arrow keys to move it, Shift with the arrow keys to resize it, and Enter to take the picture.",
  "picker.area": "Area, {width} by {height}, at {x}, {y}",
  "picker.next": "Next display",
  "picker.stop": "Stop (Esc)",
};

/** @type {Record<keyof typeof EN, string>} */
const VI = {
  allow: "Cho phép",
  cancel: "Hủy",
  "grant.title": "Cho phép Clark trên máy này",
  "grant.read": "Cho Clark xem thứ bạn chỉ vào?",
  "grant.read.detail":
    "Chỉ khi bạn yêu cầu: tệp hoặc chữ bạn đang chọn ở ứng dụng khác, tệp bạn chọn hoặc thả vào, và những ảnh mới nhất trong một thư mục bạn đồng ý. Tên ứng dụng đó và tiêu đề cửa sổ của nó cũng đi kèm.\n\nSau đó {shortcut} sẽ mở Clark cùng với phần bạn đang chọn. Clark không bao giờ theo dõi bộ nhớ tạm hay những gì bạn gõ. Bạn có thể tắt trong Cài đặt bất cứ lúc nào.",
  "grant.capture": "Cho Clark chụp từng phần màn hình của bạn?",
  "grant.capture.detail":
    "Mỗi ảnh là một hình chữ nhật, và lần nào bạn cũng tự vẽ hoặc xác nhận. Để chụp, hệ thống đưa ra toàn bộ màn hình; mọi thứ nằm ngoài hình chữ nhật bị bỏ ngay trên máy này.\n\nClark cũng đọc tên, tiêu đề và vị trí các cửa sổ đang mở, để đưa ra danh sách cho bạn chọn và để kiểm tra trong ảnh có gì. Bạn có thể tắt trong Cài đặt bất cứ lúc nào.",
  "grant.storage": "Cho Clark giữ bản sao của những gì bạn đưa vào?",
  "grant.storage.detail":
    "Tệp, chữ và ảnh bạn đưa vào khi đó có thể được lưu thành tệp ở nơi bạn chọn. Muốn đính kèm vào tin nhắn thì cần thêm quyền gửi đi. Bạn có thể tắt trong Cài đặt bất cứ lúc nào.",
  "grant.export": "Cho những gì bạn đưa vào đi cùng tin nhắn?",
  "grant.export.detail":
    "Bạn vẫn tự chọn từng mục. Khi đã nằm trong tin nhắn, mô hình AI trả lời sẽ thấy nó, và mô hình đó có thể chạy trên máy chủ của công ty khác. Bạn có thể tắt trong Cài đặt bất cứ lúc nào.",
  "uncover.title": "Ứng dụng Clark không bao giờ xem",
  "uncover.message": "Cho Clark xem lại {apps}?",
  "uncover.detail":
    "Hiện bạn đang giữ riêng chỗ này: Clark không đọc gì bạn chọn ở đó, và không chụp ảnh nào có cửa sổ của nó. Nếu bạn cho phép, cả hai việc lại làm được mỗi khi bạn nhờ Clark xem.",
  "uncover.confirm": "Bỏ khỏi danh sách",
  "capture.title": "Chụp màn hình của bạn",
  "capture.message": "Chụp vùng {width} × {height} điểm ảnh?",
  "capture.window": "Từ: {window}",
  "capture.apps": "Có trong ảnh: {apps}",
  "capture.read.one": "Hệ thống đưa ra toàn bộ màn hình. Mọi thứ nằm ngoài hình chữ nhật bị bỏ ngay trên máy này.",
  "capture.read.many": "Hệ thống đưa ra cả {count} màn hình. Mọi thứ nằm ngoài hình chữ nhật bị bỏ ngay trên máy này.",
  "capture.confirm": "Chụp",
  "files.title": "Chọn tệp cho Clark",
  "folder.title": "Chọn thư mục ảnh chụp màn hình",
  "save.title": "Lưu bản sao",
  "picker.title": "Chọn một vùng màn hình",
  "picker.help": "Kéo để chọn vùng. Hoặc dùng phím mũi tên để di chuyển, Shift cùng phím mũi tên để đổi kích thước, và Enter để chụp.",
  "picker.area": "Vùng, rộng {width}, cao {height}, tại {x}, {y}",
  "picker.next": "Màn hình tiếp theo",
  "picker.stop": "Dừng (Esc)",
};

export const DESKTOP_MESSAGES = Object.freeze({ en: Object.freeze(EN), vi: Object.freeze(VI) });

/** Vietnamese when that is what the page or the system speaks, English otherwise. @param {unknown} locale */
export const languageOf = (locale) => (typeof locale === "string" && /^vi\b/i.test(locale) ? "vi" : "en");

/**
 * @param {"en" | "vi"} language
 * @param {keyof typeof EN} key
 * @param {Record<string, string | number>} [values]
 */
export function desktopText(language, key, values = {}) {
  return DESKTOP_MESSAGES[language][key].replace(/\{(\w+)\}/g, (whole, name) => (name in values ? String(values[name]) : whole));
}

/** What a named capture tells the person before it happens: how much, of what, and how much more the system reads. */
export function captureQuestion(language, details) {
  const say = (key, values) => desktopText(language, key, values);
  const oneLine = (value) => value.replace(/\s+/g, " ").trim().slice(0, 120);
  const from = [details.app, details.title].filter(Boolean).map(oneLine).join(" – ");
  return {
    title: say("capture.title"),
    message: say("capture.message", { width: details.width, height: details.height }),
    detail: [
      from === "" ? undefined : say("capture.window", { window: from }),
      details.apps.length === 0 ? undefined : say("capture.apps", { apps: details.apps.slice(0, 6).map(oneLine).join(", ") + (details.apps.length > 6 ? ", …" : "") }),
      details.displaysRead > 1 ? say("capture.read.many", { count: details.displaysRead }) : say("capture.read.one"),
    ].filter((line) => line !== undefined).join("\n\n"),
    buttons: [say("cancel"), say("capture.confirm")],
  };
}

/** What taking apps off the list of those never looked at asks. Every name is said, since each is one the person kept out. */
export function uncoverQuestion(language, apps) {
  const say = (key, values) => desktopText(language, key, values);
  // The names come back from the page, so nothing in one may move the words around it.
  const name = (app) => `“${app.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, 60)}”`;
  return {
    title: say("uncover.title"),
    message: say("uncover.message", { apps: apps.map(name).join(", ") }),
    detail: say("uncover.detail"),
    buttons: [say("cancel"), say("uncover.confirm")],
  };
}
