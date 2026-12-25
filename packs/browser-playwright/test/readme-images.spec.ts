import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";

import { digestSchema } from "@clarkcant/contracts";
import { afterAll, expect } from "vitest";

import { trackedTests } from "../../../tools/test-cleanup.ts";
import { verifyReadmeImages } from "../src/readme-images.ts";

const { it, settled } = trackedTests(60_000);

function image(path: string, bytes: Uint8Array) {
  const digest = digestSchema.parse(`sha256:${createHash("sha256").update(bytes).digest("hex")}`);
  return { path, bytes, digest };
}

const wide = image("docs/demo/overview.png", readFileSync(new URL("../../../docs/system-architecture.png", import.meta.url)));
const square = image("docs/demo/icon.png", readFileSync(new URL("../../../apps/desktop/assets/icon.png", import.meta.url)));
const overview = `![Workspace overview](${wide.path})`;
const icon = `![App icon](${square.path})`;
const gallery = `${overview}\n\n${icon}`;
const refused = { ok: false, reason: expect.stringMatching(/\S/) };

const requests: string[] = [];
const server = createServer((request, response) => {
  requests.push(request.url ?? "");
  if (request.url === "/redirect") response.writeHead(302, { location: `/${square.path}` }).end();
  else response.writeHead(200, { "content-type": "image/png" }).end(square.bytes);
});

afterAll(async () => {
  await settled();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}, 60_000);

it("fits each new image at both README widths without contacting existing links or remote image sources", async () => {
  await once(server.listen(0, "127.0.0.1"), "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No loopback port assigned");
  const origin = `http://127.0.0.1:${address.port}`;
  const markdown = [
    `<p align="center">\n<a href="${origin}"><picture><source srcset="${origin}/logo.svg"><img src="${origin}/logo.png"></picture></a>\n</p>`,
    '<h4 align="center">\n\n</h4>\n<br>',
    "# Project", `[![Build](${origin}/badge.png)](${origin})`, "![Logo](assets/logo.png)",
    "## Demo", gallery, "## Guide", "[Instructions](docs/guide.md)",
    `<p align='center'>\n<img src='${origin}/sponsors.svg' alt="Sponsors"/>\n</p>`,
    `<p align="center"><picture><source srcset="${origin}/dark.svg" height="72px" alt="Sponsor"><img src="${origin}/light.svg" height="72px"></picture></p>`,
    [
      "<table>", "<tr>",
      `<td width="120" align="center"><a href="${origin}" target="_blank"><img src="${origin}/logo.svg" alt="Logo" width="80" /></a></td>`,
      `<td><strong><a href="${origin}">Example</a></strong></td>`, "<td>Supporter.</td>", "</tr>", "</table>",
    ].join("\n"),
  ].join("\n\n");
  const { signal } = new AbortController();
  expect(await verifyReadmeImages(markdown, [wide, square], signal)).toEqual({ ok: true, widths: [390, 1280], count: 2 });

  for (const src of [`${origin}/${square.path}`, `${origin}/redirect`]) {
    expect(await verifyReadmeImages(`![App icon](${src})`, [square], signal)).toMatchObject(refused);
  }
  expect(requests).toEqual([]);
});

it("never counts decorative images and rejects raw HTML that could hide the selected images", async () => {
  const { signal } = new AbortController();
  for (const markdown of [
    `<p align="center"><img src="${square.path}"></p>`,
    `<p align="center">\n\n${icon}\n\n</p>`,
    `<p align="center"><img src="logo.png" onload="alert(1)"></p>\n\n${icon}`,
    `<style>img{display:none}</style>\n\n${icon}`,
    `<!--\n<p align="center">Logo</p>\n-->\n\n${icon}`,
    `Inline <span>HTML</span>\n\n${icon}`,
  ]) {
    expect(await verifyReadmeImages(markdown, [square], signal), markdown).toEqual({ ok: false, reason: "placement" });
  }
});

it("shows the selected images in a README with a centered title, settings, notes and marks in its sentences", async () => {
  const { signal } = new AbortController();
  const markdown = [
    "---\ntitle: Tool\n---", '<div align="center">\n\n# Tool\n\n</div>', "<!--\nkeep this order\n-->",
    'Press <kbd>K</kbd><br>or read <a href="guide.md">the guide</a>.', "<details>\n<summary>More</summary>\n\nText\n\n</details>", icon, "<https://example.org>",
  ].join("\n\n");
  expect(await verifyReadmeImages(markdown, [square], signal)).toEqual({ ok: true, widths: [390, 1280], count: 1 });
  expect(await verifyReadmeImages(`<details>\n<summary>More</summary>\n\n${icon}\n\n</details>`, [square], signal)).toMatchObject({ ok: false });
  expect(await verifyReadmeImages(`<a href="x" style="display:none">\n\n${icon}`, [square], signal)).toMatchObject({ ok: false });
});

it("shows pictures side by side with a width of their own, under a table of badges, and from another folder", async () => {
  const { signal } = new AbortController();
  const sized = (path: string, alt = "App icon") => `<img src="${path}" alt="${alt}" width="240">`;
  const table = "<table>\n<tr><td><img src=\"https://ci.example/a.svg\"></td></tr>\n</table>";
  const second = image("docs/demo/second.png", wide.bytes);
  expect(await verifyReadmeImages(`# Tool\n\n${table}\n\n${sized(square.path)}\n${sized(second.path, "Màn hình")}\n\n${overview}`, [square, second, wide], signal))
    .toEqual({ ok: true, widths: [390, 1280], count: 3 });
  const far = [image("../../.github/assets/icon.png", square.bytes), image("../../packages/@atlas/web.png", wide.bytes)];
  expect(await verifyReadmeImages(`![Icon](${far[0]!.path})\r\n\r\n${sized(far[1]!.path)}\r\n`, far, signal)).toMatchObject({ ok: true, count: 2 });
  // Inside a table, in a fold and with anything more in the tag it is not the host's own line.
  for (const markdown of [
    table.replace("</tr>", `<td>\n${sized(square.path)}\n</td></tr>`), `<details>\n<summary>More</summary>\n\n${icon}\n\n</details>`,
    `<img src="${square.path}" alt="App icon" width="240" style="display:none">`, `<p hidden>\n${sized(square.path)}\n</p>`,
  ]) expect(await verifyReadmeImages(markdown, [square], signal), markdown).toMatchObject(refused);
});

it("requires each exact relative path once in the rendered Markdown and in the selected order", async () => {
  const { signal } = new AbortController();
  for (const markdown of [
    `${gallery}\n\n${icon}`,
    `${icon}\n\n${overview}`,
    `${overview}\n\n~~~markdown\n${icon}\n~~~`,
    gallery.replace(square.path, `./${square.path}`),
  ]) {
    expect(await verifyReadmeImages(markdown, [wide, square], signal), markdown).toMatchObject(refused);
  }
});

it("rejects a different valid PNG under the approved digest and an undecodable PNG under its own digest", async () => {
  const { signal } = new AbortController();
  const changed = { ...square, bytes: wide.bytes };
  const headerOnly = image(square.path, square.bytes.subarray(0, 33));
  expect(await verifyReadmeImages(icon, [changed], signal)).toMatchObject(refused);
  expect(await verifyReadmeImages(icon, [headerOnly], signal)).toMatchObject(refused);
});

it("does not report verification after Stop before or during rendering", async () => {
  expect(await verifyReadmeImages(icon, [square], AbortSignal.abort())).toMatchObject(refused);
  const controller = new AbortController();
  const pending = verifyReadmeImages(gallery, [wide, square], controller.signal);
  controller.abort();
  expect(await pending).toMatchObject(refused);
});
