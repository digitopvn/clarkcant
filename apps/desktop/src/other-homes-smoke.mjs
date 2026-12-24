/**
 * The window that shows Clark on another computer, checked with a real Electron. Part of `--smoke-test`.
 *
 * Small servers on this computer play the other one. What is looked at is what its page can reach from inside the window:
 * the unit suite proves what Electron is asked for, and only a real one can show that it keeps to it.
 */

import { BrowserWindow, dialog, session, systemPreferences, WebContentsView } from "electron";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createOtherHomes } from "./other-homes.mjs";

const listen = (server) =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });

const answerAsClark = (request, response) => {
  if (request.url === "/web-session") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"signedIn":false,"protocol":{"min":1,"max":1},"ended":"none"}');
    return;
  }
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end("<!doctype html><title>I am this computer</title><p>home</p>");
};

/** A certificate nobody vouches for, where this computer has the program that makes one. */
function ownCertificate(directory) {
  const made = spawnSync(
    "openssl",
    ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-keyout", join(directory, "k"), "-out", join(directory, "c")],
    { stdio: "ignore" },
  );
  return made.status === 0 ? { key: readFileSync(join(directory, "k")), cert: readFileSync(join(directory, "c")) } : undefined;
}

export async function runOtherHomesSmoke() {
  const checks = [];
  const check = (name, passed, seen) => checks.push(passed ? [name, true] : [name, false, seen]);
  const directory = mkdtempSync(join(tmpdir(), "clarkcant-homes-"));
  const reached = [];
  const home = createServer(answerAsClark);
  const elsewhere = createServer((request, response) => {
    reached.push(request.url);
    response.end("elsewhere");
  });
  const servers = [home, elsewhere];
  const asked = [];
  const external = [];
  let stored;
  const homes = createOtherHomes({
    electron: {
      BrowserWindow,
      WebContentsView,
      session,
      systemPreferences,
      // Nobody is there to answer, and the answer that gives nothing away is no.
      dialog: { ...dialog, showMessageBox: async (_window, question) => (asked.push(question.message), { response: 1 }) },
    },
    openExternal: async (url) => void external.push(url),
    settings: { load: () => stored, save: (settings) => (stored = settings) },
  });
  try {
    const address = `http://127.0.0.1:${String(await listen(home))}`;
    const other = `http://127.0.0.1:${String(await listen(elsewhere))}`;

    const opened = await homes.open({ address: `${address}/#signin=0000-0000-0000-0000`, locale: "en" });
    const [shown] = homes.windows();
    check("Clark on another computer opens in a window of its own", opened.ok === true && shown !== undefined, opened);
    const { window, page } = shown;
    const look = (code) => page.executeJavaScript(code, true);
    if (page.isLoading()) await new Promise((resolve) => page.once("did-stop-loading", resolve));

    const inside = await look(`(async () => ({
      href: location.href,
      bridge: typeof window.clarkcant,
      node: [typeof window.require, typeof window.process, typeof window.module],
      camera: await navigator.mediaDevices.getUserMedia({ video: true }).then(() => "given", (error) => error.name),
      microphone: await navigator.mediaDevices.getUserMedia({ audio: true }).then(() => "given", (error) => error.name),
      screen: await navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => "given", (error) => error.name),
      notifications: await Notification.requestPermission(),
      opened: window.open(${JSON.stringify(`${other}/opened`)}) === null,
      kept: (localStorage.setItem("mark", "home"), document.cookie = "mark=home", localStorage.getItem("mark")),
    }))()`);
    check("its page is given no bridge and no Node", inside.bridge === "undefined" && inside.node.every((kind) => kind === "undefined"), inside);
    check("its page gets neither the camera, the screen nor notifications", inside.camera !== "given" && inside.screen !== "given" && inside.notifications !== "granted", inside);
    const questions = asked.filter((message) => message.includes("microphone")).length;
    // A computer without a microphone, as a build machine is, has nothing to ask about.
    const without = inside.microphone === "NotFoundError" && questions === 0;
    check(
      without ? "its page finds no microphone here" : "its page gets the microphone only from the person, who was asked and said no",
      without || (inside.microphone === "NotAllowedError" && questions === 1),
      { microphone: inside.microphone, asked },
    );
    const stay = async (code) => {
      await look(code).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 400));
      return page.getURL();
    };
    const after = await stay(`location.href = ${JSON.stringify(`${other}/moved`)}`);
    check(
      "its page can go to no other address",
      inside.opened && after.startsWith(address) && !reached.includes("/opened") && !reached.includes("/moved") && external.length === 0,
      { after, reached, external },
    );
    check("the window says which computer it is, whatever the page calls itself", window.getTitle() === `Clark on ${address.slice(7)}`, window.getTitle());
    const strip = decodeURIComponent(window.webContents.getURL());
    const pageTop = window.contentView.children.at(-1)?.getBounds().y;
    check("the strip that says so is outside the page", strip.includes(`<strong>${address.slice(7)}</strong>`) && pageTop > 0, { pageTop });
    check(
      "what its page keeps is out of reach of this app's own page",
      inside.kept === "home" && (await session.defaultSession.cookies.get({ name: "mark" })).length === 0,
      inside.kept,
    );

    // A new link while the window is open: the page has to start again to read the code.
    await look("window.startedBefore = true");
    const restarted = new Promise((resolve) => page.once("did-finish-load", resolve));
    await homes.open({ address: `${address}/#signin=1111-1111-1111-1111`, locale: "en" });
    await Promise.race([restarted, new Promise((resolve) => setTimeout(resolve, 3_000))]);
    const anew = await look("[window.startedBefore === undefined, location.hash]");
    check("a new sign-in link starts the open page again, with its code", anew[0] === true && anew[1] === "#signin=1111-1111-1111-1111", anew);

    const forgotten = await homes.forget(address);
    await homes.open({ address, locale: "en" });
    const [again] = homes.windows();
    if (again.page.isLoading()) await new Promise((resolve) => again.page.once("did-stop-loading", resolve));
    const left = await again.page.executeJavaScript("String(localStorage.getItem('mark')) + document.cookie");
    check("forgetting it closes its window and erases what it kept", forgotten.homes.length === 0 && window.isDestroyed() && page.isDestroyed() && left === "null", { forgotten, left });
    again.window.close();

    check("a page that is not Clark is not opened", (await homes.open({ address: other, locale: "en" })).refused === "notClark", other);
    const certificate = ownCertificate(directory);
    if (certificate !== undefined) {
      const untrusted = createTlsServer(certificate, answerAsClark);
      servers.push(untrusted);
      const refused = await homes.open({ address: `https://localhost:${String(await listen(untrusted))}`, locale: "en" });
      check("a certificate nobody vouches for is refused", refused.refused === "certificate" && homes.windows().length === 0, refused);
    }
  } finally {
    for (const { window } of homes.windows()) window.close();
    for (const server of servers) {
      server.closeAllConnections();
      server.close();
    }
    rmSync(directory, { recursive: true, force: true });
  }
  return checks;
}
