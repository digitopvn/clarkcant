import { describe, expect, it } from "vitest";

import { findPatchLine, patchLineId, readPatch } from "../src/diff-anchor.ts";

const DIGEST = `sha256:${"a".repeat(64)}`;
const PATCH = [
  "diff --git a/session.ts b/session.ts",
  "index 1111111..2222222 100644",
  "--- a/session.ts",
  "+++ b/session.ts",
  "@@ -1,3 +1,3 @@ import",
  " const store = open();",
  "--- a comment that begins like a header",
  "+++ b/also begins like one",
  " export default store;",
  "\\ No newline at end of file",
  'diff --git "a/ghi ch\\303\\272.md" "b/ghi ch\\303\\272.md"',
  "new file mode 100644",
  "index 0000000..3333333",
  "--- /dev/null",
  '+++ "b/ghi ch\\303\\272.md"',
  "@@ -0,0 +1 @@",
  "+Ghi chú",
  "diff --git a/empty.txt b/empty.txt",
  "new file mode 100644",
  "index 0000000..e69de29",
  "",
].join("\n");

describe("reading the lines of a patch", () => {
  const files = readPatch(PATCH);

  it("numbers each line by the counts of its hunk and reads names as Git wrote them", () => {
    expect(files.map(({ path, added, removed }) => [path, added, removed])).toEqual([["session.ts", 1, 1], ["ghi chú.md", 1, 0], ["empty.txt", 0, 0]]);
    expect(files[0]?.hunks[0]?.lines).toEqual([
      { kind: "context", oldLine: 1, newLine: 1, text: "const store = open();" },
      { kind: "remove", oldLine: 2, text: "-- a comment that begins like a header" },
      { kind: "add", newLine: 2, text: "++ b/also begins like one" },
      { kind: "context", oldLine: 3, newLine: 3, text: "export default store;" },
    ]);
  });

  it("finds a line only by an id made for this revision of the diff", () => {
    const line = files[0]?.hunks[0]?.lines[1];
    if (!line) throw new Error("The patch was not read.");
    const id = patchLineId(DIGEST, "session.ts", line);
    expect(findPatchLine(files, DIGEST, id)).toEqual({ file: files[0], line });
    expect(findPatchLine(files, `sha256:${"b".repeat(64)}`, id)).toBeUndefined();
    expect(findPatchLine(files, DIGEST, id.replace(":old:2:", ":new:9:"))).toBeUndefined();
  });
});
