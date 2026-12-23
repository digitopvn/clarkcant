// Playwright and CDP receive form bodies even when routing only inspects URLs.
// Run this session in a process with no model credentials, terminal or diagnostic output.
import { captureProtectedDocumentWithOperator } from "./protected-document.ts";
import { serveProtectedSession } from "./protected-process.ts";

serveProtectedSession((input) => captureProtectedDocumentWithOperator(input));
