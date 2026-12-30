import { describe, expect, it } from "vitest";

import { meshTexts } from "../src/mesh-texts.ts";
import { type NamedMachine, asksToStop, keepsFilesHere, machineNamed, machinesGivenAsPlace, namesMachine } from "../src/mesh-words.ts";

const machine = (label: string, here = false): NamedMachine => ({ nodeId: `node_${label.toLowerCase().replace(/\W+/gu, "")}`, label, here });
const home = machine("Laptop", true);
const [one, two, studio, gpu] = [machine("gpu-tram-1"), machine("gpu-tram-2"), machine("Studio"), machine("Máy GPU")];

describe("which machine a person's words name", () => {
  it.each([
    ["chạy trên gpu-tram-2", two, [one]],
    ["run it on gpu-tram-1", one, [two]],
    ["trên trạm GPU", undefined, [one, two]],
    ["máy kia rảnh không", undefined, [one, two, studio]],
    ["studio đang làm gì", studio, [one, two, home]],
    ["máy này", home, [one, two, studio]],
  ])("%s", (text, named, others) => {
    const machines = [home, one, two, studio];
    if (named !== undefined) expect(namesMachine(text, named, machines)).toBe(true);
    for (const other of others) expect(namesMachine(text, other, machines)).toBe(false);
  });

  it("takes part of a name, or \"the other machine\", when it can only be one", () => {
    expect(namesMachine("chạy trên con GPU", two, [home, two, studio])).toBe(true);
    expect(namesMachine("chạy bên máy kia", two, [home, two])).toBe(true);
  });

  it.each([
    ["Tóm tắt log, chạy trên Studio nhé", ["Studio"]],
    ["dùng máy GPU đi", ["Máy GPU"]],
    ["dung may gpu di", ["Máy GPU"]],
    ["run it on the other machine", ["Studio", "Máy GPU"]],
    ["chạy trên máy này", ["Laptop"]],
    ["run it on my laptop", ["Laptop"]],
    ["đừng chạy trên Studio, chạy trên máy GPU", ["Máy GPU"]],
    ["đừng dùng máy GPU", []],
    ["don't run it on Studio", []],
    ["so sánh log của Studio với log hôm qua", []],
    ["tóm tắt log huấn luyện trên thư mục logs", []],
    ["summarise the notes on the training logs", []],
  ])("%s gives %j as the place", (text, labels) => {
    expect(machinesGivenAsPlace(text, [home, studio, gpu], []).map(({ label }) => label)).toEqual(labels);
  });

  it.each([
    ["Run the tests on the studio machine", ["Mac Studio"]],
    ["run the tests on our studio computer and tell me", ["Mac Studio"]],
    ["run it on the studio's machine", ["Mac Studio"]],
    ["run it on the computer in the studio", ["Mac Studio"]],
    ["Chạy test trên máy studio nhé", ["Mac Studio"]],
    ["nhờ máy ở studio chạy test", ["Mac Studio"]],
    ["chạy trên cái máy đặt trong studio", ["Mac Studio"]],
    ["run it on the machine learning box", ["Machine Learning Box"]],
    ["run it on Duy's laptop", ["Duy's laptop"]],
    ["don't run it on the studio machine", []],
    ["đừng dùng máy ở studio", []],
    ["run the tests on the machine", []],
    ["chạy test trên máy", []],
    ["run the tests on the machine learning project", []],
    ["work on the studio machine learning project", []],
    ["work on the studio layout", []],
    ["work on the code for the studio, then restart the machine", []],
  ])("%s gives %j, by the part of a name beside a word for a machine", (text, labels) => {
    expect(machinesGivenAsPlace(text, [home, machine("Mac Studio"), machine("Machine Learning Box"), machine("Duy's laptop")], []).map(({ label }) => label)).toEqual(labels);
  });

  it.each([
    ["Run it on the Atlas server", ["Atlas"]],
    ["run the tests on the Atlas server and tell me", ["Atlas"]],
    ["Chạy test trên máy chủ Atlas nhé", ["Atlas"]],
    ["chay test tren may chu atlas", ["Atlas"]],
    ["chạy trên server Atlas giúp tôi", ["Atlas"]],
    ["đừng chạy trên máy chủ Atlas", []],
    ["don't run it on the Atlas server", []],
    ["look at the Atlas server logs", []],
    ["fix the title on the Atlas server page", []],
    ["chạy trên máy chủ Atlas Web", []],
    ["run it on the server", []],
    ["chạy trên máy chủ", []],
    // A server called by part of a name may be any server.
    ["run it on the studio server", []],
  ])("%s gives %j, when a server is said by the whole name of a computer", (text, labels) => {
    const machines = [home, machine("Atlas"), machine("Mac Studio")];
    expect(machinesGivenAsPlace(text, machines, ["Borealis", "Atlas Web"]).map(({ label }) => label)).toEqual(labels);
  });

  it("does not take a project's server for the computer of the same name", () => {
    const machines = [home, machine("Atlas")];
    for (const text of ["Run it on the Atlas server", "chạy trên máy chủ Atlas", "chạy trên server Atlas"]) {
      expect(machinesGivenAsPlace(text, machines, ["atlas"]), text).toEqual([]);
      expect(machinesGivenAsPlace(text, machines, ["Atlas Server", "Máy chủ Atlas"]), text).toEqual([]);
    }
    expect(machinesGivenAsPlace("chạy trên máy Atlas", machines, ["Atlas"]).map(({ label }) => label), "a computer is what was said").toEqual(["Atlas"]);
  });

  it.each([
    ["nhờ Mac Studio chạy test đi", ["Mac Studio"]],
    ["giao cho Mac Studio chạy test", ["Mac Studio"]],
    ["để Mac Studio làm việc này", ["Mac Studio"]],
    ["cho gpu-tram-1 render video này", ["gpu-tram-1"]],
    ["nho gpu-tram-1 render giup", ["gpu-tram-1"]],
    ["let the Mac Studio run the tests", ["Mac Studio"]],
    ["have gpu-tram-1 render it", ["gpu-tram-1"]],
    ["ask the studio machine to run the tests", ["Mac Studio"]],
    ["send this to the Mac Studio and run the tests", ["Mac Studio"]],
    ["use the gpu box", ["gpu-tram-1"]],
    ["use my GPU machine for the render", ["gpu-tram-1"]],
    ["Mac Studio chạy test giùm tui", ["Mac Studio"]],
    ["Mac Studio ơi, render giúp cái này", ["Mac Studio"]],
    ["kêu gpu-tram-1 train tiếp đi", ["gpu-tram-1"]],
    ["could the Mac Studio do this", ["Mac Studio"]],
    ["không chạy trên máy này mà chạy trên Mac Studio", ["Mac Studio"]],
    ["đừng để Mac Studio làm", []],
    ["đừng nhờ gpu-tram-1 nữa", []],
    ["don't let the Mac Studio run it", []],
    ["don't use the gpu box", []],
    ["Mac Studio chạy xong chưa", []],
    ["Mac Studio đang làm gì", []],
    ["gửi báo cáo cho Lan", []],
    ["use the studio preset for the photo", []],
    ["use the machine learning notes", []],
    ["để máy chạy êm hơn thì làm sao", []],
    ["let the computer rest", []],
  ])("%s gives %j, as the one that does the work", (text, labels) => {
    const machines = [home, machine("Mac Studio"), machine("gpu-tram-1"), machine("Lan's laptop")];
    expect(machinesGivenAsPlace(text, machines, []).map(({ label }) => label)).toEqual(labels);
  });

  it("finds \"my laptop\" by its name before the machine they are at", () => {
    const desk = machine("Desktop", true);
    expect(machineNamed("my laptop", [desk, machine("Laptop")])).toMatchObject({ kind: "one", machine: { label: "Laptop" } });
    expect(machineNamed("my laptop", [desk, gpu])).toMatchObject({ kind: "one", machine: { label: "Desktop" } });
    expect(machineNamed("laptop này", [desk, machine("Laptop")])).toMatchObject({ kind: "one", machine: { label: "Desktop" } });
  });

  it('keeps "túi" (bag) as a telling word of a name, unlike "tui" (me)', () => {
    const bag = machine("Laptop túi");
    expect(machineNamed("máy túi", [machine("Desktop", true), bag])).toMatchObject({ kind: "one", machine: { label: "Laptop túi" } });
  });
});

describe("whether a person's words ask for a stop", () => {
  it.each([["Dừng việc đó rồi chạy lại", true], ["dung viec do lai", true], ["stop it and run it here", true], ["huỷ đi", true], ["Dùng máy GPU chạy lại đi", false], ["Sao lâu vậy, chạy lại đi", false], ["đúng rồi, chạy lại", false], ["đừng dừng nó, cứ để chạy", false], ["không cần dừng việc đó", false], ["don't stop it", false], ["thôi khỏi render nữa", true], ["tắt việc đang chạy trên Mac Studio", true], ["never mind, call it off", true]])("%s", (text, stops) => {
    expect(asksToStop(text)).toBe(stops);
  });
});

describe("whether a person's files stay on this machine", () => {
  const machines = [home, machine("Mac Studio"), machine("gpu-tram-1")];
  const kept = (...said: string[]): boolean => keepsFilesHere(said, machines, []);

  it.each([
    "đừng gửi video này lên đám mây",
    "đừng gửi video này lên cloud",
    "không được đưa file này ra ngoài",
    "video này để ở máy này thôi",
    "chỉ xử lý trên máy này thôi",
    "chỉ dùng máy ở nhà, không dùng cloud",
    "tuyệt đối không gửi đi đâu",
    "video riêng tư, đừng gửi cho ai",
    "dung gui video nay di dau",
    "đừng để file rời khỏi máy này",
    "file này không được rời máy",
    "chớ chuyển ảnh sang máy khác",
    "đừng gửi file này",
    "giữ mấy tấm hình ở đây",
    "khỏi upload, làm tại máy này thôi",
    "don't send the footage to the cloud",
    "keep this footage on my machine",
    "this footage is private, don't upload it",
    "never upload this anywhere",
    "do this locally only",
    "nothing should leave my computer",
    "don't let this leave the house",
    "I don't want my files to leave this laptop",
    "the video stays here",
    "no cloud for this one",
    "keep it local",
    "process it on this machine only",
    "please don't share these photos with anyone",
    "hợp đồng này mật, đừng cho ai xem",
    "không muốn ảnh con tôi lên mạng",
    "xử lý nội bộ thôi",
    "nothing goes to the cloud",
    "make sure the photos never get uploaded",
    "keep my files private",
  "để file ở máy này",
  "cứ để file trên máy này",
  "file để ở máy này",
  "video này phải ở lại máy này",
  "file ở yên trên máy này",
  "video chỉ nằm ở máy này",
  "giữ file trong máy mình",
  "giữ file ở máy của tôi",
  "để video ở máy của mình",
  "đừng mang file đi",
  "không gửi file đi",
  "đừng đem file qua máy khác",
  "không được đem dữ liệu ra ngoài",
  "đừng để ảnh ra ngoài",
  "đừng tải file lên",
  "giữ nội bộ",
  "giữ file tại chỗ",
  "xử lý tại chỗ thôi",
  "file là riêng tư, đừng gửi",
  "làm ngay trên máy này, đừng gửi đi",
  "de file o may nay",
  "cu de file tren may nay",
  "file de o may nay",
  "file o yen tren may nay",
  "video chi nam o may nay",
  "giu file trong may minh",
  "giu file o may cua toi",
  "de video o may cua minh",
  "dung mang file di",
  "khong gui file di",
  "dung dem file qua may khac",
  "khong duoc dem du lieu ra ngoai",
  "dung tai file len",
  "giu noi bo",
  "giu file tai cho",
  "xu ly tai cho thoi",
  "file la rieng tu, dung gui",
  "lam ngay tren may nay, dung gui di",
  "leave the files here",
  "leave the file on this computer",
  "don't take the file off this computer",
  "this file can't leave the computer",
  "do not transfer my files",
  "no uploads",
  "process it locally",
  "don't put the file on another computer",
  "the data doesn't leave this machine",
  "it must not be sent off this computer",
  ])("%s keeps them", (text) => {
    expect(kept(text)).toBe(true);
  });

  it.each([
    "gửi video này sang Mac Studio",
    "dùng Mac Studio, chuyển file sang máy đó",
    "dung may gpu roi chuyen file sang may do",
    "cho tôi gửi file này lên cloud",
    "đừng gửi mail cho Lan",
    "đừng gửi tin nhắn cho ai hết",
    "sao không gửi được video này lên cloud",
    "don't send the email yet",
    "don't push it to main",
    "push it to main",
    "chạy trên máy này",
    "không giữ file trên máy này nữa",
    "don't keep files on this machine",
    "chị Lan ở đây",
    "tôi không biết gửi file này sao",
    "chưa tải xong video trên mạng",
    "không đăng nhập được vào mạng",
    "đừng chuyển sang máy ảnh",
    "đừng để chữ ra ngoài khung",
    "it only works on my machine",
    "keep the headline local to this page",
    "don't let the text go outside the box",
    "I can't leave the house today",
    "tóm tắt file này",
  "mở file để ở máy này",
  "mở máy để xem file trên máy này",
  "đừng để hình ra ngoài khung",
  "không gửi file đi được",
  "không tải file lên được",
  "đếm file trên máy kia",
  "let's leave it here for today",
  "bạn không gửi file đi à",
  "do it on this computer",
  "keep the files where they are",
  "chạy trên máy tối nay",
  "video để ở máy này đâu rồi",
  "file nằm ở máy này à",
  "dữ liệu nằm trên máy này đã sao lưu chưa",
  "để file ở máy này rồi gửi sang máy GPU",
  "đừng mang hình đi in",
  "chưa gửi file đi",
  "leave the file on this computer alone and render the other one",
  "did you leave the file on this computer",
  "you can leave the files here when done",
  "do you process it locally",
  "if you can't process it locally use the GPU box",
  "don't put it on another computer screen",
  "it can't be moved to another computer because it's locked",
  "there are no uploads",
  "I see no uploads",
  ])("%s says nothing of the kind", (text) => {
    expect(kept(text)).toBe(false);
  });

  it("lets the machine they name have them when only the cloud was ruled out", () => {
    expect(kept("Render video này trên Mac Studio, đừng gửi lên cloud")).toBe(false);
    expect(kept("Render this on the Mac Studio. Don't upload the footage to the cloud.")).toBe(false);
    expect(kept("Render video này trên Mac Studio nhưng đừng gửi file nào ra khỏi máy này"), "every other machine was ruled out").toBe(true);
    expect(kept("Render this on this machine, don't upload it")).toBe(true);
  });

  it.each(["vi", "en"] as const)("takes it back with the words the refusal gives them (%s)", (locale) => {
    const refusal = meshTexts(locale).rejected("DATA_KEPT_HERE", "gpu-tram-1", false);
    const offered = /(?:hãy nói|say): (.+)\.$/u.exec(refusal)?.[1];
    expect(offered).toBeDefined();
    expect(kept("đừng gửi video này đi đâu", offered!)).toBe(false);
  });

  it("goes by what they said last", () => {
    expect(kept("đừng gửi video này đi đâu", "gửi video này sang Mac Studio đi")).toBe(false);
    expect(kept("keep it on this machine", "ok, send it to the Mac Studio")).toBe(false);
    expect(kept("đừng gửi video này đi đâu", "cứ gửi được rồi")).toBe(false);
    expect(kept("gửi video này sang Mac Studio", "khoan, đừng gửi file nào ra khỏi máy này")).toBe(true);
    expect(kept("đừng gửi video này đi đâu", "chạy test trên Mac Studio"), "work there is not leave to send the files").toBe(true);
  });
});
