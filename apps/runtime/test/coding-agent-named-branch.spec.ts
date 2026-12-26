import { describe, expect, it } from "vitest";

import { agentsNamedIn, CODING_AGENTS } from "../src/coding-agents/discovery.ts";
import { branchCalled, branchNamedIn, rulesOutBranch, saysBranch } from "../src/coding-agents/named-branch.ts";
import { nameSaidIn, spelledForThem } from "../src/coding-agents/named-symbol.ts";

const HEADS = ["main", "dev", "feature/login-form", "release-1.2", "test", "login"];

describe("the branch a person's words name", () => {
  it.each([
    ["Giao Claude sửa get user ID trên main, à không, nhánh dev", "dev"],
    ["giao Claude sửa get user ID trên main à không nhánh dev", "dev"],
    ["trên main, à không phải, nhánh dev", "dev"],
    ["sửa Atlas trên dev, không phải main", "dev"],
    ["trên main không phải dev", "main"],
    ["trên dev không phải là nhánh main", "dev"],
    ["sửa Atlas trên dev chứ không phải main", "dev"],
    ["sửa nhánh dev, đừng đụng main", "dev"],
    ["tạo từ main, làm trên dev", "dev"],
    ["Fix it on main. No, wait, dev.", "dev"],
    ["fix it on main, I mean dev", "dev"],
    ["fix it on dev, not main", "dev"],
    ["don't touch main, work on dev", "dev"],
    ["compare dev with main and fix on dev", "dev"],
    ["on branch feature slash login dash form", "feature/login-form"],
    ["trên nhánh release 1.2", "release-1.2"],
    ["fix the test on dev", "dev"],
    ["on DEV", "dev"],
    ["trên main, ý tôi là dev", "dev"],
    ["trên main, ý em là dev", "dev"],
    ["trên main, mình nói nhầm, dev", "dev"],
    ["on main, make it dev", "dev"],
    ["tren main, y minh la dev", "dev"],
    ["dung nhanh main", "main"],
    ["sửa trên main, ủa không, nhánh dev", "dev"],
    ["on dev, no, not dev, main", "main"],
    ["trên dev, không, không phải dev, main", "main"],
    ["trên dev thay vì main", "dev"],
    ["Claude sửa lỗi build không chạy trên nhánh dev", "dev"],
    ["app không chạy trên dev, giao Claude sửa", "dev"],
    ["the app does not build on dev, have Claude fix it", "dev"],
    ["tests don't pass on dev, fix them", "dev"],
    ["sign out is not working on dev, fix it", "dev"],
    ["the app does not build on main, fix it on dev", "dev"],
    ["app không chạy trên main, sửa trên dev", "dev"],
    ["nút này không làm gì trên dev, giao Claude sửa", "dev"],
    ["nut dang nhap khong lam gi tren dev", "dev"],
    ["why don't you do it on dev", "dev"],
    ["sao không làm trên dev", "dev"],
  ])("“%s” is %s", (said, branch) => {
    expect(branchNamedIn(said, HEADS)).toEqual({ kind: "one", branch });
  });

  it.each(["fix the login test", "fix login on main page", "merge dev into main", "chi nhánh Hà Nội", "review the branch protection rules",
    "không làm trên main", "đừng sửa thẳng trên main", "thay vì main", "không chạy trên main", "please don't run it on main", "we are not working on main"])(
    "“%s” names none", (said) => {
      expect(branchNamedIn(said, HEADS)).toEqual({ kind: "none" });
    });

  it.each(["trên main hoặc dev", "on main or dev", "trên main, à dev", "trên dev à không phải main", "trên main... dev", "trên main à không làm trên dev", "on main, hang on a second, dev"])(
    "“%s” could be either, so neither is taken", (said) => {
      expect(branchNamedIn(said, HEADS)).toMatchObject({ kind: "several" });
    });

  it("keeps the name of a branch the project does not have", () => {
    expect(branchNamedIn("nhánh staging", HEADS)).toEqual({ kind: "unknown", name: "staging" });
    expect(branchCalled("staging", HEADS)).toBeUndefined();
  });

  it("reads a destination when applying changes, separate from the base of new work", () => {
    for (const where of ["to dev", "into the dev branch", "vào dev", "vao nhanh dev", "to dev please", "sang dev"]) {
      expect(branchNamedIn(`Apply Claude's changes ${where}`, HEADS, "apply")).toEqual({ kind: "one", branch: "dev" });
    }
    expect(branchNamedIn("Apply from dev to main", HEADS, "apply")).toEqual({ kind: "one", branch: "main" });
    expect(branchNamedIn("Apply to main, no, dev", HEADS, "apply")).toEqual({ kind: "one", branch: "dev" });
    expect(branchNamedIn("Apply to staging", HEADS, "apply")).toEqual({ kind: "unknown", name: "staging" });
    expect(branchNamedIn("Apply to main or dev", HEADS, "apply")).toMatchObject({ kind: "several" });
    expect(branchNamedIn("Apply to the project", HEADS, "apply")).toEqual({ kind: "none" });
    expect(branchNamedIn("I want to apply Claude's changes", HEADS, "apply")).toEqual({ kind: "none" });
    expect(branchNamedIn("merge dev into main", HEADS)).toEqual({ kind: "none" });
  });

  it("tells a branch that is asked for from one that is ruled out", () => {
    expect(saysBranch("start from dev and fix it", "dev", HEADS)).toBe("yes");
    expect(saysBranch("work on dev, not main", "main", HEADS)).toBe("not-that-one");
    expect(saysBranch("sửa trên dev, không phải main", "main", HEADS)).toBe("not-that-one");
    expect(saysBranch("fix it", "dev", HEADS)).toBe("no");
    expect(saysBranch("dev thay vì main", "main", HEADS)).toBe("not-that-one");
    expect(saysBranch("không làm trên main", "main", HEADS)).toBe("not-that-one");
  });

  it("checks the person's target when a branch is expressly excluded", () => {
    expect(rulesOutBranch("Keep these off main", "main", HEADS, "apply")).toBe(true);
    expect(rulesOutBranch("Keep these off the main branch", "main", HEADS, "apply")).toBe(true);
    expect(rulesOutBranch("Apply to main but keep these off dev", "main", HEADS, "apply")).toBe(false);
    expect(branchNamedIn("Undo those changes from dev", HEADS, "undo")).toEqual({ kind: "one", branch: "dev" });
    expect(branchNamedIn("Hoàn tác thay đổi từ nhánh dev", HEADS, "undo")).toEqual({ kind: "one", branch: "dev" });
  });

  it.each([
    ["không làm trên main", true], ["not on main", true], ["đừng làm trên main", true], ["dev instead of main", true], ["không phải main mà là dev", true],
    ["fix it, but don't push to main", false], ["đừng gộp vào main", false], ["don't break main", false], ["fix the main page", false], ["on main", false],
    ["Claude sửa lỗi build không chạy trên nhánh main", false], ["it does not build on main, fix it", false], ["tests don't pass on main, fix them", false],
    ["trang login tạm thời không làm gì trên main nhé", true], ["trang này nhớ không làm gì trên main", true], ["form đăng nhập mình không làm gì trên main", true],
    ["nút lưu không làm gì trên main, sửa giúp", false], ["không làm gì trên main", true], ["sửa nút lưu, không làm gì trên main", true],
    ["nhưng không chạy trên main", true], ["we are not working on main", true],
    ["dung lam tren main", true], ["khong lam tren main", true], ["khong phai main ma la dev", true], ["dung nhanh main", false],
  ])("“%s” rules main out as a place to work: %s", (said, out) => {
    expect(rulesOutBranch(said, "main", HEADS)).toBe(out);
  });
});

describe("the name in the code a person's words say", () => {
  it.each([
    ["Giao Claude sửa get user ID trên dev", "getuserid", { as: "get user ID", takenBack: false }],
    ["sửa get user ID, à không, sign out", "getuserid", { as: "get user ID", takenBack: true }],
    ["fix get user ID, no wait, sign out", "getuserid", { as: "get user ID", takenBack: true }],
    ["sửa get user ID, à không, sign out", "signout", { as: "sign out", takenBack: false }],
    ["sửa get user ID, à không, trên dev", "getuserid", { as: "get user ID", takenBack: false }],
    ["sửa get user ID, không đổi gì khác", "getuserid", { as: "get user ID", takenBack: false }],
    ["fix get user ID, I mean getUserID", "getuserid", { as: "getUserID", takenBack: false }],
    ["fix user id", "user_id", { as: "user id", takenBack: false }],
    ["fix sign out", "getuserid", undefined],
    ["hàm get user ID nhầm tham số, sửa giúp", "getuserid", { as: "get user ID", takenBack: false }],
    ["sửa get user ID, nhầm, sign out", "getuserid", { as: "get user ID", takenBack: true }],
    ["sửa get user ID à nhầm sign out", "getuserid", { as: "get user ID", takenBack: true }],
    ["Claude sửa get user ID, à không, giao Codex", "getuserid", { as: "get user ID", takenBack: false }],
    ["have Claude fix getUserId, no wait, have Codex do it", "getuserid", { as: "getUserId", takenBack: false }],
    ["Claude sửa get user ID, à không, Codex", "getuserid", { as: "get user ID", takenBack: false }],
    ["fix getUserId, actually getUserName", "getuserid", { as: "getUserId", takenBack: true }],
    ["fix getUserId, or rather getUserName", "getuserid", { as: "getUserId", takenBack: true }],
    ["sửa getUserId, thôi, getUserName", "getuserid", { as: "getUserId", takenBack: true }],
    ["sửa getUserId ở Atlas, à không, getUserName", "getuserid", { as: "getUserId", takenBack: true }],
    ["fix getUserName, not getUserId", "getuserid", { as: "getUserId", takenBack: true }],
    ["không phải getUserId mà là getUserName", "getuserid", { as: "getUserId", takenBack: true }],
    ["đừng đụng getUserId, sửa getUserName", "getuserid", { as: "getUserId", takenBack: true }],
    ["use getUserName instead of getUserId", "getuserid", { as: "getUserId", takenBack: false }],
    ["fix login, but don't change getUserId's signature", "getuserid", { as: "getUserId", takenBack: false }],
    ["sửa getUserId, đổi sang async", "getuserid", { as: "getUserId", takenBack: false }],
    ["fix getUserId no getUserName", "getuserid", { as: "getUserId", takenBack: true }],
    ["fix getUserId no getUserName", "getusername", { as: "getUserName", takenBack: false }],
    ["fix getUserId no getUserName in Atlas", "getuserid", { as: "getUserId", takenBack: true }],
    ["fix getUserId no user_id check there", "getuserid", { as: "getUserId", takenBack: false }],
    ["fix getUserId no matter what", "getuserid", { as: "getUserId", takenBack: false }],
    ["sửa getUserId không getUserName", "getuserid", { as: "getUserId", takenBack: false }],
    ["sửa getUserId, à quên, getUserName", "getuserid", { as: "getUserId", takenBack: true }],
    ["sửa getUserId, chết, getUserName", "getuserid", { as: "getUserId", takenBack: true }],
    ["sửa getUserId, à quên, nhớ viết test", "getuserid", { as: "getUserId", takenBack: false }],
  ])("“%s” for %s", (said, folded, found) => {
    expect(nameSaidIn(said, folded)).toEqual(found);
  });

  it("is not spelled for them by the call", () => {
    expect(spelledForThem("Fix getUserId in Atlas", "sửa get user ID")).toBe("getUserId");
    expect(spelledForThem("Fix getUserId", "fix getUserId")).toBeUndefined();
    expect(spelledForThem("Fix src/getUserId.ts and signOut", "fix it")).toBeUndefined();
    expect(spelledForThem("Write it in TypeScript", "viết bằng typescript")).toBeUndefined();
  });
});

describe("the agent a person's words name", () => {
  const agents = CODING_AGENTS.map((adapter) => ({ adapter }));
  it.each([
    ["Giao Claude, à không, Codex sửa Atlas", ["codex"]],
    ["Giao Claude à không Codex sửa Atlas", ["codex"]],
    ["Have Claude Code, no, sorry, Codex fix Atlas", ["codex"]],
    ["Giao Codex, không phải Claude, sửa Atlas", ["codex"]],
    ["Have Codex, not Claude, fix Atlas", ["codex"]],
    ["Have Codex review Claude's changes", ["claude", "codex"]],
    ["Giao Claude à không phải Codex sửa Atlas", ["claude", "codex"]],
    ["ask claudette", []],
    ["Giao Claude sửa Atlas trên dev, à không, giao Codex", ["codex"]],
    ["Have Claude fix it. No wait, have Codex do it", ["codex"]],
    ["Đừng giao Claude, giao Codex", ["codex"]],
    ["dung giao claude, giao codex", ["codex"]],
    ["dung claude sua atlas", ["claude"]],
    ["Giao Claude sửa Atlas, thôi để Codex làm", ["codex"]],
    ["Giao Claude, khoan, Codex", ["codex"]],
    ["Have Claude fix it. Actually, use Codex", ["codex"]],
    ["Have Claude fix it, wait for Codex to finish", ["claude", "codex"]],
    ["Use Codex instead of Claude", ["codex"]],
    ["Have Claude fix it on main, no wait, dev, and have Codex review it", ["claude", "codex"]],
    ["Sao không giao Claude sửa Atlas", ["claude"]],
    ["Why don't you ask Claude to fix Atlas?", ["claude"]],
    ["Why not have Claude fix Atlas", ["claude"]],
    ["Don't ask Claude to fix Atlas", []],
    ["Đừng quên nhờ Claude viết bài kiểm thử", ["claude"]],
    ["Giao Codex. Không cần Claude.", ["codex"]],
    ["Tôi không muốn Claude làm, để Codex", ["codex"]],
    ["Claude không cần làm, giao Codex", ["codex"]],
    ["Claude thì khỏi, Codex làm đi", ["codex"]],
    ["claude thi khoi, codex lam di", ["codex"]],
    ["Giao Claude sửa login, tôi không muốn Claude đụng tới cấu hình", ["claude"]],
    ["Claude không cần làm test, chỉ sửa login", ["claude"]],
    ["Sao không muốn Claude sửa?", ["claude"]],
    ["Claude và Codex không cần làm, để tôi tự làm", []],
    ["Claude lẫn Codex thì khỏi, để tôi tự làm", []],
    ["claude voi codex thi khoi", []],
    ["Giao Claude, còn Codex thì khỏi", ["claude"]],
    ["Giao Claude sửa login và Codex không cần làm", ["claude"]],
    ["Tôi không muốn để Claude làm, Codex làm đi", ["codex"]],
    ["toi khong muon de claude lam, codex lam di", ["codex"]],
    ["Tôi chưa muốn Claude làm, Codex làm đi", ["codex"]],
    ["Claude khỏi làm, Codex làm đi", ["codex"]],
    ["Claude cũng khỏi, để Codex", ["codex"]],
    ["Claude thì khỏi đi, giao Codex", ["codex"]],
    ["Claude thì khỏi nói, giao nó đi", ["claude"]],
    ["Không muốn Codex, muốn Claude", ["claude"]],
    ["Tôi không muốn gì ngoài Claude", ["claude"]],
    ["Claude không cần làm lại từ đầu, sửa login thôi", ["claude"]],
    ["Tôi không muốn chờ, để Claude làm", ["claude"]],
    ["Không cần Claude, Codex sửa Atlas đi", ["codex"]],
    ["Giao Codex sửa Atlas, khỏi cần gọi Claude", ["codex"]],
    ["Have Codex fix Atlas. No need for Claude.", ["codex"]],
    ["Have Codex fix Atlas, no need to ask Claude", ["codex"]],
    ["Sao không cần Claude nữa?", ["claude"]],
    ["Giao Claude sửa Atlas, không cần hỏi lại", ["claude"]],
    ["Không cần hỏi lại, giao Claude sửa Atlas", ["claude"]],
    ["let Claude do it, no need for Codex", ["claude"]],
    ["giao codex, khong can claude", ["codex"]],
    ["khoi can codex, de claude lam", ["claude"]],
    ["chang can claude dau, codex lam di", ["codex"]],
    ["giao codex sua atlas, khoi nho claude", ["codex"]],
    ["sao khong can claude nua", ["claude"]],
    ["khong can hoi lai, giao claude sua atlas", ["claude"]],
    ["khoi dong claude roi sua atlas", ["claude"]],
    ["Have Codex fix Atlas. Do not hand this to Claude", ["codex"]],
    ["Claude can fix it, never give it to Codex", ["claude"]],
    ["Don't forget to hand it to Claude", ["claude"]],
    ["Không cần Claude hay Codex, tự làm đi", []],
    ["khong can claude hay codex", []],
    ["No need for Claude or Codex, do it yourself", []],
    ["Đừng giao Claude hoặc Codex", []],
    ["Đừng giao Claude và giao Codex", ["codex"]],
    ["Giao Claude hay Codex cũng được", ["claude", "codex"]],
    ["Chưa cần Claude, Codex làm đi", ["codex"]],
    ["chua can claude", []],
    ["Giao Claude, chưa cần Codex", ["claude"]],
    ["Sao chưa cần Claude?", ["claude"]],
    ["Sao mà không giao Claude", ["claude"]],
    ["Giao Claude sửa Atlas, chưa cần viết test", ["claude"]],
    ["Use neither Claude nor Codex, do it yourself", []],
    ["neither claude nor codex", []],
    ["Cả Claude lẫn Codex đều không cần", []],
    ["Claude, Codex đều không cần", []],
    ["Claude với Codex đều không cần", []],
    ["Khỏi cần Claude với Codex", []],
    ["Giao Claude, à không, Codex cũng làm được", ["codex"]],
    ["Nhờ Claude sửa login, à thôi, Codex cũng ổn", ["codex"]],
    ["giao claude, a khong, codex cung lam duoc", ["codex"]],
    ["Giao Claude, à quên, Codex cũng cần xem", ["claude", "codex"]],
    ["ca claude lan codex deu khong can dau", []],
    ["Không cần cả Claude lẫn Codex", []],
    ["khong can ca claude lan codex", []],
    ["Claude không cần đâu, Codex làm đi", ["codex"]],
    ["Giao Codex mà không cần Claude", ["codex"]],
    ["Claude không cần chạy test", ["claude"]],
    ["Cả Claude lẫn Codex đều không cần chạy test", ["claude", "codex"]],
    ["Giao Claude, Codex thì chưa cần", ["claude"]],
    ["Claude and Codex are not needed", []],
    ["Giao cả Claude lẫn Codex", ["claude", "codex"]],
    ["Fix Atlas without Claude", []],
    ["Without Claude, have Codex fix it", ["codex"]],
    ["I want Atlas fixed without Claude", []],
    ["You can't fix it without Claude", ["claude"]],
    ["Don't start without Claude", ["claude"]],
    ["Skip Claude, have Codex do it", ["codex"]],
    ["Giao Claude sửa Atlas. À thôi, không cần Claude nữa", []],
    ["Giao Claude sửa Atlas, không cần Claude viết test", ["claude"]],
    ["Giao Claude, à quên, Codex sửa Atlas", ["codex"]],
    ["Giao Claude, chết, Codex sửa Atlas", ["codex"]],
    ["Thôi khỏi Claude, để Codex làm vụ này", ["codex"]],
    ["thoi khoi claude, de codex lam vu nay", ["codex"]],
    ["Vụ này khỏi, Claude làm vụ kia đi", ["claude"]],
    ["Lấy phần đó ra khỏi Claude rồi giao Codex", ["claude", "codex"]],
    ["dung thay doi cua claude, dung dung cua codex", ["claude"]],
    ["dung dung claude nua, giao codex", ["codex"]],
  ])("“%s”", (said, named) => {
    expect(agentsNamedIn(agents, said).map(({ adapter }) => adapter.spokenNames.at(-1)).sort()).toEqual(named);
  });
});
