import { readFileSync } from "node:fs";
import { join } from "node:path";

import { validateStateAgainstSchema, widgetDefinitionSchema } from "@clarkcant/contracts";
import { chromium, type Page } from "@playwright/test";
import { build } from "esbuild";
import { expect, it } from "vitest";

import { chromiumTestArgs } from "../../../tools/chromium-test-args.ts";

const widget = join(import.meta.dirname, "../widgets/main");
const read = (file: string) => readFileSync(join(widget, file), "utf8");
const definition = widgetDefinitionSchema.parse(JSON.parse(read("widget.json")));
const offered = definition.offeredActions ?? [];

async function bundle(entry: string, globalName: string) {
  const result = await build({ entryPoints: [entry], bundle: true, minify: true, write: false, globalName, format: "iife" });
  return result.outputFiles[0]!.text;
}

// The same frame session and SDK as the host. Each opaque frame owns an independent copy of its state.
async function mount(page: Page, id: string, source: string) {
  const host = await page.evaluateHandle(({ id, source, actions }) => {
    const { createFrameSession } = (window as unknown as { seatHost: typeof import("@clarkcant/widget-host/session") }).seatHost;
    const frame = document.createElement("iframe");
    frame.id = id;
    frame.setAttribute("sandbox", "allow-scripts");
    frame.width = "520";
    frame.height = "650";
    const saved = { revision: 0, state: {} as Record<string, unknown>, summaries: [] as string[] };
    let selectionRef: string | null = null;
    const session = createFrameSession({
      instanceId: id,
      nonce: crypto.getRandomValues(new Uint8Array(20)).join("-"),
      locale: "en",
      props: {},
      revision: 0,
      offeredActions: actions,
      brokeredCapabilities: [],
      allowedOrigins: [],
      knownActionBindings: [],
      invokeAction: async () => { throw new Error("Unexpected effect action"); },
      chrome: { resize: () => {}, focus: () => {}, openExternal: () => {} },
      publishSemantic: (proposal) => {
        saved.summaries.push(proposal.summary);
        selectionRef = proposal.selectionRef ?? null;
      },
      post: (message) => {
        if (message.kind === "state") {
          saved.state = message.state;
          saved.revision = message.revision;
        }
        frame.contentWindow!.postMessage(message, "*");
      },
    });
    window.addEventListener("message", (event) => {
      if (event.source === frame.contentWindow) session.accept({ data: event.data, sourceMatchesExpectedWindow: true });
    });
    frame.onload = () => session.init();
    frame.srcdoc = source;
    document.body.append(frame);
    let sequence = 0;
    return {
      saved,
      perform: (action: string, input: Record<string, unknown>, stateRevision = saved.revision) =>
        session.perform({ action, input, performId: `p_${++sequence}`, approvalTarget: { selectionRef, stateRevision } }),
    };
  }, { id, source, actions: offered.map((action) => action.name) });
  const frame = page.frameLocator(`#${id}`);
  await frame.locator("#ledger").waitFor();
  await expect.poll(() => host.evaluate(({ saved }) => saved.summaries.length)).toBe(1);
  return {
    frame,
    readState: () => host.evaluate(({ saved }) => saved),
    perform: (action: string, input: Record<string, unknown>, revision?: number) =>
      host.evaluate((context, args) => context.perform(args.action, args.input, args.revision), { action, input, revision }),
  };
}

// This starts at action.perform. Live speech recognition and the agent's choice of action require a separate test.
it("matches all five button changes through the guarded frame bridge and refuses invalid or stale requests", async () => {
  const packages = join(import.meta.dirname, "../../../packages");
  const sdk = await bundle(join(packages, "widget-cli/src/dev-frame-runtime.ts"), "seatSdk");
  const app = await bundle(join(widget, "main.js"), "seatLedger");
  const source = read("index.html")
    .replace('<link rel="stylesheet" href="./main.css">', () => `<style>${read("main.css")}</style>`)
    .replace('<script type="module" src="./main.js"></script>', () => `<script>${sdk};${app}</script>`);
  const browser = await chromium.launch({ headless: true, args: await chromiumTestArgs(chromium) });
  try {
    const page = await browser.newPage({ viewport: { width: 1150, height: 750 } });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addScriptTag({ content: await bundle(join(packages, "widget-host/src/session.ts"), "seatHost") });
    const click = await mount(page, "click", source);
    const request = await mount(page, "request", source);
    const name = "Gốm";
    await click.frame.locator("#class-name").fill(name);
    await click.frame.locator("#capacity").fill("6");
    await click.frame.locator("#booked").fill("1");
    await request.frame.locator("#class-name").fill("Unsubmitted");
    const inputs = { add: { name, capacity: 6, booked: 1 }, plus: { name }, minus: { name }, remove: { name }, undo: {} };
    expect(offered.map(({ name }) => name).sort()).toEqual(Object.keys(inputs).sort());
    let revision = 0;
    for (const [action, input] of Object.entries(inputs)) {
      const schema = offered.find((entry) => entry.name === action)!.inputSchema;
      expect(validateStateAgainstSchema(schema, input)).toEqual({ ok: true });
      expect(validateStateAgainstSchema(schema, { ...input, kind: "remove" }).ok).toBe(false);
      await click.frame.locator(`[data-seat-${action}]`).click();
      expect(await request.perform(action, input)).toMatchObject({ status: "done" });
      const saved = await request.readState();
      expect(saved.revision).toBe(++revision);
      expect(validateStateAgainstSchema(definition.stateSchema, saved.state)).toEqual({ ok: true });
      expect(saved.summaries.join(" ")).not.toMatch(/Gốm|Unsubmitted/u);
      await expect.poll(click.readState).toStrictEqual(saved);
      expect(await request.frame.locator("#ledger").innerText()).toBe(await click.frame.locator("#ledger").innerText());
      expect(await request.frame.locator("#class-name").inputValue()).toBe("Unsubmitted");
    }
    const before = await request.readState();
    for (const [action, input, code, revision] of [
      ["plus", { name: "Missing" }, "LEDGER_UNAVAILABLE"],
      ["add", inputs.add, "LEDGER_DUPLICATE"],
      ["add", { name: "Second", capacity: 2, booked: 3 }, "LEDGER_INVALID_BOOKED"],
      ["undo", {}, "LEDGER_UNAVAILABLE"],
      ["remove", { name }, "WIDGET_TARGET_STALE", 1],
    ] as const) {
      expect(await request.perform(action, input, revision)).toMatchObject({ status: "refused", code });
      expect(await request.readState()).toStrictEqual(before);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
