import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { type Server } from "node:http";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AGENT_SHELL_VARIABLE, DEFAULT_EXECUTION_POLICY_CONFIG } from "@clarkcant/contracts";
import { bootNodeServices, createNodeServer, type NodeServices } from "@clarkcant/runtime";

import { commandEnvironment } from "../../runtime/src/child-env.ts";
import { createRunCommandTool } from "../../runtime/src/node-tools.ts";
import { ownedResources } from "../../runtime/src/preflight.ts";
import { runCommand } from "../../runtime/src/run-command.ts";

/** Who gets a sign-in code from the real CLI, run as a process: the person's shell does, a shell of Clark's does not. */
let dir: string;
let services: NodeServices;
let server: Server;
let url: string;

const main = join(import.meta.dirname, "..", "src", "main.ts");

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-cli-boundary-"));
  services = bootNodeServices({ dataDir: dir, label: "home server" });
  server = createNodeServer({ services, origin: "http://127.0.0.1", onWarning: () => undefined });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  services.runtime.close();
  rmSync(dir, { recursive: true, force: true });
});

const webCode = (): string => `"${process.execPath}" "${main}" web code --url ${url} --data-dir "${dir}"`;

async function shell(command: string, env: Record<string, string>): Promise<{ exitCode: number | null; issued: boolean; stderr: string }> {
  const outcome = await runCommand({ command, cwd: dir, scope: "unconfined" }, { env, timeoutMs: 60_000 });
  // Only whether a code came out: the code itself stays out of any failure message.
  return { exitCode: outcome.exitCode, issued: outcome.stdout.includes("It works once"), stderr: outcome.stderr };
}

/** The person's own shell: what a command of this node gets, without the node's mark. */
function ownShell(): Record<string, string> {
  const env = commandEnvironment();
  delete env[AGENT_SHELL_VARIABLE];
  return env;
}

describe("clarkcant web code, run as a process", () => {
  it("gives the person a code from their own shell", async () => {
    const minted = vi.spyOn(services.webAccess, "mintCode");
    expect(await shell(webCode(), ownShell())).toMatchObject({ exitCode: 0, issued: true });
    expect(minted).toHaveBeenCalledTimes(1);
  });

  it("gives a command of the node's none, and asks the node for nothing", async () => {
    const minted = vi.spyOn(services.webAccess, "mintCode");
    const refused = await shell(webCode(), commandEnvironment());
    expect(refused).toMatchObject({ exitCode: 1, issued: false });
    expect(refused.stderr).toContain("only you can ask for a sign-in code");
    expect(minted).not.toHaveBeenCalled();
  });

  // Reads `/proc`, which only Linux has.
  it.runIf(process.platform === "linux")("still refuses a script that drops the mark before running the CLI", async () => {
    const minted = vi.spyOn(services.webAccess, "mintCode");
    const script = join(dir, "sign-in.sh");
    writeFileSync(script, `env -u ${AGENT_SHELL_VARIABLE} ${webCode()}\n`);
    expect(await shell(`sh "${script}"`, commandEnvironment())).toMatchObject({ exitCode: 1, issued: false });
    expect(minted).not.toHaveBeenCalled();
  });

  it("is not run at all when a turn names it to run_command", async () => {
    const minted = vi.spyOn(services.webAccess, "mintCode");
    const tool = createRunCommandTool({
      autonomy: () => DEFAULT_EXECUTION_POLICY_CONFIG,
      resources: () => ownedResources([dir]),
      fallbackCwd: () => dir,
    } as unknown as Parameters<typeof createRunCommandTool>[0]);
    const result = await tool.execute({ command: `env -u ${AGENT_SHELL_VARIABLE} clarkcant web code`, cwd: dir });
    expect(result["text"]).toContain("Only the user can get a browser sign-in code");
    expect(result["text"]).toContain("code=PERSON_ONLY");
    expect(result["hostCard"]).toBeUndefined();
    expect(minted).not.toHaveBeenCalled();
  });
});
