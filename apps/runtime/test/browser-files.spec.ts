import { readdirSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { blobsDir } from "../src/blobs.ts";
import { devicePathIn } from "../src/browser-paths.ts";
import { isHeadless } from "../src/routes/environment.ts";
import { type Answer, type Browser, type BrowserNode, asOwner, signedIn, startBrowserNode } from "./web-browser.ts";

/**
 * Files between a browser and a node on another machine: what is sent, what is taken back, and what is never looked up.
 */
let node: BrowserNode;
let browser: Browser;
let conversationId: string;

beforeEach(async () => {
  node = await startBrowserNode();
  browser = await signedIn(node);
  conversationId = String((await browser.request("POST", "/conversations", { title: "files" })).json()["conversationId"]);
});

afterEach(async () => {
  await node.stop();
});

const upload = (uploadId: string | undefined, content = "the plan"): Promise<Answer> =>
  browser.request("POST", "/attachments", {
    conversationId,
    filename: "plan.txt",
    mime: "text/plain",
    contentBase64: Buffer.from(content).toString("base64"),
    ...(uploadId === undefined ? {} : { uploadId }),
  });
const storedFiles = (): string[] => {
  try {
    return readdirSync(blobsDir(node.services.runtime.dataDir));
  } catch {
    return [];
  }
};
const rows = (): number =>
  Number((node.services.runtime.db.prepare("SELECT COUNT(*) AS n FROM attachments").get() as { n: number }).n);

describe("an upload the person cancels", () => {
  it("leaves nothing when the cancel comes after the last byte", async () => {
    const answer = await upload("upload-one");
    expect(answer.status).toBe(201);
    expect([rows(), storedFiles().length]).toEqual([1, 1]);
    expect((await browser.request("DELETE", "/attachments/uploads/upload-one")).json()).toEqual({ cancelled: true, removed: true });
    expect([rows(), storedFiles().length]).toEqual([0, 0]);
  });

  it("leaves nothing when the cancel overtakes the file", async () => {
    expect((await browser.request("DELETE", "/attachments/uploads/upload-two")).json()).toEqual({ cancelled: true, removed: false });
    const late = await upload("upload-two");
    expect([late.status, late.json()["code"]]).toEqual([409, "UPLOAD_CANCELLED"]);
    expect([rows(), storedFiles().length]).toEqual([0, 0]);
  });

  it("leaves nothing when the connection drops halfway through the body", async () => {
    const { request } = await import("node:http");
    const half = request({
      host: "127.0.0.1",
      port: node.port,
      method: "POST",
      path: "/attachments",
      headers: { ...browser.headers("POST"), "content-type": "application/json", "content-length": "100000" },
    });
    half.on("error", () => undefined);
    half.write(`{"conversationId":"${conversationId}","filename":"plan.txt","mime":"text/plain","contentBase64":"${"QUJD".repeat(2000)}`);
    await new Promise((resolve) => setTimeout(resolve, 60));
    half.destroy();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect([rows(), storedFiles().length]).toEqual([0, 0]);
  });

  it("keeps the file of a message that was already sent, and bytes another file shares", async () => {
    const sent = (await upload("upload-sent")).json() as { attachmentRef: { attachmentId: string } };
    const twin = (await upload("upload-twin")).json() as { attachmentRef: { attachmentId: string } };
    expect(storedFiles()).toHaveLength(1);
    expect(
      (await browser.request("POST", `/conversations/${conversationId}/messages`, { text: "read this", attachmentIds: [sent.attachmentRef.attachmentId] })).status,
    ).toBeLessThan(300);
    expect((await browser.request("DELETE", "/attachments/uploads/upload-sent")).json()).toEqual({ cancelled: false, removed: false });
    expect((await browser.request("DELETE", "/attachments/uploads/upload-twin")).json()).toEqual({ cancelled: true, removed: true });
    expect((await browser.request("GET", `/attachments/${twin.attachmentRef.attachmentId}`)).status).toBe(404);
    expect((await browser.request("GET", `/attachments/${sent.attachmentRef.attachmentId}/content`)).text).toBe("the plan");
  });

  it("refuses a name that is not one", async () => {
    expect((await upload("x")).status).toBe(400);
    expect((await browser.request("DELETE", "/attachments/uploads/..%2Fx")).status).toBe(400);
    expect((await browser.request("GET", "/attachments/uploads/upload-one")).status).toBe(405);
    // An older page sends no name, and its files are stored as they always were.
    expect((await upload(undefined)).status).toBe(201);
  });
});

describe("a path on the person's own device", () => {
  it("is recognised in a typed line, and not in a paste, a web address or a sentence about the server", () => {
    for (const [text, path] of [
      ["open ~/Desktop/plan.pdf", "~/Desktop/plan.pdf"],
      ["tóm tắt giúp mình /Users/lan/Documents/hop.docx nhé", "/Users/lan/Documents/hop.docx"],
      ['read "C:\\Users\\Lan\\plan.txt" please', "C:\\Users\\Lan\\plan.txt"],
      ["file:///home/lan/a.md", "file:///home/lan/a.md"],
    ]) {
      expect([text, devicePathIn(text ?? "", "home server")]).toEqual([text, path]);
    }
    for (const text of [
      "what is in https://example.com/home/lan/a.md",
      "what does ~ mean in a shell?",
      "look at apps/web/src/App.tsx",
      "open ~/Desktop/plan.pdf on the server",
      "mở ~/tailieu/plan.pdf trên máy chủ",
      "open ~/plan.pdf on Home Server",
      // The words the page itself uses for the node, which a person repeats back to it.
      "open ~/plan.pdf on the computer running Clark",
      "mở ~/tailieu/plan.pdf trên máy chạy Clark",
      "mở ~/tailieu/plan.pdf trên máy đang chạy Clark",
      "why does this fail?\n/home/runner/work/app/index.ts:3 error",
    ]) {
      expect([text, devicePathIn(text, "home server")]).toEqual([text, undefined]);
    }
  });

  it("is never looked up on this node for a browser, and still is for the owner's own programs", async () => {
    const respondWithModel = vi.fn(async () => {
      const text = "ok";
      return { text, segments: [{ kind: "text" as const, text }], provider: "test-provider", model: "test-model", elapsedMs: 1 };
    });
    node.services.conductor = { ...node.services.conductor, respondWithModel };
    const text = "summarise ~/Desktop/plan.pdf";
    for (const path of [`/conversations/${conversationId}/messages`, `/conversations/${conversationId}/messages/stream`]) {
      const refused = await browser.request("POST", path, { text });
      expect([refused.status, refused.json()["code"]]).toEqual([422, "LOCAL_PATH_NOT_ON_NODE"]);
      expect(String(refused.json()["message"])).toContain("home server");
      expect(refused.text).not.toContain("plan.pdf");
    }
    const terminal = await browser.request("POST", "/terminals", { cwd: "~/Projects/site" });
    expect([terminal.status, terminal.json()["code"]]).toEqual([422, "LOCAL_PATH_NOT_ON_NODE"]);
    expect(node.services.terminals.list()).toEqual([]);
    expect(respondWithModel).not.toHaveBeenCalled();
    // Nothing of the refused message was kept, so sending it again with the file picked is not a duplicate.
    const timeline = (await browser.request("GET", `/conversations/${conversationId}/timeline`)).json() as { messages: unknown[] };
    expect(timeline.messages).toEqual([]);

    expect((await asOwner(node, "POST", `/conversations/${conversationId}/messages`, { text })).status).toBeLessThan(300);
    expect(respondWithModel).toHaveBeenCalledTimes(1);
  });

  it("is no obstacle once the file itself was picked", async () => {
    const { attachmentRef } = (await upload(undefined)).json() as { attachmentRef: { attachmentId: string } };
    const answer = await browser.request("POST", `/conversations/${conversationId}/messages`, {
      text: "summarise ~/Desktop/plan.pdf",
      attachmentIds: [attachmentRef.attachmentId],
    });
    expect(answer.status).toBeLessThan(300);
  });
});

describe("what the node has to offer", () => {
  it("names its own resources and its paired computers, and claims nothing for the browser", async () => {
    const answer = await browser.request("GET", "/environment");
    expect(answer.status).toBe(200);
    const environment = answer.json() as { node: { label: string }; resources: Record<string, { available: boolean; reason?: string }>; pairedNodes: unknown[] };
    expect(environment).toMatchObject({ version: 1, workspaceId: "default", node: { label: "home server", nodeId: node.services.runtime.identity.nodeId } });
    expect(Object.keys(environment.resources).sort()).toEqual(["commands", "model", "projects", "terminals", "voice"]);
    expect(environment.resources["model"]).toMatchObject({ available: false });
    expect(environment.resources["model"]?.reason).toContain("no model");
    expect(environment.pairedNodes).toEqual([]);
    for (const word of ["microphone", "camera", "clipboard", "notifications", node.services.runtime.dataDir]) expect(answer.text).not.toContain(word);
  });

  it("knows a machine without a screen only where that can be known", () => {
    expect(isHeadless({}, "linux")).toBe(true);
    expect(isHeadless({ DISPLAY: ":0" }, "linux")).toBe(false);
    expect(isHeadless({ WAYLAND_DISPLAY: "wayland-0" }, "linux")).toBe(false);
    expect(isHeadless({}, "darwin")).toBe(false);
  });
});
