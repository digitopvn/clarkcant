import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { bootRuntime, type Runtime } from "@clarkcant/runtime";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { runCli } from "../src/index.ts";

let dir: string;
let data: string;
let node: Runtime | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clark-cli-backup-"));
  data = join(dir, "data");
  node = bootRuntime({ dataDir: data, label: "my clark" });
});

afterEach(async () => {
  stop();
  await removeTestDirectory(dir);
});

function stop(): void {
  node?.close();
  node = undefined;
}

async function clarkcant(argv: string[], environment: Record<string, string> = { LANG: "en_US.UTF-8" }, where: { checkout?: string; inDocker?: boolean } = {}) {
  let out = "";
  let err = "";
  const status = await runCli(argv, {
    env: { CLARKCANT_DATA_DIR: data, ...environment },
    stdout: (text) => (out += text),
    stderr: (text) => (err += text),
    fetch: () => Promise.reject(new Error("backup asked a node")),
    ...where,
  });
  return { status, out, err };
}

const only = (): string => readdirSync(join(data, "backups"))[0] ?? "";

describe("clarkcant backup", () => {
  it("names the keys file of the checkout it runs from, from whichever folder it is run", async () => {
    const checkout = join(dir, "source");
    mkdirSync(checkout);
    expect((await clarkcant(["backup"], { LANG: "en_US.UTF-8" }, { checkout })).err).toBe("");
    writeFileSync(join(checkout, ".env"), "");
    expect((await clarkcant(["backup"], { LANG: "en_US.UTF-8" }, { checkout })).err).toContain(join(checkout, ".env"));
    expect((await clarkcant(["backup"])).err).toBe("");
  });

  it("copies a running node, checks the copy, and puts it back once the node is stopped", async () => {
    const made = await clarkcant(["backup"]);
    expect(made).toMatchObject({ status: 0, err: "" });
    expect(made.out).toContain(join(data, "backups", only()));
    expect(made.out).toContain(`stop Clark and run: clarkcant backup restore ${only()}`);
    const name = only();

    expect(await clarkcant(["backup", "check", name])).toMatchObject({ status: 0, out: expect.stringContaining("is complete and can be put back") });
    expect(await clarkcant(["backup", "check", name])).toMatchObject({ status: 0 });
    expect((await clarkcant(["backup", "list"])).out).toMatch(new RegExp(`^${name}  .+  [\\d,.]+ [KM]B  database version \\d+\\n$`));

    const running = await clarkcant(["backup", "restore", name]);
    expect(running).toMatchObject({ status: 1, out: "" });
    expect(running.err).toContain("Clark is still running");
    expect(running.err).toContain("Nothing was changed");

    stop();
    const identity = readFileSync(join(data, "identity.json"), "utf8");
    rmSync(join(data, "identity.json"));
    const back = await clarkcant(["backup", "restore", name]);
    expect(back).toMatchObject({ status: 0, err: "" });
    expect(back.out).toContain("What was there before is kept in");
    expect(readFileSync(join(data, "identity.json"), "utf8")).toBe(identity);
    node = bootRuntime({ dataDir: data, label: "my clark" });
    expect(node.identity.nodeId).toBe((JSON.parse(identity) as { nodeId: string }).nodeId);
  });

  it("speaks Vietnamese on a computer that does, and names the command the way it was run", async () => {
    const vi = { LANG: "vi_VN.UTF-8", npm_lifecycle_event: "clarkcant" };
    const made = await clarkcant(["backup", "--data-dir", data], vi);
    expect(made.out).toContain("Đã sao lưu vào");
    expect(made.out).toContain(`tắt Clark rồi chạy: pnpm clarkcant backup restore ${only()} --data-dir ${data}`);
    expect((await clarkcant(["backup", "restore", only()], vi)).err).toContain("Clark vẫn đang chạy");
    expect((await clarkcant(["backup", "restore", "hôm-qua"], vi)).err).toContain("không phải bản sao lưu");
  });

  it("names commands that work from outside the container it runs in", async () => {
    const { out } = await clarkcant(["backup"], { LANG: "en_US.UTF-8" }, { inDocker: true });
    // Of a container that is stopped, and a copy that is not thrown away with the container that made it.
    expect(out).toContain(`docker compose run --rm --entrypoint clarkcant clarkcant backup restore ${only()}`);
    expect(out).toContain("docker compose cp clarkcant:/data/backups <folder>");
    stop();
    const back = await clarkcant(["backup", "restore", only()], { LANG: "en_US.UTF-8" }, { inDocker: true });
    expect(back.out).toContain("docker compose exec clarkcant clarkcant web code");
  });

  it("puts the copy in the folder that was named, and answers programs in JSON", async () => {
    const { status, out } = await clarkcant(["backup", "--to", join(dir, "usb"), "--json"]);
    expect(status).toBe(0);
    const { folder, name } = JSON.parse(out) as { folder: string; name: string };
    expect(folder).toBe(join(dir, "usb", name));
    expect(existsSync(join(data, "backups"))).toBe(false);
    writeFileSync(join(folder, "backup.sqlite"), "cut short");
    const checked = await clarkcant(["backup", "check", folder]);
    expect(checked).toMatchObject({ status: 1, err: expect.stringContaining("damaged or incomplete") });
  });

  it("says so when a copy does not hold everything, also when it is checked and put back", async () => {
    await clarkcant(["backup"]);
    const path = join(data, "backups", only(), "manifest.json");
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")) as object, unread: ["worktrees/task_1/pgdata"] }));
    const checked = await clarkcant(["backup", "check", only()]);
    expect(checked).toMatchObject({ status: 0, err: expect.stringContaining("worktrees/task_1/pgdata") });
    expect(checked.out).not.toContain("complete");
    stop();
    expect(await clarkcant(["backup", "restore", only()])).toMatchObject({ status: 0, err: expect.stringContaining("worktrees/task_1/pgdata") });
  });

  it.each([
    [["backup", "now"]], [["backup", "restore"]], [["backup", "check"]], [["backup", "list", "all"]],
    [["backup", "restore", "one", "two"]], [["backup", "restore", "one", "--to", "elsewhere"]],
  ])("says what the commands are for %j, and does nothing", async (argv) => {
    expect(await clarkcant(argv)).toMatchObject({ status: 1, out: "", err: expect.stringContaining("backup has four commands") });
    expect(existsSync(join(data, "backups"))).toBe(false);
  });

  it.skipIf(process.platform === "win32")("prints the names a package service chose without letting them act on the terminal", async () => {
    const held = join(data, "services", "pkg", "facet");
    mkdirSync(held, { recursive: true });
    execFileSync("mkfifo", [join(held, "\u001b[2Jgone\nBacked up")]);

    const made = await clarkcant(["backup"]);

    expect(made.err).toContain("not in the copy:\n  services/pkg/facet/\uFFFD[2Jgone\uFFFDBacked up");
    expect(made.err).not.toContain("\u001b");
  });

  it("refuses a folder a script left empty, instead of taking another one", async () => {
    for (const flag of ["--data-dir", "--to"]) {
      expect(await clarkcant(["backup", flag, ""])).toMatchObject({ status: 1, out: "", err: expect.stringContaining(`${flag} needs a value`) });
    }
    expect(existsSync(join(data, "backups"))).toBe(false);
  });

  it("says where it looked when there is no data there", async () => {
    const { status, err } = await clarkcant(["backup", "--data-dir", join(dir, "nothing")]);
    expect(status).toBe(1);
    expect(err).toContain(`there is no data of Clark in ${join(dir, "nothing")}`);
    expect(err).toContain("--data-dir");
  });
});

describe("clarkcant status --private", () => {
  it.skipIf(process.platform === "win32")("closes the data folder to the computer's other accounts while the node runs, and asks no node", async () => {
    chmodSync(data, 0o755);
    const closed = await clarkcant(["status", "--private"]);
    expect(closed).toEqual({ status: 0, err: "", out: `Only your account can open ${data} now. The other accounts on this computer cannot.\n` });
    expect(statSync(data).mode & 0o777).toBe(0o700);
    expect(JSON.parse((await clarkcant(["status", "--private", "--json"])).out)).toEqual({ dataDir: data, private: true });
    expect((await clarkcant(["status", "--private"], { LANG: "vi_VN.UTF-8" })).out).toContain("Giờ chỉ tài khoản của bạn mở được");
  });

  it("leaves a folder that is not a node's alone", async () => {
    const elsewhere = await clarkcant(["status", "--private", "--data-dir", dir]);
    expect(elsewhere).toMatchObject({ status: 1, out: "" });
    expect(elsewhere.err).toContain(`there is no data of Clark in ${dir}`);
  });

  it.runIf(process.platform === "win32")("says where this is set on Windows, and claims nothing", async () => {
    const answer = await clarkcant(["status", "--private"]);
    expect(answer).toMatchObject({ status: 1, out: "" });
    expect(answer.err).toContain("Nothing was changed");
  });
});

describe("the data folder nobody named", () => {
  let checkout: string;
  let home: string;

  beforeEach(() => {
    checkout = join(dir, "checkout");
    home = join(dir, "home");
    mkdirSync(home, { recursive: true });
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const nodeIn = (folder: string): void => bootRuntime({ dataDir: folder, label: "another clark" }).close();
  const unnamed = async (argv: string[], environment: Record<string, string> = {}) =>
    await clarkcant(argv, { LANG: "en_US.UTF-8", CLARKCANT_DATA_DIR: "", ...environment }, { checkout });

  it("is the one there is, and the way back names it", async () => {
    nodeIn(join(checkout, ".data"));
    const { status, out } = await unnamed(["backup"]);
    expect(status).toBe(0);
    expect(out).toContain(join(checkout, ".data", "backups"));
    expect(out).toContain(`--data-dir ${join(checkout, ".data")}`);
  });

  it("is still that one when the file that says who the node is was damaged, which is why a copy is put back", async () => {
    nodeIn(join(checkout, ".data"));
    const { folder } = JSON.parse((await unnamed(["backup", "--json"])).out) as { folder: string };
    writeFileSync(join(checkout, ".data", "identity.json"), "{ cut sh");
    expect(await unnamed(["backup", "restore", folder])).toMatchObject({ status: 0 });
    expect(JSON.parse(readFileSync(join(checkout, ".data", "identity.json"), "utf8"))).toHaveProperty("nodeId");
    expect(existsSync(join(home, ".clarkcant"))).toBe(false);
  });

  it.each([["backup"], ["restore"]])("is asked for when there are two, so %s never takes the wrong one", async (action) => {
    nodeIn(join(checkout, ".data"));
    nodeIn(join(home, ".clarkcant"));
    const { status, err } = await unnamed(action === "backup" ? ["backup"] : ["backup", "restore", "2026-12-24T13-30-05Z"]);
    expect(status).toBe(1);
    expect(err).toContain(join(checkout, ".data"));
    expect(err).toContain(join(home, ".clarkcant"));
    expect(err).toContain("--data-dir");
    expect(existsSync(join(home, ".clarkcant", "backups"))).toBe(false);
    expect(existsSync(join(checkout, ".data", "backups"))).toBe(false);
  });

  it("is asked for when a copy is put back where Clark has no data yet", async () => {
    const { folder } = JSON.parse((await clarkcant(["backup", "--to", join(dir, "usb"), "--json"])).out) as { folder: string };
    const { status, err } = await unnamed(["backup", "restore", folder]);
    expect(status).toBe(1);
    expect(err).toContain("--data-dir");
    expect(existsSync(join(home, ".clarkcant"))).toBe(false);
  });
});
