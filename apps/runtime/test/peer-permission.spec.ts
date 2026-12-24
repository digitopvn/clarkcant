import { afterEach, describe, expect, it } from "vitest";

import { type Instant, pairingListSchema } from "@clarkcant/contracts";

import { createAutomationTools } from "../src/automation-tools.ts";
import { meshTexts } from "../src/mesh-texts.ts";
import { type NamedMachine, speaksOfAMachine } from "../src/mesh-words.ts";
import { noticeText } from "../src/notice-text.ts";
import { planToolDisclosure } from "../src/tool-disclosure.ts";
import { identityOf, pair } from "./live-nodes.ts";
import { allow, conversation, meshNodes } from "./mesh-nodes.ts";

/**
 * Letting another machine run work here is something the person says to Clark on this machine. Every refusal that waits
 * for it says so, and saying it reaches the tool that writes it down.
 */

const nodes = meshNodes();
afterEach(() => nodes.stopAll());

const machines: NamedMachine[] = [
  { nodeId: "node_home", label: "Máy bàn", here: true },
  { nodeId: "node_studio", label: "Mac Studio", here: false },
  { nodeId: "node_office", label: "Máy văn phòng", here: false },
];
const registered = ["find_project", "run_command", "run_on_machine", "allow_peer_tasks", "list_peers", "read_inbox"];
/** What a conversation that has only run commands so far is offered for these words. */
const offeredFor = async (text: string, known = machines): Promise<readonly string[]> => {
  const current = ["find_project", "run_command", "run_on_machine"];
  const plan = await planToolDisclosure({ mode: "progressive", registered, current, text, usedLastTurn: [], aboutMachine: speaksOfAMachine(text, known) });
  return plan.active ?? current;
};

describe("letting another machine run work here", () => {
  it.each([
    "Cho phép máy văn phòng chạy việc ở đây, trong thư mục Báo cáo",
    "cho phep Mac Studio chay viec o day",
    "Cho Mac Studio dùng thư mục Ảnh trên máy này",
    "Để máy ở nhà làm việc trong dự án clark ở đây nhé",
    "Đừng cho máy văn phòng chạy việc ở đây nữa",
    "Rút quyền của Mac Studio",
    "rut quyen cua mac studio",
    "Máy nào đang được phép chạy việc ở đây?",
    "Máy đã ghép làm được gì ở đây?",
    "Cho máy tính kia chạy việc trong thư mục Tài liệu",
    "Thiết bị kia được làm gì ở đây",
    "Let the Mac Studio run work here, in the Reports folder",
    "Allow my office PC to run tasks on this computer",
    "The laptop may use my Photos folder here",
    "Stop letting the studio work here",
    "Which computers may run work here?",
    "Give the paired computer access to the clark repo",
    "Don't let the office machine run anything here any more",
    "What are my other devices allowed to do here?",
  ])("is offered for: %s", async (text) => {
    expect(await offeredFor(text)).toContain("allow_peer_tasks");
  });

  it("is not offered for words about no machine, or on a node that is paired with none", async () => {
    for (const text of ["Chạy git log giúp mình", "Cho mình xem ảnh hôm qua", "Let me see the build log", "Viết báo cáo tháng này"]) {
      expect(await offeredFor(text), text).not.toContain("allow_peer_tasks");
    }
    expect(await offeredFor("Let the laptop run work here", machines.slice(0, 1))).not.toContain("allow_peer_tasks");
  });

  it("is what a refusal tells the person to say, and where, in words that reach the tool", async () => {
    const vi = meshTexts("vi").rejected("NOT_ALLOWED", "Mac Studio", false);
    expect(vi).toContain("Chủ của Mac Studio chưa cho phép máy này giao việc sang đó.");
    expect(vi).toContain("Trên Mac Studio, hãy bảo Clark cho phép máy này chạy việc ở đó, trong những thư mục nào.");
    const en = meshTexts("en").rejected("NOT_ALLOWED", "Mac Studio", false);
    expect(en).toContain("On Mac Studio, tell Clark to let this machine run work there, and in which folders.");
    for (const code of ["GRANT_REVOKED", "GRANT_EXPIRED"] as const) {
      expect(meshTexts("vi").rejected(code, "Mac Studio", false)).toContain("Trên Mac Studio, hãy bảo Clark");
      expect(meshTexts("en").rejected(code, "Mac Studio", false)).toContain("On Mac Studio, tell Clark");
    }
  });

  it("is what a notice another machine turned down says to do", () => {
    expect(noticeText("vi").peerTurnedDown.reasons.PEER_NOT_ALLOWED.next).toContain("hãy bảo Clark trên thiết bị đó cho phép máy này chạy việc ở đó");
    expect(noticeText("en").peerTurnedDown.reasons.PEER_NOT_ALLOWED.next).toContain("tell Clark on that device to let this machine run work there");
  });

  it("waits for both screens to confirm, and a machine that only this one confirmed is said to need the other", async () => {
    const home = await nodes.start("Máy bàn");
    const studio = await nodes.start("Mac Studio");
    await pair(home, studio, { advertise: true });
    studio.services.runtime.db.prepare("UPDATE peers SET trusted_at = NULL").run();
    const task = { conversationId: await conversation(home, "Việc xa"), goal: "Tóm tắt log", node: "Mac Studio", resources: [{ kind: "folder", path: studio.root, access: "write" }] };

    const refused = await home.ask("POST", "/mesh/tasks", task);
    expect(refused).toMatchObject({ status: 409, body: { code: "NODE_UNKNOWN" } });
    expect(refused.body["message"]).toContain("Mở Cài đặt, mục Thiết bị trên cả hai máy: xác nhận ở máy còn đang chờ, hoặc ghép lại.");
    expect(meshTexts("en").rejected("NODE_UNKNOWN", "Mac Studio", false)).toContain("Open Settings, Devices on both computers: confirm on the one still waiting, or pair them again.");
  }, 60_000);

  it("is on the screen of the machine that gave it, until it is withdrawn or the pairing ends", async () => {
    const home = await nodes.start("Máy bàn");
    const studio = await nodes.start("Mac Studio");
    await pair(home, studio, { advertise: true });
    const onHome = await conversation(home, "Ghép máy");
    const shown = async (): Promise<unknown> => pairingListSchema.parse((await home.ask("GET", "/peers")).body).peers[0]?.worksHere;

    expect(await shown()).toBeNull();
    await allow(home, onHome, studio, { folders: [{ path: home.root, access: "read" }] });
    expect(await shown()).toMatchObject({ places: [{ name: home.root, readOnly: true }], until: expect.stringMatching(/^\d{4}-/u) as string });
    await allow(home, onHome, studio, { stop: true });
    expect(await shown()).toBeNull();

    await allow(home, onHome, studio);
    expect(await shown()).toMatchObject({ places: [{ name: home.root, readOnly: false }] });
    expect((await home.ask("POST", `/peers/${identityOf(studio).nodeId}/revoke`, {})).status).toBe(200);
    expect(await shown()).toBeNull();
  }, 60_000);

  it("finds each machine by the name the person calls it", async () => {
    const home = await nodes.start("Máy bàn");
    const studio = await nodes.start("Mac Studio");
    const office = await nodes.start("Máy văn phòng");
    await pair(home, studio, { advertise: true });
    await pair(home, office, { advertise: true });

    const { db, identity } = home.services.runtime;
    const listPeers = createAutomationTools({
      db, nodeId: identity.nodeId, principalId: identity.ownerPrincipalId, ownerPrincipalId: identity.ownerPrincipalId,
      conversationId: await conversation(home, "Ghép máy"), now: () => new Date().toISOString() as Instant,
      newId: home.services.conductor.newId, ownedRoots: () => [home.root], kick: () => undefined,
    }).find((tool) => tool.name === "list_peers");
    const { text } = (await listPeers?.execute({} as never)) as { text: string };
    const listed = text.split("\n");
    expect(listed.find((line) => line.includes(identityOf(studio).nodeId))).toContain("“Mac Studio (");
    expect(listed.find((line) => line.includes(identityOf(office).nodeId))).toContain("“Máy văn phòng (");
  }, 60_000);
});
