/**
 * The Durable backend on a scripted model (#402): what the host's off-by-default pilot runs on.
 *
 * No provider, credential or network is involved, and the answer says it is scripted. A real model needs the host's
 * send boundary, guards and routing first.
 */
import type { AgentExecutionBackend } from "@clarkcant/contracts";
import { createModels } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";

import { createDurableBackend, type DurableBackendOptions } from "./durable-backend.ts";

export interface FauxDurableOptions extends Omit<DurableBackendOptions, "models" | "model"> {
  /** Call this tool once before answering, so a test can drive the per-call permission check. */
  callTool?: string;
  /** Cut the answer off at the model's length limit, so a test can check it is not taken for an answer. */
  cutOff?: boolean;
  /** Told the instructions each request carried, so a test can check what reached the model. */
  onInstructions?(instructions: string): void;
  /** Slows the answer so a test can stop or restart the run while it streams. */
  tokensPerSecond?: number;
}

export const FAUX_ANSWER_MARK = "[Durable pilot: scripted model, not a real answer]";

export function createFauxDurableBackend(options: FauxDurableOptions): AgentExecutionBackend {
  const { callTool, tokensPerSecond, cutOff, onInstructions, ...backend } = options;
  const faux = fauxProvider({
    models: [{ id: "scripted", contextWindow: 128_000, maxTokens: 2_000 }],
    ...(tokensPerSecond === undefined ? {} : { tokensPerSecond, tokenSize: { min: 2, max: 2 } }),
  });
  // Each step is consumed once, so every step puts the next one in place.
  const step: FauxResponseStep = (context) => {
    faux.appendResponses([step]);
    onInstructions?.(JSON.stringify(context.messages.filter((message) => message.role === "system")));
    const asked = context.messages.find((message) => message.role === "user")?.content;
    const goal = typeof asked === "string" ? asked : (asked ?? []).map((part) => (part.type === "text" ? part.text : "")).join("");
    if (callTool !== undefined && !context.messages.some((message) => message.role === "toolResult")) {
      return fauxAssistantMessage([fauxToolCall(callTool, {})], { stopReason: "toolUse" });
    }
    return fauxAssistantMessage(`${FAUX_ANSWER_MARK} ${goal}`, cutOff === true ? { stopReason: "length" } : {});
  };
  faux.setResponses([step]);
  const models = createModels();
  models.setProvider(faux.provider);
  return createDurableBackend({ ...backend, models, model: { provider: faux.getModel().provider, modelId: faux.getModel().id } });
}
