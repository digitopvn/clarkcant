import { createSocket } from "node:dgram";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { gzipSync } from "node:zlib";

import { observationIdSchema } from "@clarkcant/contracts";
import { afterAll, beforeAll, beforeEach, expect } from "vitest";

import { trackedTests } from "../../../tools/test-cleanup.ts";
import { contentFrame } from "../src/content-frame.ts";
import { createDriver, type BrowserDriver, type ObserveResult } from "../src/driver.ts";

const { it, settled } = trackedTests(60_000);

const shell = (script: string, body = `<div id="root"></div>`, css = "") => `<!doctype html><html><meta charset="utf-8"><title>Atlas</title>
  <style>*{box-sizing:border-box}body{margin:0;font:18px/1.5 sans-serif}main{padding:48px}h1,p{margin:0 0 24px}${css}</style>
  ${body}<script>
    const draw = (extra = "") => { document.getElementById("root").innerHTML = "<main><h1>Know every order</h1><p id=copy>One place for the whole team to see it.</p>" + extra + "</main>"; };
    ${script}</script></html>`;
/** Every way out of the page that is not a plain read of its own site. */
const leaving = (foreign: string, stun: number) => shell(`
  const tried = [];
  const attempt = (name, work) => { try { const said = work(); said?.catch?.(() => {}); tried.push(name); } catch { tried.push(name); } };
  attempt("fetch", () => fetch("${foreign}/api"));
  attempt("post", () => fetch("/write", { method: "POST", body: "x" }));
  attempt("kept", () => fetch("/kept", { method: "POST", body: "x", keepalive: true }));
  attempt("put", () => fetch("/write", { method: "PUT", body: "x" }));
  attempt("later", () => fetchLater("/later", { method: "POST", body: "x", activateAfter: 0 }));
  attempt("ping", () => { const link = document.createElement("a"); link.href = "/pinged-to"; link.ping = "/ping"; document.body.append(link); link.click(); link.remove(); });
  attempt("hints", () => { for (const rel of ["preconnect", "dns-prefetch", "prefetch", "preload"]) {
    const link = document.createElement("link"); link.rel = rel; link.as = "fetch"; link.href = "${foreign}/hint"; document.head.append(link); } });
  attempt("beacon", () => navigator.sendBeacon("/beacon", "x"));
  attempt("socket", () => new WebSocket(location.origin.replace("http", "ws") + "/socket"));
  attempt("events", () => new EventSource("/events"));
  attempt("worker", () => new Worker("/worker.js"));
  attempt("shared", () => new SharedWorker("/shared.js"));
  attempt("blob", () => new Worker(URL.createObjectURL(new Blob(["fetch('${foreign}/from-worker')"]))));
  attempt("service", () => navigator.serviceWorker.register("/service.js"));
  attempt("popup", () => window.open("/popup"));
  attempt("dialog", () => alert("hello"));
  attempt("form", () => { const form = document.createElement("form"); form.method = "post"; form.action = "/form"; document.body.append(form); form.submit(); });
  attempt("download", () => { const link = document.createElement("a"); link.href = "/file.zip"; link.download = "file.zip"; document.body.append(link); link.click(); link.remove(); });
  attempt("tab", () => { const link = document.createElement("a"); link.href = "/tab"; link.target = "_blank"; document.body.append(link); link.click(); link.remove(); });
  attempt("frame", () => { const frame = document.createElement("iframe"); frame.src = "/embedded"; frame.style.display = "none"; document.body.append(frame); });
  attempt("image", () => { new Image().src = "${foreign}/pixel.gif"; });
  attempt("rules", () => { const rules = document.createElement("script"); rules.type = "speculationrules";
    rules.textContent = JSON.stringify({ prefetch: [{ urls: ["${foreign}/ahead", "/ahead"], eagerness: "immediate" }], prerender: [{ urls: ["/prerender"], eagerness: "immediate" }] }); document.head.append(rules); });
  const calls = [window];
  const inner = document.createElement("iframe"); inner.style.display = "none"; document.body.append(inner); calls.push(inner.contentWindow);
  for (const from of calls) attempt("call", async () => {
    const call = new from.RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${stun}" }] });
    call.createDataChannel("x"); await call.setLocalDescription(await call.createOffer());
  });
  setTimeout(() => { location.href = "/elsewhere"; }, 50);
  draw();
`);

let origin: string;
let foreignOrigin: string;
let stunPort: number;
const stun = createSocket("udp4");
const asked: string[] = [];
const foreignAsked: string[] = [];
let stunAsked = 0;
let sockets = 0;
let foreignConnections = 0;
/** What a document that is not the page asked for, had its own code run. */
const answeredInstead = () => `<!doctype html><script>fetch("/ran-anyway"); new WebSocket(location.origin.replace("http", "ws") + "/socket");
  new Image().src = "/ran-anyway.gif";</script><h1>Not here</h1>`;
let firstCookie: string | undefined;

const pages = (): Record<string, string> => ({
  "/drawn": shell(`fetch("/orders.json").then((answer) => answer.json()).then(({ copy }) => { draw(); document.getElementById("copy").textContent = copy; });`),
  "/late": shell(`draw("<div class='skeleton' style='height:80px;background:#ddd'></div>"); setTimeout(() => { draw(); document.getElementById("copy").textContent = "It took a while."; }, 2500);`),
  "/modules": shell("", `<link rel="modulepreload" href="/part.js"><div id="root"></div><script type="module" src="/entry.js"></script>`),
  "/leaving": leaving(foreignOrigin, stunPort),
  "/ticking": shell(`draw("<div id=clock>0</div>"); let count = 0; const tick = () => { document.getElementById("clock").textContent = String(++count); requestAnimationFrame(tick); }; tick();`),
  "/spinning": shell("draw();", undefined, "@keyframes drift{from{transform:none}to{transform:translateX(200px)}}h1{animation:drift 3s infinite}"),
  "/waiting": shell(`draw("<div class='skeleton' style='height:80px;background:#ddd'></div>");`),
  "/polling": shell(`draw(); fetch("/never");`),
  "/other-data": shell(`draw(); fetch("${foreignOrigin}/api").catch(() => {});`),
  "/prerender": shell(`fetch("/ran-ahead"); draw();`),
  "/packed": shell("draw();"),
  "/greedy": shell(`draw(); (async () => { for (let i = 0; ; i++) await fetch("/orders.json?" + i); })();`),
  "/heavy": shell(`draw(); fetch("/heavy.bin").then((answer) => answer.arrayBuffer());`),
  "/stuck": shell("draw(); while (true) {}"),
  "/empty": shell("console.log(1);"),
  "/consent": shell(`draw("<div role=dialog style='position:fixed;inset:0;background:#fff'>We value your privacy</div>");`),
  "/hash": shell(`location.hash = "/"; draw();`),
  "/moves-on": shell(`history.replaceState({}, "", "/login"); draw();`),
  "/embeds": shell(`draw(); const frame = document.createElement("iframe"); frame.style = "display:block;margin-top:600px;height:300px"; document.body.append(frame);`),
});

function answer(request: IncomingMessage, end: (status: number, type: string, body: string | Buffer) => void) {
  const path = request.url ?? "";
  if (path.startsWith("/orders.json")) return end(200, "application/json", `{"copy":"Three orders today."}`);
  if (path === "/entry.js") return end(200, "text/javascript", `import { copy } from "/part.js"; draw(); document.getElementById("copy").textContent = copy;`);
  if (path === "/part.js") return end(200, "text/javascript", `export const copy = "Built from modules.";`);
  if (path === "/heavy.bin") return end(200, "application/octet-stream", Buffer.alloc(40 * 1024 * 1024));
  if (path === "/never") return;
  if (path === "/missing") return end(404, "text/html; charset=utf-8", answeredInstead());
  if (path === "/partly") return end(203, "text/html; charset=utf-8", answeredInstead());
  const html = pages()[path];
  end(html ? 200 : 404, "text/html; charset=utf-8", html ?? "");
}
const site = createServer((request, response) => {
  asked.push(`${request.method} ${request.url}`);
  if (request.url === "/drawn") firstCookie = request.headers.cookie;
  if (request.url === "/packed") {
    return void response.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-encoding": "gzip" }).end(gzipSync(pages()["/packed"]!));
  }
  answer(request, (status, type, body) => response.writeHead(status, { "content-type": type, "set-cookie": "visit=1" }).end(body));
});
site.on("upgrade", (_request, socket) => { sockets++; socket.destroy(); });
const foreign = createServer((request, response) => { foreignAsked.push(request.url ?? ""); response.writeHead(200, { "access-control-allow-origin": "*" }).end(); });

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port assigned");
  return `http://127.0.0.1:${address.port}`;
}

foreign.on("connection", () => { foreignConnections++; });

beforeAll(async () => {
  [origin, foreignOrigin] = [await listen(site), await listen(foreign)];
  stun.on("message", () => { stunAsked++; });
  await new Promise<void>((resolve) => stun.bind(0, "127.0.0.1", resolve));
  stunPort = stun.address().port;
});
beforeEach(() => { asked.length = 0; foreignAsked.length = 0; foreignConnections = 0; sockets = 0; });
afterAll(async () => {
  await settled();
  stun.close();
  for (const server of [site, foreign]) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 60_000);

async function open(path: string, look: (driver: BrowserDriver, view: ObserveResult | undefined) => Promise<void>, publicScripts = true) {
  const made = createDriver({
    nodeId: "node_test", profileName: "public-scripts", profileDir: "", allowedOrigins: [origin], publicDocument: origin + path, publicScripts,
  });
  if (!made.ok) throw new Error(made.refused);
  const { driver } = made;
  try {
    const opened = await driver.act({
      operation: "navigate", arguments: { url: origin + path }, actionId: "act_navigate", observationId: observationIdSchema.parse("obs_none"),
      targetId: driver.target.targetId, leaseEpoch: driver.startLease(), expectedTargetVersion: driver.targetVersion, consequential: false,
    }, { approvalGranted: false });
    await look(driver, opened.status === "applied" ? await driver.observe() : undefined);
  } finally {
    await driver.close();
  }
}

async function picture(driver: BrowserDriver, view: ObserveResult | undefined) {
  const frame = view && contentFrame(view, "screen");
  if (!view || !frame) return undefined;
  const taken = await driver.captureArtifact({
    operation: "screenshot", arguments: { ...frame }, actionId: "act_screenshot", observationId: view.observation.observationId,
    targetId: driver.target.targetId, leaseEpoch: driver.leaseEpoch, expectedTargetVersion: driver.targetVersion, consequential: false,
  }, { approvalGranted: false, captureAllowed: true });
  return taken.ok ? taken.artifact : taken.message;
}

it("takes a picture of a page only its own code can draw, and none without that code", async () => {
  await open("/drawn", async (driver, view) => {
    expect(view?.firstScreen?.trouble).toBe("scripts");
    expect(driver.publicState).toBeUndefined();
  }, false);
  expect(asked).toEqual(["GET /drawn"]);
  await open("/drawn", async (driver, view) => {
    expect(view?.firstScreen).toMatchObject({ loading: false, screen: expect.any(Number) });
    expect(view?.firstScreen?.trouble).toBeUndefined();
    expect(await picture(driver, view)).toMatchObject({ width: view?.observation.viewport?.width });
    expect(driver.publicState).toEqual({ partial: false, moving: false });
  });
  expect(asked).toContain("GET /orders.json");
  // Nothing from the first look is there for the second.
  expect(firstCookie).toBeUndefined();
});

for (const [path, what] of [["/modules", "split into modules"], ["/packed", "sent compressed"]] as const) {
  it(`loads a page ${what}`, async () => {
    await open(path, async (driver, view) => {
      expect(await picture(driver, view)).toMatchObject({ contentType: "image/png" });
      expect(driver.publicState).toEqual({ partial: false, moving: false });
    });
  });
}

it("says when the page wanted something from another address", async () => {
  await open("/other-data", async (driver, view) => {
    expect(await picture(driver, view)).toMatchObject({ contentType: "image/png" });
    expect(driver.publicState).toEqual({ partial: true, moving: false });
  });
  expect(foreignAsked).toEqual([]);
});

it("lets the page's code read its own site and do nothing else", async () => {
  await open("/leaving", async (driver, view) => {
    expect(view?.url).toBe(origin + "/leaving");
    expect(await picture(driver, view)).toMatchObject({ contentType: "image/png" });
    expect(driver.publicState).toEqual({ partial: true, moving: false });
  });
  // The browser may read a page of the same site ahead of time. It never opens one there.
  expect(asked.filter((line) => !["GET /ahead", "GET /prerender"].includes(line))).toEqual(["GET /leaving"]);
  expect(foreignAsked).toEqual([]);
  expect(foreignConnections).toBe(0);
  expect(sockets).toBe(0);
  expect(stunAsked).toBe(0);
});

it("runs no code from an answer that is not the page", async () => {
  for (const path of ["/missing", "/partly"]) {
    asked.length = 0;
    await open(path, async (_driver, view) => {
      expect(view).toBeUndefined();
      // The browser is still open here: give code that did arrive the time to be heard.
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    });
    expect(asked).toEqual([`GET ${path}`]);
  }
  expect(sockets).toBe(0);
});

it("waits for the content instead of the gray shapes before it", async () => {
  await open("/late", async (_driver, view) => {
    expect(view?.firstScreen?.screen).toBeGreaterThan(0);
    expect(view?.elements).toEqual([]);
  });
  await open("/waiting", async (driver, view) => {
    expect(view).toBeUndefined();
    expect(driver.publicState).toBeUndefined();
  });
});

it("stops motion that never ends, and says when the picture is one moment of it", async () => {
  await open("/spinning", async (driver, view) => {
    expect(await picture(driver, view)).toMatchObject({ contentType: "image/png" });
    expect(driver.publicState).toMatchObject({ moving: false });
  });
  await open("/ticking", async (driver, view) => {
    expect(await picture(driver, view)).toMatchObject({ contentType: "image/png" });
    expect(driver.publicState).toEqual({ partial: false, moving: true });
  });
});

it("does not wait for a request the page keeps open, and says that it had no answer", async () => {
  await open("/polling", async (driver, view) => {
    expect(await picture(driver, view)).toMatchObject({ contentType: "image/png" });
    expect(driver.publicState).toEqual({ partial: true, moving: false });
  });
});

for (const path of ["/greedy", "/heavy", "/stuck"]) {
  it(`gives up on ${path}, which has no end, and closes its browser`, async () => {
    const started = Date.now();
    await open(path, async (_driver, view) => expect(view).toBeUndefined());
    expect(Date.now() - started).toBeLessThan(25_000);
    expect(asked.length).toBeLessThanOrEqual(201);
  });
}

it("has no picture of a page that is still empty, or covered by a question", async () => {
  await open("/empty", async (_driver, view) => expect(view?.firstScreen?.trouble).toBe("scripts"));
  await open("/consent", async (driver, view) => expect(await picture(driver, view)).toBeUndefined());
});

it("stays on the page that was asked for", async () => {
  await open("/hash", async (driver, view) => expect(await picture(driver, view)).toMatchObject({ contentType: "image/png" }));
  await open("/moves-on", async (_driver, view) => expect(view).toBeUndefined());
});

it("ends the picture above a frame, which never gets a document", async () => {
  await open("/embeds", async (driver, view) => {
    const frame = view && contentFrame(view, "screen");
    expect(frame?.height).toBeLessThan(720);
    expect(await picture(driver, view)).toMatchObject({ height: frame?.height });
  });
});
