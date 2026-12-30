import { codingAgentsResponseSchema } from "@clarkcant/contracts";
import { afterEach, describe, expect, vi } from "vitest";

import { trackedTests } from "../../../tools/test-cleanup.ts";
import { codex } from "../src/coding-agents/codex.ts";
import { InstalledAgent } from "../src/coding-agents/discovery.ts";
import type { AgentChannel, AgentProbeTools } from "../src/coding-agents/protocol.ts";
import { agentNode, type AgentNode } from "./fixtures/coding-agents/node.ts";

/**
 * What a look at Codex says when its handshake does not succeed. Only an answer that cannot be read says the version
 * is one this node cannot run; anything else says nothing about it and is looked at again.
 */
const { it, settled } = trackedTests(60_000);

/** An app server that answers as `reply` says, or ends without answering when it says nothing. */
function server(reply: (method: string) => Record<string, unknown> | "gone"): AgentProbeTools {
  return {
    run: () => Promise.resolve({ code: 0, stdout: "codex-cli 0.180.0\n" }),
    exchange: (_args, talk) => new Promise((resolve, reject) => {
      const gone = (): void => { reject(new Error("the agent did not answer")); };
      const channel: AgentChannel = {
        send(message) {
          if (typeof message.id !== "number") return;
          const answer = reply(String(message.method));
          queueMicrotask(() => {
            if (answer === "gone") gone();
            else receive({ id: message.id, ...answer });
          });
        },
        finish: gone,
      };
      const receive = talk(channel, resolve);
    }),
  };
}

const answers = (account: unknown) => (method: string) =>
  ({ result: method === "account/read" ? { account, requiresOpenaiAuth: true } : {} });

describe("a look at Codex", () => {
  it("is available or signed out as the server says", async () => {
    expect(await codex.probe(server(answers({ type: "chatgpt" })))).toEqual({ state: "available", version: "0.180.0" });
    expect(await codex.probe(server(answers(null)))).toEqual({ state: "not-signed-in", version: "0.180.0" });
  });

  it("calls a version unsupported only when the server cannot read what it is asked", async () => {
    for (const code of [-32600, -32601, -32602]) {
      expect(await codex.probe(server(() => ({ error: { code, message: "no" } })))).toEqual({ state: "unsupported", version: "0.180.0" });
    }
  });

  it("does not know when there is no answer, the process ends or the server fails", async () => {
    expect(await codex.probe(server(() => "gone"))).toEqual({ state: "unknown", version: "0.180.0" });
    expect(await codex.probe(server(() => ({ error: { code: -32603, message: "busy" } })))).toEqual({ state: "unknown", version: "0.180.0" });
  });
});

describe("a Codex that is slow to answer", () => {
  let node: AgentNode;
  afterEach(async () => {
    await settled();
    vi.useRealTimers();
    await node.close();
  });

  const found = async () => codingAgentsResponseSchema.parse((await node.request("GET", "/coding-agents")).body).agents
    .find(({ descriptor }) => descriptor.displayName === "Codex");
  const ask = () => node.ask("Ask Codex to fix Atlas", { action: "start", agent: "codex", project: "Atlas", instructions: "fix it" });

  it("is unknown, is handed nothing, and is found again at the next look", async () => {
    node = agentNode({ posture: "restricted", installed: ["codex"] });
    node.fake.set("codex", "mute");
    expect((await found())?.state).toBe("unknown");
    expect(await ask()).toMatch(/did not answer when Clark checked it, so nothing was started/u);
    expect(node.db.prepare("SELECT COUNT(*) AS n FROM tasks").get()?.n).toBe(0);
    expect(node.fake.notes("codex", "launches")).toEqual([]);

    node.fake.unset("codex", "mute");
    expect((await found())?.state).toBe("available");
  });

  it("is unsupported when it cannot read the handshake", async () => {
    node = agentNode({ posture: "restricted", installed: ["codex"] });
    node.fake.set("codex", "old-protocol");
    expect((await found())?.state).toBe("unsupported");
  });

  it("looks again at what holds it after a held look got no answer", async () => {
    node = agentNode({ posture: "restricted", installed: ["codex"] });
    let held = 0;
    let answersHeld = false;
    const agent = new InstalledAgent({
      nodeId: "node_probe", cwd: node.dir, source: node.fake.source, now: () => "2026-12-30T00:00:00.000Z" as never,
      adapter: {
        ...codex,
        probe: () => {
          // The first look of each pair is the plain one, the second runs held.
          held += 1;
          return Promise.resolve({ state: held % 2 === 0 && !answersHeld ? "unknown" : "available", version: "0.180.0" });
        },
        ownSandboxHolds: () => Promise.resolve(true),
      },
    });
    agent.hold = () => ({ ok: true, hold: { start: () => undefined, release: () => [] } });
    vi.useFakeTimers({ toFake: ["Date"] });
    await agent.probe();
    expect(agent.status().held).toEqual({ restricted: false, ownCopy: false });

    answersHeld = true;
    // Past the look's own freshness and well within that of a check of what holds: what was not learned is not reused.
    vi.advanceTimersByTime(31_000);
    await agent.probe();
    expect(agent.status().held).toEqual({ restricted: true, ownCopy: true });
  });
});
