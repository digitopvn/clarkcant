import { toCsv } from "@clarkcant/contracts";
import { describe, expect, it } from "vitest";

import { dashboardTable, isDashboard } from "../src/dashboard/dashboard-data.ts";
import type { CompositeSurfaceSection, CompositeSurfaceView } from "../src/mini-app-surface.tsx";

const section = (sectionId: string, definition: string, rows?: Record<string, unknown>[], title?: string): CompositeSurfaceSection => ({
  sectionId,
  slot: "metrics",
  definitionRef: { id: definition, version: "1.0.0", digest: "sha256:test" },
  props: title === undefined ? {} : { title },
  dataRefs: [],
  ...(rows === undefined ? {} : { rows }),
  textAlternative: "",
} as CompositeSurfaceSection);

const view = (...sections: CompositeSurfaceSection[]): CompositeSurfaceView => ({
  compositionId: "c1",
  instanceId: "i1",
  catalogDigest: "sha256:test",
  initialState: { period: "week", timezone: "UTC" },
  actions: [],
  sections,
  revision: 1,
});

const SALES = [{ month: "1", revenue: 120 }, { month: "2", revenue: -5 }];

describe("a dashboard's figures", () => {
  it("is a composed surface with a chart or figures, and no other", () => {
    expect(isDashboard(view(section("a", "canvas.table@1", SALES)))).toBe(false);
    expect(isDashboard(view(section("a", "canvas.table@1"), section("b", "canvas.line@1")))).toBe(true);
    expect(dashboardTable(view(section("a", "canvas.table@1", SALES)), "Part")).toBeUndefined();
  });

  it("takes each set of rows once, under its own column names", () => {
    const table = dashboardTable(view(section("a", "canvas.bar@1", SALES), section("b", "canvas.line@1", SALES)), "Part")!;
    expect(toCsv(table.columns, table.rows)).toBe("month,revenue\r\n1,120\r\n2,-5\r\n");
  });

  it("says which part each row came from when parts read different rows, and defuses a formula", () => {
    const table = dashboardTable(
      view(section("a", "canvas.bar@1", [{ month: "=1+1", revenue: 3 }], "Revenue"), section("b", "canvas.metrics@1", [{ done: 4 }])),
      "Part",
    )!;
    expect(toCsv(table.columns, table.rows)).toBe("Part,month,revenue,done\r\nRevenue,'=1+1,3,\r\nb,,,4\r\n");
  });
});

describe("a dashboard over the surface's own tables", () => {
  it("takes the columns the person named, from the tables a chart reads and no other", () => {
    const table = (key: string, label: string) => ({ key, label: key, columns: [{ key: "v", label, type: "number" as const, unit: "m" }] });
    const spec = { tables: [table("sales", "Revenue"), table("notes", "Note")] };
    const parts = [{ ...section("a", "canvas.bar@1"), rowsFrom: { tables: ["sales"] } }, { ...section("b", "canvas.table@1"), rowsFrom: { tables: ["notes"] } }];
    const data = { spec, parts, source: { sales: [{ id: "r1", v: 7 }], notes: [{ id: "r2", v: 9 }] } } as unknown as CompositeSurfaceView["data"];
    const result = dashboardTable({ ...view(section("a", "canvas.bar@1"), section("b", "canvas.table@1")), data: data! }, "Part")!;
    expect(toCsv(result.columns, result.rows)).toBe("Revenue (m)\r\n7\r\n");
  });
});
