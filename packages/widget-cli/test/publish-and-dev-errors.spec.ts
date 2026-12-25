import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runCli } from "../src/cli.ts";

/**
 * What an author is told, and what is left on disk, when `publish` or `dev` cannot do what was asked.
 */

const created: string[] = [];
afterEach(() => {
  for (const root of created.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function scaffold(): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), "clark-widget-"));
  created.push(root);
  expect((await run(["widget", "init", root])).code).toBe(0);
  return root;
}

async function run(args: readonly string[]): Promise<{ code: number; err: string; out: string }> {
  const err: string[] = [];
  const out: string[] = [];
  const stdout = vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
    out.push(String(chunk));
    return true;
  });
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
    err.push(String(chunk));
    return true;
  });
  try {
    return { code: await runCli(args), err: err.join(""), out: out.join("") };
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
  }
}

function editJson(path: string, edit: (value: Record<string, unknown>) => void): void {
  const value = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  edit(value);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

describe("publishing a local package", () => {
  it("lists it by its absolute path, whichever folder publish was run from", async () => {
    const root = await scaffold();

    expect((await run(["widget", "publish", relative(process.cwd(), root), "--source", "local"])).code).toBe(0);

    const entry = JSON.parse(readFileSync(join(root, "dist", "directory-entry.json"), "utf8")) as { source: { path: string } };
    expect(isAbsolute(entry.source.path)).toBe(true);
    expect(entry.source.path).toBe(root);
  });

  it("leaves a refused version free, so its fixed build is published under the same number", async () => {
    const root = await scaffold();
    expect((await run(["widget", "publish", root])).code).toBe(0);
    const artifact = join(root, "dist", "artifact.json");
    const published = readFileSync(artifact, "utf8");

    for (const file of ["clarkcant.json", "package.json"]) {
      editJson(join(root, file), (value) => {
        value["version"] = "0.2.0";
      });
    }
    const definition = join(root, "widgets", "main", "widget.json");
    editJson(definition, (value) => {
      value["stateSchema"] = { type: "object", properties: { done: { type: "boolean" } }, additionalProperties: true };
    });
    const refused = await run(["widget", "publish", root]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("stateVersion");
    expect(readFileSync(artifact, "utf8")).toBe(published);

    editJson(definition, (value) => {
      value["stateVersion"] = 1;
      value["stateMigrations"] = [{ from: 0, to: 1, ops: [{ op: "default", key: "done", value: false }] }];
    });
    writeFileSync(join(root, "fixtures", "state-v0.json"), "{}\n");
    const fixed = await run(["widget", "publish", root]);
    expect(fixed.code, fixed.err).toBe(0);
    expect((JSON.parse(readFileSync(artifact, "utf8")) as { version: string }).version).toBe("0.2.0");
  });

  it("publishes a version that was only packed, once the build publish refused is fixed", async () => {
    const root = await scaffold();
    const definition = join(root, "widgets", "main", "widget.json");
    expect((await run(["widget", "publish", root])).code).toBe(0);
    for (const file of ["clarkcant.json", "package.json"]) {
      editJson(join(root, file), (value) => {
        value["version"] = "0.2.0";
      });
    }
    editJson(definition, (value) => {
      value["stateSchema"] = { type: "object", properties: { done: { type: "boolean" } }, additionalProperties: true };
    });
    expect((await run(["widget", "pack", root])).code).toBe(0);
    expect((await run(["widget", "publish", root])).code).toBe(1);

    editJson(definition, (value) => {
      value["stateVersion"] = 1;
      value["stateMigrations"] = [{ from: 0, to: 1, ops: [{ op: "default", key: "done", value: false }] }];
    });
    writeFileSync(join(root, "fixtures", "state-v0.json"), "{}\n");
    const fixed = await run(["widget", "publish", root]);

    expect(fixed.code, fixed.err).toBe(0);
    expect(fixed.out).toContain("packed again");
    const entry = JSON.parse(readFileSync(join(root, "dist", "directory-entry.json"), "utf8")) as { version: string; digest: string };
    const artifact = JSON.parse(readFileSync(join(root, "dist", "artifact.json"), "utf8")) as { npm: { contentDigest: string } };
    expect(entry).toMatchObject({ version: "0.2.0", digest: artifact.npm.contentDigest });
  });

  it("keeps the bytes of a version it has prepared, so other bytes need another number", async () => {
    const root = await scaffold();
    expect((await run(["widget", "publish", root])).code).toBe(0);
    const artifact = readFileSync(join(root, "dist", "artifact.json"), "utf8");
    writeFileSync(join(root, "widgets", "main", "main.css"), "body { margin: 4px; }\n");

    const refused = await run(["widget", "publish", root]);

    expect(refused.code).toBe(1);
    expect(refused.err).toContain("bump the version");
    expect(readFileSync(join(root, "dist", "artifact.json"), "utf8")).toBe(artifact);
  });
});

describe("a dev host that cannot start", () => {
  it.each(["abc", "70000", "-1", "1.5", ""])("refuses --port %j before starting anything", async (port) => {
    const root = await scaffold();

    const result = await run(["widget", "dev", root, "--port", port]);

    expect(result.code).toBe(2);
    expect(result.err).toContain("--port");
  });

  it("says a busy port in a sentence", async () => {
    const root = await scaffold();
    const taken = createServer();
    await new Promise<void>((done) => taken.listen(0, "127.0.0.1", done));
    const address = taken.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    try {
      const result = await run(["widget", "dev", root, "--port", String(port)]);

      expect(result.code).toBe(1);
      expect(result.err).toContain(`port ${String(port)} is already in use`);
      expect(result.err).not.toContain("at ");
    } finally {
      await new Promise<void>((done) => taken.close(() => done()));
    }
  });

  it("says a folder does not exist", async () => {
    const root = join(tmpdir(), "clark-widget-absent-folder");

    const result = await run(["widget", "dev", root]);

    expect(result.code).toBe(1);
    expect(result.err).toContain(`there is no folder at ${root}`);
  });

  it("says a file was named where a folder was wanted", async () => {
    const root = await scaffold();

    const result = await run(["widget", "dev", join(root, "README.md")]);

    expect(result.code).toBe(1);
    expect(result.err).toContain("is a file, not a folder");
  });

  it("names what is wrong with a manifest it cannot read", async () => {
    const root = await scaffold();
    writeFileSync(join(root, "clarkcant.json"), "{ not json\n");

    const result = await run(["widget", "dev", root]);

    expect(result.code).toBe(1);
    expect(result.err).toContain("clarkcant.json is not valid JSON");
  });
});
