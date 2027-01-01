import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PERSONAL_INSTRUCTIONS_HEADING, RealPiAdapter, type RealPiAdapterOptions } from "../src/index.ts";

/**
 * Personal instructions across turns, on the real Pi session: what each request carries after they are written,
 * changed and removed, and why they are the run's forced prompt rather than one of Pi's prompt sections.
 */

const SDK_PACKAGE = "@earendil-works/pi-coding-agent";

let root: string;
const savedHome = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cc-prompt-churn-"));
  mkdirSync(join(root, "work", ".git"), { recursive: true });
  mkdirSync(join(root, "agent"), { recursive: true });
  // The loader also reads the person's own folders under their home.
  process.env.HOME = join(root, "home");
  process.env.USERPROFILE = join(root, "home");
});

afterEach(() => {
  for (const [key, value] of Object.entries(savedHome)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

interface Seen {
  /** Every whole provider request, system prompt included, as JSON, in order. */
  requests: string[];
  branch: () => string;
}

interface Factory {
  name: string;
  factory: (api: { on: (event: string, handler: (event: never) => unknown) => void }) => void;
}

/** A session on the real SDK whose model answers at once and records what it was sent. */
async function session(options: Partial<RealPiAdapterOptions>, extra: Factory[] = []) {
  const sdk = (await import(SDK_PACKAGE)) as unknown as Record<string, unknown> & {
    ModelRuntime: { create: (options: object) => Promise<unknown> };
    createAgentSession: (options: unknown) => Promise<{
      session: { agent: { streamFunction: unknown }; sessionManager: { getBranch(): unknown } };
    }>;
    DefaultResourceLoader: new (options: Record<string, unknown>) => object;
  };
  const seen: Seen = { requests: [], branch: () => "" };
  const stream = (model: { api: string; provider: string; id: string }, context: unknown) => {
    seen.requests.push(JSON.stringify(context));
    const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
    const message = {
      role: "assistant",
      content: [{ type: "text", text: "ok" }],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: { ...zero, totalTokens: 0, cost: zero },
      stopReason: "stop",
      timestamp: Date.now(),
    };
    return {
      result: async () => message,
      async *[Symbol.asyncIterator]() {
        yield { type: "done", reason: "stop", message };
      },
    };
  };
  class Loader extends sdk.DefaultResourceLoader {
    constructor(given: Record<string, unknown>) {
      super({ ...given, extensionFactories: [...((given.extensionFactories as unknown[] | undefined) ?? []), ...extra] });
    }
  }
  const createRuntime = (given: object) => sdk.ModelRuntime.create({ ...given, modelsPath: null, refreshOnCreate: false });
  const catalogue = (await createRuntime({})) as {
    getProviders: () => { id: string }[];
    getModels: (provider: string) => { id: string }[];
  };
  const provider = catalogue.getProviders().find((entry) => catalogue.getModels(entry.id).length > 0);
  if (provider === undefined) throw new Error("the SDK's catalogue offers no model");
  const adapter = new RealPiAdapter({
    cwd: join(root, "work"),
    agentDir: join(root, "agent"),
    model: { provider: provider.id, id: catalogue.getModels(provider.id)[0]?.id ?? "" },
    apiKey: "test-only-key",
    sdk: {
      ...sdk,
      DefaultResourceLoader: Loader,
      ModelRuntime: { create: createRuntime },
      createAgentSession: async (given: unknown) => {
        const created = await sdk.createAgentSession(given);
        created.session.agent.streamFunction = stream;
        seen.branch = () => JSON.stringify(created.session.sessionManager.getBranch());
        return created;
      },
    } as unknown as NonNullable<RealPiAdapterOptions["sdk"]>,
    ...options,
  });
  const handle = await adapter.createWorkerSession({ goal: "answer", projectRoots: [], allowedCapabilityRefs: [] });
  const ask = async (text: string): Promise<string> => {
    await adapter.prompt(handle.sessionId, text);
    return seen.requests.at(-1) ?? "";
  };
  return { seen, ask, dispose: () => adapter.dispose(handle.sessionId) };
}

const count = (text: string, part: string): number => text.split(part).length - 1;
/** The request's text ahead of the first thing the person said: the instructions the model starts from. */
const head = (request: string): string => request.slice(0, request.indexOf("question 1"));

describe("personal instructions across turns", () => {
  it("carry only what is written now, once, and leave nothing behind when removed", async () => {
    let written: string | undefined = "FIRST-PREFERENCE";
    const { seen, ask, dispose } = await session({ personalInstructions: () => written });

    const first = await ask("question 1");
    const unchanged = await ask("question 2");
    written = "SECOND-PREFERENCE";
    const changed = await ask("question 3");
    written = undefined;
    const removed = await ask("question 4");

    expect(count(first, "FIRST-PREFERENCE")).toBe(1);
    // An unchanged preference leaves the instructions byte for byte, so a provider's prompt cache still matches.
    expect(head(unchanged)).toBe(head(first));
    expect(count(changed, "SECOND-PREFERENCE")).toBe(1);
    expect(count(changed, "FIRST-PREFERENCE")).toBe(0);
    expect(count(changed, PERSONAL_INSTRUCTIONS_HEADING)).toBe(1);
    expect(removed).not.toContain("PREFERENCE");
    expect(removed).not.toContain(PERSONAL_INSTRUCTIONS_HEADING);
    expect(seen.branch()).not.toContain("PREFERENCE");
    await dispose();
  }, 60_000);

  it("are not a prompt section, because Pi records a section in the session and keeps it after removal", async () => {
    // A forced prompt is sent and not recorded. A section would leave the person's text in every session file.
    let written: string | undefined = "SECTION-PREFERENCE";
    const asSection: Factory = {
      name: "section-probe",
      factory: (api) => {
        api.on("before_agent_start", (event: { systemPromptOptions: { sections: Record<string, string> } }) => {
          if (written !== undefined) event.systemPromptOptions.sections.personal = written;
        });
      },
    };
    const { seen, ask, dispose } = await session({}, [asSection]);

    await ask("question 1");
    written = undefined;
    await ask("question 2");

    // Removed from the next run, yet still held by the session.
    expect(seen.branch()).toContain("SECTION-PREFERENCE");
    await dispose();
  }, 60_000);
});
