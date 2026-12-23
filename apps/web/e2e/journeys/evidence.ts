import type { TestInfo } from "@playwright/test";

import type { Observation } from "../../../../tools/evidence/record.ts";

/**
 * What a journey measured, where the evidence harness reads it. Only what was measured is given; the record says of the
 * rest that nobody measured it.
 */
export function report(info: TestInfo, seen: Partial<Omit<Observation, "about">>): void {
  info.annotations.push({ type: "evidence", description: JSON.stringify({ ...seen, about: info.title }) });
}
