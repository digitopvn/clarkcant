import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

/**
 * Exercise the pinned Pi SDK directly. An extension can read the composed prompt and return
 * `systemPrompt` from before_agent_start. That override lasts for the run, while structured
 * sections are recorded in the session transcript.
 */

const SDK_PACKAGE = "@earendil-works/pi-coding-agent";

/** One temporary directory for the loader construction, cleaned up at the end. */
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

async function loadSdk(): Promise<Record<string, unknown>> {
  return (await import(SDK_PACKAGE)) as unknown as Record<string, unknown>;
}

describe("the extension seam this feature depends on", () => {
  it("exports the loader, the session factory and the extension runtime", async () => {
    const sdk = await loadSdk();
    for (const name of ["DefaultResourceLoader", "createAgentSession", "ExtensionRunner", "defineTool"]) {
      expect(typeof sdk[name], `${name} is missing from ${SDK_PACKAGE}`).toBe("function");
    }
  });

  it("has a before_agent_start hook, and it is the one that can reach the system prompt", async () => {
    /*
     * Read from the runner's own source rather than from a type declaration: the hook names are string
     * literals in a Map lookup, so a renamed hook would still typecheck and would silently stop firing.
     * A feature that stops firing looks like a preference that does nothing.
     */
    const sdk = await loadSdk();
    const runner = sdk.ExtensionRunner as { toString(): string };
    const source = runner.toString();

    expect(source).toContain('snapshotEventHandlers(this.extensions, "before_agent_start")');
    // The handler's return value is what carries a modified prompt; without this branch the handler
    // would run and change nothing.
    expect(source).toContain("result.systemPrompt !== undefined");
    expect(source).toContain("emitBeforeAgentStart");
    // Pi 1.0 carries a returned prompt as the run's forced prompt; providers receive it as the leading system prompt.
    expect(source).toContain("forceSystemPrompt = result.systemPrompt");
  });

  it("passes the prompt the SDK composed into the hook, so an append can build on it", async () => {
    // The event carries `systemPrompt`, which is the composed base — not an empty string and not only
    // the user's text. If that changed, appending would produce a prompt missing every product and
    // security instruction, which is the failure this whole design exists to prevent.
    const sdk = await loadSdk();
    const source = (sdk.ExtensionRunner as { toString(): string }).toString();
    // A getter since 1.0: it renders the prompt as the options stand when the handler reads it.
    expect(source).toContain("renderCurrentSystemPrompt");
    expect(source).toContain("systemPromptOptions");
  });

  it("builds its base prompt from the loaded context, tools and model", async () => {
    const sdk = await loadSdk();
    const source = String((sdk.AgentSession as { prototype: { _rebuildSystemPrompt: unknown } }).prototype._rebuildSystemPrompt);
    const at = source.indexOf("_baseSystemPromptOptions = normalizeBuildSystemPromptOptions({");
    expect(at, "the SDK no longer assembles system prompt options where this test looks").toBeGreaterThan(0);

    const options = source.slice(at);
    for (const field of ["cwd", "customPrompt", "appendSystemPrompt", "selectedTools", "toolGuidelines", "hiddenTools", "model"]) {
      expect(options, `systemPromptOptions no longer carries ${field}`).toContain(field);
    }
    // The session seeds no custom sections. Normalization supplies an empty map for extensions.
    expect(options).not.toContain("sections:");
  });

  it("accepts named, hidden inline extension factories on the loader", async () => {
    // The shape the adapter passes. A named factory is what makes the extension identifiable in a
    // diagnostic, and `hidden` is what keeps it out of the list of the user's own extensions.
    const sdk = await loadSdk();
    const loader = sdk.DefaultResourceLoader as { prototype: { loadExtensionFactories: unknown } };
    const source = String(loader.prototype.loadExtensionFactories);
    expect(source).toContain("extensionFactories");
    expect(source).toContain("input.name");
    expect(source).toContain("hidden");
    expect(source).toContain("<inline:");
  });

  it("calls an inline factory with an api that can register the hook", async () => {
    /*
     * The end-to-end proof that the wiring shape is right: construct a real loader with a real inline
     * factory and assert the factory was called with an object that has `on`.
     *
     * This is the one test here that runs SDK code rather than reading it, and it is the one that would
     * catch a change in how factories are invoked.
     */
    const sdk = await loadSdk();
    const dir = mkdtempSync(join(tmpdir(), "cc-compat-"));
    dirs.push(dir);

    let received: string[] | undefined;
    const Loader = sdk.DefaultResourceLoader as new (options: Record<string, unknown>) => {
      reload(): Promise<unknown>;
    };

    const loader = new Loader({
      cwd: dir,
      agentDir: dir,
      extensionFactories: [
        {
          name: "clark-compat-probe",
          hidden: true,
          factory: (api: unknown) => {
            received = Object.keys(api as Record<string, unknown>);
            return {};
          },
        },
      ],
    });
    await loader.reload();

    expect(received, "the inline factory was never called").toBeDefined();
    expect(received).toContain("on");
  });
});

describe("the discovery switches an isolated worker session relies on", () => {
  it("leaves out an instructions file and a prompt template the loader would otherwise find, and still runs an inline factory", async () => {
    const sdk = await loadSdk();
    const dir = mkdtempSync(join(tmpdir(), "cc-compat-"));
    dirs.push(dir);
    writeFileSync(join(dir, "AGENTS.md"), "Instructions a worker must not be given.\n", "utf8");
    mkdirSync(join(dir, ".pi", "prompts"), { recursive: true });
    writeFileSync(join(dir, ".pi", "prompts", "leak.md"), "A template a worker must not expand.\n", "utf8");

    type Loader = {
      reload(): Promise<unknown>;
      getAgentsFiles(): { agentsFiles: unknown[] };
      getPrompts(): { prompts: unknown[] };
    };
    const Loader = sdk.DefaultResourceLoader as new (options: Record<string, unknown>) => Loader;
    const load = async (options: Record<string, unknown>): Promise<Loader> => {
      const loader = new Loader({ cwd: dir, agentDir: join(dir, "agent"), ...options });
      await loader.reload();
      return loader;
    };

    // The control: without the switches, the loader does find both, so the switches are what leaves them out.
    const open = await load({});
    expect(open.getAgentsFiles().agentsFiles.length).toBeGreaterThan(0);
    expect(open.getPrompts().prompts.length).toBeGreaterThan(0);

    let factoryCalled = false;
    const isolated = await load({
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      extensionFactories: [
        {
          name: "clark-compat-probe",
          hidden: true,
          factory: () => {
            factoryCalled = true;
            return {};
          },
        },
      ],
    });
    expect(isolated.getAgentsFiles().agentsFiles).toEqual([]);
    expect(isolated.getPrompts().prompts).toEqual([]);
    expect(factoryCalled).toBe(true);
  });
});

describe("the public tool surface the adapter relies on instead of the session's own tool list", () => {
  /**
   * A real session, with no provider and no credential: creating one and changing its tools sends nothing.
   *
   * The adapter's tool boundary is three SDK behaviours, and each is a fact about the installed package rather
   * than about the adapter: the allowlist decides what exists at all, `setActiveToolsByName` can only choose from
   * that, and a tool with the default exposure stops being callable from other tools once it is narrowed away.
   */
  async function session(tools: string[], created: { name: string; exposure?: string }[]) {
    const sdk = await loadSdk();
    const { toSdkTool } = await import("../src/real.ts");
    const dir = mkdtempSync(join(tmpdir(), "cc-compat-tools-"));
    dirs.push(dir);
    const Loader = sdk.DefaultResourceLoader as new (options: Record<string, unknown>) => { reload(): Promise<unknown> };
    const loader = new Loader({
      cwd: dir,
      agentDir: dir,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    });
    await loader.reload();
    type Session = {
      getActiveToolNames(): string[];
      getCallableToolNames(): string[];
      getAllTools(): { name: string; exposure: string }[];
      setActiveToolsByName(names: string[]): void;
      readonly systemPrompt: string;
      readonly extensionRunner: import("@earendil-works/pi-coding-agent").ExtensionRunner;
      readonly messages: unknown[];
      readonly isStreaming: boolean;
      readonly thinkingLevel: string;
      setModel(model: unknown, options?: { persist?: boolean }): Promise<void>;
      setThinkingLevel(level: string, options?: { persist?: boolean }): void;
      dispose(): void;
    };
    const create = sdk.createAgentSession as (options: Record<string, unknown>) => Promise<{ session: Session }>;
    const manager = sdk.SessionManager as { inMemory(cwd: string): unknown };
    const result = await create({
      cwd: dir,
      agentDir: dir,
      sessionManager: manager.inMemory(dir),
      resourceLoader: loader,
      tools,
      customTools: created.map(({ name, exposure }) => ({
        // The adapter's own conversion, so what is asserted is the exposure its tools really get.
        ...toSdkTool(sdk as never, {
          name,
          label: name,
          description: name,
          // What puts a tool in the prompt's "Available tools" list; unique so the prompt can be searched for it.
          promptSnippet: `snippet-of-${name}`,
          // What tells the model when to prefer the tool; unique for the same reason.
          promptGuidelines: [`guideline-of-${name}`],
          parameters: { type: "object", properties: {} },
          execute: async () => ({ text: name }),
        }),
        ...(exposure === undefined ? {} : { exposure }),
      })),
    });
    return result.session;
  }

  it("gives before_agent_start an empty section map and the session's current tool selection", async () => {
    const live = await session(["a"], [{ name: "a" }]);
    try {
      const runner = live.extensionRunner;
      const options = runner.createCommandContext().getSystemPromptOptions();
      const result = await runner.emitBeforeAgentStart({ messageType: "user", prompt: "probe" }, options);
      expect(result.systemPromptOptions.sections).toEqual({});
      expect(result.systemPromptOptions.selectedTools).toEqual(["a"]);
      expect(result.systemPromptOptions.toolGuidelines.a).toEqual(["guideline-of-a"]);
    } finally {
      live.dispose();
    }
  });

  it("has the accessors the adapter reads and the one method it writes through", async () => {
    const live = await session(["a"], [{ name: "a" }]);
    try {
      expect(typeof live.getActiveToolNames).toBe("function");
      expect(typeof live.getCallableToolNames).toBe("function");
      expect(typeof live.setActiveToolsByName).toBe("function");
      expect(Array.isArray(live.messages)).toBe(true);
    } finally {
      live.dispose();
    }
  });

  it("has the in-place model and thinking-level setters, and a fresh session is not mid-run", async () => {
    const created = await session(["a"], [{ name: "a" }]);
    try {
      expect(typeof created.setModel).toBe("function");
      expect(typeof created.setThinkingLevel).toBe("function");
      expect(created.isStreaming).toBe(false);
      // Session-only by default: no `persist`, so nothing is written to the agent directory's defaults.
      created.setThinkingLevel("off");
      expect(created.thinkingLevel).toBe("off");
    } finally {
      created.dispose();
    }
  });

  it("never registers a tool the allowlist leaves out, however it is asked for afterwards", async () => {
    const live = await session(["a", "b"], [{ name: "a" }, { name: "b" }, { name: "c" }]);
    try {
      expect(live.getActiveToolNames()).toEqual(["a", "b"]);
      expect(live.getAllTools().map((tool) => tool.name)).toEqual(["a", "b"]);

      // Neither a created tool outside the allowlist nor one of the SDK's own file tools can be activated.
      live.setActiveToolsByName(["a", "b", "c", "read", "bash"]);
      expect(live.getActiveToolNames()).toEqual(["a", "b"]);
      expect(live.getCallableToolNames()).toEqual(["a", "b"]);
    } finally {
      live.dispose();
    }
  });

  it("gives the adapter's tools the direct exposure, so narrowing one away also stops other tools calling it", async () => {
    const live = await session(["a", "b"], [{ name: "a" }, { name: "b" }]);
    try {
      expect(live.getAllTools().map((tool) => tool.exposure)).toEqual(["direct", "direct"]);

      live.setActiveToolsByName(["a"]);
      expect(live.getActiveToolNames()).toEqual(["a"]);
      // Not callable through a nested call either, and no longer described to the model.
      expect(live.getCallableToolNames()).toEqual(["a"]);
      expect(live.systemPrompt).toContain("snippet-of-a");
      expect(live.systemPrompt).not.toContain("snippet-of-b");
      // A guideline travels with its tool: stated while the tool is active, gone once it is narrowed away.
      expect(live.systemPrompt).toContain("guideline-of-a");
      expect(live.systemPrompt).not.toContain("guideline-of-b");

      live.setActiveToolsByName(["a", "b"]);
      expect(live.getActiveToolNames()).toEqual(["a", "b"]);
      expect(live.systemPrompt).toContain("snippet-of-b");
    } finally {
      live.dispose();
    }
  });

  it("keeps a tool with a non-direct exposure callable from other tools after it is narrowed away", async () => {
    /*
     * The control for the test above, and the reason visibility is never treated as authorization: the day a tool
     * is given `codemode` or `deferred` exposure, taking it out of the active set no longer takes it out of reach.
     * Only the allowlist and the host's own check on each call do that.
     */
    const live = await session(["a", "d"], [{ name: "a" }, { name: "d", exposure: "codemode" }]);
    try {
      live.setActiveToolsByName(["a"]);
      expect(live.getActiveToolNames()).toEqual(["a"]);
      expect(live.getCallableToolNames()).toEqual(["a", "d"]);
    } finally {
      live.dispose();
    }
  });
});

describe("the SDK 1.10.0 handoff for already processed late steers", () => {
  // No public option skips input handlers. continueQueued enters _startRun where prompt does,
  // and relies on its onStarted callback to distinguish failed preparation from a started run.
  // A runtime shape check cannot detect a moved callback or a changed nextTurn consumption point.
  const UPDATE =
    "review how AgentSession queues input, prepares and starts a run, then update continueQueued in " +
    "packages/pi-adapter/src/real.ts and packages/pi-adapter/test/fixtures/sdk-1.10.0-prompt.txt";

  /** The stored copies, by title. */
  function storedCopies(): Map<string, string> {
    const text = readFileSync(new URL("./fixtures/sdk-1.10.0-prompt.txt", import.meta.url), "utf8");
    const copies = new Map<string, string>();
    const parts = text.split(/^=== (.+) ===$/m);
    for (let index = 1; index < parts.length; index += 2) copies.set(parts[index] ?? "", parts[index + 1] ?? "");
    return copies;
  }

  /** Source with every run of whitespace removed, so only a change to the code itself is a difference. */
  const normalized = (source: string): string => source.replace(/\s+/g, "");

  async function liveSources(): Promise<Map<string, string>> {
    const sdk = await loadSdk();
    const session = (sdk.AgentSession as { prototype: Record<string, { toString(): string }> }).prototype;
    const runner = (sdk.ExtensionRunner as { prototype: Record<string, { toString(): string }> }).prototype;
    const live = new Map<string, string>();
    for (const name of [
      "prompt", "_preparePrompt", "_queueUserInput", "_validateModelAndAuth", "_startRun", "_prepareRun",
      "_flushPendingBashMessages", "_flushPendingCustomMessages", "_normalizePromptImages", "_preparePromptAndToolLoadout",
    ]) {
      live.set(`AgentSession.${name}`, String(session[name] ?? "(missing)"));
    }
    live.set("ExtensionRunner.emitBeforeAgentStart", String(runner.emitBeforeAgentStart ?? "(missing)"));
    return live;
  }

  it("retains the reviewed input, preparation and run sequence", async () => {
    const stored = storedCopies();
    const live = await liveSources();
    expect([...stored.keys()].sort()).toEqual([...live.keys()].sort());
    for (const [title, source] of live) {
      expect(normalized(source), `SDK ${title} changed: ${UPDATE}`).toBe(normalized(stored.get(title) ?? ""));
    }
  });
});
