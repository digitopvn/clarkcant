/**
 * The global setup of a classic run (`CC_E2E_LAYOUT=classic`): the journeys' shared node is told to draw the classic
 * layout, as a person would choose it in Settings, before the first of them opens a page.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export default async function chooseClassicLayout(): Promise<void> {
  const identity = JSON.parse(readFileSync(join(process.cwd(), ".data", "e2e", "identity.json"), "utf8")) as { localToken: string };
  const response = await fetch(`http://127.0.0.1:${process.env.CC_E2E_NODE_PORT}/preferences/experience.shell`, {
    method: "PUT",
    headers: { authorization: `Bearer ${identity.localToken}`, "content-type": "application/json" },
    body: JSON.stringify({ value: "classic" }),
  });
  if (!response.ok) throw new Error(`could not choose the classic layout: ${String(response.status)}`);
}
