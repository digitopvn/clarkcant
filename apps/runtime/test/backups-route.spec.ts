import { readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { dataBackupSchema, dataBackupsSchema } from "@clarkcant/contracts";
import { checkDataFolderBackup } from "@clarkcant/storage";

import { restoreCommand } from "../src/data-commands.ts";
import { asOwner, type BrowserNode, signedIn, startBrowserNode } from "./web-browser.ts";

let node: BrowserNode;

beforeEach(async () => {
  node = await startBrowserNode();
});

afterEach(async () => {
  await node.stop();
});

const data = (): string => node.services.runtime.dataDir;

describe("backing up from the page", () => {
  it("names a way back that runs where this node is installed, from any folder", () => {
    // The command names the folders as this system writes them in full, which on Windows has a drive.
    const installed = resolve("/opt/clarkcant");
    expect(restoreCommand("2026-12-24T10-00-00Z", "/srv/clark data", false, installed))
      .toBe(`pnpm -C ${installed} clarkcant backup restore 2026-12-24T10-00-00Z --data-dir "${resolve("/srv/clark data")}"`);
    expect(restoreCommand("2026-12-24T10-00-00Z", "/data", true)).toBe(
      "docker compose run --rm --entrypoint clarkcant clarkcant backup restore 2026-12-24T10-00-00Z");
  });

  it("makes a whole copy while the node runs, for a browser the person signed in, and lists it", async () => {
    const browser = await signedIn(node);
    expect(dataBackupsSchema.parse((await browser.request("GET", "/backups")).json())).toEqual({ dataDir: data(), making: false, backups: [] });

    const answer = await browser.request("POST", "/backups", {});
    expect(answer.status).toBe(201);
    const backup = dataBackupSchema.parse(answer.json());
    expect(checkDataFolderBackup(backup.folder).name).toBe(backup.name);
    expect((await browser.request("GET", "/backups")).json()).toMatchObject({ making: false, backups: [backup] });
  });

  it("makes one at a time", async () => {
    const [first, second] = await Promise.all([asOwner(node, "POST", "/backups", {}), asOwner(node, "POST", "/backups", {})]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
    expect((await asOwner(node, "POST", "/backups", {})).status).toBe(201);
  });

  it("says that it did not work, without the path or the reason of the machine, and can be asked again", async () => {
    writeFileSync(join(data(), "backups"), "a file where the folder should be");
    const refused = await asOwner(node, "POST", "/backups", {});
    expect(refused.status).toBe(500);
    expect(refused.json()).toMatchObject({ code: "BACKUP_FAILED" });
    expect(refused.text).not.toContain(data());
    expect(dataBackupsSchema.parse((await asOwner(node, "GET", "/backups")).json())).toMatchObject({ making: false, backups: [] });
    expect(readdirSync(data())).toContain("node.sqlite");
  });
});
