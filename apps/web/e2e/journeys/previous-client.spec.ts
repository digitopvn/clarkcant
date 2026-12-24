import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { previousClient } from "../../../../tools/evidence/previous-client.ts";
import { readNode } from "../../../../tools/evidence/ledger-audit.ts";
import { startOwnNode } from "../own-node.ts";
import { report } from "./evidence.ts";

/**
 * A tab that was open before the update: the page of the release people have now, against the node in this folder.
 *
 * The page is built from that release's own source by `pnpm evidence previous-client`, which takes minutes and needs
 * its commit. Where nobody built it this is reported as not run.
 */
const built = previousClient();

test.describe.configure({ timeout: 180_000 });
test.skip(built === undefined, "the page of the release before is not built here: pnpm evidence previous-client");

const composer = (page: Page) => page.locator("[data-composer]");

test("the page of the release before carries on a conversation on this node, and with a sign-in link says it is not connected, not which side is older", async ({ browser }, info) => {
  const node = await startOwnNode("updated", { CC_WEB_DIST: built!.dist });
  const contexts: BrowserContext[] = [];
  const open = async (): Promise<{ page: Page; errors: string[] }> => {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [{ origin: node.origin, localStorage: [{ name: "cc_onboarded", value: "1" }] }] } });
    contexts.push(context);
    context.setDefaultTimeout(20_000);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    return { page, errors };
  };
  try {
    const old = await open();
    await test.step("it signs in the way it always did, and works", async () => {
      await old.page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
      await expect(old.page.locator('.cc-status[data-connection="ready"]')).toBeVisible();
      await old.page.locator("[data-suggestion]").first().click();
      await old.page.locator("[data-pin-instance]").first().click();
      await expect(old.page.locator("[data-pin-shelf='true'] [data-pin-id]")).toHaveCount(1);
    });
    const conversation = await old.page.evaluate(() => sessionStorage.getItem("cc_conversation"));
    const before = readNode(node.dataDir);

    await test.step("what only the newer node can make is shown as something to read, not as nothing", async () => {
      await composer(old.page).fill(`bố cục JSON ${JSON.stringify({
        title: "Kế hoạch quay",
        data: { scenes: { rows: [{ id: "s1", name: "Mở đầu", duration: 8 }, { id: "s2", name: "Chợ sớm", duration: 12 }] } },
        tables: [{
          key: "scenes", label: "Cảnh", origin: "user", rowId: "id", roles: { label: "name" },
          columns: [{ key: "name", label: "Tên cảnh", type: "text" }, { key: "duration", label: "Độ dài", type: "number", unit: "s" }],
        }],
        layout: { kind: "stack", children: [{ kind: "widget", widget: "canvas.table@1", rows: { table: "scenes", fields: ["name", "duration"] }, props: { title: "Bảng cảnh" } }] },
      })}`);
      await composer(old.page).press("Enter");
      const answer = old.page.locator('[data-role="assistant"]').last();
      await expect(answer).toContainText("Chợ sớm", { timeout: 30_000 });
      await info.attach("a table of the newer node in the older page", { body: await old.page.screenshot(), contentType: "image/png" });
    });

    await test.step("after a reload the conversation, the pin and every earlier message are there", async () => {
      await old.page.reload();
      await expect(old.page.locator('.cc-status[data-connection="ready"]')).toBeVisible();
      await expect(old.page.locator('[data-role="user"]')).toHaveCount(2);
      await expect(old.page.locator("[data-pin-shelf='true'] [data-pin-id]")).toHaveCount(1);
      expect(await old.page.evaluate(() => sessionStorage.getItem("cc_conversation"))).toBe(conversation);
      const after = readNode(node.dataDir);
      expect(after.messages.slice(0, before.messages.length)).toEqual(before.messages);
      expect(after.pins).toEqual(before.pins);
      expect(old.errors).toEqual([]);
    });

    // That page was built before versions were compared, and nothing here can put the words in it now. A page of this
    // release does say which side is older: signed-in-browsers.spec.ts.
    await test.step("a sign-in link, which it does not know, leaves it saying that it is not connected, and no more", async () => {
      const { links } = (await node.cli("web", "code")) as { links: string[] };
      const visitor = await open();
      await visitor.page.goto(links[0]!);
      await expect(visitor.page.locator("[data-needs-token]")).toBeVisible();
      await expect(visitor.page.getByText(/older|cũ hơn/iu)).toHaveCount(0);
      expect(visitor.errors).toEqual([]);
    });

    report(info, {
      startingState: `The page of ${built!.commit.slice(0, 12)} against this node, new to it.`,
      visibleOutcome: "It connects with the token address, shows a table made by the newer node, and says it is not connected when opened with a sign-in link. It does not say that the page is the older side.",
      persistedState: `${String(before.messages.length)} earlier messages and the pin unchanged.`,
      workLost: 0,
    });
  } finally {
    for (const context of contexts) await context.close();
    await node.stop();
  }
});
