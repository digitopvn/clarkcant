import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { allRows, getGrant, getTask, getTaskRoute, listTaskArtifacts } from "@clarkcant/storage";

import { blobPathForDigest } from "../src/blobs.ts";
import { png } from "./fixtures/selected-images.ts";
import { type LiveNode, call, identityOf, tokenFor } from "./live-nodes.ts";
import { type MeshNode, allow, answer, attach, meshNodes, networkBetween, questionOn, said, says, setCost, tasksOn, twoMachines, useTool, waitUntil } from "./mesh-nodes.ts";

const nodes = meshNodes();
const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
  await nodes.stopAll();
});

const taskIn = (text: string): string => /task_mesh_[0-9a-f]{40}/u.exec(text)?.[0] ?? "";
const work = (gpu: MeshNode) => ({ goal: "Put the picture in the project.", folders: [{ path: gpu.root, access: "write" }], machine: "máy GPU" });
const sentFrom = (node: LiveNode): string => allRows<{ document: string }>(node.services.runtime.db, "SELECT document FROM outbox").map((row) => row.document).join("\n");
const settled = (home: LiveNode, taskId: string, state: string): Promise<void> =>
  waitUntil(() => getTask(home.services.runtime.db, taskId)?.state === state, `the task to be ${state}`);

describe("files sent along with work on another machine", { timeout: 60_000 }, () => {
  it("shows the person which files would go, sends nothing until they agree, and sends exactly those", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    const redacted = await attach(home, onHome, "man-hinh-da-che.png", "image/png", png(40));
    const raw = await attach(home, onHome, "man-hinh-goc.png", "image/png", png(200));

    const told = await useTool(home, onHome, says(home, onHome, "Gửi ảnh đã che sang máy GPU rồi đặt vào dự án"), "run_on_machine", {
      ...work(gpu),
      files: [{ id: redacted.id, placeIn: "docs/screen.png" }],
    });
    const taskId = taskIn(told);
    expect(told).toContain("Chưa có gì được gửi đi");
    expect(questionOn(home, taskId)).toMatchObject({ effect: "external-write", asks: expect.stringContaining("Gửi sang Máy GPU: man-hinh-da-che.png") });
    expect(sentFrom(home)).not.toContain("delegate");
    // Not even the digest is known to that machine yet, and it may not fetch it.
    const bytes = (digest: string) => call(gpu, "", { method: "GET" }).then(() => fetch(`${home.base}/peers/artifacts/${encodeURIComponent(digest)}`, { headers: { authorization: `Bearer ${tokenFor(gpu, home)}` } }));
    expect((await bytes(redacted.digest)).status).toBe(404);

    expect((await answer(home, taskId, "granted")).status).toBe(200);
    await settled(home, taskId, "succeeded");
    expect(readFileSync(join(gpu.root, "docs/screen.png")).equals(png(40))).toBe(true);
    expect((await home.ask("GET", `/mesh/tasks/${taskId}`)).body).toMatchObject({
      files: [{ name: "man-hinh-da-che.png", direction: "sent", digest: redacted.digest, originNodeId: identityOf(home).nodeId }],
    });
    // On the machine that ran it the file is a copy, and it says whose.
    expect((await gpu.ask("GET", `/mesh/tasks/${taskId}`)).body).toMatchObject({
      files: [{ name: "man-hinh-da-che.png", state: "received", digest: redacted.digest, originNodeId: identityOf(home).nodeId }],
      handedOverBy: { nodeId: identityOf(home).nodeId },
    });

    // The original picture never left, and that machine cannot ask for it by its digest either.
    expect((await bytes(raw.digest)).status).toBe(404);
    expect(sentFrom(home)).not.toContain(raw.digest);
    expect(blobPathForDigest({ dataDir: gpu.services.runtime.dataDir, digest: raw.digest })).toBeUndefined();
  });

  it("sends nothing when the person says no", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    const file = await attach(home, onHome, "notes.md", "text/markdown", Buffer.from("meeting notes\n"));
    const taskId = taskIn(await useTool(home, onHome, says(home, onHome, "chạy trên máy GPU với tệp này"), "run_on_machine", { ...work(gpu), files: [{ id: file.id }] }));
    expect((await answer(home, taskId, "denied")).status).toBe(200);
    expect(["cancelled", "failed"]).toContain(getTask(home.services.runtime.db, taskId)?.state);
    expect(sentFrom(home)).not.toContain(file.digest);
    expect(tasksOn(gpu)).toEqual([]);
  });

  it("keeps the files here when the person said so, whichever machine is named, and lets work without them go", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    const file = await attach(home, onHome, "main.ts", "text/plain", Buffer.from("export const x = 1;\n"));
    says(home, onHome, "Đừng gửi mã nguồn ra khỏi máy này nhé");

    const refused = await useTool(home, onHome, says(home, onHome, "Chạy trên máy GPU với tệp main.ts"), "run_on_machine", { ...work(gpu), files: [{ id: file.id }] });
    expect(refused).toContain("Nothing was started");
    expect(refused).toMatch(/ở lại máy này|không rời|giữ/u);
    // The screen is held to it as well, and so is source pasted into the request.
    const direct = await home.ask("POST", "/mesh/tasks", { conversationId: onHome, goal: "Use it.", node: "máy GPU", resources: [{ kind: "folder", path: gpu.root, access: "write" }], inputs: [{ artifactId: file.id, digest: file.digest }] });
    expect(direct).toMatchObject({ status: 409, body: { code: "DATA_KEPT_HERE" } });
    const pasted = await home.ask("POST", "/mesh/tasks", { conversationId: onHome, goal: "Explain:\n```ts\nexport const x = 1;\n```", node: "máy GPU", resources: [{ kind: "folder", path: gpu.root, access: "read" }] });
    expect(pasted).toMatchObject({ status: 409, body: { code: "DATA_KEPT_HERE" } });
    expect(tasksOn(gpu)).toEqual([]);

    // Work that sends none of it may still run beside its own data.
    const fine = taskIn(await useTool(home, onHome, says(home, onHome, "Chạy trên máy GPU, tóm tắt log ở đó"), "run_on_machine", { ...work(gpu), goal: "Summarise the logs there." }));
    await settled(home, fine, "succeeded");
    expect(sentFrom(home)).not.toContain(file.digest);
  });

  it("does not send a file that changed after the person chose it, or one more sensitive than may leave", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    const file = await attach(home, onHome, "plan.md", "text/markdown", Buffer.from("plan one\n"));
    const secret = await attach(home, onHome, "khach-hang.md", "text/markdown", Buffer.from("Lan, lan.nguyen@example.com, 0912 345 678\n"));
    const ask = (inputs: unknown[]) => home.ask("POST", "/mesh/tasks", { conversationId: onHome, goal: "Use it.", node: "máy GPU", resources: [{ kind: "folder", path: gpu.root, access: "write" }], inputs });

    expect(await ask([{ artifactId: file.id, digest: `sha256:${"0".repeat(64)}` }])).toMatchObject({ status: 409, body: { code: "ARTIFACT_CHANGED" } });
    expect(await ask([{ artifactId: secret.id, digest: secret.digest }])).toMatchObject({ status: 409, body: { code: "DATA_CLASS" } });
    // The bytes on disk are not what the record says: it is the bytes that count.
    const blob = blobPathForDigest({ dataDir: home.services.runtime.dataDir, digest: file.digest })!;
    writeFileSync(blob, "plan two\n");
    expect(await ask([{ artifactId: file.id, digest: file.digest }])).toMatchObject({ status: 409, body: { code: "ARTIFACT_CHANGED" } });
    expect(tasksOn(gpu)).toEqual([]);
  });

  it("reads all of a long text for a password or key before it is sent, and says what it found", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    // Built here, so that no key-shaped text stands in the repository.
    const key = "sk-ant-" + "api03-" + "A1b2C3d4".repeat(10);
    const plain = "an ordinary line of the log\n".repeat(30_000);
    expect(plain.length).toBeGreaterThan(3 * 256 * 1024);
    const long = await attach(home, onHome, "run.log", "text/plain", Buffer.from(plain));
    const keyed = await attach(home, onHome, "deploy.log", "text/plain", Buffer.from(`${plain}${key}\n`));
    const ask = (file: { id: string; digest: string }) => home.ask("POST", "/mesh/tasks", { conversationId: onHome, goal: "Use it.", node: "máy GPU", resources: [{ kind: "folder", path: gpu.root, access: "write" }], inputs: [{ artifactId: file.id, digest: file.digest }] });

    const refused = await ask(keyed);
    expect(refused).toMatchObject({ status: 409, body: { code: "DATA_CLASS" } });
    expect(JSON.stringify(refused.body)).toContain("có vẻ chứa mật khẩu hoặc khóa nên chưa được gửi sang máy khác");
    expect(JSON.stringify(refused.body)).not.toContain(key);
    expect(tasksOn(gpu)).toEqual([]);
    expect((await ask(long)).status).toBe(201);
  });

  it("does not run there when what arrived is not, byte for byte, what was approved", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    const file = await attach(home, onHome, "plan.md", "text/markdown", Buffer.from("plan one\n"));
    const network = await networkBetween(gpu, home, (request, reply) => {
      // Another copy of the same length, as a disk or a machine in between might hand out.
      if (request.path.startsWith("/peers/artifacts/")) reply.body.write("PLAN");
    });
    closing.push(network.close);
    const placed = await home.ask("POST", "/mesh/tasks", { conversationId: onHome, goal: "Use it.", node: "máy GPU", resources: [{ kind: "folder", path: gpu.root, access: "write" }], inputs: [{ artifactId: file.id, digest: file.digest, placeIn: "plan.md" }] });
    expect(placed.status).toBe(201);
    const taskId = String(placed.body["taskId"]);
    await settled(home, taskId, "failed");
    expect(tasksOn(gpu)).toMatchObject([{ taskId, state: "failed" }]);
    expect(existsSync(join(gpu.root, "plan.md"))).toBe(false);
    expect(existsSync(join(gpu.root, "result.md"))).toBe(false);
    expect(said(home, onHome).at(-1)).toContain("không còn đúng bản đã được duyệt");
    expect(said(gpu, onGpu).at(-1)).toContain("plan.md");
  });

  it("stops at the next file when the permission is withdrawn halfway, and the task never runs", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    const first = await attach(home, onHome, "one.png", "image/png", png(10));
    const second = await attach(home, onHome, "two.png", "image/png", png(90));
    let taskId = "";
    const network = await networkBetween(gpu, home, async (request) => {
      // The person stops the work once the first file is over there.
      if (request.path.includes(encodeURIComponent(first.digest))) expect((await home.ask("POST", `/tasks/${taskId}/cancel`, {})).status).toBe(200);
    });
    closing.push(network.close);
    const delivery = home.services.peerDelivery!;
    home.services.peerDelivery = { kick: () => undefined, stop: () => delivery.stop() };
    const placed = await home.ask("POST", "/mesh/tasks", {
      conversationId: onHome, goal: "Use both.", node: "máy GPU", resources: [{ kind: "folder", path: gpu.root, access: "write" }],
      inputs: [{ artifactId: first.id, digest: first.digest, placeIn: "one.png" }, { artifactId: second.id, digest: second.digest, placeIn: "two.png" }],
    });
    taskId = String(placed.body["taskId"]);
    delivery.kick();

    await waitUntil(() => tasksOn(gpu)[0]?.state === "failed" || tasksOn(gpu)[0]?.state === "cancelled", "the task there to end");
    const grantId = getTaskRoute(home.services.runtime.db, taskId)?.grantId ?? "";
    expect(getGrant(home.services.runtime.db, grantId)?.revokedAt).toBeDefined();
    expect(listTaskArtifacts(gpu.services.runtime.db, taskId, "received").find((file) => file.name === "two.png")?.state).not.toBe("received");
    expect(blobPathForDigest({ dataDir: gpu.services.runtime.dataDir, digest: second.digest })).toBeUndefined();
    expect((await fetch(`${home.base}/peers/artifacts/${encodeURIComponent(second.digest)}`, { headers: { authorization: `Bearer ${tokenFor(gpu, home)}` } })).status).toBe(403);
    // Neither picture reached the project, and nothing was run on it.
    for (const name of ["one.png", "two.png", "result.md"]) expect(existsSync(join(gpu.root, name))).toBe(false);
  });
});

describe("terms the person has not seen", { timeout: 60_000 }, () => {
  it("asks before it costs more than running it here, and again when the cost rises after they agreed", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { cost: "metered" } });
    await allow(gpu, onGpu, home);
    const placed = await home.ask("POST", "/mesh/tasks", { conversationId: onHome, goal: "Train it.", node: "máy GPU", resources: [{ kind: "folder", path: gpu.root, access: "write" }] });
    expect(placed).toMatchObject({ status: 202, body: { outcome: "asked", decision: { cost: "metered" } } });
    const taskId = String(placed.body["taskId"]);
    const asked = questionOn(home, taskId);
    expect(asked).toMatchObject({ effect: "financial", asks: "Chạy trên Máy GPU: Train it. Máy GPU dùng dịch vụ có tính phí." });
    expect(sentFrom(home)).not.toContain("delegate");

    // By the time they answer, nobody there can say what it costs: that is another question.
    setCost(gpu.services, "unknown");
    expect((await answer(home, taskId, "granted")).status).toBe(200);
    const again = questionOn(home, taskId);
    expect(again.digest).not.toBe(asked.digest);
    expect(again.asks).toContain("Chưa biết chạy trên Máy GPU có tốn phí hay không");
    expect(said(home, onHome).at(-1)).toContain("vừa thay đổi so với điều bạn đã đồng ý");
    expect(sentFrom(home)).not.toContain("delegate");
    // The first answer is spent: it cannot be given again for the new terms.
    expect((await home.ask("POST", `/tasks/${taskId}/approvals/${again.approvalId}/decide`, { decision: "granted", digest: asked.digest })).status).toBe(409);

    expect((await answer(home, taskId, "granted")).status).toBe(200);
    await settled(home, taskId, "succeeded");
    expect(tasksOn(gpu)).toHaveLength(1);
  });

  it("does not ask when the person already accepted the cost in the request", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { cost: "metered" } });
    await allow(gpu, onGpu, home);
    const placed = await home.ask("POST", "/mesh/tasks", { conversationId: onHome, goal: "Train it.", node: "máy GPU", acceptedCost: "metered", resources: [{ kind: "folder", path: gpu.root, access: "write" }] });
    expect(placed).toMatchObject({ status: 201, body: { outcome: "started" } });
    await settled(home, String(placed.body["taskId"]), "succeeded");
  });
});
