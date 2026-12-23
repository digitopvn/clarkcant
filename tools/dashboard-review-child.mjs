// Single-use owner process. The terminal and offline review are local, never relayed through the node.
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { checkedDashboardStart, checkedReview, validReviewSession } from "../packs/browser-playwright/src/dashboard-review.ts";
import { localReview, promptProtectedCapture } from "./probe-protected-view.mjs";

/** Only validated names and IDs may appear on the terminal or review page. */
export function dashboardDestination(message) {
  const start = checkedDashboardStart(message);
  if (!start) return;
  const { nodeId, projectName, taskId, conversationId, language } = start;
  return language === "vi"
    ? `Dự án ${projectName}\nCuộc trò chuyện ${conversationId} · Tác vụ ${taskId} · Máy ${nodeId}`
    : `Project ${projectName}\nConversation ${conversationId} · Task ${taskId} · Node ${nodeId}`;
}

async function review(start, destination, signal, cancel, authorize) {
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.env.DEBUG || process.env.PWDEBUG || process.env.NODE_DEBUG) return;
  const { language, nodeId, signInUrl, documentUrl, accountSelector, signedOutSelector } = start;
  const vi = language === "vi";
  const terminal = createInterface({ input: process.stdin, output: process.stdout, historySize: 0 });
  terminal.on("SIGINT", cancel);
  terminal.on("close", cancel);
  try {
    console.log(destination);
    console.log(vi
      ? "Chỉ nhập mật khẩu và mã xác minh trong cửa sổ đăng nhập sau khi kiểm tra trang. Bạn sẽ duyệt ảnh đã che trước khi chia sẻ."
      : "Check the sign-in page first. Enter passwords and codes only in that browser. You’ll review the masked image before sharing.");
    const answer = await terminal.question(vi
      ? "Cho phép Clark quan sát và chụp một trang riêng tư trên máy này? Gõ CHỤP để đồng ý hoặc nhấn Enter để hủy > "
      : "Allow Clark to observe and capture one private page on this computer? Type CAPTURE to allow or press Enter to cancel > ",
      { signal });
    if (answer.trim() !== (vi ? "CHỤP" : "CAPTURE") || signal.aborted) return;
    const result = await promptProtectedCapture(terminal, vi, {
      nodeId, signInUrl, documentUrl, accountSelector, signedOutSelector, captureAllowed: true, signal,
    }, authorize);
    // Keep the terminal in raw mode so cancellation stays local to this review.
    if (result.ok && !signal.aborted) return await localReview(result.artifact, {
      signal, language, destination, preferWithoutSidebar: start.preferWithoutSidebar,
    });
  } finally {
    terminal.off("close", cancel);
    terminal.close();
  }
}

function serve() {
  const stop = new globalThis.AbortController();
  const signal = globalThis.AbortSignal.any([stop.signal, globalThis.AbortSignal.timeout(5 * 60_000)]);
  let session, release, allowed = false;
  const cancel = () => stop.abort();
  const disconnect = () => { if (process.connected) process.disconnect(); };
  process.once("disconnect", cancel);
  process.on("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  process.once("SIGHUP", cancel);
  signal.addEventListener("abort", () => {
    if (!session) disconnect();
    release?.(false);
  }, { once: true });

  function authorize() {
    if (signal.aborted || !process.connected || release || allowed) return false;
    return new Promise((resolve) => {
      release = resolve;
      process.send({ type: "handback", session }, (error) => { if (error) cancel(); });
    });
  }
  async function run(start) {
    let reviewed;
    try {
      const destination = dashboardDestination(start);
      if (destination) reviewed = await review(start, destination, signal, cancel, authorize);
    } catch {
      // Browser and terminal diagnostics can contain page data or operator input.
    }
    if (!process.connected) return;
    if (reviewed && allowed && !signal.aborted) {
      const { digest, width, height, maskCount, png } = reviewed;
      const result = { type: "reviewed", session, digest, width, height, maskCount, png };
      if (checkedReview(result, session)) return process.send(result, disconnect);
    }
    process.send({ type: "refused", session }, disconnect);
  }
  process.on("message", (message, handle) => {
    if (handle || signal.aborted) return cancel();
    if (!session) {
      if (!validReviewSession(message?.session)) return cancel();
      session = message.session;
      void run(message).catch(disconnect);
      return;
    }
    // An explicit cancel, a stale session and every out-of-order or repeated message fail closed.
    if (!release || !isDeepStrictEqual(message, { type: "allow", session })) return cancel();
    allowed = true;
    release(true);
    release = undefined;
  });
}

if (process.connected && process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) serve();
