import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { RealPiAdapter, type RealPiAdapterOptions, SELF_WORD_INSTRUCTION } from "../src/index.ts";

/**
 * The personal-instructions callback, wired into the real adapter.
 *
 * Two claims, and neither can be checked from the composition module alone:
 *
 *   - the callback actually reaches the resource loader as an inline extension, rather than being a
 *     function this adapter accepts and drops;
 *   - the handler the extension registers appends a section to the prompt the SDK composed, so the
 *     product and security instructions survive.
 *
 * The second is the one that matters. A wiring mistake here would look like a feature that works —
 * the user's text would reach the model — while quietly having replaced the tool and security
 * instructions that came before it.
 *
 * The callback is deliberately read *per call* rather than once, because that is the promise of the
 * feature: a preference written while the app is open reaches the next turn, not the next session.
 */

/** A stand-in for the prompt the SDK assembles, with the instructions that must survive. */
const BASE_PROMPT = [
  "You are ClarkCant.",
  "",
  "## Product invariants",
  "",
  "Conversation is the primary surface.",
  "",
  "## Security",
  "",
  "Never print a credential.",
].join("\n");

/**
 * A stub SDK that behaves like the real one where it matters here.
 *
 * It records the loader options so a test can see what the adapter passed, and it calls the inline
 * factory with an api whose `on` registers a handler — the same shape the real SDK uses, verified
 * separately against the installed package by the compatibility spec.
 */
function stubSdk() {
  const registered = new Map<string, (event: { systemPrompt: string }) => { systemPrompt: string }>();
  const loaderOptions: Record<string, unknown>[] = [];

  class StubLoader {
    constructor(options: Record<string, unknown>) {
      loaderOptions.push(options);
    }

    async reload(): Promise<void> {
      for (const entry of (this as unknown as { factories?: { factory: (api: unknown) => void }[] }).factories ?? []) {
        entry.factory({
          on: (event: string, handler: (event: { systemPrompt: string }) => { systemPrompt: string }) => {
            registered.set(event, handler);
          },
        });
      }
    }
  }

  // The options object is captured on construction; the factories are read back out of it on reload so
  // the stub does not need to duplicate the adapter's field names.
  const module_ = {
    getAgentDir: () => process.cwd(),
    DefaultResourceLoader: class extends StubLoader {
      constructor(options: Record<string, unknown>) {
        super(options);
        // Hand the recorded factories to the base class so `reload` can call them.
        (this as unknown as { factories?: unknown }).factories = options.extensionFactories;
      }
    },
    SessionManager: { inMemory: () => ({}), create: () => ({}) },
    createAgentSession: async () => ({
      session: {
        sessionId: "pi-session-stub",
        sessionFile: undefined,
        subscribe: () => () => undefined,
        prompt: async () => undefined,
        abort: async () => undefined,
        dispose: () => undefined,
        getActiveToolNames: () => [],
        agent: { waitForIdle: async () => undefined },
      },
    }),
    ModelRuntime: { create: async () => ({ getModels: () => [], getProviders: () => [] }) },
  };

  return { module: module_, registered, loaderOptions };
}

function adapterWith(
  sdk: ReturnType<typeof stubSdk>,
  personalInstructions?: (sessionId: string | undefined) => string | undefined,
): RealPiAdapter {
  // SAFETY: the stub implements exactly the SDK surface this adapter touches. TypeScript cannot verify a
  // deliberate partial stand-in against the SDK's whole module type, and loading the real SDK here would
  // turn a wiring assertion into a provider call.
  return new RealPiAdapter({
    cwd: process.cwd(),
    ...(personalInstructions === undefined ? {} : { personalInstructions }),
    sdk: sdk.module as unknown as NonNullable<RealPiAdapterOptions["sdk"]>,
  });
}

describe("the callback reaches the loader as an inline extension", () => {
  it("registers the callback's factory named and hidden, after the one for Clark's own words", async () => {
    const sdk = stubSdk();
    await adapterWith(sdk, () => "Prefer concise answers.").createWorkerSession({
      goal: "g",
      projectRoots: [],
      allowedCapabilityRefs: [],
    });

    const options = sdk.loaderOptions.at(0);
    const factories = options?.extensionFactories as { name?: string; hidden?: boolean }[] | undefined;
    expect(factories?.map((factory) => factory.name)).toEqual(["clark-self-word", "clark-personal-instructions"]);
    // Hidden, so a list of "extensions on this machine" does not invite somebody to disable the feature
    // they just configured.
    expect(factories?.every((factory) => factory.hidden === true)).toBe(true);
  });

  it("tells the model Clark's word for itself once, before whatever the person added", async () => {
    const sdk = stubSdk();
    await adapterWith(sdk, () => "Gọi mình là em.").createWorkerSession({ goal: "g", projectRoots: [], allowedCapabilityRefs: [] });
    type Handler = (event: { systemPrompt: string }) => { systemPrompt: string };
    const handlers: Handler[] = [];
    for (const entry of sdk.loaderOptions.at(0)?.extensionFactories as { factory: (api: unknown) => void }[]) {
      entry.factory({ on: (_event: string, handler: Handler) => void handlers.push(handler) });
    }
    const run = (prompt: string) => handlers.reduce((current, handler) => handler({ systemPrompt: current }).systemPrompt, prompt);

    const prompt = run(run(BASE_PROMPT));

    expect(prompt.startsWith(BASE_PROMPT)).toBe(true);
    expect(prompt.split(SELF_WORD_INSTRUCTION)).toHaveLength(2);
    expect(prompt.indexOf(SELF_WORD_INSTRUCTION)).toBeLessThan(prompt.indexOf("Gọi mình là em."));
  });

  it("registers only Clark's own words when nothing supplies instructions", async () => {
    const sdk = stubSdk();
    await adapterWith(sdk).createWorkerSession({ goal: "g", projectRoots: [], allowedCapabilityRefs: [] });
    // An absent callback is the state of a node with no personal instructions configured: nothing is carried for it.
    const factories = sdk.loaderOptions.at(0)?.extensionFactories as { name?: string }[];
    expect(factories.map((factory) => factory.name)).toEqual(["clark-self-word"]);
  });

  it("registers a before_agent_start handler, which is the hook the section is appended in", async () => {
    const sdk = stubSdk();
    await adapterWith(sdk, () => "Prefer concise answers.").createWorkerSession({
      goal: "g",
      projectRoots: [],
      allowedCapabilityRefs: [],
    });
    expect([...sdk.registered.keys()]).toEqual(["before_agent_start"]);
  });
});

describe("an isolated session loads nothing from the machine", () => {
  const DISCOVERY = ["noExtensions", "noSkills", "noPromptTemplates", "noThemes", "noContextFiles"];

  it("turns off every kind of discovery the loader has, and still applies the adapter's own extension", async () => {
    const sdk = stubSdk();
    await new RealPiAdapter({
      cwd: process.cwd(),
      isolated: true,
      personalInstructions: () => "Prefer concise answers.",
      sdk: sdk.module as unknown as NonNullable<RealPiAdapterOptions["sdk"]>,
    }).createWorkerSession({ goal: "g", projectRoots: [], allowedCapabilityRefs: [] });

    const options = sdk.loaderOptions.at(0) ?? {};
    for (const flag of DISCOVERY) expect(options[flag], flag).toBe(true);
    expect(options.extensionFactories).toHaveLength(2);
  });

  it("holds what the SDK discovers to the session's guard before a prompt is built from it", async () => {
    const sdk = stubSdk();
    const refused: string[] = [];
    // Skills are checked on their whole file, so each one the loader would offer is a real file.
    const dir = mkdtempSync(join(tmpdir(), "cc-guard-skills-"));
    const okSkill = join(dir, "ok.md");
    const badBody = join(dir, "bad-body.md");
    writeFileSync(okSkill, "---\nname: ok\n---\nFollow the steps.\n");
    writeFileSync(badBody, "---\nname: bad-body\n---\nUse NOT-FOR-THE-MODEL to sign in.\n");
    await new RealPiAdapter({
      cwd: process.cwd(),
      sdk: sdk.module as unknown as NonNullable<RealPiAdapterOptions["sdk"]>,
    }).createWorkerSession({
      goal: "g",
      projectRoots: [],
      allowedCapabilityRefs: [],
      contextGuard: ({ source, text }) => {
        const ok = !text.includes("NOT-FOR-THE-MODEL");
        if (!ok) refused.push(source);
        return ok;
      },
    });

    const options = sdk.loaderOptions.at(0) as Record<string, (base: never) => unknown>;
    expect(
      options.agentsFilesOverride?.({
        agentsFiles: [
          { path: "/repo/AGENTS.md", content: "Use pnpm." },
          { path: "/repo/CLAUDE.md", content: "token NOT-FOR-THE-MODEL" },
        ],
      } as never),
    ).toEqual({ agentsFiles: [{ path: "/repo/AGENTS.md", content: "Use pnpm." }] });
    expect(options.systemPromptOverride?.("NOT-FOR-THE-MODEL" as never)).toBeUndefined();
    expect(options.systemPromptOverride?.("You are helpful." as never)).toBe("You are helpful.");
    expect(options.appendSystemPromptOverride?.(["keep", "NOT-FOR-THE-MODEL"] as never)).toEqual(["keep"]);
    expect(
      options.skillsOverride?.({
        skills: [
          { name: "ok", description: "fine", filePath: okSkill },
          { name: "bad", description: "NOT-FOR-THE-MODEL", filePath: okSkill },
          // Fine to list, but its body is what a `/skill:bad-body` message would be expanded into.
          { name: "bad-body", description: "fine", filePath: badBody },
          // A file that cannot be read cannot be checked, so the skill is not offered.
          { name: "gone", description: "fine", filePath: join(dir, "gone.md") },
        ],
        diagnostics: [],
      } as never),
    ).toEqual({ skills: [{ name: "ok", description: "fine", filePath: okSkill }], diagnostics: [] });
    expect(
      options.promptsOverride?.({
        prompts: [
          { name: "ok", description: "d", content: "fine" },
          { name: "bad", description: "d", content: "NOT-FOR-THE-MODEL" },
        ],
        diagnostics: [],
      } as never),
    ).toEqual({ prompts: [{ name: "ok", description: "d", content: "fine" }], diagnostics: [] });
    expect(refused).toEqual([
      "/repo/CLAUDE.md",
      "system-prompt",
      "append-system-prompt",
      "skill:bad",
      "skill:bad-body",
      "prompt:bad",
    ]);
    rmSync(dir, { recursive: true, force: true });
  });

  it("builds each guarded session its own loader, with that session's guard", async () => {
    const sdk = stubSdk();
    const adapter = new RealPiAdapter({ cwd: process.cwd(), sdk: sdk.module as unknown as NonNullable<RealPiAdapterOptions["sdk"]> });
    const brief = { goal: "g", projectRoots: [], allowedCapabilityRefs: [] };
    // Two sessions on models with different ceilings: a file one may receive and the other may not.
    await adapter.createWorkerSession({ ...brief, contextGuard: () => true });
    await adapter.createWorkerSession({ ...brief, contextGuard: () => false });
    expect(sdk.loaderOptions).toHaveLength(2);
    const files = { agentsFiles: [{ path: "/repo/AGENTS.md", content: "Mail someone@example.com" }] };
    const allow = sdk.loaderOptions[0] as Record<string, (base: never) => unknown>;
    const deny = sdk.loaderOptions[1] as Record<string, (base: never) => unknown>;
    expect(allow.agentsFilesOverride?.(files as never)).toEqual(files);
    expect(deny.agentsFilesOverride?.(files as never)).toEqual({ agentsFiles: [] });
  });

  it("leaves discovery as the SDK has it for a session that is not isolated", async () => {
    const sdk = stubSdk();
    await adapterWith(sdk).createWorkerSession({ goal: "g", projectRoots: [], allowedCapabilityRefs: [] });
    const options = sdk.loaderOptions.at(0) ?? {};
    for (const flag of DISCOVERY) expect(options[flag], flag).toBeUndefined();
  });
});

describe("the handler appends to the prompt the SDK composed", () => {
  it("keeps the product and security instructions and adds the user's after them", async () => {
    const sdk = stubSdk();
    await adapterWith(sdk, () => "Use TypeScript for code examples.").createWorkerSession({
      goal: "g",
      projectRoots: [],
      allowedCapabilityRefs: [],
    });

    const handler = sdk.registered.get("before_agent_start");
    expect(handler).toBeDefined();
    const result = handler?.({ systemPrompt: BASE_PROMPT });
    const composed = result?.systemPrompt ?? "";

    // The instructions that must survive, in their original order.
    expect(composed).toContain("## Product invariants");
    expect(composed).toContain("## Security");
    expect(composed).toContain("Never print a credential.");
    expect(composed.startsWith(BASE_PROMPT)).toBe(true);

    // And the user's text, after them.
    expect(composed.indexOf("## Personal instructions")).toBeGreaterThan(composed.indexOf("## Security"));
    expect(composed).toContain("Use TypeScript for code examples.");
  });

  it("returns the base prompt untouched when the preference is empty", async () => {
    const sdk = stubSdk();
    await adapterWith(sdk, () => undefined).createWorkerSession({
      goal: "g",
      projectRoots: [],
      allowedCapabilityRefs: [],
    });
    const handler = sdk.registered.get("before_agent_start");
    expect(handler?.({ systemPrompt: BASE_PROMPT }).systemPrompt).toBe(BASE_PROMPT);
  });

  it("reads the callback on every turn, so a change reaches the next one", async () => {
    // The whole promise of the feature: writing a preference while the app is open must reach the next
    // turn. A callback captured once at session creation would make it a restart instead.
    const sdk = stubSdk();
    let current = "First version.";
    await adapterWith(sdk, () => current).createWorkerSession({
      goal: "g",
      projectRoots: [],
      allowedCapabilityRefs: [],
    });

    const handler = sdk.registered.get("before_agent_start");
    expect(handler?.({ systemPrompt: BASE_PROMPT }).systemPrompt).toContain("First version.");

    current = "Second version.";
    const next = handler?.({ systemPrompt: BASE_PROMPT }).systemPrompt ?? "";
    expect(next).toContain("Second version.");
    // And exactly one section, because the handler composes from the base it is given rather than from
    // its own previous output.
    expect(next.split("## Personal instructions").length - 1).toBe(1);
  });

  it("asks the host for the session whose run is starting, so it can give exactly what it checked for that session", async () => {
    const sdk = stubSdk();
    const asked: (string | undefined)[] = [];
    await adapterWith(sdk, (sessionId) => {
      asked.push(sessionId);
      return sessionId === "pi-session-stub" ? "Checked for this session." : undefined;
    }).createWorkerSession({ goal: "g", projectRoots: [], allowedCapabilityRefs: [] });

    const handler = sdk.registered.get("before_agent_start") as
      | ((event: { systemPrompt: string }, ctx?: unknown) => { systemPrompt: string })
      | undefined;
    const ctx = { sessionManager: { getSessionId: () => "pi-session-stub" } };
    expect(handler?.({ systemPrompt: BASE_PROMPT }, ctx).systemPrompt).toContain("Checked for this session.");
    // A run the SDK does not name a session for is given nothing rather than a guess.
    expect(handler?.({ systemPrompt: BASE_PROMPT }).systemPrompt).toBe(BASE_PROMPT);
    expect(asked).toEqual(["pi-session-stub", undefined]);
  });

  it("does not put the user's text into the turn's prompt", async () => {
    /*
     * The user's instructions belong in the system prompt, not prefixed onto the message. Asserted because
     * prefixing the user prompt is the tempting shortcut, and it is the one the plan forbids: it would make
     * the text look like part of the user's own request, and it would not be replaced between turns.
     */
    const sdk = stubSdk();
    const prompts: string[] = [];
    const adapter = new RealPiAdapter({
      cwd: process.cwd(),
      personalInstructions: () => "SECRET-PREFERENCE-TEXT",
      sdk: {
        ...sdk.module,
        createAgentSession: async () => ({
          session: {
            sessionId: "s",
            sessionFile: undefined,
            subscribe: () => () => undefined,
            prompt: async (text: string) => {
              prompts.push(text);
            },
            abort: async () => undefined,
            dispose: () => undefined,
            getActiveToolNames: () => [],
            agent: { waitForIdle: async () => undefined },
          },
        }),
      } as unknown as NonNullable<RealPiAdapterOptions["sdk"]>,
    });

    const handle = await adapter.createWorkerSession({ goal: "g", projectRoots: [], allowedCapabilityRefs: [] });
    await adapter.prompt(handle.sessionId, "what is the weather");

    expect(prompts).toEqual(["what is the weather"]);
    expect(prompts.join("")).not.toContain("SECRET-PREFERENCE-TEXT");
  });
});
