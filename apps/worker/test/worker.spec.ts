import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { link, lstat, rename, symlink, unlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FakePiAdapter, type WorkerBrief } from "@clarkcant/pi-adapter";
import type { Evidence } from "@clarkcant/contracts";
import { inspectWorkerPrompt } from "../../../packages/pi-adapter/test/inspect-worker-prompt.ts";

import {
  runWorker,
  workerBriefEnvelopeSchema,
  type WorkerBriefEnvelope,
  type WorkerDeps,
  type WorkerTool,
} from "../src/index.ts";
import {
  allWorkerTools,
  CAPABILITY_PROJECT_CODE_CHANGE,
  CAPABILITY_PROJECT_COMMAND,
  createBrowserTools,
  createCodeChangeTools,
  createCommandTools,
  isSearchMiss,
  createContextTool,
  createHostRequester,
  createPinnedFileTools,
  LIST_PROJECT_FILES_TOOL,
  READ_CONTEXT_TOOL,
  READ_PROJECT_FILE_TOOL,
  RUN_COMMAND_TOOL,
  USE_BROWSER_TOOL,
  WRITE_PROJECT_FILE_TOOL,
  type HostBrowserReply,
  type HostCommandReply,
} from "../src/tools.ts";

/**
 * Worker run-loop tests.
 *
 * The properties under test are the ones that decide whether a report can be trusted: that an
 * ungranted capability is unreachable rather than merely unmentioned, that evidence describes
 * real tool output, and that a run which demonstrated nothing says so instead of reporting
 * success.
 */

const CAPABILITY_READ = "project.file.read@1";
const CAPABILITY_WRITE = "capability:project.write";

let root: string;
let elsewhere: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "clarkcant-worker-"));
  elsewhere = mkdtempSync(join(tmpdir(), "clarkcant-outside-"));
  writeFileSync(join(root, "report.txt"), "three records\n", "utf8");
  writeFileSync(join(elsewhere, "secret.txt"), "not for the worker\n", "utf8");
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(elsewhere, { recursive: true, force: true });
});

function brief(overrides: Partial<WorkerBriefEnvelope> = {}): WorkerBriefEnvelope {
  return {
    runId: "run_1",
    taskId: "task_1",
    taskRevision: 1,
    leaseEpoch: 4,
    goal: "Read the report and say what it contains.",
    projectRoots: [root],
    allowedCapabilityRefs: [CAPABILITY_READ],
    ...overrides,
  };
}

/** A tool that always succeeds, so a test can assert on evidence without touching the disk. */
function stubTool(overrides: Partial<WorkerTool> = {}): WorkerTool {
  return {
    name: "read_report",
    label: "Read report",
    description: "Returns a fixed body.",
    capabilityRef: CAPABILITY_READ,
    proves: "file-version",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => ({ text: "body-1" }),
    ...overrides,
  };
}

function deps(adapter: FakePiAdapter, tools: readonly WorkerTool[], extra: Partial<WorkerDeps> = {}): WorkerDeps {
  return { adapter, nodeId: "node_test", availableTools: tools, ...extra };
}

describe("a capability the brief does not grant is unreachable (tool registration)", () => {
  it("does not register a tool whose capability was withheld", async () => {
    const adapter = new FakePiAdapter();
    const writeTool = stubTool({
      name: "write_report",
      capabilityRef: CAPABILITY_WRITE,
      proves: "file-diff",
      execute: async () => ({ text: "wrote" }),
    });

    await runWorker(brief(), deps(adapter, [stubTool(), writeTool]));

    // The session is disposed by the time runWorker returns, so the assertion is on the record
    // of what was denied rather than on a live session.
    const result = await runWorker(brief({ runId: "run_2" }), deps(adapter, [stubTool(), writeTool]));
    expect(result.withheldCapabilities).toEqual([CAPABILITY_WRITE]);
  });

  it("registers a tool whose capability the brief grants", async () => {
    const adapter = new FakePiAdapter();
    let called = false;
    const tool = stubTool({
      execute: async () => {
        called = true;
        return { text: "body-1" };
      },
    });

    // Driving through the adapter is how the test observes what the agent could reach.
    const result = await runWorker(
      brief(),
      deps(adapter, [tool], {
        drive: async (sessionId) => {
          await adapter.callTool(sessionId, "read_report", {});
        },
      }),
    );

    expect(called).toBe(true);
    expect(result.withheldCapabilities).toEqual([]);
  });

  it("refuses to run a withheld tool even when the model asks for it by name", async () => {
    const adapter = new FakePiAdapter();
    const writeTool = stubTool({ name: "write_report", capabilityRef: CAPABILITY_WRITE });

    const result = await runWorker(
      brief(),
      deps(adapter, [stubTool(), writeTool], {
        drive: async (sessionId) => {
          await adapter.callTool(sessionId, "write_report", {});
        },
      }),
    );

    // The call failed, and the failure is reported rather than swallowed.
    expect(result.record.evidence.some((item) => item.verdict === "contradicted")).toBe(true);
  });
});

describe("project instructions in the brief", () => {
  it("follow the goal in what the run is prompted with, and the goal alone without them", async () => {
    const prompts: string[] = [];
    const drive = async (_sessionId: string, text: string): Promise<void> => {
      prompts.push(text);
    };
    const instructions = "[Hướng dẫn của dự án]\n--- clark/.clarkcant/instructions/migrations.md ---\nThêm migration mới.";
    await runWorker(brief({ instructions }), deps(new FakePiAdapter(), [stubTool()], { drive }));
    await runWorker(brief({ runId: "run_2" }), deps(new FakePiAdapter(), [stubTool()], { drive }));
    expect(prompts).toEqual([`${brief().goal}\n\n${instructions}`, brief().goal]);
    expect(workerBriefEnvelopeSchema.safeParse(brief({ instructions: "x".repeat(8001) })).success).toBe(false);
  });
});

describe("what the worker's model may be sent", () => {
  /** Assembled from parts, so a secret scanner reading this file sees no credential. */
  const SECRET_VALUE = ["hunter", "22x"].join("");
  const SECRET = `${["pass", "word"].join("")}: ${SECRET_VALUE}`;
  const CEILING = ["public", "internal", "confidential"] as const;

  it("withholds a tool result above the model's ceiling from the model, and keeps its digest but not its text", async () => {
    const adapter = new FakePiAdapter();
    let seen = "";
    const result = await runWorker(
      brief({ allowedDataClasses: [...CEILING] }),
      deps(adapter, [stubTool({ execute: async () => ({ text: `config: ${SECRET}` }) })], {
        drive: async (sessionId) => {
          seen = await adapter.callTool(sessionId, "read_report", {});
        },
      }),
    );
    expect(seen).not.toContain(SECRET_VALUE);
    expect(seen).toContain("carries secret data");
    const evidence = result.record.evidence[0];
    expect(evidence?.summary).toBe("read_report reported secret data, withheld from the model");
    expect(evidence?.digest).toBeDefined();
    expect(JSON.stringify(result.record)).not.toContain(SECRET_VALUE);
  });

  it("hands the adapter one guard for every tool, which drops a withheld result's image and holds a failure's message", async () => {
    const adapter = new FakePiAdapter();
    let briefSeen: WorkerBrief | undefined;
    const original = adapter.createWorkerSession.bind(adapter);
    adapter.createWorkerSession = async (workerBrief) => {
      briefSeen = workerBrief;
      return await original(workerBrief);
    };
    const seen: { text: string; image?: unknown }[] = [];
    const failures: string[] = [];
    await runWorker(
      brief({ allowedDataClasses: [...CEILING] }),
      deps(
        adapter,
        [
          stubTool({ execute: async () => ({ text: `ảnh chụp: ${SECRET}`, image: { mimeType: "image/png", dataBase64: "AAAA" } }) }),
          stubTool({
            name: "read_other",
            execute: async () => {
              throw new Error(`không đọc được: ${SECRET}`);
            },
          }),
        ],
        {
          drive: async (sessionId) => {
            seen.push(await adapter.callToolResult(sessionId, "read_report", {}));
            await adapter.callToolResult(sessionId, "read_other", {}).catch((cause: unknown) => {
              failures.push(cause instanceof Error ? cause.message : String(cause));
            });
          },
        },
      ),
    );
    expect(briefSeen?.toolResultGuard).toBeDefined();
    expect(seen[0]?.text).toContain("carries secret data");
    expect(seen[0]?.image).toBeUndefined();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("carries secret data");
    expect(failures[0]).not.toContain(SECRET_VALUE);
  });

  it("passes a result the model may receive, and checks nothing for a host that sent no ceiling", async () => {
    const adapter = new FakePiAdapter();
    const seen: string[] = [];
    const drive = async (sessionId: string): Promise<void> => {
      seen.push(await adapter.callTool(sessionId, "read_report", {}));
    };
    await runWorker(brief({ allowedDataClasses: [...CEILING] }), deps(adapter, [stubTool()], { drive }));
    await runWorker(brief({ runId: "run_2" }), deps(adapter, [stubTool({ execute: async () => ({ text: SECRET }) })], { drive }));
    expect(seen).toEqual(["body-1", SECRET]);
  });

  it("starts no session for a brief whose goal or guidance its model may not be sent", async () => {
    for (const overrides of [{ goal: `Đăng nhập bằng ${SECRET}` }, { instructions: `[Hướng dẫn của dự án]\n${SECRET}` }]) {
      const adapter = new FakePiAdapter();
      const prompts: string[] = [];
      let created = 0;
      const original = adapter.createWorkerSession.bind(adapter);
      adapter.createWorkerSession = async (workerBrief) => {
        created += 1;
        return await original(workerBrief);
      };
      const run = runWorker(
        brief({ ...overrides, allowedDataClasses: [...CEILING] }),
        deps(adapter, [stubTool()], {
          drive: async (_sessionId, text) => {
            prompts.push(text);
          },
        }),
      );
      await expect(run).rejects.toThrow(/^MODEL_DATA_CLASS_UNAVAILABLE: the brief carries secret data/);
      await expect(run).rejects.not.toThrow(SECRET_VALUE);
      expect(created).toBe(0);
      expect(prompts).toEqual([]);
    }
  });
});

describe("evidence describes what a tool returned, not that a tool ran", () => {
  it("digests the tool's actual output", async () => {
    const adapter = new FakePiAdapter();
    const first = await runWorker(
      brief(),
      deps(adapter, [stubTool()], {
        drive: async (sessionId) => {
          await adapter.callTool(sessionId, "read_report", {});
        },
      }),
    );

    const second = await runWorker(
      brief({ runId: "run_2" }),
      deps(adapter, [stubTool({ execute: async () => ({ text: "body-2" }) })], {
        drive: async (sessionId) => {
          await adapter.callTool(sessionId, "read_report", {});
        },
      }),
    );

    const digestOf = (evidence: readonly Evidence[]): string | undefined =>
      evidence.find((item) => item.digest !== undefined)?.digest;

    expect(digestOf(first.record.evidence)).toBeDefined();
    // Same tool, same arguments, different output: the digest must move, or it would not be
    // evidence of anything.
    expect(digestOf(first.record.evidence)).not.toBe(digestOf(second.record.evidence));
  });

  it("carries the kind of evidence the tool declared", async () => {
    const adapter = new FakePiAdapter();
    const result = await runWorker(
      brief(),
      deps(adapter, [stubTool({ proves: "test-output" })], {
        drive: async (sessionId) => {
          await adapter.callTool(sessionId, "read_report", {});
        },
      }),
    );

    expect(result.record.evidence[0]?.kind).toBe("test-output");
    expect(result.record.evidence[0]?.verdict).toBe("verified");
  });
});

describe("settling is not succeeding", () => {
  it("reports not-verified when the session settles with no evidence", async () => {
    const adapter = new FakePiAdapter({ script: ["I have finished the task."] });

    // No drive override: the session runs to completion over a scripted reply that produced no
    // evidence at all. This is the case that must not be reported as success.
    const result = await runWorker(brief(), deps(adapter, [stubTool()]));

    expect(result.stopReason).toBe("settled");
    expect(result.record.evidence).toHaveLength(1);
    expect(result.record.evidence[0]?.kind).toBe("absent");
    expect(result.record.evidence[0]?.verdict).toBe("not-verified");
  });

  it("says plainly that the model answered without using its tools, when it had tools and called none", async () => {
    // A model that cannot call tools, handed a task only a tool can do, ends like this: words, and no call. The report
    // names what it did not use, rather than a generic "no evidence" a person cannot act on.
    const adapter = new FakePiAdapter({ script: ["Done, I submitted the form."] });
    const result = await runWorker(brief(), deps(adapter, [stubTool()]));

    const summary = result.record.evidence[0]?.summary ?? "";
    expect(summary).toContain("the model answered without using any of its tools (read_report)");
    expect(summary).toContain("nothing was done");
    expect(result.record.evidence[0]?.verdict).toBe("not-verified");
  });

  it("keeps the general report for a run that was given no tools at all", async () => {
    const adapter = new FakePiAdapter({ script: ["Here is my answer."] });
    const result = await runWorker(brief({ allowedCapabilityRefs: [] }), deps(adapter, [stubTool()]));
    expect(result.record.evidence[0]?.summary).toBe(
      "the session settled without producing any verifiable evidence; this is not a result",
    );
  });

  it("reports contradicted when a tool fails", async () => {
    const adapter = new FakePiAdapter();
    const failing = stubTool({
      execute: async () => {
        throw new Error("the file is unreadable");
      },
    });

    const result = await runWorker(
      brief(),
      deps(adapter, [failing], {
        drive: async (sessionId) => {
          await adapter.callTool(sessionId, "read_report", {}).catch(() => undefined);
        },
      }),
    );

    const contradicted = result.record.evidence.find((item) => item.verdict === "contradicted");
    expect(contradicted).toBeDefined();
    expect(contradicted?.summary).toContain("the file is unreadable");
  });

  it("cuts a secret out of a failure before shortening it, so no leading part of it survives the cut", async () => {
    const secret = `sk-test-${"a1b2c3".repeat(6)}`;
    const adapter = new FakePiAdapter();
    const failing = stubTool({
      execute: async () => {
        // The secret straddles the point where a summary is cut, as a provider error quoting a key can.
        throw new Error(`${"x".repeat(280)}${secret} was refused`);
      },
    });

    const result = await runWorker(
      brief(),
      deps(adapter, [failing], {
        secrets: [secret],
        drive: async (sessionId) => {
          await adapter.callTool(sessionId, "read_report", {}).catch(() => undefined);
        },
      }),
    );

    const summaries = JSON.stringify(result.record.evidence);
    expect(summaries).not.toContain(secret.slice(0, 12));
    expect(summaries).toContain("[redacted]");
  });
});

describe("the budget stops the run instead of being noticed afterwards", () => {
  it("reports the same spend that stopped the run, with Pi's breakdown and price estimate only", async () => {
    const adapter = new FakePiAdapter();
    adapter.usage = () => ({
      turns: 2, inputTokens: 11, outputTokens: 7, cacheReadTokens: 40, cacheWriteTokens: 2,
      costUsd: 0.00012, contextTokens: 33, contextWindow: 8192,
    });
    const result = await runWorker(brief({ maxTokens: 59 }), deps(adapter, [stubTool()]));
    expect(result.stopReason).toBe("token-budget");
    expect(result.usage).toEqual({
      turns: 2, tokens: 60, inputTokens: 11, outputTokens: 7, cacheReadTokens: 40, cacheWriteTokens: 2,
      estimatedCostUsd: 0.00012,
    });
  });

  it("does not report a price or a token count for an empty Pi stats block", async () => {
    const adapter = new FakePiAdapter();
    adapter.usage = () => ({
      turns: 1, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0,
    });
    const result = await runWorker(brief(), deps(adapter, []));
    expect(result.usage).toEqual({ turns: 1 });
  });

  it("stops a session that never settles and says the work is unfinished", async () => {
    const adapter = new FakePiAdapter();

    const result = await runWorker(
      brief({ maxWallClockMs: 40 }),
      deps(adapter, [stubTool()], {
        // A session that never settles: the case a wall-clock budget exists for.
        drive: () => new Promise<void>(() => undefined),
      }),
    );

    expect(result.stopReason).toBe("wall-clock-budget");
    const absent = result.record.evidence.find((item) => item.kind === "absent");
    expect(absent?.verdict).toBe("not-verified");
    expect(absent?.summary).toContain("unfinished");
  });

  it("stops a run that exceeds its token budget", async () => {
    const adapter = new FakePiAdapter();

    const result = await runWorker(
      brief({ maxTokens: 10 }),
      deps(adapter, [stubTool()], {
        drive: async (sessionId) => {
          // The fake charges one token per four characters, so this exceeds a 10-token budget.
          await adapter.prompt(sessionId, "x".repeat(400));
        },
      }),
    );

    expect(result.stopReason).toBe("token-budget");
    expect(result.record.evidence.some((item) => item.verdict === "not-verified")).toBe(true);
  });
});

describe("the run record is a record, not a task update", () => {
  it("reports lineage and the lease it held, and claims no task state", async () => {
    const adapter = new FakePiAdapter();
    const result = await runWorker(
      brief({ replacesRunId: "run_0" }),
      deps(adapter, [stubTool()], {
        drive: async (sessionId) => {
          await adapter.callTool(sessionId, "read_report", {});
        },
      }),
    );

    expect(result.record.executionNodeId).toBe("node_test");
    expect(result.record.leaseEpoch).toBe(4);
    expect(result.record.taskRevision).toBe(1);
    expect(result.record.replacesRunId).toBe("run_0");
    // The worker has no field in which to assert an outcome for the task; the home node decides.
    expect(Object.keys(result.record)).not.toContain("state");
  });
});

describe("file tools stay inside the approved roots", () => {
  function isolatedCheckout() {
    const repo = mkdtempSync(join(root, "repository-"));
    const checkout = mkdtempSync(join(root, "checkout-"));
    const git = (...args: string[]) => execFileSync("git", args, {
      cwd: repo, windowsHide: true,
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
        GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
      },
    });
    git("init", "--initial-branch=main");
    mkdirSync(join(repo, "src"));
    writeFileSync(join(repo, "src", "Exact.ts"), "export const Exact = 1;");
    git("add", "src/Exact.ts");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "initial");
    // Make the marker writable even on Windows, where Git normally gives it the hidden attribute.
    git("-c", "core.hideDotFiles=false", "worktree", "add", "--quiet", "--detach", checkout);
    return { repo, checkout };
  }

  it("restricts a selected file run to the exact tracked spelling and reports its last verified write", async () => {
    const { repo, checkout } = isolatedCheckout();
    const scratch = mkdtempSync(join(root, "scratch-"));
    const probe = await inspectWorkerPrompt(scratch, mkdtempSync(join(root, "agent-")));
    const writableFile = "src/Exact.ts";
    const target = join(checkout, writableFile);
    const sibling = join(checkout, "src", "Other.ts");
    writeFileSync(sibling, "unrelated");
    writeFileSync(join(checkout, "AGENTS.md"), "HIDDEN-GUIDANCE");
    writeFileSync(join(scratch, "AGENTS.md"), "HIDDEN-GUIDANCE");
    const final = "/* Đã sửa */";
    const result = await runWorker(brief({
      taskId: "task_symbol_example", projectRoots: [checkout], writableRoots: [checkout], writableFile,
      allowedCapabilityRefs: [CAPABILITY_PROJECT_CODE_CHANGE, CAPABILITY_READ],
    }), {
      adapter: probe.adapter, nodeId: "node_test",
      availableTools: [...allWorkerTools([checkout, repo]), stubTool({ name: RUN_COMMAND_TOOL })],
      contextTools: [stubTool({ name: READ_CONTEXT_TOOL })],
      drive: async (_, goal) => {
        const view = await probe.inspect(goal);
        expect(view.tools).toEqual([READ_PROJECT_FILE_TOOL, LIST_PROJECT_FILES_TOOL, WRITE_PROJECT_FILE_TOOL]);
        expect(view.prompt).not.toContain("HIDDEN-GUIDANCE");
        expect(view.prompt).toContain(writableFile);
        await probe.call(READ_PROJECT_FILE_TOOL, { path: writableFile });
        for (const path of [target, "src/Other.ts", "src/exact.ts", "SRC/Exact.ts", "./src/Exact.ts",
          "src/../src/Exact.ts", "src\\Exact.ts", "new/file.ts", ".git"]) {
          await expect(probe.call(WRITE_PROJECT_FILE_TOOL, { path, contents: "wrong" })).rejects.toThrow(/refused/);
        }
        await probe.call(WRITE_PROJECT_FILE_TOOL, { path: writableFile, contents: "export const Exact = 22222;" });
        await probe.call(WRITE_PROJECT_FILE_TOOL, { path: writableFile, contents: final });
      },
    });
    expect(result.stopReason, JSON.stringify(result.record.evidence)).toBe("settled");
    expect(result.record.evidence.filter((item) => item.kind === "read-after-write" && item.verdict === "verified")).toHaveLength(2);
    expect(result.outputs).toEqual([{ path: realpathSync.native(target), sha256: createHash("sha256").update(final).digest("hex") }]);
    expect(readFileSync(target, "utf8")).toBe(final);
    expect(readFileSync(sibling, "utf8")).toBe("unrelated");
    expect(readFileSync(join(repo, writableFile), "utf8")).toBe("export const Exact = 1;");
    await expect(lstat(join(checkout, "new"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps selected-file reads and listings inside the checkout without disclosing other paths", async () => {
    const { checkout } = isolatedCheckout();
    const selected = "src/Exact.ts";
    const tools = await createPinnedFileTools(checkout, selected);
    const read = tools.find((tool) => tool.name === READ_PROJECT_FILE_TOOL)!;
    const list = tools.find((tool) => tool.name === LIST_PROJECT_FILES_TOOL)!;
    const outside = join(elsewhere, "secret.txt");
    writeFileSync(join(checkout, "src", "Other.ts"), "local dependency");
    writeFileSync(join(checkout, ".gitignore"), "dist/");
    await symlink(elsewhere, join(checkout, "external"), "junction");
    await symlink(join(checkout, "src"), join(checkout, "internal"), "junction");
    await link(outside, join(checkout, "linked.txt"));

    expect((await read.execute({ path: selected })).text).toContain("export const Exact = 1;");
    expect((await read.execute({ path: "./src/Other.ts" })).text).toContain("local dependency");
    expect((await read.execute({ path: realpathSync.native(join(checkout, ".gitignore")) })).text).toContain("dist/");
    const listing = (await list.execute({ path: "." })).text.split("\n");
    expect(listing).toContain("d src");
    expect(listing).toContain("f .gitignore");
    expect(listing).not.toContain("f .git");
    expect(listing.join("\n")).not.toMatch(/internal|external/);
    expect((await list.execute({ path: "src" })).text).toContain("f Other.ts");

    const refusal = /^refused: use an existing, unlinked path in the selected checkout outside Git metadata$/;
    for (const tool of [read, list]) {
      for (const path of [
        outside, join(outside, "child"), relative(checkout, outside), relative(checkout, join(outside, "child")),
        "src/../src/Exact.ts", "external", "external/secret.txt", "internal", "internal/Exact.ts",
        ".git", ".GIT/config", "git~1", ".git::$DATA", "linked.txt", "missing",
      ]) {
        await expect(tool.execute({ path })).rejects.toThrow(refusal);
      }
    }
  });

  it("refuses a replaced selected checkout for both reads and directory listings", async () => {
    const { checkout } = isolatedCheckout();
    const path = "src/Exact.ts";
    const tools = await createPinnedFileTools(checkout, path);
    await rename(checkout, checkout + "-saved");
    mkdirSync(join(checkout, "src"), { recursive: true });
    writeFileSync(join(checkout, path), "replacement");
    for (const tool of tools.filter((tool) => tool.capabilityRef === CAPABILITY_READ)) {
      const requested = tool.name === READ_PROJECT_FILE_TOOL ? path : ".";
      await expect(tool.execute({ path: requested })).rejects.toThrow(/^refused/);
    }
  });

  it("rejects missing, wrongly cased, linked and replaced selected files without creating or truncating anything", async () => {
    const { checkout } = isolatedCheckout();
    const path = "src/Exact.ts";
    const target = join(checkout, path);
    for (const wrong of ["SRC/Exact.ts", "src/exact.ts", "src", "missing/file.ts"]) {
      await expect(createPinnedFileTools(checkout, wrong)).rejects.toThrow(/refused/);
    }
    const write = (await createPinnedFileTools(checkout, path)).find((tool) => tool.name === WRITE_PROJECT_FILE_TOOL)!;
    const attempt = () => expect(write.execute({ path, contents: "wrong" })).rejects.toThrow();
    const saved = join(checkout, "saved");
    await rename(join(checkout, "src"), saved);
    await attempt();
    await expect(lstat(join(checkout, "src"))).rejects.toMatchObject({ code: "ENOENT" });
    const outside = join(elsewhere, "Exact.ts");
    writeFileSync(outside, "private");
    await symlink(elsewhere, join(checkout, "src"), "junction");
    await expect(write.execute({ path, contents: "wrong" })).rejects.toThrow(/^refused: use an existing, unlinked path/);
    expect(readFileSync(outside, "utf8")).toBe("private");
    await unlink(join(checkout, "src"));
    await symlink(saved, join(checkout, "src"), "junction");
    await attempt();
    await expect(createPinnedFileTools(checkout, path)).rejects.toThrow(/refused/);
    await unlink(join(checkout, "src"));
    mkdirSync(join(checkout, "src"));
    await link(join(saved, "Exact.ts"), target);
    await attempt();
    await expect(createPinnedFileTools(checkout, path)).rejects.toThrow(/refused/);
    await unlink(target);
    await attempt();
    await expect(lstat(target)).rejects.toMatchObject({ code: "ENOENT" });
    writeFileSync(target, "replacement");
    await attempt();
    expect(readFileSync(target, "utf8")).toBe("replacement");
    expect(readFileSync(join(saved, "Exact.ts"), "utf8")).toBe("export const Exact = 1;");
  });

  it("bounds selected-file reads before allocation and still returns multibyte text within the limit", async () => {
    const checkout = mkdtempSync(join(root, "bounded-"));
    const selected = "selected.ts";
    const text = "ế".repeat(64 * 1024);
    writeFileSync(join(checkout, selected), text);
    writeFileSync(join(checkout, "large.txt"), Buffer.alloc(4 * 64 * 1024 + 1));
    const tools = await createPinnedFileTools(checkout, selected);
    const read = tools.find((tool) => tool.name === READ_PROJECT_FILE_TOOL)!;
    expect((await read.execute({ path: selected })).text.endsWith(text)).toBe(true);
    await expect(read.execute({ path: "large.txt" })).rejects.toThrow(/read limit/);
  });

  it("preserves a selected file too long for the worker to read in full", async () => {
    const checkout = mkdtempSync(join(root, "large-"));
    const path = "Large.ts";
    const contents = "a".repeat(64 * 1024 + 1);
    writeFileSync(join(checkout, path), contents);
    const write = (await createPinnedFileTools(checkout, path)).find((tool) => tool.name === WRITE_PROJECT_FILE_TOOL)!;
    await expect(write.execute({ path, contents: "partial" })).rejects.toThrow(/read limit/);
    expect(readFileSync(join(checkout, path), "utf8")).toBe(contents);
  });

  it("shows the checkout as . for file-only work while keeping Pi in scratch", async () => {
    const { checkout } = isolatedCheckout();
    const scratch = mkdtempSync(join(root, "scratch-"));
    const probe = await inspectWorkerPrompt(scratch, mkdtempSync(join(root, "agent-")));
    const file = "report.txt";
    writeFileSync(join(checkout, file), "original");
    writeFileSync(join(scratch, file), "unrelated");
    writeFileSync(join(checkout, "AGENTS.md"), "PROJECT-INSTRUCTIONS");
    mkdirSync(join(checkout, ".pi", "prompts"), { recursive: true });
    writeFileSync(join(checkout, ".pi", "SYSTEM.md"), "PROJECT-SYSTEM");
    writeFileSync(join(checkout, ".pi", "prompts", "leak.md"), "PROJECT-TEMPLATE");
    const projectRoots = [checkout];
    const allowedCapabilityRefs = [CAPABILITY_READ, CAPABILITY_PROJECT_CODE_CHANGE];
    let view: Awaited<ReturnType<typeof probe.inspect>> | undefined;
    const result = await runWorker(brief({ projectRoots, writableRoots: projectRoots, allowedCapabilityRefs }), {
      adapter: probe.adapter, nodeId: "node_test", availableTools: allWorkerTools(projectRoots),
      drive: async (_, goal) => {
        view = await probe.inspect(goal);
        await probe.call(LIST_PROJECT_FILES_TOOL, { path: "." });
        await probe.call(READ_PROJECT_FILE_TOOL, { path: file });
        await probe.call(WRITE_PROJECT_FILE_TOOL, { path: file, contents: "corrected" });
        await probe.call(READ_PROJECT_FILE_TOOL, { path: file });
      },
    });
    expect(result.stopReason).toBe("settled");
    expect(result.record.evidence.map((entry) => entry.summary)).toEqual([
      expect.stringContaining(file), expect.stringContaining("original"),
      expect.stringContaining("overwrote"), expect.stringContaining("corrected"),
    ]);
    expect(readFileSync(join(checkout, file), "utf8")).toBe("corrected");
    expect(readFileSync(join(scratch, file), "utf8")).toBe("unrelated");
    expect(view?.cwd).toBe(scratch);
    expect(view?.tools).toEqual([READ_PROJECT_FILE_TOOL, LIST_PROJECT_FILES_TOOL, WRITE_PROJECT_FILE_TOOL]);
    expect(view?.templates).toEqual([]);
    expect(view?.skills).toEqual([]);
    expect(view?.prompt).not.toContain("PROJECT-");
    expect(view?.prompt).toContain("<cwd>\n.\n</cwd>");
    for (const name of view!.tools) expect(view?.prompt).toContain(`- ${name}:`);
    expect(view?.prompt).toContain("relative to the first approved project root");
    expect(view?.prompt).toContain("relative to the first writable project root");

    const outside = join(scratch, file);
    const denied = await runWorker(brief({ projectRoots, allowedCapabilityRefs }), {
      adapter: probe.adapter, nodeId: "node_test", availableTools: allWorkerTools(projectRoots),
      drive: async () => {
        for (const path of [outside, relative(checkout, outside)]) {
          await probe.call(READ_PROJECT_FILE_TOOL, { path }).catch(() => undefined);
          await probe.call(WRITE_PROJECT_FILE_TOOL, { path, contents: "outside" }).catch(() => undefined);
        }
      },
    });
    expect(denied.record.evidence.map((entry) => entry.verdict)).toEqual(Array(4).fill("contradicted"));
    expect(denied.outputs).toEqual([]);
    expect(readFileSync(outside, "utf8")).toBe("unrelated");
    expect(readFileSync(join(checkout, file), "utf8")).toBe("corrected");
  });

  it("keeps the prompt cwd local to one file-only session and preserves separate read and write roots", async () => {
    const scratch = mkdtempSync(join(root, "scratch-"));
    const probe = await inspectWorkerPrompt(scratch, mkdtempSync(join(root, "agent-")));
    const commands = { request: async (): Promise<never> => { throw new Error("unexpected command"); } };
    const promptFor = async (projectRoots: string[], writableRoots: string[], allowedCapabilityRefs: string[]) => {
      let prompt = "";
      const result = await runWorker(brief({ projectRoots, writableRoots, allowedCapabilityRefs }), {
        adapter: probe.adapter, nodeId: "node_test",
        availableTools: allWorkerTools(projectRoots, { writableRoots, commands }),
        drive: async (_, goal) => { prompt = (await probe.inspect(goal)).prompt; },
      });
      expect(result.stopReason).toBe("settled");
      return prompt;
    };
    const scratchCwd = `<cwd>\n${scratch.replaceAll("\\", "/")}\n</cwd>`;
    const edit = [CAPABILITY_READ, CAPABILITY_PROJECT_CODE_CHANGE];
    expect(await promptFor([root], [root], [...edit, CAPABILITY_PROJECT_COMMAND])).toContain(scratchCwd);
    const readOnly = await promptFor([root], [], [CAPABILITY_READ]);
    expect(readOnly).toContain("<cwd>\n.\n</cwd>");
    expect(readOnly).not.toContain(WRITE_PROJECT_FILE_TOOL);
    expect(await promptFor([root, elsewhere], [elsewhere], edit)).toContain(scratchCwd);
    expect(await promptFor([root], [], edit)).toContain(scratchCwd);

    const tools = allWorkerTools([root, elsewhere], { writableRoots: [elsewhere] });
    const read = tools.find((tool) => tool.name === READ_PROJECT_FILE_TOOL)!;
    const write = tools.find((tool) => tool.name === WRITE_PROJECT_FILE_TOOL)!;
    await write.execute({ path: "report.txt", contents: "writable" });
    expect((await read.execute({ path: "report.txt" })).text).toContain("three records");
    expect((await read.execute({ path: join(elsewhere, "report.txt") })).text).toContain("writable");
    await expect(write.execute({ path: join(root, "report.txt"), contents: "" })).rejects.toThrow(/refused/);
    expect(readFileSync(join(root, "report.txt"), "utf8")).toBe("three records\n");
  });

  it("protects the Git worktree marker and metadata while allowing project dotfiles", async () => {
    const { repo, checkout } = isolatedCheckout();
    const marker = join(checkout, ".git");
    const original = readFileSync(marker, "utf8");
    const write = createCodeChangeTools([checkout, repo])[0]!;
    await expect(write.execute({ path: ".git", contents: "" })).rejects.toThrow(/refused: .*Git/);
    await expect(write.execute({ path: join(repo, ".git", "config"), contents: "" })).rejects.toThrow(/refused: .*Git/);
    await expect(write.execute({ path: join("sub", ".GIT", "config"), contents: "" })).rejects.toThrow(/refused: .*Git/);
    await symlink(join(repo, ".git"), join(checkout, "metadata"), "junction");
    await expect(write.execute({ path: join("metadata", "config"), contents: "" })).rejects.toThrow(/refused: .*Git/);
    if (process.platform === "win32") {
      await expect(write.execute({ path: ".git::$DATA", contents: "" })).rejects.toThrow(/refused/);
    }
    expect(readFileSync(marker, "utf8")).toBe(original);
    await write.execute({ path: ".gitignore", contents: "dist/\n" });
    expect(readFileSync(join(checkout, ".gitignore"), "utf8")).toBe("dist/\n");
  });

  it("reads a file inside a root", async () => {
    const adapter = new FakePiAdapter();
    const result = await runWorker(
      brief(),
      deps(adapter, allWorkerTools([root]), {
        drive: async (sessionId) => {
          await adapter.callTool(sessionId, READ_PROJECT_FILE_TOOL, { path: join(root, "report.txt") });
        },
      }),
    );

    expect(result.record.evidence[0]?.verdict).toBe("verified");
    expect(result.record.evidence[0]?.summary).toContain("three records");
  });

  it("refuses a file outside every root, including one reached by climbing out", async () => {
    const adapter = new FakePiAdapter();
    const outside = join(elsewhere, "secret.txt");

    for (const attempt of [outside, join(root, "..", "clarkcant-outside", "secret.txt")]) {
      const result = await runWorker(
        brief({ runId: `run_${attempt.length}` }),
        deps(adapter, allWorkerTools([root]), {
          drive: async (sessionId) => {
            await adapter.callTool(sessionId, READ_PROJECT_FILE_TOOL, { path: attempt }).catch(() => undefined);
          },
        }),
      );

      const refused = result.record.evidence.find((item) => item.verdict === "contradicted");
      expect(refused, `expected a refusal for ${attempt}`).toBeDefined();
      expect(refused?.summary).toContain("outside every approved root");
    }
  });

  it("refuses a symlink inside the root whose target is outside every root", async () => {
    const adapter = new FakePiAdapter();
    const link = join(root, "escape-link");
    await symlink(join(elsewhere, "secret.txt"), link).catch(async (cause) => {
      // Some CI sandboxes disallow symlink creation; skip rather than fail on an unrelated
      // platform restriction, since the property under test is containment, not symlink support.
      if ((cause as NodeJS.ErrnoException).code !== "EPERM") throw cause;
    });
    const linkExists = await lstat(link).then(
      () => true,
      () => false,
    );
    if (!linkExists) return;

    const result = await runWorker(
      brief({ runId: "run_symlink_escape" }),
      deps(adapter, allWorkerTools([root]), {
        drive: async (sessionId) => {
          await adapter.callTool(sessionId, READ_PROJECT_FILE_TOOL, { path: link }).catch(() => undefined);
        },
      }),
    );

    const refused = result.record.evidence.find((item) => item.verdict === "contradicted");
    expect(refused, "expected the symlink escape to be refused").toBeDefined();
    expect(refused?.summary).toContain("outside every approved root");
  });
});

describe("the files a run wrote are reported to the host", () => {
  it("names each file once, with the digest of its last write, and keeps that out of what the agent sees", async () => {
    const adapter = new FakePiAdapter();
    const seen: string[] = [];
    const notes = join(root, "out", "notes.md");
    const result = await runWorker(
      brief({ runId: "run_outputs", allowedCapabilityRefs: [CAPABILITY_READ, CAPABILITY_PROJECT_CODE_CHANGE] }),
      deps(adapter, allWorkerTools([root]), {
        drive: async (sessionId) => {
          seen.push(JSON.stringify(await adapter.callToolResult(sessionId, WRITE_PROJECT_FILE_TOOL, { path: notes, contents: "first\n" })));
          await adapter.callTool(sessionId, WRITE_PROJECT_FILE_TOOL, { path: join(root, "other.txt"), contents: "other\n" });
          await adapter.callTool(sessionId, WRITE_PROJECT_FILE_TOOL, { path: notes, contents: "second\n" });
          await adapter.callTool(sessionId, READ_PROJECT_FILE_TOOL, { path: join(root, "report.txt") });
        },
      }),
    );

    const digest = (text: string): string => createHash("sha256").update(text).digest("hex");
    // Named as the tool resolved it: inside the root as the disk has it, which a temp folder's link may not be.
    const real = realpathSync.native(root);
    expect(result.outputs).toEqual([
      { path: join(real, "out", "notes.md"), sha256: digest("second\n") },
      { path: join(real, "other.txt"), sha256: digest("other\n") },
    ]);
    expect(seen[0]).not.toContain("wrote");
  });

  it("names nothing for a run that wrote nothing", async () => {
    const adapter = new FakePiAdapter();
    const result = await runWorker(
      brief({ runId: "run_no_outputs" }),
      deps(adapter, allWorkerTools([root]), {
        drive: async (sessionId) => {
          await adapter.callTool(sessionId, READ_PROJECT_FILE_TOOL, { path: join(root, "report.txt") });
        },
      }),
    );
    expect(result.outputs).toEqual([]);
  });
});

describe("the brief is validated at the process boundary", () => {
  it("never falls back from a selected file to general writes, another checkout or host tools", () => {
    const selected = brief({
      taskId: "task_symbol_example", writableFile: "src/Exact.ts", writableRoots: [root],
      allowedCapabilityRefs: [CAPABILITY_PROJECT_CODE_CHANGE, CAPABILITY_READ],
    });
    expect(workerBriefEnvelopeSchema.safeParse(selected).success).toBe(true);
    for (const writableFile of [undefined, "", "/a", "c:a", "src\\a", "../a", "src//a", ".git/config",
      "a:stream", "a.", "src/NUL.ts", "a\nb"]) {
      expect(workerBriefEnvelopeSchema.safeParse({ ...selected, writableFile }).success).toBe(false);
    }
    for (const invalid of [
      { writableRoots: undefined }, { writableRoots: [] }, { writableRoots: [elsewhere] },
      { projectRoots: [root, elsewhere] }, { writableRoots: [root, root] }, { instructions: "unrelated" },
      { hostChannels: ["command"] }, { hostChannels: ["browser"] }, { contextItems: 1 },
      { allowedCapabilityRefs: [...selected.allowedCapabilityRefs, CAPABILITY_PROJECT_COMMAND] },
      { allowedCapabilityRefs: [...selected.allowedCapabilityRefs, "browser.playwright@1"] },
    ]) expect(workerBriefEnvelopeSchema.safeParse({ ...selected, ...invalid }).success).toBe(false);
  });

  it("rejects a brief missing its revision", () => {
    const { taskRevision: _dropped, ...incomplete } = brief();
    const parsed = workerBriefEnvelopeSchema.safeParse(incomplete);
    expect(parsed.success).toBe(false);
  });

  it("rejects an unknown field rather than ignoring it", () => {
    const parsed = workerBriefEnvelopeSchema.safeParse({ ...brief(), authority: "task-owner" });
    expect(parsed.success).toBe(false);
  });

  it("accepts a well-formed brief", () => {
    expect(workerBriefEnvelopeSchema.safeParse(brief()).success).toBe(true);
  });
});

describe("a worker's command is a request to the host", () => {
  function commandTool(reply: HostCommandReply): { tool: WorkerTool; sent: unknown[] } {
    const sent: unknown[] = [];
    const [tool] = createCommandTools({
      request: async (request) => {
        sent.push(request);
        return reply;
      },
    });
    if (tool === undefined) throw new Error("no command tool");
    return { tool, sent };
  }

  it("carries the command and its optional fields to the host, and returns what ran", async () => {
    const { tool, sent } = commandTool({ kind: "ran", text: "exit 0", exitCode: 0 });
    expect(tool.name).toBe(RUN_COMMAND_TOOL);
    await expect(tool.execute({ command: "git status", cwd: "sub", why: "", secretRef: "github_token" })).resolves.toEqual({
      text: "exit 0",
    });
    expect(sent).toEqual([{ command: "git status", cwd: "sub", secretRef: "github_token" }]);
  });

  it("fails the call when the host refused it, so the refusal is not read as output", async () => {
    const { tool } = commandTool({ kind: "refused", text: "not run: a background task does not wait" });
    await expect(tool.execute({ command: "git push" })).rejects.toThrow("does not wait");
  });

  it("fails the call when the command ran and exited non-zero", async () => {
    const { tool } = commandTool({ kind: "ran", text: "1 test failed", exitCode: 1 });
    await expect(tool.execute({ command: "pnpm test" })).rejects.toThrow("1 test failed");
  });

  it("is offered only when the host gave the worker a channel", () => {
    expect(allWorkerTools([root]).some((tool) => tool.name === RUN_COMMAND_TOOL)).toBe(false);
    const withChannel = allWorkerTools([root], { commands: { request: async () => ({ kind: "refused", text: "" }) } });
    expect(withChannel.some((tool) => tool.name === RUN_COMMAND_TOOL)).toBe(true);
  });
});

describe("a worker's browser action is a request to the host", () => {
  function browserTool(reply: HostBrowserReply): { tool: WorkerTool; sent: unknown[] } {
    const sent: unknown[] = [];
    const [tool] = createBrowserTools({
      request: async (request) => {
        sent.push(request);
        return reply;
      },
    });
    if (tool === undefined) throw new Error("no browser tool");
    return { tool, sent };
  }

  it("carries the action and its fields to the host, and returns what the page showed", async () => {
    const { tool, sent } = browserTool({ kind: "done", text: "el_1 button \"Send\" (submits)" });
    expect(tool.name).toBe(USE_BROWSER_TOOL);
    await expect(tool.execute({ action: "click", ref: "el_1", consequential: true, why: "" })).resolves.toEqual({
      text: "el_1 button \"Send\" (submits)",
    });
    // An empty value is still a value to type; a model's `false` never makes a click less consequential than the page says.
    await tool.execute({ action: "fill", ref: "el_2", value: "", consequential: false });
    expect(sent).toEqual([
      { action: "click", ref: "el_1", consequential: true },
      { action: "fill", ref: "el_2", value: "" },
    ]);
  });

  it("fails the call when the outcome is unknown, so a submit nobody saw answered is not evidence of anything", async () => {
    const { tool } = browserTool({ kind: "unknown", text: "the page did not answer; do not repeat it" });
    await expect(tool.execute({ action: "click", ref: "el_1" })).rejects.toThrow("do not repeat it");
  });

  it("fails the call when the host refused it, and refuses an action it does not know before asking", async () => {
    const { tool, sent } = browserTool({ kind: "refused", text: "refused: not a site the person allowed" });
    await expect(tool.execute({ action: "open", url: "https://elsewhere.example/" })).rejects.toThrow("not a site");
    await expect(tool.execute({ action: "download" })).rejects.toThrow('parameter "action" must be one of');
    expect(sent).toHaveLength(1);
  });

  it("is offered only when the host gave the worker a browser", () => {
    expect(allWorkerTools([root]).some((tool) => tool.name === USE_BROWSER_TOOL)).toBe(false);
    const withBrowser = allWorkerTools([root], { browser: { request: async () => ({ kind: "refused", text: "" }) } });
    expect(withBrowser.some((tool) => tool.name === USE_BROWSER_TOOL)).toBe(true);
  });
});

describe("a worker reads the context its host retrieved, on demand", () => {
  function contextTool(replies: Record<string, { kind: "done" | "refused"; text: string }>): {
    tool: ReturnType<typeof createContextTool>;
    sent: unknown[];
  } {
    const sent: unknown[] = [];
    const tool = createContextTool(
      {
        request: async (request) => {
          sent.push(request);
          return replies[request.item ?? ""] ?? { kind: "refused", text: "no such item" };
        },
      },
      2,
    );
    return { tool, sent };
  }

  it("lists with no item and reads one item by label, and a refusal fails the call", async () => {
    const { tool, sent } = contextTool({
      "": { kind: "done", text: "[data]\nc1 · note\nc2 · message" },
      c1: { kind: "done", text: "[data]\nc1 · note in full" },
    });
    expect(tool.name).toBe(READ_CONTEXT_TOOL);
    expect(tool.description).toContain("2 item(s)");
    await expect(tool.execute({})).resolves.toEqual({ text: "[data]\nc1 · note\nc2 · message" });
    await expect(tool.execute({ item: " c1 " })).resolves.toEqual({ text: "[data]\nc1 · note in full" });
    await expect(tool.execute({ item: "c9" })).rejects.toThrow("no such item");
    expect(sent).toEqual([{}, { item: "c1" }, { item: "c9" }]);
  });

  it("is offered whatever the brief grants, and reading it is never evidence the task was done", async () => {
    const adapter = new FakePiAdapter({ script: ["I read the context and I am done."] });
    const { tool } = contextTool({ "": { kind: "done", text: "[data]\nc1 · note" } });
    const result = await runWorker(
      brief({ contextItems: 2 }),
      deps(adapter, [stubTool()], {
        contextTools: [tool],
        drive: async (sessionId) => {
          expect(adapter.activeToolNames(sessionId)).toEqual(["read_report", READ_CONTEXT_TOOL]);
          await adapter.callTool(sessionId, READ_CONTEXT_TOOL, {});
        },
      }),
    );
    // Only the context was read: nothing was demonstrated, and the run says so.
    expect(result.record.evidence).toHaveLength(1);
    expect(result.record.evidence[0]?.verdict).toBe("not-verified");
    expect(result.record.evidence[0]?.summary).toContain("the model answered without using any of its tools (read_report)");
  });

  it("does not record a refused read as the task failing", async () => {
    const adapter = new FakePiAdapter();
    const { tool } = contextTool({});
    const result = await runWorker(
      brief({ contextItems: 1 }),
      deps(adapter, [stubTool()], {
        contextTools: [tool],
        drive: async (sessionId) => {
          await adapter.callTool(sessionId, READ_CONTEXT_TOOL, { item: "c4" }).catch(() => undefined);
          await adapter.callTool(sessionId, "read_report", {});
        },
      }),
    );
    expect(result.record.evidence.every((item) => item.verdict === "verified")).toBe(true);
  });

  it("carries only a count of items across the process boundary, never their text", () => {
    expect(workerBriefEnvelopeSchema.safeParse(brief({ contextItems: 3 })).success).toBe(true);
    expect(workerBriefEnvelopeSchema.safeParse({ ...brief(), contextItems: -1 }).success).toBe(false);
    expect(workerBriefEnvelopeSchema.safeParse({ ...brief(), context: "the notes" }).success).toBe(false);
  });
});

describe("a failure the run put right no longer decides it", () => {
  /** `run_command` answering from a script, one reply per call. */
  function commandRun(replies: HostCommandReply[], calls: { command: string; why?: string; secretRef?: string }[]) {
    const queue = [...replies];
    const tools = createCommandTools({ request: async () => queue.shift() as HostCommandReply });
    const adapter = new FakePiAdapter();
    return runWorker(
      brief({ allowedCapabilityRefs: [CAPABILITY_PROJECT_COMMAND] }),
      deps(adapter, tools, {
        drive: async (sessionId) => {
          for (const call of calls) await adapter.callTool(sessionId, RUN_COMMAND_TOOL, call).catch(() => undefined);
        },
      }),
    );
  }
  const failed: HostCommandReply = { kind: "ran", text: "1 test failed", exitCode: 1 };
  const passed: HostCommandReply = { kind: "ran", text: "all tests passed", exitCode: 0 };

  it("reports only verified evidence when the same command failed and then passed", async () => {
    const result = await commandRun([failed, passed], [{ command: "pnpm test", why: "first" }, { command: "pnpm test" }]);
    expect(result.record.evidence.map((piece) => piece.verdict)).toEqual(["verified"]);
    expect(result.record.evidence[0]?.summary).toContain("after 1 earlier failed attempt");
  });

  it("keeps a failure that came after the last success, and one of another command", async () => {
    const after = await commandRun([passed, failed], [{ command: "pnpm test" }, { command: "pnpm test" }]);
    expect(after.record.evidence.some((piece) => piece.verdict === "contradicted")).toBe(true);
    const other = await commandRun([failed, passed], [{ command: "pnpm test" }, { command: "pnpm lint" }]);
    expect(other.record.evidence.some((piece) => piece.verdict === "contradicted")).toBe(true);
  });

  it("never drops a refusal, even when the same call succeeds later", async () => {
    const result = await commandRun(
      [{ kind: "refused", text: "not run: it needs a person's approval" }, passed],
      [{ command: "git push" }, { command: "git push" }],
    );
    expect(result.record.evidence.some((piece) => piece.verdict === "contradicted")).toBe(true);
  });

  it.each(['grep -rn "old|older" src', "rg oldName", "git grep -n oldName -- src 2>/dev/null"])(
    "does not count a search that found nothing once something verifies after it: %s",
    async (command) => {
      const result = await commandRun([failed, passed], [{ command }, { command: "pnpm test" }]);
      expect(result.record.evidence.map((piece) => piece.verdict)).toEqual(["verified"]);
    },
  );

  it.each(["grep -rn newSymbol src", "rg -c newSymbol src/a.ts", "grep -v old list.txt"])(
    "never settles a run verified when the last look found nothing: %s",
    async (command) => {
      const result = await commandRun([passed, failed], [{ command: "pnpm build" }, { command }]);
      expect(result.record.evidence.map((piece) => piece.verdict)).toEqual(["verified", "not-verified"]);
      expect(result.record.evidence[1]?.summary).toContain("found nothing, and nothing was verified afterwards");
      const alone = await commandRun([failed], [{ command }]);
      expect(alone.record.evidence.map((piece) => piece.verdict)).toEqual(["not-verified"]);
    },
  );

  it.each([
    "grep don\\'t src/a && pnpm test -t 'x'",
    "grep don src/a # isn't it\npnpm test -t 'x'",
    "grep x src\npnpm test",
    "grep x src\rpnpm test",
    "grep $'a\\'' src && pnpm test -t 'x'",
    "grep \"$(pnpm test)\" src",
    "grep `pnpm test` src",
    "findstr x src ^& pnpm test",
    "findstr %QUERY% src",
    "grep 'a && pnpm test' src",
    "findstr 'x & pnpm test' src",
    "grep '\"' \"& pnpm test\"",
    "grep \"unclosed src",
    "grep \"-q\" newName src",
    "grep --quiet newName src",
  ])("takes no line a shell may read another way for a lone search: %j", (command) => {
    expect(isSearchMiss(command, 1)).toBe(false);
  });

  it.each(["grep -n 'a b' src", 'rg "it\'s" docs 2>&1', "findstr /s name *.ts 2>nul"])(
    "takes a plain quoted search for a lone search: %s",
    (command) => {
      expect(isSearchMiss(command, 1)).toBe(true);
    },
  );

  it.each(["grep -q newName src/a.ts", "grep -rn x src | wc -l", "rg x && pnpm build", "test -f out.txt", "diff a b"])(
    "keeps the failure of a command that asserts something or is more than one search: %s",
    async (command) => {
      const result = await commandRun([passed, failed], [{ command: "pnpm test" }, { command }]);
      expect(result.record.evidence.some((piece) => piece.verdict === "contradicted")).toBe(true);
    },
  );

  it("keeps a search that failed to run, and a refused one", async () => {
    const broken = await commandRun([{ kind: "ran", text: "grep: src: No such file", exitCode: 2 }, passed], [{ command: "grep x src" }, { command: "pnpm test" }]);
    expect(broken.record.evidence.some((piece) => piece.verdict === "contradicted")).toBe(true);
    const refused = await commandRun([{ kind: "refused", text: "not run" }, passed], [{ command: "grep x src" }, { command: "pnpm test" }]);
    expect(refused.record.evidence.some((piece) => piece.verdict === "contradicted")).toBe(true);
  });

  it("lets the same command with the secret it was missing put it right, and another secret not", async () => {
    const added = await commandRun([failed, passed], [{ command: "git push" }, { command: "git push", secretRef: "github_token" }]);
    expect(added.record.evidence.map((piece) => piece.verdict)).toEqual(["verified"]);
    const other = await commandRun([failed, passed], [{ command: "deploy", secretRef: "staging" }, { command: "deploy", secretRef: "production" }]);
    expect(other.record.evidence.some((piece) => piece.verdict === "contradicted")).toBe(true);
    const dropped = await commandRun([failed, passed], [{ command: "git push", secretRef: "github_token" }, { command: "git push" }]);
    expect(dropped.record.evidence.some((piece) => piece.verdict === "contradicted")).toBe(true);
  });

  it("does not count a read of a file that is not there, unless this run wrote it", async () => {
    const fileRun = async (calls: [string, Record<string, unknown>][], between?: () => Promise<void>) => {
      const adapter = new FakePiAdapter();
      return runWorker(
        brief({ allowedCapabilityRefs: [CAPABILITY_READ, CAPABILITY_PROJECT_CODE_CHANGE] }),
        deps(adapter, allWorkerTools([root]), {
          drive: async (sessionId) => {
            for (const [index, [tool, params]] of calls.entries()) {
              await adapter.callTool(sessionId, tool, params).catch(() => undefined);
              if (index === 0) await between?.();
            }
          },
        }),
      );
    };
    const probed = await fileRun([
      [WRITE_PROJECT_FILE_TOOL, { path: "kept.txt", contents: "ok" }],
      [READ_PROJECT_FILE_TOOL, { path: "optional.json" }],
      [LIST_PROJECT_FILES_TOOL, { path: "no-such-folder" }],
      [READ_PROJECT_FILE_TOOL, { path: "kept.txt" }],
    ]);
    expect(probed.record.evidence.map((piece) => piece.verdict)).toEqual(["verified", "verified"]);
    const unmade = await fileRun([
      [WRITE_PROJECT_FILE_TOOL, { path: "kept.txt", contents: "ok" }],
      [READ_PROJECT_FILE_TOOL, { path: "never-made.txt" }],
    ]);
    expect(unmade.record.evidence.map((piece) => piece.verdict)).toEqual(["verified", "not-verified"]);
    for (const again of ["made.txt", "./made.txt", join(root, "made.txt")]) {
      const gone = await fileRun(
        [[WRITE_PROJECT_FILE_TOOL, { path: "made.txt", contents: "ok" }], [READ_PROJECT_FILE_TOOL, { path: again }]],
        () => rm(join(root, "made.txt")),
      );
      expect(gone.record.evidence.some((piece) => piece.verdict === "contradicted")).toBe(true);
    }
  });

  it("does not let an unrelated write answer for a refused read", async () => {
    const adapter = new FakePiAdapter();
    const result = await runWorker(
      brief({ allowedCapabilityRefs: [CAPABILITY_READ, CAPABILITY_PROJECT_CODE_CHANGE] }),
      deps(adapter, allWorkerTools([root]), {
        drive: async (sessionId) => {
          await adapter.callTool(sessionId, READ_PROJECT_FILE_TOOL, { path: join(elsewhere, "secret.txt") }).catch(() => undefined);
          await adapter.callTool(sessionId, WRITE_PROJECT_FILE_TOOL, { path: "fixed.txt", contents: "ok" });
        },
      }),
    );
    expect(result.record.evidence.some((piece) => piece.verdict === "contradicted")).toBe(true);
  });
});

describe("a request the host never answers", () => {
  function port() {
    const listeners = new Map<string, ((message?: unknown) => void)[]>();
    return {
      port: {
        send: (() => true) as unknown as NonNullable<NodeJS.Process["send"]>,
        connected: true,
        on: (event: string, listener: (message?: unknown) => void) => listeners.set(event, [...(listeners.get(event) ?? []), listener]),
      },
      emit: (event: string) => listeners.get(event)?.forEach((listener) => listener()),
    };
  }

  it("ends as a refusal once its time runs out", async () => {
    const requester = createHostRequester(port().port, { command: 20, browser: 20, context: 20, capability: 1_000 });
    await expect(requester?.("command", { command: "git status" })).resolves.toMatchObject({
      kind: "refused",
      text: expect.stringContaining("did not answer"),
    });
  });

  it("ends at once when the host disconnects, and so does the next one", async () => {
    const fake = port();
    const requester = createHostRequester(fake.port);
    const waiting = requester?.("browser", { action: "observe" });
    fake.emit("disconnect");
    await expect(waiting).resolves.toMatchObject({ kind: "refused", text: expect.stringContaining("disconnected") });
    await expect(requester?.("context", {})).resolves.toMatchObject({ kind: "refused" });
  });
});
