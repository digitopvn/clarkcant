import { describe, expect, it } from "vitest";

import { replyWords } from "../src/canvas/canvas-reply.tsx";

const said = (content: string) => replyWords({ blocks: [{ type: "text", content }] } as unknown as Parameters<typeof replyWords>[0]);

describe("the line a reply is shown as over the canvas", () => {
  it("drops the marks written around words", () => {
    expect(said("> **Two** *rows* added with `edit_view`, see [the table](https://example.com/a_b).")).toBe("Two rows added with edit_view, see the table.");
    expect(said("## Done")).toBe("Done");
    expect(said("* **first**, _second_ and ***third***")).toBe("first, second and third");
  });

  it("keeps the same characters where they are part of what is said", () => {
    expect(said("edit_view changed a_b_c in order #42: 3 * 4 > 10, snake_case stays.")).toBe("edit_view changed a_b_c in order #42: 3 * 4 > 10, snake_case stays.");
    expect(said("Set `__init__` and C# to 2*3*4")).toBe("Set __init__ and C# to 2*3*4");
  });
});
