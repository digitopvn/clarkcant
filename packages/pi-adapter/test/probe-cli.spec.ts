import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("reloads an isolated extension command without a model or the operator's extensions", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cc-probe-"));
  try {
    const agentDir = join(dir, "agent");
    const extensions = join(agentDir, "extensions");
    mkdirSync(extensions, { recursive: true });
    const marker = join(dir, "loaded");
    writeFileSync(join(extensions, "operator.mjs"), [
      'import { writeFileSync } from "node:fs";',
      `export default () => writeFileSync(${JSON.stringify(marker)}, "loaded");`,
    ].join("\n"));
    const output = execFileSync(process.execPath, [fileURLToPath(new URL("../src/probe-cli.ts", import.meta.url)), "--json"], {
      cwd: dir,
      env: {
        HOME: dir, USERPROFILE: dir, PI_CODING_AGENT_DIR: agentDir,
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: dir, TMP: dir, TMPDIR: dir,
      },
      stdio: "pipe",
      encoding: "utf8",
      timeout: 45_000,
    });
    const report = JSON.parse(output) as { overall: string; steps: { step: string; status: string }[] };
    expect(report.steps.find(({ step }) => step === "command-context-ctx.reload")?.status).toBe("pass");
    expect(report.steps.filter(({ status }) => status !== "pass").map(({ step }) => step)).toEqual(["live-model-completion"]);
    expect(report.overall).toBe("blocked");
    expect(existsSync(marker)).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}, 60_000);
