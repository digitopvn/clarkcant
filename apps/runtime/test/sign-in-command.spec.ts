import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { signInCommand } from "../src/sign-in-command.ts";

describe("the command a node says lets a browser in", () => {
  const usual = { host: "127.0.0.1", port: 8765 };

  it("names the node's own data folder, and where it listens when that is not the usual place", () => {
    const dataDir = resolve("/srv/clark/.data");
    expect(signInCommand({ dataDir, ...usual }, false)).toBe(`pnpm clarkcant web code --data-dir ${dataDir}`);
    expect(signInCommand({ dataDir, host: "127.0.0.1", port: 9000 }, false)).toBe(`pnpm clarkcant web code --data-dir ${dataDir} --url http://127.0.0.1:9000`);
    expect(signInCommand({ dataDir, host: "10.8.0.2", port: 8765 }, false)).toContain(" --url http://10.8.0.2:8765");
    expect(signInCommand({ dataDir, host: "0.0.0.0", port: 9000 }, false)).toContain(" --url http://127.0.0.1:9000");
    expect(signInCommand({ dataDir, host: "fd00::2", port: 8765 }, false)).toContain(" --url http://[fd00::2]:8765");
    expect(signInCommand({ dataDir: resolve("/srv/my clark"), ...usual }, false)).toContain(`--data-dir "${resolve("/srv/my clark")}"`);
  });

  it("goes through Docker from inside a container", () => {
    expect(signInCommand({ dataDir: "/data", host: "0.0.0.0", port: 8765 }, true)).toBe("docker compose exec clarkcant clarkcant web code");
  });
});
