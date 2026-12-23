import { describe, expect, it } from "vitest";
import { VoiceWebsiteRequest, websiteCorrection, websiteDestination } from "../src/voice-website-request.ts";

describe("spoken website destinations", () => {
  it.each([
    ["website Google đi", "Google"],
    ["Clark ơi, web YouTube lên đi!", "YouTube"],
    ["Trang web GitHub giúp mình nhé.", "GitHub"],
    ["Website, Facebook đi.", "Facebook"],
    ["Vào Google đi.", "Google"],
    ["Truy cập trang web Wikipedia nhé.", "Wikipedia"],
    ["Mở giúp mình website GitLab.", "GitLab"],
  ])("understands a short direction to a known homepage: %s", (text, target) => {
    expect(websiteDestination(text)).toBe(target);
  });

  it("does not infer a launch from a mention, question, negation or ambiguous target", () => {
    for (const text of [
      "website Google", "Google đi", "website Google đi?", "Website Google là gì?",
      "Đừng vào Google đi", "website Google không mở được", "website Google và Facebook đi",
      "website Google Drive đi", "website Google đi rồi thêm test", "website Google đi, à không, Facebook đi",
      "website google.example đi", "website Google.com.evil.example đi", "website lạ đi",
      "website Google & start calc đi", "Vào thư mục Google đi", "Mở giúp mình thư mục GitHub.",
    ]) expect(websiteDestination(text), text).toBeUndefined();
  });

  it("preserves exact destination names and distinguishes corrections from new work", () => {
    expect(websiteDestination("Clark ơi, mở trang web NodeLink lên nhé.")).toBe("NodeLink");
    expect(websiteDestination("visit docs.example.org.")).toBe("docs.example.org");
    expect(websiteDestination("Open the website for Maple Valley.")).toBe("Maple Valley");
    expect(websiteCorrection("À, không. Đổi sang trang web Dewee đi!")).toBe("Dewee");
    expect(websiteCorrection("I meant portal.example.com instead.")).toBe("portal.example.com");
    expect(websiteCorrection("Open another site.")).toBeUndefined();
    expect(websiteCorrection("Đang làm tới đâu rồi?")).toBeUndefined();
    expect(websiteDestination("Mở thư mục dự án.")).toBeUndefined();
    expect(websiteDestination("Mở website Atlas và thêm unit test.")).toBeUndefined();
    for (const text of [
      "À không…", "Actually, file:///tmp", "No, one and two", "À không, mở cả hai nhé?", "No, stop!",
      "No, never mind.", "Actually, forget it.", "Actually, wait.", "À không, bỏ qua đi.", "À không, khoan đã.",
    ]) {
      expect(websiteCorrection(text)).toBe("");
    }
  });

  it("binds bare service names only to their own homepage even on the original turn", async () => {
    expect(websiteDestination("Mở Google lên đi.")).toBe("Google");
    expect(websiteDestination("Open GitHub.")).toBe("GitHub");
    expect(websiteDestination("Mở Google Drive lên đi.")).toBeUndefined();
    expect(websiteDestination("Đúng rồi đó.")).toBeUndefined();
    expect(websiteDestination("Mở Google rồi chạy test.")).toBeUndefined();
    for (const url of ["https://google.net", "https://www.google.com.uk", "https://www.google.com/search"]) {
      const request = new VoiceWebsiteRequest("Mở Google lên đi.", "Google");
      expect(await request.current().beforeTool("start_browser_task", { urls: [url] })).toBe(false);
    }
    const request = new VoiceWebsiteRequest("Mở Google lên đi.", "Google");
    request.hold(() => undefined);
    expect(request.replace("Facebook", false)).toBe(true);
    expect(request.current().websiteTarget).toBe("Facebook");
    expect(await request.current().beforeTool("run_command", { command: 'start "" "https://www.facebook.com/"' })).toBe(true);
  });

  it("rejects every superseded attempt before dispatch and cannot switch after dispatch", async () => {
    const request = new VoiceWebsiteRequest("Visit a.example", "a.example");
    for (const name of ["b.example", "c.example"]) {
      const attempt = request.current();
      request.hold(() => { throw Error("Unexpected expiry"); });
      const pending = attempt.beforeTool();
      expect(request.replace(name, true)).toBe(true);
      expect(await pending).toBe(false);
      expect(attempt.signal.aborted).toBe(true);
      expect(request.current().text).toContain(name);
    }
    expect(await request.current().beforeTool()).toBe(true);
    request.hold(() => undefined);
    expect(request.replace("d.example", false)).toBe(false);
    expect(request.current().signal.aborted).toBe(false);
  });

  it("waits through unrelated speech and blocks an incomplete correction", async () => {
    for (const cancel of [true, false]) {
      const request = new VoiceWebsiteRequest("Visit a.example", "a.example");
      request.hold(() => undefined);
      const pending = request.current().beforeTool();
      if (cancel) request.cancel();
      else request.resume();
      expect(await pending).toBe(!cancel);
      expect(request.dispatched).toBe(!cancel);
    }
  });

  function corrected(target: string) {
    const request = new VoiceWebsiteRequest("Open the website a.example", "a.example");
    request.hold(() => undefined);
    expect(request.replace(target, true)).toBe(true);
    return request;
  }

  it.each([
    "start https://www.atlas.com",
    'cmd /c start "" "https://atlas.com/"',
    'powershell -NoProfile -Command "Start-Process \'https://atlas.com\'"',
    "xdg-open https://atlas.com",
    "open https://atlas.com",
  ])("accepts a single browser launch for the revised name (%s)", async (command) => {
    const request = corrected("Atlas");
    const revision = request.current();
    expect(await revision.beforeTool("find_project", {})).toBe(true);
    expect(request.dispatched).toBe(false);
    expect(await revision.beforeTool("run_command", { command })).toBe(true);
    expect(await revision.beforeTool("run_command", { command })).toBe(false);
    expect(request.dispatched).toBe(true);
  });

  it.each([
    ["run_command", { command: "open https://a.example" }],
    ["run_command", { command: "open https://b.example.test" }],
    ["run_command", { command: "open https://b.example && open https://a.example" }],
    ["start_browser_task", { urls: ["https://b.example", "https://a.example"] }],
    ["start_browser_task", { urls: ["https://a.example"] }],
    ["terminal_run", { command: "open https://b.example" }],
  ] as const)("refuses an obsolete, ambiguous or unrelated action via %s", async (tool, params) => {
    const request = corrected("b.example");
    expect(await request.current().beforeTool(tool, params)).toBe(false);
    expect(request.refused).toBe(true);
    expect(request.dispatched).toBe(false);
  });

  it.each([true, false])("keeps mixed concurrent proposals consistent with the spoken verdict (stale first %s)", async (staleFirst) => {
    const request = corrected("b.example");
    request.hold(() => undefined);
    const hosts = staleFirst ? ["a.example", "b.example"] : ["b.example", "a.example"];
    const pending = hosts.map((host) => request.current().beforeTool("start_browser_task", { urls: ["https://" + host] }));
    request.resume();
    expect(await Promise.all(pending)).toEqual([!staleFirst, false]);
    expect(request.refused).toBe(staleFirst);
    expect(request.dispatched).toBe(!staleFirst);
  });
});
