import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";

import { afterEach, describe, expect, it } from "vitest";

import { digestSchema } from "@clarkcant/contracts";
import { managedBranchFor, managedWorktreePath } from "@clarkcant/project-work";
import { allRows, getPeer, getTask, listTaskArtifacts } from "@clarkcant/storage";

import { maskProtectedPng } from "../../../packs/browser-playwright/src/inspect-captures.ts";
import { blobPathForDigest } from "../src/blobs.ts";
import { png } from "./fixtures/selected-images.ts";
import { type LiveNode, identityOf, tokenFor } from "./live-nodes.ts";
import { type MeshNode, allow, answer, attach, meshNodes, networkBetween, questionOn, said, says, tasksOn, twoMachines, useTool, waitUntil } from "./mesh-nodes.ts";

/**
 * Screenshots taken on the machine with the browser, for a README on another of the person's machines.
 *
 * The pictures are masked where they were taken, by the decoder the owner's own review uses, which needs
 * Chromium's sandbox. They go as the files of a hand-over: the ones the person kept, shown to them first, by digest.
 */
const nodes = meshNodes();
const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
  await nodes.stopAll();
});

const SECTION = "## Demo\n\n![Overview](docs/demo/overview.png)\n![Dashboard](docs/demo/dashboard.png)\n";
const README = "# Tidebook\n\nTide tables for small harbours.\n";
/** The model on the machine with the checkout is a script: it adds the one section to what the README holds. */
const adds = { script: [{ callTools: [{ name: "write_project_file", params: { path: "README.md", contents: `${README}\n${SECTION}` } }], reply: "Added the pictures." }] };

const digestOf = (bytes: Uint8Array) => digestSchema.parse("sha256:" + createHash("sha256").update(bytes).digest("hex"));
const outbox = (node: LiveNode): string => allRows<{ document: string }>(node.services.runtime.db, "SELECT document FROM outbox").map((row) => row.document).join("\n");
const holds = (node: LiveNode, digest: string): boolean => blobPathForDigest({ dataDir: node.services.runtime.dataDir, digest }) !== undefined;
const read = (path: string): string => readFileSync(path, "utf8");
/** The project on the machine with the README, kept in Git as a project is. */
function project(gpu: MeshNode): void {
  writeFileSync(join(gpu.root, "README.md"), README);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], {
    cwd: gpu.root, windowsHide: true, stdio: "pipe",
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  git("init", "--initial-branch=main");
  git("add", ".");
  git("commit", "-m", "initial");
}
const draftOn = (gpu: MeshNode, taskId: string): string => managedWorktreePath(join(gpu.services.runtime.dataDir, "worktrees"), taskId, gpu.root);
/** Said once the run let go of the draft, which is after its answer left. */
const kept = (gpu: MeshNode, onGpu: string, taskId: string) =>
  waitUntil(() => said(gpu, onGpu).some((text) => text.includes(draftOn(gpu, taskId)) && text.includes("để lại bản sao")), "the place of the draft to be said");
const pulled = (requests: readonly { path: string }[], digest: string): number => requests.filter(({ path }) => path === `/peers/artifacts/${encodeURIComponent(digest)}`).length;

/** What the browser on `home` saw, masked there, and the pictures of it the person put in the conversation. */
async function captured(home: MeshNode, onHome: string) {
  const raw = png(200, 0, 64);
  const frame = { bytes: raw, digest: digestOf(raw), width: 64, height: 64, contentType: "image/png" } as unknown as Parameters<typeof maskProtectedPng>[0];
  const masked = await maskProtectedPng(frame, { line: { x: 20, y: 8, width: 24, height: 8 }, mask: { x: 16, y: 4, width: 32, height: 16 } }, new AbortController().signal);
  if (masked === undefined) throw new Error("the picture was not masked");
  const maskedBytes = Buffer.from(masked.bytes);
  return {
    raw: digestOf(raw), maskedBytes,
    overview: await attach(home, onHome, "overview.png", "image/png", png(90, 0, 64)),
    dashboard: await attach(home, onHome, "dashboard.png", "image/png", maskedBytes),
    spare: await attach(home, onHome, "spare.png", "image/png", png(30, 0, 64)),
  };
}

const work = (gpu: MeshNode) => ({ goal: "Add the pictures to the README.", folders: [{ path: gpu.root, access: "write" }], machine: "máy GPU" });
const chosen = (shots: { overview: { id: string }; dashboard: { id: string } }) => [
  { id: shots.overview.id, placeIn: "docs/demo/overview.png" }, { id: shots.dashboard.id, placeIn: "docs/demo/dashboard.png" },
];

async function handOver(home: MeshNode, gpu: MeshNode, onHome: string, shots: Parameters<typeof chosen>[0]): Promise<string> {
  const told = await useTool(home, onHome, says(home, onHome, "Đưa hai ảnh này vào README trên máy GPU"), "run_on_machine", { ...work(gpu), files: chosen(shots) });
  const taskId = /task_mesh_[0-9a-f]{40}/u.exec(told)?.[0] ?? "";
  expect(taskId, told).not.toBe("");
  return taskId;
}

/** The shade of one pixel of an 8-bit PNG the decoder wrote, whichever row filter and channels it used. */
function shade(bytes: Buffer, x: number, y: number): number {
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[bytes[25]!] ?? 0;
  const width = bytes.readUInt32BE(16);
  const parts: Buffer[] = [];
  for (let at = 8; at < bytes.length; at += bytes.readUInt32BE(at) + 12) {
    if (bytes.toString("latin1", at + 4, at + 8) === "IDAT") parts.push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)));
  }
  const data = inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  let above = Buffer.alloc(stride);
  for (let row = 0; ; row++) {
    const start = row * (stride + 1);
    const line = Buffer.from(data.subarray(start + 1, start + 1 + stride));
    for (let i = 0; i < stride; i++) {
      const a = i < channels ? 0 : line[i - channels]!;
      const b = above[i]!;
      const c = i < channels ? 0 : above[i - channels]!;
      const [pa, pb, pc] = [Math.abs(b - c), Math.abs(a - c), Math.abs(a + b - 2 * c)];
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      line[i] = (line[i]! + [0, a, b, (a + b) >> 1, paeth][data[start]!]!) & 255;
    }
    if (row === y) return line[x * channels]!;
    above = line;
  }
}

describe("screenshots taken on one machine for a README on another", { timeout: 90_000 }, () => {
  it("are masked where they were taken, and only the ones the person kept travel", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: adds });
    await allow(gpu, onGpu, home);
    project(gpu);
    const shots = await captured(home, onHome);
    // The hidden part is gone from the picture itself, and the rest of it is as it was.
    expect([shade(png(200, 0, 64), 20, 10), shade(shots.maskedBytes, 20, 10), shade(shots.maskedBytes, 20, 40)]).toEqual([200, 0, 200]);

    const taskId = await handOver(home, gpu, onHome, shots);
    const { asks } = questionOn(home, taskId);
    expect(asks).toContain("overview.png");
    expect(asks).toContain("dashboard.png");
    expect(asks).not.toContain("spare.png");
    expect(outbox(home)).not.toContain(shots.dashboard.digest);
    expect(tasksOn(gpu)).toEqual([]);

    expect((await answer(home, taskId, "granted")).status).toBe(200);
    await waitUntil(() => getTask(home.services.runtime.db, taskId)?.state === "succeeded", "the README to be done there");
    await kept(gpu, onGpu, taskId);
    const draft = draftOn(gpu, taskId);
    expect(read(join(draft, "README.md")).match(/^## Demo$/gmu)).toHaveLength(1);
    expect(readdirSync(join(draft, "docs/demo")).sort()).toEqual(["dashboard.png", "overview.png"]);
    expect(readFileSync(join(draft, "docs/demo/dashboard.png")).equals(shots.maskedBytes)).toBe(true);
    // The unmasked frame was never a file anywhere, and that machine can neither find nor ask for the picture left out.
    for (const digest of [shots.raw, shots.spare.digest]) {
      expect(outbox(home)).not.toContain(digest);
      expect(holds(gpu, digest)).toBe(false);
      const asked = await fetch(`${home.base}/peers/artifacts/${encodeURIComponent(digest)}`, { headers: { authorization: `Bearer ${tokenFor(gpu, home)}` } });
      expect(asked.status).toBe(404);
    }
    expect(holds(home, shots.raw)).toBe(false);
  });

  it("stop at a draft there: the README itself is untouched, and both machines say what the draft is", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { home: { language: "en" }, other: adds });
    await allow(gpu, onGpu, home);
    project(gpu);
    // What the person was writing there and has not committed is neither taken nor lost.
    writeFileSync(join(gpu.root, "README.md"), `${README}\nStill writing this.\n`);
    const shots = await captured(home, onHome);
    const taskId = await handOver(home, gpu, onHome, shots);
    expect((await answer(home, taskId, "granted")).status).toBe(200);
    await waitUntil(() => getTask(home.services.runtime.db, taskId)?.state === "succeeded", "the draft to be done there");

    expect(read(join(gpu.root, "README.md"))).toBe(`${README}\nStill writing this.\n`);
    expect(existsSync(join(gpu.root, "docs"))).toBe(false);
    const branch = managedBranchFor(taskId);
    const here = said(home, onHome).at(-1)!;
    expect(here).toContain(`This is a draft and is not applied: the original README.md is unchanged, and the edit is in a separate checkout on branch ${branch}. It was not previewed at 390 and 1280 px and has no one-time Undo.`);
    await kept(gpu, onGpu, taskId);
    expect(said(gpu, onGpu).join("\n")).toContain(`Đây là bản nháp, chưa áp dụng: README.md gốc vẫn giữ nguyên, phần sửa nằm trong một bản sao riêng ở nhánh ${branch}.`);
  });

  it("stop at a draft also when a worker does it on the machine the person is at", async () => {
    const { home, onHome } = await twoMachines(nodes, { home: adds });
    project(home);
    const shots = await captured(home, onHome);
    const asked = says(home, onHome, "Thêm hai ảnh này vào README");
    const request = { goal: work(home).goal, folders: work(home).folders, files: chosen(shots) };
    expect(await useTool(home, onHome, asked, "run_on_machine", { ...request, goal: "Add the pictures to the page." })).toContain("Nothing was started");
    expect(tasksOn(home)).toEqual([]);
    const told = await useTool(home, onHome, asked, "run_on_machine", request);
    const taskId = /task_mesh_[0-9a-f]{40}/u.exec(told)?.[0] ?? "";
    await waitUntil(() => getTask(home.services.runtime.db, taskId)?.state === "succeeded", "the draft to be done");
    await kept(home, onHome, taskId);
    expect(read(join(home.root, "README.md"))).toBe(README);
    expect(existsSync(join(home.root, "docs"))).toBe(false);
    expect(read(join(draftOn(home, taskId), "README.md")).match(/^## Demo$/gmu)).toHaveLength(1);
    expect(said(home, onHome).join("\n")).toContain("Đây là bản nháp, chưa áp dụng");
  });

  it("change nothing in a folder Git does not keep, and say so", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: adds });
    await allow(gpu, onGpu, home);
    writeFileSync(join(gpu.root, "README.md"), README);
    const shots = await captured(home, onHome);
    const taskId = await handOver(home, gpu, onHome, shots);
    expect((await answer(home, taskId, "granted")).status).toBe(200);
    await waitUntil(() => getTask(home.services.runtime.db, taskId)?.state === "failed", "the work there to be refused");
    expect(gpu.runs()).toBe(0);
    expect(readdirSync(gpu.root)).toEqual(["README.md"]);
    expect(read(join(gpu.root, "README.md"))).toBe(README);
    expect(said(home, onHome).at(-1)).toContain("Git could not make one of that folder. Nothing in the project was changed.");
    expect(said(gpu, onGpu).at(-1)).toContain("Git không tạo được bản sao từ thư mục đó. Dự án chưa có gì thay đổi.");
  });

  it("are not applied again when the answer got lost: the earlier work is asked about first", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: adds });
    await allow(gpu, onGpu, home);
    project(gpu);
    const shots = await captured(home, onHome);
    const there = await networkBetween(home, gpu, (request) => (request.body.toString("utf8").includes('"kind":"delegate"') ? "drop" : undefined));
    const back = await networkBetween(gpu, home, () => undefined);
    closing.push(there.close, back.close);
    const delivery = home.services.peerDelivery!;
    home.services.peerDelivery = { kick: () => undefined, stop: () => delivery.stop() };
    const taskId = await handOver(home, gpu, onHome, shots);
    // It takes the work, and nothing it says about it is sent from here on.
    const deaf = gpu.services.peerDelivery!;
    gpu.services.peerDelivery = { kick: () => undefined, stop: () => deaf.stop() };
    expect((await answer(home, taskId, "granted")).status).toBe(200);
    await waitUntil(() => {
      if (getTask(home.services.runtime.db, taskId)?.state === "uncertain") return true;
      home.services.runtime.db.prepare("UPDATE outbox SET attempts = 11, next_attempt_at = NULL WHERE acknowledged_at IS NULL AND dead_lettered_at IS NULL").run();
      delivery.kick();
      return false;
    }, "this machine to stop trying");
    await waitUntil(() => tasksOn(gpu)[0]?.state === "succeeded", "the README to be done there");
    await kept(gpu, onGpu, taskId);

    // The owner of that checkout goes on writing while nobody here knows how the draft ended.
    const edited = `${README}\nTides are in local time.\n`;
    writeFileSync(join(gpu.root, "README.md"), edited);
    const again = await home.ask("POST", "/mesh/tasks", {
      conversationId: onHome, goal: work(gpu).goal, node: "máy GPU", resources: [{ kind: "folder", path: gpu.root, access: "write" }],
      inputs: [
        { artifactId: shots.overview.id, digest: shots.overview.digest, placeIn: "docs/demo/overview.png" },
        { artifactId: shots.dashboard.id, digest: shots.dashboard.digest, placeIn: "docs/demo/dashboard.png" },
      ],
    });
    expect(again).toMatchObject({ status: 409, body: { code: "EARLIER_RUN_UNSETTLED", taskId } });
    expect(await home.ask("POST", `/mesh/tasks/${taskId}/reconcile`)).toMatchObject({ status: 200, body: { settled: "succeeded" } });

    expect(gpu.runs()).toBe(1);
    expect(tasksOn(gpu)).toHaveLength(1);
    expect(read(join(gpu.root, "README.md"))).toBe(edited);
    expect([shots.overview, shots.dashboard].map(({ digest }) => pulled(back.seen, digest))).toEqual([1, 1]);
  });

  it.each([
    // Told that the pairing ended, the machine with the README stops there and then, and asks for nothing more.
    ["here", 0, async (home: MeshNode, gpu: MeshNode) => {
      const ended = await home.ask("POST", `/peers/${identityOf(gpu).nodeId}/revoke`);
      await waitUntil(() => typeof getPeer(gpu.services.runtime.db, identityOf(home).nodeId)?.revokedAt === "string", "the other machine to hear of it");
      return ended;
    }],
    // One that cannot be told goes on asking, and is refused.
    ["here, out of reach of the other machine,", 1, (home: MeshNode, gpu: MeshNode) => {
      home.services.runtime.db.prepare("UPDATE peers SET endpoint = 'http://127.0.0.1:9' WHERE peer_node_id = ?").run(identityOf(gpu).nodeId);
      return home.ask("POST", `/peers/${identityOf(gpu).nodeId}/revoke`);
    }],
    ["on the machine with the README", 0, (home: MeshNode, gpu: MeshNode) => gpu.ask("POST", `/peers/${identityOf(home).nodeId}/revoke`)],
  ] as const)("stop at the next picture when sharing is ended %s half way, and the README stays as it was", async (where, refused, end) => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: adds });
    await allow(gpu, onGpu, home);
    project(gpu);
    const shots = await captured(home, onHome);
    const asGpu = tokenFor(gpu, home);
    let ended = false;
    const network = await networkBetween(gpu, home, async (request) => {
      if (ended || pulled([request], shots.overview.digest) === 0) return;
      ended = true;
      expect((await end(home, gpu)).status).toBe(200);
    });
    closing.push(network.close);
    const taskId = await handOver(home, gpu, onHome, shots);
    expect((await answer(home, taskId, "granted")).status).toBe(200);
    await waitUntil(() => ended && ["failed", "cancelled"].includes(tasksOn(gpu)[0]?.state ?? ""), "the work there to end");

    expect(holds(gpu, shots.dashboard.digest)).toBe(false);
    expect(listTaskArtifacts(gpu.services.runtime.db, taskId, "received").find(({ name }) => name === "dashboard.png")?.state).not.toBe("received");
    expect(gpu.runs()).toBe(0);
    expect(read(join(gpu.root, "README.md"))).toBe(README);
    expect(existsSync(join(gpu.root, "docs"))).toBe(false);
    expect([shots.overview, shots.dashboard].map(({ digest }) => pulled(network.seen, digest))).toEqual([1, refused]);
    if (where.startsWith("here")) {
      const asked = await fetch(`${home.base}/peers/artifacts/${encodeURIComponent(shots.dashboard.digest)}`, { headers: { authorization: `Bearer ${asGpu}` } });
      expect(asked.status).toBe(401);
    }
    if (refused === 1) expect(said(gpu, onGpu).at(-1)).toContain("dashboard.png");
  });
});
