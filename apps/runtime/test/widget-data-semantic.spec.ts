import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type Instant, UI_CONTEXT_HEADING } from "@clarkcant/contracts";
import { captureSnapshot, createInstance, getInstance } from "@clarkcant/core";
import { BAR_CHART, TABLE } from "@clarkcant/data-canvas";
import { FakePiAdapter } from "@clarkcant/pi-adapter";
import { appendMessage, listTouchedWidgets, upsertDataset } from "@clarkcant/storage";
import { definitionDigest } from "@clarkcant/widget-host";

import { handleRequest, type GatewayResponse } from "../src/gateway.ts";
import { createInspectUiTool } from "../src/inspect-ui-tool.ts";
import { createModelTurn } from "../src/model-turn.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { conversationUiContext, focusedSemanticView, noteFocusedData } from "../src/widget-semantic.ts";

/**
 * What a model is told a table or a chart holds: a sample of the node's own rows, in the order and narrowing the person
 * sees them, on typed and spoken turns alike.
 */

const AT = "2026-12-20T05:00:00.000Z" as Instant;
const CONVERSATION = "conv_data";
const OTHER_CONVERSATION = "conv_data_elsewhere";
const ENV = { CC_MODEL_PROVIDER: "fake", CC_MODEL_ID: "fake-model" } satisfies NodeJS.ProcessEnv;
const ROWS = Array.from({ length: 40 }, (_, index) => ({ city: `City ${String(index + 1)}`, people: (index + 1) * 100 }));

let dir: string;
let services: NodeServices;
let shown = 0;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-data-semantic-"));
  services = bootNodeServices({ dataDir: dir, label: "data semantic node" });
  shown = 0;
  for (const id of [CONVERSATION, OTHER_CONVERSATION]) {
    services.runtime.db
      .prepare("INSERT INTO conversations (conversation_id, title, home_node_id, created_at, updated_at) VALUES (?, NULL, ?, ?, ?)")
      .run(id, services.runtime.identity.nodeId, AT, AT);
  }
  upsertDataset(services.runtime.db, {
    datasetId: "ds_cities", originNodeId: services.runtime.identity.nodeId, rowCount: ROWS.length, freshness: "cached", updatedAt: AT,
    document: { rows: ROWS }, ownerPrincipalId: services.runtime.identity.ownerPrincipalId,
  });
});

afterEach(() => {
  services.runtime.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A table or chart over the cities, shown in a reply, as a finished turn leaves it. */
function show(definition: typeof TABLE, props: Record<string, unknown>, conversationId = CONVERSATION): string {
  const { instanceId } = createInstance(services.conductor, {
    definition, packageDigest: definitionDigest(definition), ownerPrincipalId: services.runtime.identity.ownerPrincipalId as never,
    props: { datasetRef: "ds_cities", ...props },
  });
  shown += 1;
  const messageId = `msg_shown_${String(shown)}`;
  appendMessage(services.runtime.db, {
    messageId, conversationId, role: "assistant", authorNodeId: services.runtime.identity.nodeId, delivery: "accepted", createdAt: AT,
    blocks: [{ type: "text", content: "Here." }],
  } as never, shown);
  const instance = getInstance(services.conductor, instanceId);
  if (instance === undefined) throw new Error("no instance");
  captureSnapshot(services.conductor, { messageId, instance, textAlternative: "Cities.", presentationRef: definition.id });
  return instanceId;
}
const showTable = (conversationId = CONVERSATION) =>
  show(TABLE, { title: "Cities", columns: [{ key: "city", label: "City" }, { key: "people", label: "People", type: "number" }], selection: "multi" }, conversationId);

const report = (instanceId: string, tableView: unknown): Promise<GatewayResponse> =>
  handleRequest({ services, now: () => AT }, {
    method: "POST", path: `/conversations/${CONVERSATION}/widgets/${instanceId}/semantic`, query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}` }, body: JSON.stringify({ tableView }),
  });

async function turns(): Promise<{ adapter: FakePiAdapter; say: (text: string) => Promise<string> }> {
  const adapter = new FakePiAdapter({ script: Array.from({ length: 6 }, () => "Ok.") });
  const turn = await createModelTurn({ env: ENV, cwd: process.cwd(), adapter, uiContext: (id) => conversationUiContext(services.conductor, id) });
  if (turn === undefined) throw new Error("the test environment did not configure a model");
  services.conductor.respondWithModel = (input) => turn.answer(input);
  return {
    adapter,
    say: async (text) => {
      const response = await handleRequest({ services, now: () => AT }, {
        method: "POST", path: `/conversations/${CONVERSATION}/messages`, query: {},
        headers: { authorization: `Bearer ${services.runtime.identity.localToken}` }, body: JSON.stringify({ text }),
      });
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      const prompt = adapter.allPrompts().at(-1) ?? "";
      const at = prompt.indexOf(UI_CONTEXT_HEADING);
      return at === -1 ? "" : prompt.slice(at);
    },
  };
}

const inspect = (instanceId?: string) =>
  createInspectUiTool({ deps: () => services.conductor, conversationId: CONVERSATION })
    .execute(instanceId === undefined ? {} : { scope: "instance", instanceId });

describe("a table the conversation shows", () => {
  it("is read by the next turn although nobody changed it: counts, columns and a capped sample", async () => {
    const instanceId = showTable();
    const { say } = await turns();

    const note = await say("which city is the largest?");

    expect(note).toContain(`instance ${instanceId}`);
    expect(note).toContain("40 rows");
    expect(note).toContain("8 listed, 32 not listed");
    expect(note).toContain('data "columns: City | People"');
    expect(note).toContain('data "People over all 40: min 100, max 4000, sum 82000"');
    expect(note).toContain('data "row 1: City 1 | 100"');
    expect(note).not.toContain("City 30 |");
    expect(await say("thanks")).toBe("");
  });

  it("is read in the person's own order, search and selection", async () => {
    const instanceId = showTable();
    const { say } = await turns();
    await say("hello");

    const response = await report(instanceId, { changed: true, sort: { column: "people", direction: "desc" }, query: "City 3", selectedIds: ["2"] });
    expect(response.status, JSON.stringify(response.body)).toBe(200);

    const note = await say("what is on top now?");
    expect(note).toContain("sorted by People descending");
    expect(note).toContain('search \\"City 3\\"');
    expect(note).toContain('data "row 1: City 39 | 3900"');
    expect((await inspect(instanceId)).text).toContain('data "row 1: City 39 | 3900"');
  });

  it("keeps what the page opened with without counting it as a change", async () => {
    const instanceId = showTable();

    expect((await report(instanceId, { changed: false, sort: null, query: "" })).status).toBe(200);

    expect(listTouchedWidgets(services.runtime.db, CONVERSATION, 8)).toEqual([]);
  });

  it("takes a view and nothing else from the page", async () => {
    const instanceId = showTable();
    const chart = show(BAR_CHART, { title: "People" });

    expect((await report(instanceId, { changed: true, rows: [{ city: "Atlantis", people: 1 }] })).status).toBe(400);
    expect((await report(chart, { changed: true })).status).toBe(409);
  });

  it("is not read from another conversation", async () => {
    const elsewhere = showTable(OTHER_CONVERSATION);
    const { say } = await turns();

    expect(await say("what is on screen?")).toBe("");
    expect((await inspect(elsewhere)).text).not.toContain("City");
    expect((await inspect()).text).not.toContain("City");
  });
});

describe("a chart", () => {
  it("is read by its series and the points at both ends", async () => {
    const instanceId = show(BAR_CHART, { title: "People by city", series: ["people"] });

    const [entry] = conversationUiContext(services.conductor, CONVERSATION);

    expect(entry?.doc.instanceId).toBe(instanceId);
    expect(entry?.doc.summary).toBe('Bar chart "People by city": 40 points of people; first and last 12 listed, 28 between them not listed');
    expect(entry?.doc.content).toContain("people over all 40: min 100, max 4000, sum 82000");
  });
});

describe("a spoken question", () => {
  it("reads the focused table from the same document and puts it first in the turn's note", () => {
    const focused = showTable();
    const newer = show(BAR_CHART, { title: "People by city" });

    expect(focusedSemanticView(services.conductor, focused)?.textRepresentation).toContain('data "row 1: City 1 | 100"');
    noteFocusedData(services.conductor, CONVERSATION, focused);

    expect(conversationUiContext(services.conductor, CONVERSATION).map((entry) => entry.doc.instanceId)).toEqual([focused, newer]);
  });
});
