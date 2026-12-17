// This is an isolated test operator. The disposable form challenge never passes through the host IPC.
import { captureProtectedDocumentWithOperator } from "../src/protected-document.ts";
import { serveProtectedSession } from "../src/protected-process.ts";

serveProtectedSession((input) => captureProtectedDocumentWithOperator(input, async (page) => {
  if (process.env.CC_PROCESS_SENTINEL || process.env.PWDEBUG || process.env.NODE_OPTIONS || process.execArgv.length) {
    throw new Error("unexpected inherited process state");
  }
  await page.locator("input").fill(await page.locator("#challenge").innerText());
  await Promise.all([page.waitForURL(input.documentUrl), page.locator("button").click()]);
}));
