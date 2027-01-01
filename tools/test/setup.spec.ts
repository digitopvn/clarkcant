import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { parseEnvFile } from "@clarkcant/pi-adapter";

import { backupCommand, checkPlain, defaultDataDir, meetsVersion, parseFlags, quoteEnv, readEnv, signInCommand, upsertEnv } from "../setup.mjs";
import { removeTestDirectory } from "../test-cleanup.ts";

describe("upsertEnv", () => {
  it("replaces an assignment in place and keeps comments and unrelated lines", () => {
    const content = "# which model\nCC_MODEL_PROVIDER=deepseek\nDEEPSEEK_API_KEY=\nOTHER=kept\n";
    const next = upsertEnv(content, { CC_MODEL_PROVIDER: "openai", DEEPSEEK_API_KEY: "sk-1" });
    expect(next).toBe("# which model\nCC_MODEL_PROVIDER=openai\nDEEPSEEK_API_KEY=sk-1\nOTHER=kept\n");
  });

  it("takes over a commented-out example instead of appending a duplicate", () => {
    expect(upsertEnv("# CC_MODEL_THINKING=low\n", { CC_MODEL_THINKING: "high" })).toBe("CC_MODEL_THINKING=high\n");
  });

  it("leaves a commented example alone when a live assignment follows it", () => {
    const next = upsertEnv("# PORT=1\nPORT=2\n", { PORT: "3" });
    expect(next).toBe("# PORT=1\nPORT=3\n");
  });

  it("appends a name the file never mentions and quotes values with spaces", () => {
    expect(upsertEnv("A=1\n", { CLARKCANT_LABEL: "my clark" })).toBe("A=1\nCLARKCANT_LABEL='my clark'\n");
  });

  it("writes values the runtime's env parser reads back unchanged", () => {
    for (const value of ["plain", "has space", "sk-a$b", "back\\slash", 'dq"inside', "hash#tag"]) {
      expect(parseEnvFile(upsertEnv("", { KEY: value })).KEY).toBe(value);
    }
  });

  it("refuses values it cannot write faithfully", () => {
    expect(() => quoteEnv("a\nb")).toThrow();
    expect(() => quoteEnv("it's here")).toThrow();
    expect(checkPlain("Label", "my clark")).toBe("my clark");
    expect(() => checkPlain("Label", "a$b")).toThrow("Label");
  });

  it("ignores undefined values", () => {
    expect(upsertEnv("A=1\n", { A: undefined })).toBe("A=1\n");
  });

  it("round-trips through readEnv", () => {
    const next = upsertEnv("", { CLARKCANT_LABEL: "my clark", KEY: "abc" });
    expect(readEnv(next)).toEqual({ CLARKCANT_LABEL: "my clark", KEY: "abc" });
  });
});

describe("readEnv", () => {
  it("skips comments and empty values", () => {
    expect(readEnv("# A=1\nB=\nC=2\n")).toEqual({ C: "2" });
  });
});

describe("meetsVersion", () => {
  it("compares numerically", () => {
    expect(meetsVersion("22.19.0", [22, 19, 0])).toBe(true);
    expect(meetsVersion("v22.9.0", [22, 19, 0])).toBe(false);
    expect(meetsVersion("24.0.0", [22, 19, 0])).toBe(true);
    expect(meetsVersion("20.30.0", [22, 19, 0])).toBe(false);
  });
});

describe("parseFlags", () => {
  it("reads values and switches", () => {
    expect(parseFlags(["--yes", "--mode", "docker", "--provider", "openai", "--model", "m"])).toMatchObject({
      yes: true,
      mode: "docker",
      provider: "openai",
      model: "m",
    });
  });

  it("refuses an unknown option, mode or provider by name", () => {
    expect(() => parseFlags(["--nope"])).toThrow("--nope");
    expect(() => parseFlags(["--mode", "k8s"])).toThrow("k8s");
    expect(() => parseFlags(["--provider", "acme"])).toThrow("--provider");
    expect(() => parseFlags(["--model"])).toThrow("needs a value");
  });
});

describe("backupCommand", () => {
  it("copies what a node kept before a newer version opens it, wherever that is", () => {
    expect(backupCommand("local", { dataDir: "../my clark" })).toBe('pnpm clarkcant backup --data-dir "../my clark"');
    // The image that was just built has the command, also when the container still running does not.
    expect(backupCommand("docker", { dataDir: "/data" })).toBe("docker compose run --rm --entrypoint clarkcant clarkcant backup");
    expect(backupCommand("docker-public", { dataDir: "/data" })).toBe(
      "docker compose -f docker-compose.yml -f docker/compose.public.yml run --rm --entrypoint clarkcant clarkcant backup",
    );
  });
});

describe("defaultDataDir", () => {
  const home = mkdtempSync(join(tmpdir(), "cc-setup-home-"));
  const root = mkdtempSync(join(tmpdir(), "cc-setup-root-"));
  afterAll(async () => {
    await removeTestDirectory(home);
    await removeTestDirectory(root);
  });

  it("offers where the node looks by itself, unless .env or an earlier checkout node says otherwise", () => {
    expect(defaultDataDir({}, { root, home })).toBe(join(home, ".clarkcant"));
    mkdirSync(join(root, ".data"));
    writeFileSync(join(root, ".data", "node.sqlite"), "");
    expect(defaultDataDir({}, { root, home })).toBe("./.data");
    expect(defaultDataDir({ CLARKCANT_DATA_DIR: "/srv/clark" }, { root, home })).toBe("/srv/clark");
  });
});

describe("signInCommand", () => {
  it("prints the command that lets a browser in, wherever the node runs", () => {
    expect(signInCommand("local", { dataDir: "./.data", port: "8765" })).toBe("pnpm clarkcant web code --data-dir ./.data");
    expect(signInCommand("local", { dataDir: "/srv/my clark", port: "9000" })).toBe(
      'pnpm clarkcant web code --data-dir "/srv/my clark" --url http://127.0.0.1:9000',
    );
    expect(signInCommand("docker", { dataDir: "", port: "8765" })).toBe("docker compose exec clarkcant clarkcant web code");
  });

  it("names the published port in the link of a container that has another one", () => {
    expect(signInCommand("docker", { dataDir: "", port: "9000" })).toContain("web code --origin http://127.0.0.1:9000");
    // Behind Caddy the link is the declared https address, which the node knows.
    expect(signInCommand("docker-public", { dataDir: "", port: "8765" })).toBe(
      "docker compose -f docker-compose.yml -f docker/compose.public.yml exec clarkcant clarkcant web code",
    );
  });
});
