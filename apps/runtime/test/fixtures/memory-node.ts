import { mkdirSync } from "node:fs";
import { join } from "node:path";

import {
  COMPOSER_SURFACE_HEADER, MEMORY_LEARNING_PREFERENCE, type MemoryLearningPreference, type MemoryRecord, type MessageRecord,
} from "@clarkcant/contracts";
import { writeRegisteredPreference } from "@clarkcant/core";
import { appendMessage, createConversation, getConversation } from "@clarkcant/storage";

import { handleRequest } from "../../src/gateway.ts";
import { learnedNameDeps } from "../../src/heard-name-offer.ts";
import { createMemoryLearning, type MemoryLearningDeps } from "../../src/memory-learning.ts";
import type { MemoryReader } from "../../src/memory-reader.ts";
import { listMemories } from "../../src/memory.ts";
import { indexDirectoryPath } from "../../src/project-finder.ts";
import { bootNodeServices } from "../../src/services.ts";

/** What a scripted model proposes: whole proposals, or the owner's sentences it points at by their own words. */
export type Scripted = (sentences: Map<string, string>, prompt: string, signal: AbortSignal) => unknown;

/** A reader that answers what the test says. It shows what the node does with an answer, not how good a model's would be. */
export function scriptedReader(script: Scripted, cost: { tokens: number; costUsd?: number } = { tokens: 700, costUsd: 0.001 }): MemoryReader & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    prompts,
    available: () => true,
    async read({ prompt, signal, onCost }) {
      prompts.push(prompt);
      const sentences = new Map([...prompt.matchAll(/^(s\d+) (".*")$/gmu)].map(([, ref, text]) => [JSON.parse(text!) as string, ref!]));
      try {
        const answer = await script(sentences, prompt, signal);
        return typeof answer === "string" ? answer : JSON.stringify({ keep: answer });
      } finally {
        onCost({ model: "scripted/reader", ...cost });
      }
    },
  };
}

/** Point at every sentence the node sent, or only the ones that hold these words. */
export function keep(...parts: string[]): Scripted {
  return (sentences) => [...sentences]
    .filter(([text]) => parts.length === 0 || parts.some((part) => text.includes(part)))
    .map(([text, sentence]) => ({ sentence, quote: text.slice(0, 40), kind: "preference" }));
}

/** One node on disk, a clock the test moves, and the few things a person does to it. */
export function openMemoryNode(dir: string, startAt = Date.now()) {
  let clock = startAt;
  let sequence = 0;
  const services = bootNodeServices({ dataDir: join(dir, "node"), label: "Memory" });
  const { db, identity } = services.runtime;
  const now = (): string => new Date(clock).toISOString();
  services.projects.roots = () => [join(dir, "projects")];
  services.projects.now = now as never;
  const principalId = identity.ownerPrincipalId;

  function conversation(conversationId: string, title: string): void {
    if (getConversation(db, conversationId) === undefined) {
      createConversation(db, { conversationId: conversationId as never, homeNodeId: identity.nodeId, title, at: now() as never });
    }
  }
  conversation("conv_week", "Tuần này");

  return {
    services, db, principalId, now, conversation,
    deps: () => learnedNameDeps(services),
    pass: (milliseconds: number): void => { clock += milliseconds; },
    /** One message, by default the owner's own from the composer. */
    say(text: string, over: Partial<MessageRecord> = {}): string {
      clock += 1_000;
      sequence += 1;
      const messageId = `msg_${String(clock)}_${String(sequence)}`;
      appendMessage(db, {
        messageId, conversationId: "conv_week", role: "user", authorNodeId: identity.nodeId, blocks: [{ type: "text", format: "plain", content: text, streaming: false }],
        createdAt: now() as never, delivery: "accepted", surface: "composer", origin: "person", ...over,
      }, 10_000 + sequence);
      return messageId;
    },
    choose(choice: Partial<MemoryLearningPreference> = {}): void {
      writeRegisteredPreference({ db, now: now as never }, {
        principalId, key: MEMORY_LEARNING_PREFERENCE, value: { mode: "on", dailyTokens: 20_000, ...choice }, source: "user",
      });
    },
    learning(reader: MemoryReader | undefined, over: Partial<MemoryLearningDeps> = {}) {
      const learning = createMemoryLearning({
        db, nodeId: identity.nodeId, principalId, now, newId: services.conductor.newId, ...(reader && { reader }),
        working: () => false, power: async () => "mains", busy: () => false, ...over,
      });
      services.memoryLearning = learning;
      return learning;
    },
    notes: (): MemoryRecord[] => listMemories({ db, now, newId: services.conductor.newId }, principalId),
    texts(): string[] {
      return this.notes().map((note) => note.text).sort();
    },
    project(name: string): string {
      const path = join(dir, "projects", name);
      mkdirSync(join(path, ".git"), { recursive: true });
      const indexed = indexDirectoryPath(services.projects, path);
      if (!indexed.ok) throw new Error(indexed.message);
      return indexed.projectId;
    },
    call: (method: string, path: string, body?: unknown, surface = "composer") => handleRequest({ services }, {
      method, path, query: {}, headers: { authorization: `Bearer ${identity.localToken}`, [COMPOSER_SURFACE_HEADER]: surface },
      body: body === undefined ? "" : JSON.stringify(body),
    }),
    close: (): void => services.runtime.close(),
  };
}
export type MemoryNode = ReturnType<typeof openMemoryNode>;
