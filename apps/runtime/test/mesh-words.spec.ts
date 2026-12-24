import { describe, expect, it } from "vitest";

import { type NamedMachine, asksToStop, machineNamed, machinesGivenAsPlace, namesMachine } from "../src/mesh-words.ts";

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

  it("finds \"my laptop\" by its name before the machine they are at", () => {
    const desk = machine("Desktop", true);
    expect(machineNamed("my laptop", [desk, machine("Laptop")])).toMatchObject({ kind: "one", machine: { label: "Laptop" } });
    expect(machineNamed("my laptop", [desk, gpu])).toMatchObject({ kind: "one", machine: { label: "Desktop" } });
    expect(machineNamed("laptop này", [desk, machine("Laptop")])).toMatchObject({ kind: "one", machine: { label: "Desktop" } });
  });
});

describe("whether a person's words ask for a stop", () => {
  it.each([["Dừng việc đó rồi chạy lại", true], ["dung viec do lai", true], ["stop it and run it here", true], ["huỷ đi", true], ["Dùng máy GPU chạy lại đi", false], ["Sao lâu vậy, chạy lại đi", false], ["đúng rồi, chạy lại", false]])("%s", (text, stops) => {
    expect(asksToStop(text)).toBe(stops);
  });
});
