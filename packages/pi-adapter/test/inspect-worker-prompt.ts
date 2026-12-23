import { join } from "node:path";
import { RealPiAdapter, type RealPiAdapterOptions, type ToolDefinition } from "../src/index.ts";
import { toSdkTool } from "../src/real.ts";

/**
 * Run Pi's real prompt hooks after the worker narrows its tools, without contacting a provider.
 * The last inline extension sees the prompt as rendered by the installed SDK.
 */
export async function inspectWorkerPrompt(cwd: string, agentDir: string, extensionTools: ToolDefinition[] = []) {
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
              (api) => {
                for (const tool of extensionTools) api.registerTool({ ...toSdkTool(sdk, tool), exposure: "deferred" });
                api.on("before_agent_start", (event) => { prompt = event.systemPrompt; });
              },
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
    /** Drive Pi's real loop through to its outbound stream, answering the first request locally. */
    async respondLocally(reason: "toolUse" | "length" | "stop", toolCall: boolean) {
      const model = modelRuntime.getModels()[0];
      if (!model) throw new Error("No model in Pi's offline catalogue");
      await modelRuntime.setRuntimeApiKey(model.provider, "test-only-key");
      await session.setModel(model);
      const requests: string[] = [];
      modelRuntime.streamSimple = (selected, context) => {
        requests.push(JSON.stringify(context));
        // A regression must stop after the extra request instead of looping forever.
        const stopReason = requests.length === 1 ? reason : "stop";
        const text = "Review feedback";
        const message: Awaited<ReturnType<typeof modelRuntime.completeSimple>> = {
          role: "assistant", api: selected.api, provider: selected.provider, model: selected.id,
          content: [{ type: "text", text }], stopReason, timestamp: Date.now(),
          usage: {
            input: 20, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 25,
            cost: { input: 0.01, output: 0.02, cacheRead: 0, cacheWrite: 0, total: 0.03 },
          },
        };
        if (requests.length === 1 && toolCall) {
          message.content.push({ type: "toolCall", id: "call", name: "read", arguments: { path: "notes.md" } });
        }
        type Stream = ReturnType<typeof modelRuntime.streamSimple>;
        const stream: Pick<Stream, "result" | typeof Symbol.asyncIterator> = {
          result: async () => message,
          async *[Symbol.asyncIterator]() {
            yield { type: "start", partial: message };
            yield { type: "text_delta", contentIndex: 0, delta: text, partial: message };
            yield { type: "done", reason: stopReason, message };
          },
        };
        // Only the provider's async event iterator and final result are consumed by the SDK.
        return stream as Stream;
      };
      return requests;
    },
    async inspect(goal: string) {
      const runner = session.extensionRunner;
      const base = runner.createCommandContext().getSystemPromptOptions();
      prompt = "";
      await runner.emitBeforeAgentStart({ messageType: "user", prompt: goal }, base);
      return {
        prompt,
        autoRetry: session.settingsManager.getRetryEnabled(),
        providerRetries: session.settingsManager.getProviderRetrySettings().maxRetries,
        cacheWarming: session.settingsManager.getCacheWarmingMode(),
        autoCompact: session.settingsManager.getCompactionEnabled(),
        cwd: session.sessionManager.getCwd(),
        tools: session.getActiveToolNames(),
        registered: session.getAllTools().map(({ name }) => name),
        callable: session.getCallableToolNames(),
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
