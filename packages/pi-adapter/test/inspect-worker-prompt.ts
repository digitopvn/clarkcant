import { join } from "node:path";
import { RealPiAdapter, type RealPiAdapterOptions } from "../src/index.ts";

/**
 * Run Pi's real prompt hooks after the worker narrows its tools, stopping before any provider call.
 * The last inline extension sees the prompt as rendered by the installed SDK.
 */
export async function inspectWorkerPrompt(cwd: string, agentDir: string) {
  const sdk: NonNullable<RealPiAdapterOptions["sdk"]> = await import("@earendil-works/pi-coding-agent");
  const modelRuntime = await sdk.ModelRuntime.create({
    authPath: join(agentDir, "auth.json"), modelsPath: null, refreshOnCreate: false,
  });
  let session: Awaited<ReturnType<typeof sdk.createAgentSession>>["session"];
  let prompt = "";
  const adapter = new RealPiAdapter({
    cwd, agentDir, isolated: true,
    sdk: {
      ...sdk,
      DefaultResourceLoader: class extends sdk.DefaultResourceLoader {
        constructor(options: ConstructorParameters<typeof sdk.DefaultResourceLoader>[0]) {
          super({
            ...options,
            extensionFactories: [
              ...(options.extensionFactories ?? []),
              (api) => { api.on("before_agent_start", (event) => { prompt = event.systemPrompt; }); },
            ],
          });
        }
      },
      createAgentSession: async (options) => {
        const created = await sdk.createAgentSession({ ...options, modelRuntime });
        session = created.session;
        return created;
      },
    },
  });
  return {
    adapter,
    async inspect(goal: string) {
      const runner = session.extensionRunner;
      const base = runner.createCommandContext().getSystemPromptOptions();
      prompt = "";
      await runner.emitBeforeAgentStart(goal, undefined, base);
      return {
        prompt,
        autoRetry: session.settingsManager.getRetryEnabled(),
        providerRetries: session.settingsManager.getProviderRetrySettings().maxRetries,
        cacheWarming: session.settingsManager.getCacheWarmingMode(),
        autoCompact: session.settingsManager.getCompactionEnabled(),
        cwd: session.sessionManager.getCwd(),
        tools: session.getActiveToolNames(),
        skills: session.resourceLoader.getSkills().skills,
        templates: session.resourceLoader.getPrompts().prompts,
      };
    },
    async call(name: string, params: Record<string, unknown>) {
      const tool = session.agent.state.tools.find((entry) => entry.name === name);
      if (!tool) throw new Error(`no active tool named ${name}`);
      return (await tool.execute("call", params)).content;
    },
  };
}
