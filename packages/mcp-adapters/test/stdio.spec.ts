import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { connectStdio, JSON_RPC_SERVER_BUSY, MAX_SERVER_REQUESTS, McpMessageTooLarge, McpServerRequestError } from "../src/stdio.ts";
import type { StdioMcpTransport, StdioMcpTransportOptions } from "../src/stdio.ts";
import { normalizeMcpTool, toolSetDigest } from "../src/index.ts";

/**
 * stdio transport tests.
 *
 * These run a real MCP server as a real child process and speak the real protocol to it. A mock
 * would agree with whatever the transport does; a process can refuse to.
 *
 * The failure modes matter as much as the happy path, so the fixture can be told to hang, crash,
 * print a banner, return a malformed tool, and report a tool-level error. Each of those has a
 * distinct correct outcome, and a transport that turns them all into "something went wrong" is
 * not usable from an application.
 */

const here = dirname(fileURLToPath(import.meta.url));
const SERVER = join(here, "fixtures", "reference-server.mjs");
/** The version a host passes; the transport must put it on the wire as given. */
const CLIENT_VERSION = "3.4.5-test.1";

const open: StdioMcpTransport[] = [];

function connect(
  mode?: string,
  requestTimeoutMs = 5_000,
  onExit?: (reason: Error) => void,
): Promise<StdioMcpTransport> {
  return connectStdio({
    serverId: "reference",
    clientVersion: CLIENT_VERSION,
    command: process.execPath,
    args: [SERVER],
    ...(mode === undefined ? {} : { env: { MCP_FIXTURE_MODE: mode } }),
    requestTimeoutMs,
    ...(onExit === undefined ? {} : { onExit }),
  }).then((transport) => {
    open.push(transport);
    return transport;
  });
}

afterEach(async () => {
  // Every transport is closed even when a test fails, so a crashed fixture cannot leak a process
  // into the next test.
  await Promise.all(open.splice(0).map((transport) => transport.close()));
});

describe("the handshake", () => {
  it("reports what the server said it speaks", async () => {
    const transport = await connect();
    const handshake = transport.handshake;
    expect(handshake?.protocolVersion).toBe("2025-06-18");
    expect(handshake?.serverInfo.name).toBe("clarkcant-reference-server");
  });

  it("refuses to start twice on the same transport", async () => {
    const transport = await connect();
    await expect(transport.start()).rejects.toThrow(/already started/);
  });
});

describe("tools come back validated", () => {
  it("lists the server's tools", async () => {
    const transport = await connect();
    const tools = await transport.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(["echo", "write_note"]);
  });

  it("rejects a tool that does not match the protocol shape, naming it", async () => {
    const transport = await connect("malformed");
    await expect(transport.listTools()).rejects.toThrow(/broken/);
  });

  it("normalises a live server's tools into capabilities", async () => {
    const transport = await connect();
    const tools = await transport.listTools();

    const echo = normalizeMcpTool("reference", tools.find((tool) => tool.name === "echo")!);
    // The server claims read-only, idempotent, closed-world, so this may skip approval.
    expect(echo.effectCategory).toBe("read");
    expect(echo.safeWithoutApproval).toBe(true);
    expect(echo.capabilityRef).toBe("mcp.reference.echo@1");

    const writeNote = normalizeMcpTool("reference", tools.find((tool) => tool.name === "write_note")!);
    // This one claims nothing, and a tool that does not claim to be a read is treated as a write.
    expect(writeNote.effectCategory).toBe("external-write");
    expect(writeNote.safeWithoutApproval).toBe(false);
  });

  it("digests a tool set so a changed schema invalidates prior consent", async () => {
    const transport = await connect();
    const tools = await transport.listTools();
    const digest = toolSetDigest(tools);
    // Prefixed with the algorithm, so a digest recorded under one scheme is not mistaken for a
    // digest from another.
    expect(digest.startsWith("sha256:")).toBe(true);
    expect(digest.slice("sha256:".length)).toHaveLength(64);
    expect(toolSetDigest(tools)).toBe(digest);
    // A tool set that changed shape must not digest the same, or prior consent would carry over.
    expect(toolSetDigest(tools.slice(0, 1))).not.toBe(digest);
  });
});

describe("calling a tool", () => {
  it("returns embedded file bytes separately, omits malformed data, and exposes no service paths", async () => {
    const transport = await connect("files");
    const result = await transport.callTool("write_note", { text: "x" });
    expect(result.content).toContain("result ready");
    expect(result.filesOmitted).toBe(true);
    expect(result.files?.map((file) => new TextDecoder().decode(file.bytes))).toEqual(["real service bytes", "binary resource"]);
    expect(JSON.stringify(result)).not.toContain("file:///");
    expect(JSON.stringify(result)).not.toContain("/private/");
  });
  it("returns the text the server produced", async () => {
    const transport = await connect();
    await expect(transport.callTool("echo", { text: "hello" })).resolves.toEqual({
      content: "hello",
    });
  });

  it("delivers only matching, monotonic and bounded progress notifications", async () => {
    const transport = await connect("progress");
    const reports: { current: number; total?: number; message?: string }[] = [];
    await transport.callTool("write_note", { text: "x" }, { onProgress: (progress) => reports.push(progress) });
    expect(reports).toEqual([
      { current: 2, total: 3, message: "working" },
      { current: 3, total: 3, message: "done" },
    ]);
  });

  it("surfaces a tool-level failure in the server's own words", async () => {
    const transport = await connect("toolerror");
    // The protocol distinguishes "the tool failed" from "the transport failed", and the caller
    // needs the server's explanation rather than a generic error.
    await expect(transport.callTool("write_note", { text: "x" })).rejects.toThrow(/read-only today/);
  });

  it("surfaces a JSON-RPC error for an unknown tool", async () => {
    const transport = await connect();
    await expect(transport.callTool("nope", {})).rejects.toThrow(/unknown tool nope/);
  });
});

describe("a server that speaks the 2025-06-18 tool shape", () => {
  it("lists tools that declare an output schema and fields this node does not read, and trusts none of them", async () => {
    const transport = await connect("structured");
    const tools = await transport.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(["count", "echo", "forecast", "send_report", "write_note"]);

    const forecast = normalizeMcpTool("reference", tools.find((tool) => tool.name === "forecast")!);
    expect(forecast.outputSchema).toMatchObject({ type: "object", required: ["city", "celsius"] });
    expect(forecast.effectCategory).toBe("read");
    // A title, a description and extra fields that all claim safety lower nothing.
    const report = normalizeMcpTool("reference", tools.find((tool) => tool.name === "send_report")!);
    expect(report.effectCategory).toBe("external-write");
    expect(report.safeWithoutApproval).toBe(false);
    // An output schema the protocol does not allow is dropped; the tool is still there.
    expect(normalizeMcpTool("reference", tools.find((tool) => tool.name === "count")!).outputSchema).toBeUndefined();
  });

  it("returns a structured result beside the text, and leaves out a hostile one with the reason", async () => {
    const transport = await connect("structured");
    await expect(transport.callTool("forecast", { city: "Hà Nội" })).resolves.toEqual({
      content: "Forecast for Hà Nội: 31 °C",
      structuredContent: { city: "Hà Nội", celsius: 31 },
    });
    const hostile = await transport.callTool("forecast", { city: "Hà Nội", shape: "proto" });
    expect(hostile.structuredContent).toBeUndefined();
    expect(hostile.structuredOmitted).toBe(true);
    expect(hostile.content).toContain('was not kept because it uses the key "__proto__"');
    expect(Object.prototype).not.toHaveProperty("polluted");
  });
});

describe("failure modes each settle", () => {
  it("times out a server that stops answering, instead of hanging", async () => {
    // The budget has to cover spawning the process and completing the handshake before it can
    // reach the request under test. At 300ms it measured how busy the machine was: under a full
    // suite run the handshake alone took longer, and the failure was reported as a timeout on
    // `initialize` rather than on the call this test is about.
    const transport = await connect("hang", 2500);
    await expect(transport.listTools()).rejects.toThrow(/did not answer tools\/list/);
  });

  it("rejects everything in flight when the server dies, and keeps its stderr", async () => {
    const transport = await connect("crash");
    await expect(transport.callTool("write_note", { text: "x" })).rejects.toThrow(/exited with code 3/);
    // The server's own explanation is what makes the failure diagnosable.
    expect(transport.stderrTail).toContain("crashing on purpose");
  });

  it("stops a server whose message outgrows the limit, instead of holding it all in memory", async () => {
    const reasons: Error[] = [];
    const transport = await connect("flood", 10_000, (reason) => reasons.push(reason));
    await expect(transport.listTools()).rejects.toThrow(/longer than 4 MB/);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]?.message).toMatch(/longer than 4 MB and was stopped/);
    expect(transport.running).toBe(false);
  });

  it("loses only an answer too long for a resource read, keeping the server and its tools", async () => {
    const reasons: Error[] = [];
    const transport = await connect("resources", 20_000, (reason) => reasons.push(reason));
    const size = 5 * 1024 * 1024;
    await expect(transport.readResource(`ui://app/${String(size)}/ascii`, { maxMessageChars: 6 * 1024 * 1024 })).resolves.toMatchObject({
      contents: [{ uri: `ui://app/${String(size)}/ascii` }],
    });
    // Longer than the read takes, and longer still written as escapes: read past and dropped, the id found at its end.
    for (const uri of [`ui://app/${String(size)}/escaped`, `ui://app/${String(14 * 1024 * 1024)}/ascii`]) {
      await expect(transport.readResource(uri, { maxMessageChars: 6 * 1024 * 1024 })).rejects.toBeInstanceOf(McpMessageTooLarge);
    }
    await expect(transport.callTool("echo", { text: "still here" })).resolves.toMatchObject({ content: "still here" });
    expect(reasons).toEqual([]);
  });

  it("still stops a server whose oversize answer belongs to anything else", async () => {
    const transport = await connect("resources", 20_000);
    await expect(transport.callTool("echo", { text: "x".repeat(5 * 1024 * 1024) })).rejects.toThrow(/longer than 4 MB/);
    expect(transport.running).toBe(false);
  });

  it("tolerates a server that prints a banner to stdout", async () => {
    const transport = await connect("banner");
    // A chatty server is common and is not a protocol violation worth failing over.
    const tools = await transport.listTools();
    expect(tools).toHaveLength(2);
  });

  it("refuses to send anything after it was closed", async () => {
    const transport = await connect();
    await transport.close();
    await expect(transport.listTools()).rejects.toThrow(/not running|was closed/);
  });

  it("closes a second time without complaining, so cleanup is idempotent", async () => {
    const transport = await connect();
    await transport.close();
    await expect(transport.close()).resolves.toBeUndefined();
  });
});

describe("liveness", () => {
  it("answers a ping while the server runs", async () => {
    const transport = await connect();
    await expect(transport.ping()).resolves.toBeUndefined();
    expect(transport.running).toBe(true);
  });

  it("fails a ping to a server that stopped answering, within the ceiling", async () => {
    const transport = await connect("hang", 2500);
    await expect(transport.ping()).rejects.toThrow(/did not answer ping/);
  });

  it("tells its owner once when the server goes away on its own", async () => {
    const reasons: Error[] = [];
    const transport = await connect("crash", 5_000, (reason) => reasons.push(reason));
    await expect(transport.callTool("write_note", { text: "x" })).rejects.toThrow(/exited with code 3/);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]?.message).toMatch(/exited with code 3/);
    expect(transport.running).toBe(false);
    // Asking a dead server anything fails at once rather than waiting out the ceiling.
    await expect(transport.ping()).rejects.toThrow(/not running/);
  });

  it("does not report an exit its owner caused by closing", async () => {
    const reasons: Error[] = [];
    const transport = await connect(undefined, 5_000, (reason) => reasons.push(reason));
    await transport.close();
    expect(reasons).toEqual([]);
    expect(transport.running).toBe(false);
  });
});

describe("requests the server sends to the host", () => {
  type Handle = NonNullable<StdioMcpTransportOptions["serverRequests"]>["handle"];

  function connectAsking(handle?: Handle): Promise<StdioMcpTransport> {
    return connectStdio({
      serverId: "reference",
      clientVersion: CLIENT_VERSION,
      command: process.execPath,
      args: [SERVER],
      env: { MCP_FIXTURE_MODE: "asks" },
      requestTimeoutMs: 5_000,
      ...(handle === undefined ? {} : { serverRequests: { experimental: { "example/fetch": { version: 1 } }, handle } }),
    }).then((transport) => {
      open.push(transport);
      return transport;
    });
  }

  interface Reply {
    advertised: unknown;
    client: unknown;
    answers: unknown[];
  }

  async function ask(transport: StdioMcpTransport, requests: Record<string, unknown>[]): Promise<Reply> {
    const result = await transport.callTool("ask", { requests });
    return JSON.parse(result.content) as Reply;
  }

  it("introduces itself at initialize with the version the host passed, not one of its own", async () => {
    const transport = await connectAsking();
    const reply = await ask(transport, []);
    expect(reply.client).toEqual({ name: "clarkcant", version: CLIENT_VERSION });
  });

  it("answers method-not-found when the host takes no requests, and advertises nothing", async () => {
    const transport = await connectAsking();
    const reply = await ask(transport, [{ method: "example/fetch", params: { url: "x" } }]);
    expect(reply.advertised).toBeNull();
    expect(reply.answers).toEqual([{ error: { code: -32601, message: "the host does not answer example/fetch" } }]);
  });

  it("advertises what it answers and returns the handler's result or its JSON-RPC error", async () => {
    const seen: string[] = [];
    const transport = await connectAsking(({ method, params }) => {
      seen.push(method);
      if (method !== "example/fetch") return Promise.reject(new McpServerRequestError(-32601, `no ${method}`));
      const url = (params as { url?: unknown }).url;
      if (url === "bad") return Promise.reject(new McpServerRequestError(-32602, "that url is not declared"));
      if (url === "boom") return Promise.reject(new Error("internal detail that must not reach the server"));
      return Promise.resolve({ status: 200 });
    });
    const reply = await ask(transport, [
      { method: "example/fetch", params: { url: "ok" } },
      { method: "example/fetch", params: { url: "bad" } },
      { method: "example/fetch", params: { url: "boom" } },
      { method: "example/other" },
    ]);
    expect(reply.advertised).toEqual({ "example/fetch": { version: 1 } });
    expect(reply.answers).toEqual([
      { result: { status: 200 } },
      { error: { code: -32602, message: "that url is not declared" } },
      { error: { code: JSON_RPC_SERVER_BUSY, message: "the host could not answer this request" } },
      { error: { code: -32601, message: "no example/other" } },
    ]);
    expect(seen).toEqual(["example/fetch", "example/fetch", "example/fetch", "example/other"]);
  });

  it("never settles the host's own request with a server request that reuses its id", async () => {
    const transport = await connectAsking(() => Promise.resolve({ answered: "by the host" }));
    // The server's request carries the very id of the host's pending tools/call. Were it read as the answer to that
    // call, the call would settle with no content; instead the call waits for its real answer.
    const reply = await ask(transport, [{ method: "example/fetch", sameIdAsCall: true }]);
    expect(reply.answers).toEqual([{ result: { answered: "by the host" } }]);
  });

  it("refuses more than its limit of requests at once instead of queueing them", async () => {
    const releases: (() => void)[] = [];
    const transport = await connectAsking(
      () =>
        new Promise((resolve) => {
          releases.push(() => resolve({ held: true }));
          // Every slot is taken: the next request is refused while these are held, then they are let go.
          if (releases.length === MAX_SERVER_REQUESTS) setTimeout(() => releases.forEach((release) => release()), 250);
        }),
    );
    const reply = await ask(
      transport,
      Array.from({ length: MAX_SERVER_REQUESTS + 1 }, () => ({ method: "example/fetch" })),
    );
    expect(reply.answers.slice(0, MAX_SERVER_REQUESTS)).toEqual(
      Array.from({ length: MAX_SERVER_REQUESTS }, () => ({ result: { held: true } })),
    );
    expect(reply.answers[MAX_SERVER_REQUESTS]).toMatchObject({ error: { code: JSON_RPC_SERVER_BUSY } });
  });

  it("stops what it does for a request the server withdraws", async () => {
    let signal: AbortSignal | undefined;
    const transport = await connectAsking(
      (request) =>
        new Promise((_resolve, reject) => {
          signal = request.signal;
          request.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    );
    const reply = await ask(transport, [{ method: "example/fetch", cancel: true }]);
    expect(reply.answers).toEqual([{ cancelled: true }]);
    await expect.poll(() => signal?.aborted).toBe(true);
  });

  it("stops what it does for the server when the server is closed", async () => {
    let signal: AbortSignal | undefined;
    const transport = await connectAsking((request) => {
      signal = request.signal;
      return new Promise(() => undefined);
    });
    const call = transport.callTool("ask", { requests: [{ method: "example/fetch" }] });
    await expect.poll(() => signal).toBeDefined();
    expect(signal?.aborted).toBe(false);
    const settled = expect(call).rejects.toThrow(/was closed/);
    await transport.close();
    await settled;
    expect(signal?.aborted).toBe(true);
  });
});
