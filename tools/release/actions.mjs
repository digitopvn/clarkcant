/** What the release scripts tell GitHub Actions: the job summary and a failure's annotation. No-ops anywhere else. */
import { appendFileSync } from "node:fs";

export function writeSummary(markdown) {
  const path = process.env.GITHUB_STEP_SUMMARY;
  if (path === undefined || path === "") return;
  appendFileSync(path, `${markdown}\n`);
}

/** Put the reason of a failure on the run's page, not only in the log. */
export function annotateFailure(title, message) {
  if (process.env.GITHUB_ACTIONS !== "true") return;
  const escaped = message.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  process.stdout.write(`::error title=${title}::${escaped}\n`);
  writeSummary(`### ${title}\n\n${message}`);
}
