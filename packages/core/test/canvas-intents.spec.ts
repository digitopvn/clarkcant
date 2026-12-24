import { describe, expect, it } from "vitest";

import { matchOnCanvas } from "@clarkcant/contracts";

import { canvasCommandIntent, matchCanvasIntent } from "../src/canvas-intents.ts";
import { matchLensIntent } from "../src/lens-intents.ts";

/** What a sentence asks of the canvas, and what it leaves for Clark. */

const everything = () => true;
const nothing = () => false;

describe("a sentence about the canvas", () => {
  it("goes to one thing named on it, in the words and spelling the person used", () => {
    expect(matchCanvasIntent("mở bảng ngân sách trên canvas", nothing)).toEqual({ kind: "canvas.focus", canvasQuery: "bảng ngân sách" });
    expect(matchCanvasIntent("Go to the budget table on the canvas.", nothing)).toEqual({ kind: "canvas.focus", canvasQuery: "the budget table" });
  });

  it("goes back to something from before only when the canvas holds something like it", () => {
    for (const said of ["quay lại ảnh hồi nãy", "Quay lại ảnh hồi nãy giúp tôi.", "go back to the photo from earlier"]) {
      expect(matchCanvasIntent(said, everything)?.kind, said).toBe("canvas.focus");
      // With no such photo, or no canvas to ask, it is something said to Clark like any other sentence.
      expect(matchCanvasIntent(said, nothing), said).toBeUndefined();
      expect(matchCanvasIntent(said, undefined), said).toBeUndefined();
    }
    expect(matchCanvasIntent("quay lại ảnh hồi nãy", everything)?.canvasQuery).toBe("ảnh hồi nãy");
  });

  it("selects by number or by kind, with a range kept a range", () => {
    expect(matchCanvasIntent("chọn mục 2-5 trừ 3 trên canvas", nothing)).toEqual({ kind: "canvas.select", canvasQuery: "mục 2 đến 5 trừ 3" });
    expect(matchCanvasIntent("Select all the photos on the canvas", nothing)).toEqual({ kind: "canvas.select", canvasQuery: "all the photos" });
    expect(matchCanvasIntent("Clark ơi chọn mục 2-5 trên canvas giúp mình", nothing)).toEqual({ kind: "canvas.select", canvasQuery: "mục 2 đến 5" });
  });

  it("opens it where the person said, and leaves the place alone when they did not", () => {
    for (const said of ["mở canvas cạnh chat", "Mở canvas bên cạnh cuộc trò chuyện nhé", "open the canvas next to the chat", "Open the canvas beside the chat please"]) {
      expect(matchCanvasIntent(said, nothing), said).toEqual({ kind: "canvas.open", canvasPlace: "beside" });
    }
    expect(matchCanvasIntent("mở canvas toàn màn hình", nothing)).toEqual({ kind: "canvas.open", canvasPlace: "instead" });
    expect(matchCanvasIntent("mở canvas", nothing)).toEqual({ kind: "canvas.open" });
  });

  it.each([
    ["canvas.open", ["Clark ơi mở canvas", "mở canvas ra", "mở canvas lên nhé", "cho tôi xem canvas", "cho mình xem canvas với", "bật canvas", "quay lại canvas", "qua canvas đi", "chuyển qua canvas", "open up the canvas", "can you open the canvas", "please open my canvas", "bring up the canvas", "go back to the canvas", "show me the canvas", "take me to the canvas"]],
    ["nav.conversation", ["đóng canvas lại", "thoát khỏi canvas", "ẩn canvas đi giúp mình", "please close the canvas", "get out of the canvas"]],
    ["canvas.overview", ["xem hết canvas", "cho tôi xem toàn bộ canvas", "xem tất cả các mục trên canvas", "show me the whole canvas", "show the entire canvas", "fit everything on the canvas"]],
    ["canvas.arrange", ["sắp xếp lại các mục trên canvas", "dọn dẹp canvas", "dọn canvas cho gọn", "xếp lại mọi thứ trên canvas cho gọn gàng", "tidy up this canvas", "arrange everything on the canvas", "can you clean up the canvas", "rearrange the canvas", "organize my canvas"]],
    ["canvas.group", ["gom các mục đang chọn", "nhóm các mục tôi vừa chọn lại", "gom mấy cái đã chọn thành một nhóm", "group what I selected", "group the selected cards together"]],
    ["canvas.ungroup", ["bỏ nhóm trên canvas", "tách nhóm các mục đang chọn trên canvas", "ungroup these on the canvas"]],
    ["canvas.undo", ["hoàn tác trên canvas", "hoàn tác thay đổi vừa rồi trên canvas", "undo the last change on the canvas", "undo that on the canvas"]],
    ["canvas.redo", ["làm lại trên canvas", "redo that on the canvas"]],
  ] as const)("takes any whole sentence for %s that names the canvas", (kind, sentences) => {
    for (const said of sentences) expect(matchCanvasIntent(said, nothing), said).toEqual({ kind });
  });

  it.each([
    ["in", ["phóng to canvas", "phóng to canvas thêm chút nữa", "zoom in on the canvas", "zoom into the canvas a bit"]],
    ["out", ["thu nhỏ canvas", "thu nhỏ canvas lại", "zoom out of the canvas"]],
    ["left", ["kéo canvas sang trái", "scroll the canvas to the left", "pan the canvas left"]],
    ["down", ["cuộn canvas xuống dưới", "move the canvas down a bit"]],
  ] as const)("looks %s when the canvas is named", (canvasView, sentences) => {
    for (const said of sentences) expect(matchCanvasIntent(said, nothing), said).toEqual({ kind: "canvas.view", canvasView });
  });

  it("needs no name for the canvas while it is what the person looks at", () => {
    for (const [kind, sentences] of [
      ["canvas.undo", ["hoàn tác", "hoàn tác đi", "Clark ơi hoàn tác giúp mình", "hoàn tác thao tác vừa rồi", "undo", "undo that please", "can you undo the last change", "put it back", "lấy lại mục vừa xóa"]],
      ["canvas.redo", ["redo", "redo that", "làm lại thay đổi vừa hoàn tác"]],
      ["canvas.arrange", ["sắp xếp lại", "sắp xếp lại các mục", "dọn gọn lại", "xếp lại mọi thứ gọn gàng", "tidy up", "tidy this up", "arrange everything", "clean things up"]],
      ["canvas.back", ["quay lại", "quay lại đi", "go back please", "back"]],
      ["canvas.group", ["gom lại", "nhóm lại thành một nhóm", "group these"]],
      ["canvas.ungroup", ["bỏ nhóm", "tách nhóm này", "ungroup", "ungroup them"]],
      ["canvas.overview", ["xem toàn bộ", "xem hết", "toàn cảnh", "show everything", "zoom to fit", "zoom all the way out"]],
    ] as const) for (const said of sentences) {
      expect(matchOnCanvas(said), said).toEqual({ kind });
      expect(matchCanvasIntent(said, everything), `${said}, said in the chat`).toBeUndefined();
    }
    for (const [canvasView, sentences] of [
      ["in", ["phóng to", "phóng to lên", "phóng to thêm chút nữa", "zoom in", "zoom in a bit more", "lại gần hơn"]],
      ["out", ["thu nhỏ", "thu nhỏ lại", "zoom out", "zoom out a little", "zoom ra"]],
      ["left", ["sang trái", "cuộn sang trái", "qua bên trái chút nữa", "pan left", "scroll to the left"]],
      ["right", ["sang phải đi", "pan right a bit"]],
      ["up", ["cuộn lên", "lên trên", "scroll up"]],
      ["down", ["xuống dưới", "cuộn xuống dưới chút", "scroll down"]],
    ] as const) for (const said of sentences) expect(matchOnCanvas(said), said).toEqual({ kind: "canvas.view", canvasView });
  });

  it("does nothing on the canvas for a sentence that only sounds like it", () => {
    for (const said of [
      "phóng to ảnh này", "phóng to cái bên trái", "thu nhỏ ảnh xuống 50%", "hoàn tác giao dịch hôm qua", "undo my last commit", "làm lại", "làm lại bản kế hoạch", "sắp xếp lại lịch họp", "sắp xếp danh sách theo tên",
      "tidy up the report", "group the sales by month", "gom chi phí tháng này", "nhóm nào đang họp", "xem hết tập phim", "xem tất cả hóa đơn", "show everything you know about Hue", "left", "right", "xem bên trái có gì", "chuyển sang trái cái bảng",
      "đi sang phải rồi rẽ trái", "bỏ nhóm Zalo đó đi", "dọn sạch canvas", "dọn hết canvas", "dọn mọi thứ trên canvas", "clear the canvas", "open canvas settings", "mở canvas trong HTML", "how do I undo on the canvas", "bao giờ thì xong", "zoom", "gửi link zoom", "mở zoom lên",
    ]) expect(matchOnCanvas(said), said).toBeUndefined();
  });

  it("leaves ordinary sentences to Clark", () => {
    for (const said of [
      "canvas element trong HTML là gì", "bạn dọn canvas à?", "hoàn tác trên canvas à", "vẽ cho tôi một canvas", "mở canvas và vẽ một con mèo", "quay lại cuộc trò chuyện hồi nãy", "chọn số 2", "select the second one",
      "ảnh hồi nãy có mấy người", "quay lại chủ đề giá vé", "nhóm các mục này theo tháng rồi gửi cho tôi", "overview", "undo",
    ]) expect(matchCanvasIntent(said, everything), said).toBeUndefined();
  });
});

describe("going to one thing on the canvas by its name", () => {
  const goes = (said: string, answers = true): unknown => matchOnCanvas(said, () => answers);

  it("takes the ways people ask for something they can see the canvas of", () => {
    for (const [said, canvasQuery] of [
      ["mở bản đồ", "bản đồ"], ["mở lại cái bảng chi phí", "cái bảng chi phí"], ["cho mình coi lại bảng lương nhân viên với", "bảng lương nhân viên"], ["mở cái biểu đồ doanh thu ra", "cái biểu đồ doanh thu"],
      ["phóng to biểu đồ doanh thu", "biểu đồ doanh thu"], ["đưa tôi tới cái bảng lương", "cái bảng lương"], ["qua bảng chi phí", "bảng chi phí"], ["tìm ghi chú khách mời", "ghi chú khách mời"], ["ghi chú có chị Hà đâu rồi", "ghi chú có chị Hà"], ["mo ban do quan 3", "ban do quan 3"],
      ["take me to the map", "the map"], ["open the opening ideas", "the opening ideas"], ["zoom in on the opening ideas note", "the opening ideas note"], ["where's the map", "the map"], ["find the note about live music", "the note about live music"], ["can you bring up the map please", "the map"],
    ] as const) {
      expect(goes(said), said).toEqual({ kind: "canvas.focus", canvasQuery });
      expect(goes(said, false), `${said}, with nothing by that name`).toBeUndefined();
      expect(matchOnCanvas(said), `${said}, with nobody to ask`).toBeUndefined();
    }
  });

  it("leaves something new, something to look up and the conversation itself to whoever does those", () => {
    for (const said of ["mở một ghi chú mới", "open a note", "tìm khách sạn", "find a hotel in Hue", "Quận 3 ở đâu", "where is Hoa Phat", "quay lại cuộc trò chuyện", "go back to the chat", "sửa bảng lương", "bảng lương", "đọc ghi chú khách mời"]) {
      expect(goes(said), said).toBeUndefined();
    }
  });
});

describe("asking for numbers", () => {
  it("takes any sentence that asks for a number on everything there is", () => {
    for (const said of [
      "đánh số các mục trên màn hình", "đánh số trên canvas", "đánh số tất cả các mục trên canvas giúp mình", "gắn số cho từng cái", "Clark ơi đánh số cho mọi thứ đi", "đánh số mấy thứ đang có trên màn hình", "hiện số cho tất cả",
      "number everything on the canvas", "number the things on the screen", "put a number on each one", "put numbers on all of them", "can you number all the items", "label every item please", "show me numbers on everything",
    ]) expect(matchLensIntent(said), said).toEqual({ kind: "lens.open" });
  });

  it("leaves numbers of other things alone", () => {
    for (const said of ["number one", "number 5", "đánh số 5", "đánh số trang trong Word", "number the pages of the report", "hiện số dư tài khoản", "hiện số liệu quý này", "put a number on the budget", "what number is on the door", "đánh số các câu hỏi trong đề"]) {
      expect(matchLensIntent(said), said).toBeUndefined();
    }
  });
});

describe("/canvas", () => {
  it("opens it, runs one of its actions, or goes to what the words name", () => {
    expect(canvasCommandIntent("")).toEqual({ kind: "canvas.open" });
    expect(canvasCommandIntent("cạnh")).toEqual({ kind: "canvas.open", canvasPlace: "beside" });
    expect(canvasCommandIntent("beside")).toEqual({ kind: "canvas.open", canvasPlace: "beside" });
    expect(canvasCommandIntent("full screen")).toEqual({ kind: "canvas.open", canvasPlace: "instead" });
    expect(canvasCommandIntent("sắp xếp")).toEqual({ kind: "canvas.arrange" });
    expect(canvasCommandIntent("hoàn tác")).toEqual({ kind: "canvas.undo" });
    expect(canvasCommandIntent("redo")).toEqual({ kind: "canvas.redo" });
    expect(canvasCommandIntent("hoàn tác sắp xếp")).toEqual({ kind: "canvas.undo-layout" });
    expect(canvasCommandIntent("thu nhỏ")).toEqual({ kind: "canvas.view", canvasView: "out" });
    expect(canvasCommandIntent("đóng")).toEqual({ kind: "nav.conversation" });
    expect(canvasCommandIntent("chọn 1-3")).toEqual({ kind: "canvas.select", canvasQuery: "1 đến 3" });
    expect(canvasCommandIntent("ảnh hồi nãy")).toEqual({ kind: "canvas.focus", canvasQuery: "ảnh hồi nãy" });
  });
});

describe("a marked word that only folds to a number", () => {
  it.each(["đặt sơ đồ", "vẽ sơ đồ", "mở sổ"])("leaves “%s” alone", (text) => {
    expect(matchLensIntent(text)).toBeUndefined();
  });
});
