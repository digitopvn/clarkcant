import { test } from "@playwright/test";

/**
 * Lets the page of every test in a file say that it is gone, as it does when a person closes it, and closes it.
 *
 * Left to the runner it would be killed, and the node that these files share would take its microphone for open for
 * another twelve seconds: the next test to open the Orb would be asked where the person wants to talk. The browser goes
 * right after the page and can take an unsent goodbye with it, so the node's answer to it is waited for. Called after a
 * file's own `afterEach`, which may still need the page.
 */
export function closePageAfterEach(): void {
  test.afterEach(async ({ page }) => {
    if (page.isClosed()) return;
    if (page.url().startsWith("http")) {
      const heard = page
        .waitForResponse((response) => response.request().method() === "DELETE" && response.url().includes("/workspace/screens/"), { timeout: 2_000 })
        // A page that never reached the node has nobody to say it to.
        .catch(() => undefined);
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide"))).catch(() => undefined);
      await heard;
    }
    await page.close();
  });
}
