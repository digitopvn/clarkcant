import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID, X509Certificate } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer as createHttps } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { chromium, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";

import { readNode } from "../../../../tools/evidence/ledger-audit.ts";
import { ensureLocalTls } from "../../../runtime/src/test-support/media-fixtures.ts";
import { removeTestDirectory } from "../../../../tools/test-cleanup.ts";
import { gateVoice, openOrb } from "../orb-harness.ts";
import { ORDINARY_USER, startOwnNode, type OwnNode } from "../own-node.ts";

/**
 * One product with two places to take pictures of: its public site, and a dashboard only its owner can sign in to.
 *
 * Real: the node, the browsers it opens, its terminal, the window the owner signs in in and the one they cover private
 * details in, the Git project and the draft. Stand-ins: both web servers, which run on this machine, the answer of the
 * `gh` command about whose site it is, and the words the microphone hears. The node believes the site is at a public
 * address and pins it there; a browser folder of the journey's own is what leads that name to the local server.
 */
const NAME = "demo-app";
const SITE = `${NAME}.example`;
export const ACCOUNT = "demo-owner";
/** The colour of the sign-in page and of the page after the session ended. No picture anybody keeps may show it. */
export const SIGN_IN_COLOUR = [200, 30, 140] as const;
const PINK = `rgb(${SIGN_IN_COLOUR.join(" ")})`;
const README = `# ${NAME}\n\nSổ việc cho một quán nhỏ. [Bắt đầu ở đây](https://${SITE}/guides/first-steps).\n\n## Cách dùng\n\nMở lên là chạy.\n`;

const bars = (name: string, heights: readonly number[]): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${name}" width="400" height="200"><rect width="400" height="200" fill="#eef3f8"/>${
    heights.map((height, index) => `<rect x="${String(30 + index * 90)}" y="${String(200 - height)}" width="60" height="${String(height)}" fill="#24689c"/>`).join("")}</svg>`;
// Lines of a whole number of pixels: a chart that begins between two pixels is not taken alone, so as not to cut its edge.
const STYLE = "<style>*{margin:0;box-sizing:border-box}body{font:18px/28px Arial,sans-serif;background:#fff;color:#1b2a3a}svg{display:block}h1{font-size:40px;line-height:1.2}</style>";
export const page = (title: string, body: string): string => `<!doctype html><html lang="vi"><meta charset="utf-8"><title>${title}</title>${STYLE}${body}</html>`;

export const PAGES: Record<string, string> = {
  "/": page(NAME, `<style>main{padding:48px}.hero{display:grid;grid-template-columns:480px 400px;gap:60px}h2{margin-top:120px}</style><main><div class="hero"><div><h1>Mọi việc của quán ở một chỗ</h1><p>Giao việc buổi sáng, xem lại buổi tối.</p></div>${bars("Hình minh hoạ", [60, 90, 150, 120])}</div><h2>Vì sao dùng</h2><p>Không cần bảng dán tường nữa.</p></main>`),
  "/guides/first-steps": page("Bắt đầu", `<style>main{width:900px;margin:40px auto}article{padding:24px}svg{margin:24px 0}h2{margin-top:40px}</style><main><article><h1>Bắt đầu trong ba bước</h1><p>Tạo quán, mời người làm, giao việc đầu tiên.</p>${bars("Biểu đồ số việc mỗi tuần", [40, 80, 110, 170])}<h2>Sau đó</h2><p>Xem lại vào cuối tuần.</p></article></main>`),
};

const listen = async (server: ReturnType<typeof createHttp> | ReturnType<typeof createHttps>): Promise<number> => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
};

/** The owner's dashboard: one form to sign in with, one page behind it, and sessions that can end at any moment. */
async function startDashboard() {
  const phrase = `open-${randomUUID()}`;
  let sessions = new Set<string>();
  const signIns: boolean[] = [];
  const server = createHttp((request, response) => {
    const path = request.url ?? "";
    const answer = (html: string): void => { response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(html); };
    if (path === "/sign-in" && request.method === "POST") {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      request.on("end", () => {
        const form = new URLSearchParams(body);
        const right = form.get("who") === ACCOUNT && form.get("phrase") === phrase;
        signIns.push(right);
        const session = randomUUID();
        if (right) sessions.add(session);
        response.writeHead(303, { location: right ? "/overview" : "/sign-in", ...(right && { "set-cookie": `session=${session}; HttpOnly; SameSite=Strict` }) }).end();
      });
    } else if (path === "/sign-in") {
      answer(page("Đăng nhập", `<style>body{background:${PINK}}</style><main><h1>Đăng nhập sổ quán</h1><form method="post" action="/sign-in"><input name="who" aria-label="Tên"><input name="phrase" type="password" aria-label="Mật khẩu"><button>Vào</button></form></main>`));
    } else if (path === "/overview") {
      const known = sessions.has(/session=([^;]+)/u.exec(request.headers.cookie ?? "")?.[1] ?? "");
      answer(known
        ? page("Sổ quán", `<style>header{height:56px;padding:12px 24px;background:#1b2a3a;color:#fff}#account{display:inline-block;margin-left:900px}main{padding:24px}</style><header>Sổ quán <span id="account">${ACCOUNT}</span></header><main><h1>Hôm nay</h1><p>Doanh thu 4.250.000 đ</p>${bars("Biểu đồ doanh thu", [90, 60, 130, 180])}<p>12 việc xong, 3 việc còn lại</p></main>`)
        : page("Hết phiên", `<style>body{background:${PINK}}</style><main id="signed-out"><h1>Phiên đã hết hạn</h1><p>Hãy đăng nhập lại.</p></main>`));
    } else {
      response.writeHead(404).end();
    }
  });
  const origin = `http://127.0.0.1:${String(await listen(server))}`;
  return {
    origin, phrase,
    /** Each time somebody pressed the button of the form, and whether they were let in. */
    signIns: () => [...signIns],
    expire: () => { sessions = new Set(); },
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

const program = (path: string, body: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
};

/**
 * The browsers the node starts are the ones the suite installed. Each is started through a line of shell that leads the
 * one public name to the local server, and lets the journey reach the windows a person would see and use.
 */
function installBrowsers(folder: string, windows: string, sitePort: number, certificate: string): void {
  const headed = chromium.executablePath();
  const installed = dirname(dirname(dirname(headed)));
  const shell = readdirSync(installed, { recursive: true, encoding: "utf8" }).find((path) => /^chromium_headless_shell-\d+\/[^/]+\/(?:chrome-)?headless[-_]shell$/u.test(path));
  if (shell === undefined) throw new Error("the headless browser of the suite is not installed");
  const key = new X509Certificate(certificate).publicKey.export({ type: "spki", format: "der" });
  const start = (real: string): string => [
    "for arg do", "  shift", '  case "$arg" in',
    `    "--host-resolver-rules=MAP ${SITE} "*|"--host-resolver-rules=MAP ${SITE}:443 "*) arg="--host-resolver-rules=MAP ${SITE}:443 127.0.0.1:${String(sitePort)}" ;;`,
    `    --user-data-dir=*) profile="\${arg#*=}" ;;`,
    "    --headless*) headless=1 ;;",
    "  esac", '  set -- "$@" "$arg"', "done",
    `[ -n "$headless" ] || { echo "$profile" >> '${windows}'; set -- --remote-debugging-port=0 "$@"; }`,
    `exec '${real}' --ignore-certificate-errors-spki-list=${createHash("sha256").update(key).digest("base64")} "$@"`,
  ].join("\n");
  program(join(folder, relative(installed, headed)), start(headed));
  program(join(folder, shell), start(join(installed, shell)));
}

async function startScreen(): Promise<{ display: string; close: () => void }> {
  const server = spawn("Xvfb", ["-displayfd", "3", "-screen", "0", "1440x1000x24", "-nolisten", "tcp", "-ac"], { stdio: ["ignore", "ignore", "ignore", "pipe"] });
  const number = await new Promise<string>((resolve, reject) => {
    server.once("error", reject);
    server.once("exit", () => reject(new Error("the screen did not start")));
    server.stdio[3]?.once("data", (chunk: Buffer) => resolve(chunk.toString("utf8").trim()));
  });
  return { display: `:${number}`, close: () => { server.kill(); } };
}

export type ReadmeBench = Awaited<ReturnType<typeof openReadmeBench>>;

export async function openReadmeBench(browser: Browser, { pages = PAGES, readme = README }: { pages?: Record<string, string>; readme?: string } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "clarkcant-readme-"));
  const closing: (() => unknown)[] = [() => removeTestDirectory(directory)];
  const close = async (): Promise<void> => { for (const step of closing.reverse()) await step(); };
  try {
    chmodSync(directory, 0o777);
    const { certPath, keyPath } = ensureLocalTls(join(directory, "tls"));
    const visited: string[] = [];
    const site = createHttps({ cert: readFileSync(certPath), key: readFileSync(keyPath) }, (request, response) => {
      const path = request.url ?? "";
      visited.push(path);
      const body = pages[path];
      response.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(body);
    });
    const sitePort = await listen(site);
    closing.push(() => new Promise<void>((resolve) => { site.closeAllConnections(); site.close(() => resolve()); }));
    const dashboard = await startDashboard();
    closing.push(dashboard.close);
    const screen = await startScreen();
    closing.push(screen.close);

    const windows = join(directory, "windows");
    writeFileSync(windows, "");
    chmodSync(windows, 0o666);
    installBrowsers(join(directory, "browsers"), windows, sitePort, readFileSync(certPath, "utf8"));
    program(join(directory, "bin", "gh"), `echo '${JSON.stringify({ nameWithOwner: `example/${NAME}`, isPrivate: false, visibility: "PUBLIC", homepageUrl: `https://${SITE}` })}'`);
    const settings = join(directory, "dashboard.json");
    const node: OwnNode = await startOwnNode("readme", {
      CC_SESSION_FIXTURE: "0", CC_TEST_PUBLIC_NAME: SITE, NODE_OPTIONS: `--import=${pathToFileURL(join(import.meta.dirname, "..", "fixtures", "public-name.mjs")).href}`,
      PLAYWRIGHT_BROWSERS_PATH: join(directory, "browsers"), PATH: [join(directory, "bin"), "/usr/bin", "/bin"].join(delimiter),
    }, ORDINARY_USER, { display: screen.display, args: ["--dashboard-review", settings] });
    closing.push(node.stop);

    // The project becomes one with a public repository, and the node is started again to read that and the dashboard's address.
    const project = join(node.dataDir, "workspace", NAME);
    const git = (...args: string[]): string =>
      execFileSync("git", ["-c", "user.name=Example", "-c", "user.email=example@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: project, encoding: "utf8", ...ORDINARY_USER });
    git("init", "--initial-branch=main");
    git("remote", "add", "origin", `https://github.com/example/${NAME}.git`);
    writeFileSync(settings, JSON.stringify({
      projectDirectory: project, repository: `example/${NAME}`, signInUrl: `${dashboard.origin}/sign-in`, documentUrl: `${dashboard.origin}/overview`,
      accountSelector: "#account", signedOutSelector: "#signed-out",
    }));
    const before = node.output().length;
    await node.restart();
    expect(node.output().slice(before)).not.toContain("Dashboard review disabled");
    writeFileSync(join(project, "README.md"), readme);
    git("add", ".");
    git("commit", "-m", "Start");

    // Tall, because the conversation takes a message more than a screen away off the page, and these cards are counted together.
    const context: BrowserContext = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 1800 }, permissions: ["microphone"] });
    closing.push(() => context.close());
    context.setDefaultTimeout(20_000);
    const client = await context.newPage();
    const voice = await gateVoice(client, () => ({ origin: node.origin, token: node.localToken }));
    const { links } = (await node.cli("web", "code")) as { links: string[] };
    await client.goto(links[0] ?? "");
    const start = client.locator("[data-onboarding-start]");
    await expect(start.or(client.locator("[data-composer]"))).toBeVisible({ timeout: 20_000 });
    if (await start.isVisible()) await start.click();
    await expect(client.locator("[data-composer]")).toBeVisible();

    return {
      node, project, git, readme, page: client, dashboard, visited: (): string[] => [...visited],
      owner: ownerAt(node, windows, dashboard),
      /** Say one sentence to the open conversation, about the chosen files if so asked, and leave the voice once Clark has answered. */
      say: async (words: string, about?: "the chosen files"): Promise<void> => {
        // The next call hears the words. Talking about the files is a call of its own, begun from the Orb.
        if (!about) await voice.script(words);
        // With pictures on screen the session opens as a bar on either layout, so that they stay in sight. Opening the
        // screen over them drops what "that picture" means, so the bar is left as it is.
        await openOrb(client, { expand: false });
        if (about) {
          await voice.script(words);
          await client.locator("[data-tray-talk]").click();
          await expect(client.locator("[data-tray-talking]")).toBeVisible({ timeout: 15_000 });
          await expect(client.locator('[data-voice-state="listening"]')).toBeVisible({ timeout: 15_000 });
        }
        voice.speak();
        await expect.poll(() => {
          const { messages } = readNode(node.dataDir);
          const asked = messages.findLastIndex(({ byPerson, text }) => byPerson && text === words);
          return asked !== -1 && messages.slice(asked + 1).some(({ role }) => role === "assistant");
        }, { timeout: 30_000 }).toBe(true);
        await client.locator("[data-voice-end]").click();
        await expect(client.locator("[data-voice-end]")).toHaveCount(0);
      },
      close,
    };
  } catch (cause) {
    await close();
    throw cause;
  }
}

/** The person at the node's own machine, who alone can sign in, look at the picture, cover part of it and hand it over. */
function ownerAt(node: OwnNode, windows: string, dashboard: Awaited<ReturnType<typeof startDashboard>>) {
  let read = 0;
  let opened = 0;
  /** Read on in the terminal until it says this. */
  const prompted = async (words: string): Promise<void> => {
    await expect.poll(() => node.output().slice(read), { timeout: 40_000 }).toContain(words);
    read = node.output().lastIndexOf(words) + words.length;
  };
  /** The page with this on it, in the next window on the screen. Beside it the browser opens and closes pages of its own to read a picture in. */
  const inWindow = async (mark: string, use: (page: Page) => Promise<void>): Promise<void> => {
    opened += 1;
    await expect.poll(() => readFileSync(windows, "utf8").trim().split("\n").filter(Boolean).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(opened);
    const file = join(readFileSync(windows, "utf8").trim().split("\n")[opened - 1] ?? "", "DevToolsActivePort");
    const port = (): string => (existsSync(file) ? readFileSync(file, "utf8").split("\n")[0] ?? "" : "");
    await expect.poll(port, { timeout: 20_000 }).toMatch(/^\d+$/u);
    // Attaching fails when one of those pages closes while it is being attached to, so it is asked again. A window that
    // has really gone keeps refusing, and the journey fails here all the same.
    let attached: Browser | undefined;
    await expect(async () => {
      attached = await chromium.connectOverCDP(`http://127.0.0.1:${port()}`, { timeout: 10_000 });
    }).toPass({ timeout: 30_000 });
    const window = attached!;
    try {
      const found = async (): Promise<Page | undefined> => {
        for (const page of window.contexts().flatMap((context) => context.pages())) {
          // One that closes meanwhile is not the one.
          if (await page.locator(mark).isVisible().catch(() => false)) return page;
        }
        return undefined;
      };
      let page: Page | undefined;
      await expect.poll(async () => (page = await found()) !== undefined, { timeout: 20_000 }).toBe(true);
      page!.setDefaultTimeout(20_000);
      await use(page!);
    } finally {
      await window.close();
    }
  };
  return {
    prompted,
    /** Agree to one picture and sign in. `meanwhile` is what happens before the owner says they are done. */
    signIn: async (meanwhile?: () => void): Promise<void> => {
      await prompted("Gõ CHỤP để đồng ý");
      node.type("CHỤP");
      await prompted("Tên tài khoản cần đối chiếu");
      node.type(ACCOUNT);
      await prompted("Chỉ gõ XONG ở đây");
      await inWindow("input[type=password]", async (page) => {
        await page.getByLabel("Tên").fill(ACCOUNT);
        await page.getByLabel("Mật khẩu").fill(dashboard.phrase);
        await page.getByRole("button", { name: "Vào" }).click();
        await expect(page.locator("#account")).toHaveText(ACCOUNT);
      });
      meanwhile?.();
      node.type("XONG");
    },
    /** Cover the line with the takings and share what is left. */
    coverAndShare: (): Promise<void> => inWindow("#apply", async (page) => {
      // The picture is read first, and then the fields start empty.
      await expect(page.getByText(/·\s+0 vùng bạn đã che/u)).toBeVisible({ timeout: 20_000 });
      for (const [field, value] of Object.entries({ x: 20, y: 124, width: 320, height: 40 })) await page.locator(`#${field}`).fill(String(value));
      await page.locator("#apply").click();
      await expect(page.locator("#share")).toBeEnabled({ timeout: 20_000 });
      // Sharing closes the window, sometimes before the press has been answered.
      await page.locator("#share").click().catch((cause: unknown) => {
        if (!page.isClosed()) throw cause;
      });
    }),
  };
}

/** Whether this machine has what a person at it would have: a terminal and a screen. */
export const hasSeat = process.platform === "linux" && ["script", "Xvfb"].every((name) => (process.env["PATH"] ?? "").split(delimiter).some((folder) => existsSync(join(folder, name))));
