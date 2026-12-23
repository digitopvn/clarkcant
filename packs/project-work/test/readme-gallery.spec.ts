import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect } from "vitest";

import { nowInstant, type Digest, type Evidence } from "@clarkcant/contracts";
import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { composeGalleryMarkdown } from "../src/gallery-markdown.ts";
import { captureManagedDiff, checkManagedDiff, checkReadmeDiff, type ManagedWorktree } from "../src/index.ts";
import { ensureManagedWorktree } from "../src/managed-worktree.ts";
import { prepareReadmeGallery, resumeReadmeGallery, type GalleryImage } from "../src/readme-gallery.ts";

const { it, settled } = trackedTests(90_000);
const roots: string[] = [];
const original = "# Chào bạn\r\n\r\n## Usage\r\n\r\nKeep this.\r\n";
const icon = readFileSync(new URL("../../../apps/desktop/assets/icon.png", import.meta.url));

function image(bytes = icon): GalleryImage {
  return {
    path: "docs/images/preview.png", alt: "Màn hình ứng dụng", bytes: Buffer.from(bytes),
    digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}` as Digest,
  };
}

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
}

async function checkout(readme = original) {
  const root = mkdtempSync(join(tmpdir(), "gallery-work-"));
  roots.push(root);
  const repoPath = join(root, "project");
  mkdirSync(join(repoPath, "docs", "images"), { recursive: true });
  git(repoPath, "init", "--initial-branch=main");
  git(repoPath, "config", "core.autocrlf", "false");
  git(repoPath, "config", "user.email", "test@example.invalid");
  git(repoPath, "config", "user.name", "Test");
  writeFileSync(join(repoPath, "README.md"), readme);
  writeFileSync(join(repoPath, "docs/images/keep.txt"), "keep");
  writeFileSync(join(repoPath, ".gitignore"), "private.png\n");
  git(repoPath, "add", ".");
  git(repoPath, "commit", "-m", "initial");
  writeFileSync(join(repoPath, "README.md"), "my unsaved draft");
  const created = await ensureManagedWorktree({ repoPath, worktreesDir: join(root, "work"), taskId: "task_gallery" });
  if (!created.ok) throw new Error(created.message);
  return created.worktree;
}

afterEach(async () => {
  await settled();
  for (const root of roots.splice(0)) await removeTestDirectory(root);
});

function revision(tree: ManagedWorktree, observed: Evidence) {
  const id = { taskId: tree.taskId, runId: "run_gallery", taskRevision: 2 };
  const input = { ...id, repoPath: tree.repoPath, worktreesDir: join(dirname(tree.repoPath), "work") };
  const run = { ...id, executionNodeId: "local", leaseEpoch: 1, startedAt: observed.observedAt, evidence: [observed] };
  return { input, run };
}

describe("reviewing a recorded README draft", () => {
  it("shows only changed Markdown lines and relative binary names in selection order", async () => {
    const tree = await checkout();
    const first = image();
    const next = image(readFileSync(new URL("../../../docs/system-architecture.png", import.meta.url)));
    next.path = "another.png";
    next.alt = "Kiến trúc";
    const draft = await prepareReadmeGallery(tree, "Screenshots", [first, next]);
    expect(await draft.change("apply", async () => true)).toBe("applied");
    const { input, run } = revision(tree, draft.observation);
    const before = git(tree.path, "status", "--porcelain");
    const result = await checkReadmeDiff(run, input, nowInstant);
    if (result.status !== "current") throw new Error(result.status);
    expect(result.recorded).toEqual(draft.observation);
    expect(result.live.digest).toBe(result.recorded.digest);
    expect(result.files).toEqual([
      {
        path: "README.md", additions: 6, deletions: 0,
        hunks: [{
          header: "@@ -2,0 +3,6 @@",
          lines: ["## Screenshots", "", "![Màn hình ứng dụng](docs/images/preview.png)", "", "![Kiến trúc](another.png)", ""]
            .map((text) => ({ kind: "add", text })),
        }],
      },
      { path: first.path, additions: 0, deletions: 0, hunks: [] },
      { path: next.path, additions: 0, deletions: 0, hunks: [] },
    ]);
    expect(git(tree.path, "status", "--porcelain")).toBe(before);
    expect(git(tree.path, "diff", "--cached", "--name-only")).toBe("");
    expect(readFileSync(join(tree.repoPath, "README.md"), "utf8")).toBe("my unsaved draft");
  });

  it("keeps Git's deletion and newline markers when the previous last line gains a line ending", async () => {
    const prior = "![Available](old.png)";
    const before = `# Existing README\r\n${prior}`;
    const tree = await checkout(before);
    const asset = image();
    writeFileSync(join(tree.path, "README.md"), composeGalleryMarkdown(before, "Demo", [asset]));
    writeFileSync(join(tree.path, asset.path), icon);
    const { run, input } = revision(tree, await captureManagedDiff(tree, nowInstant));
    const result = await checkReadmeDiff(run, input, nowInstant);
    if (result.status !== "current") throw new Error(result.status);
    expect(result.files[0]).toEqual({
      path: "README.md", additions: 5, deletions: 1,
      hunks: [{
        header: "@@ -2 +2,5 @@",
        lines: [
          { kind: "remove", text: prior },
          { kind: "context", text: "\\ No newline at end of file" },
          ...[prior, "", "## Demo", "", "![Màn hình ứng dụng](docs/images/preview.png)"]
            .map((text) => ({ kind: "add", text })),
          { kind: "context", text: "\\ No newline at end of file" },
        ],
      }],
    });
  });

  it("does not treat a redirected image directory as part of the draft", async () => {
    const tree = await checkout();
    const asset = { ...image(), path: "redirect/preview.png" };
    writeFileSync(join(tree.path, "README.md"), composeGalleryMarkdown(original, "Demo", [asset]));
    const outside = join(dirname(tree.repoPath), "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "preview.png"), icon);
    symlinkSync(outside, join(tree.path, "redirect"), process.platform === "win32" ? "junction" : "dir");
    const { run, input } = revision(tree, await captureManagedDiff(tree, nowInstant));
    expect(await checkReadmeDiff(run, input, nowInstant)).toEqual({ status: "unavailable" });
  });

  it("withholds the patch when the task, revision, bytes or HEAD change", async () => {
    const tree = await checkout();
    const asset = image();
    const path = join(tree.path, asset.path);
    const readme = join(tree.path, "README.md");
    const after = composeGalleryMarkdown(original, "Demo", [asset]);
    writeFileSync(readme, after);
    writeFileSync(path, icon);
    const { input, run } = revision(tree, await captureManagedDiff(tree, nowInstant));
    for (const change of [{ runId: "another" }, { taskId: "another" }, { taskRevision: 3 }]) {
      expect(await checkReadmeDiff(run, { ...input, ...change }, nowInstant)).toEqual({ status: "unavailable" });
    }
    const stale = async () => {
      const result = await checkReadmeDiff(run, input, nowInstant);
      expect(result.status).toBe("stale");
      expect(result).not.toHaveProperty("files");
      expect(JSON.stringify(result)).not.toContain("private edit");
    };
    writeFileSync(path, "private edit");
    await stale();
    writeFileSync(path, icon);
    writeFileSync(readme, after + "private edit");
    await stale();
    writeFileSync(readme, after);
    git(tree.path, "commit", "--allow-empty", "-m", "new commit");
    await stale();
  });

  it("refuses partial views of a matching but unsupported diff", async () => {
    const tree = await checkout();
    const asset = image();
    const readme = join(tree.path, "README.md");
    const after = composeGalleryMarkdown(original, "Screenshots", [asset]);
    const unavailable = async () => {
      const evidence = await captureManagedDiff(tree, nowInstant);
      expect(evidence.verdict).toBe("verified");
      const { input, run } = revision(tree, evidence);
      expect(await checkReadmeDiff(run, input, nowInstant)).toEqual({ status: "unavailable" });
      return { input, run };
    };
    writeFileSync(readme, after);
    await unavailable();
    writeFileSync(join(tree.path, asset.path), icon);
    writeFileSync(readme, after + "x".repeat(4001));
    await unavailable();
    writeFileSync(readme, after);
    const other = join(tree.path, "docs/images/keep.txt");
    writeFileSync(other, "unrelated");
    await unavailable();
    writeFileSync(other, "keep");
    git(tree.path, "add", "README.md");
    const { input, run } = await unavailable();
    const generic = await checkManagedDiff(run, input, nowInstant);
    expect(generic.status).toBe("current");
    expect(generic).not.toHaveProperty("files");
    expect(git(tree.path, "diff", "--cached", "--name-only")).toBe("README.md");
  });
});

describe("the host's local README gallery", () => {
  it("refuses the prepared patch when the write permission expires before Git runs", async () => {
    const tree = await checkout();
    const source = image();
    const draft = await prepareReadmeGallery(tree, "Screenshots", [source]);
    let approved = "";
    let checked = "";
    const result = await draft.change("apply", async (effect) => {
      approved = effect.digest;
      return true;
    }, undefined, (effect) => {
      checked = effect.digest;
      return false;
    });
    expect(checked).toMatch(/^sha256:/);
    expect(checked).toBe(approved);
    expect(result).toBe("denied");
    expect(git(tree.path, "status", "--porcelain")).toBe("");
  });

  it("previews, authorizes the exact edit once, checks replay and undoes without changing the original checkout", async () => {
    const tree = await checkout();
    const source = image();
    const draft = await prepareReadmeGallery(tree, "Screenshots", [source]);
    const readme = join(tree.path, "README.md");
    const target = join(tree.path, source.path);
    expect(draft.before).toBe(original);
    expect(draft.after).toContain("![Màn hình ứng dụng](docs/images/preview.png)");
    expect(await draft.change("apply", async () => false)).toBe("denied");
    expect(readFileSync(readme, "utf8")).toBe(original);
    expect(existsSync(target)).toBe(false);
    source.bytes.fill(0);
    const applying = draft.change("apply", async (effect) => {
      expect(effect.paths).toEqual(["README.md", source.path]);
      expect(effect.repositoryId).toBe(tree.repositoryId);
      expect(effect.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
      return true;
    });
    expect(await draft.change("apply", async () => true)).toBe("busy");
    expect(await applying).toBe("applied");
    expect(readFileSync(readme, "utf8")).toBe(draft.after);
    expect(readFileSync(target).equals(icon)).toBe(true);
    expect(await draft.change("apply", async () => true)).toBe("unchanged");
    expect(git(tree.path, "diff", "--cached", "--name-only")).toBe("");
    expect(await draft.change("undo", async () => false)).toBe("denied");
    writeFileSync(target, "newer image");
    expect(await draft.change("undo", async () => true)).toBe("stale");
    expect(readFileSync(target, "utf8")).toBe("newer image");
    writeFileSync(target, icon);
    expect(await draft.change("undo", async () => true)).toBe("undone");
    expect(readFileSync(readme, "utf8")).toBe(original);
    expect(existsSync(target)).toBe(false);
    expect(git(tree.path, "status", "--porcelain")).toBe("");
    expect(readFileSync(join(tree.repoPath, "README.md"), "utf8")).toBe("my unsaved draft");
  });

  it("checks UTF-8 before offering a gallery and can resume and undo at the README byte limit", async () => {
    const tree = await checkout();
    const readme = join(tree.path, "README.md");
    const shot = { ...image(), alt: "Ảnh 🖼" };
    const invalid = { ...shot, alt: "Ảnh \ud800" };
    await expect(prepareReadmeGallery(tree, "Demo", [invalid])).rejects.toThrow(/UTF-8/);

    const limit = 1024 * 1024;
    const padding = limit - Buffer.byteLength(composeGalleryMarkdown(original, "Demo", [shot]));
    const before = original + "x".repeat(padding);
    writeFileSync(readme, before);
    const larger = { ...shot, alt: shot.alt + "!" };
    const previewSize = prepareReadmeGallery(tree, "Demo", [larger]).then(({ after }) => Buffer.byteLength(after));
    await expect(previewSize).rejects.toThrow(/1 MiB/);
    expect(readFileSync(readme, "utf8")).toBe(before);
    expect(existsSync(join(tree.path, shot.path))).toBe(false);

    const draft = await prepareReadmeGallery(tree, "Demo", [shot]);
    expect(Buffer.byteLength(draft.after)).toBe(limit);
    expect(await draft.change("apply", async () => true)).toBe("applied");
    const restored = await resumeReadmeGallery(tree, "Demo", [shot], before, draft.recoveryDigest);
    expect(await restored.reconcile()).toBe("applied");
    expect(await restored.change("undo", async () => true)).toBe("undone");
    expect(readFileSync(readme, "utf8")).toBe(before);
    expect(existsSync(join(tree.path, shot.path))).toBe(false);
  });

  it("reconciles an interrupted write from the actual checkout before allowing undo", async () => {
    const tree = await checkout();
    const shot = image();
    const draft = await prepareReadmeGallery(tree, "Demo", [shot]);
    const interrupted = new AbortController();
    const target = join(tree.path, shot.path);
    // Interrupt after Git puts the intended bytes on disk, before the host can finish its diff scan.
    const poll = setInterval(() => {
      try {
        if (existsSync(target) && readFileSync(join(tree.path, "README.md"), "utf8") === draft.after &&
          readFileSync(target).equals(icon)) interrupted.abort();
      } catch {
        // Git can still be renaming its output files.
      }
    }, 5);
    try {
      expect(await draft.change("apply", async () => true, interrupted.signal)).toBe("unknown");
    } finally {
      clearInterval(poll);
    }
    expect(await draft.change("apply", async () => true)).toBe("unknown");
    expect(draft.cleanupPending).toBe(false);
    const other = join(tree.path, "docs/images/keep.txt");
    writeFileSync(other, "another edit");
    git(tree.path, "add", "--", "docs/images/keep.txt");
    writeFileSync(other, "my later edit");
    expect(await draft.reconcile()).toBe("applied");
    expect(await draft.change("undo", async () => true)).toBe("undone");
    expect(await draft.reconcile()).toBe("original");
    expect(readFileSync(join(tree.path, "README.md"), "utf8")).toBe(original);
    expect(existsSync(target)).toBe(false);
    expect(git(tree.path, "status", "--porcelain")).toBe("MM docs/images/keep.txt");
    expect(git(tree.path, "show", ":docs/images/keep.txt")).toBe("another edit");
    expect(readFileSync(other, "utf8")).toBe("my later edit");
  });

  it("resumes a pending effect after the writing process exits and undoes only its own changes", async () => {
    const tree = await checkout();
    const readme = join(tree.path, "README.md");
    const before = original + "Keep my draft.\r\n";
    writeFileSync(readme, before);
    const shot = image();
    // Only the host's pre-write record crosses the process boundary. No result or draft object survives.
    const saved = execFileSync(process.execPath, ["--input-type=module", "-e", `
      import { readFileSync } from "node:fs";
      import { prepareReadmeGallery } from "./packs/project-work/src/index.ts";
      const { tree, shot } = JSON.parse(readFileSync(0, "utf8"));
      shot.bytes = readFileSync("apps/desktop/assets/icon.png");
      const draft = await prepareReadmeGallery(tree, "Demo", [shot]);
      await draft.change("apply", async () => {
        process.stdout.write(draft.recoveryDigest);
        return true;
      });
    `], {
      cwd: new URL("../../../", import.meta.url), windowsHide: true, encoding: "utf8",
      input: JSON.stringify({ tree, shot: { ...shot, bytes: undefined } }),
    }) as Digest;
    expect(saved).toMatch(/^sha256:[a-f0-9]{64}$/);
    const reopened = await ensureManagedWorktree({
      repoPath: tree.repoPath, taskId: tree.taskId, worktreesDir: join(dirname(tree.repoPath), "work"),
    });
    if (!reopened.ok) throw new Error(reopened.message);
    expect(reopened.worktree.reused).toBe(true);
    const other = join(tree.path, "docs/images/keep.txt");
    writeFileSync(other, "my unrelated edit");
    git(tree.path, "add", "--", "docs/images/keep.txt");
    const resume = () => resumeReadmeGallery(reopened.worktree, "Demo", [image()], before, saved);
    const restored = await resume();
    let requests = 0;
    const allow = async () => { requests++; return true; };
    expect(await restored.change("apply", allow)).toBe("unknown");
    expect(requests).toBe(0);
    expect(await restored.reconcile()).toBe("applied");
    expect(await restored.change("apply", allow)).toBe("unchanged");
    expect(readFileSync(readme, "utf8").match(/## Demo/g)).toHaveLength(1);
    expect(await restored.change("undo", async () => false)).toBe("denied");
    expect(await restored.change("undo", allow)).toBe("undone");
    expect(readFileSync(readme, "utf8")).toBe(before);
    expect(existsSync(join(tree.path, shot.path))).toBe(false);
    expect(git(tree.path, "show", ":docs/images/keep.txt")).toBe("my unrelated edit");
    const afterUndo = await resume();
    expect(await afterUndo.reconcile()).toBe("original");
  });

  it("rejects substituted recovery inputs and refuses to adopt a changed index or partial patch", async () => {
    const tree = await checkout();
    const shot = image();
    const draft = await prepareReadmeGallery(tree, "Demo", [shot]);
    const resume = (selected = shot, before = original, expected = draft.recoveryDigest) =>
      resumeReadmeGallery(tree, "Demo", [selected], before, expected);
    await expect(resume(shot, original, shot.digest)).rejects.toThrow(/saved draft/);
    await expect(resume(shot, original + "forged")).rejects.toThrow(/saved draft/);
    await expect(resume({ ...shot, path: "other.png" })).rejects.toThrow(/saved draft/);
    await expect(resume({ ...shot, alt: "Changed" })).rejects.toThrow(/saved draft/);
    const replacement = image(readFileSync(new URL("../../../docs/system-architecture.png", import.meta.url)));
    await expect(resume(replacement)).rejects.toThrow(/saved draft/);
    const readme = join(tree.path, "README.md");
    writeFileSync(readme, draft.after);
    const partial = await resume();
    expect(await partial.reconcile()).toBe("unknown");
    expect(await partial.change("undo", async () => true)).toBe("unknown");
    expect(readFileSync(readme, "utf8")).toBe(draft.after);
    git(tree.path, "add", "--", "README.md");
    writeFileSync(readme, original);
    await expect(resume()).rejects.toThrow(/saved draft/);
    expect(git(tree.path, "show", ":README.md")).toContain("## Demo");
  });

  it("binds recovery to the original linked checkout and task HEAD even when the files match", async () => {
    const tree = await checkout();
    const draft = await prepareReadmeGallery(tree, "Demo", [image()]);
    const resume = (path: string) => resumeReadmeGallery({ ...tree, path }, "Demo", [image()], original, draft.recoveryDigest);
    const moved = join(dirname(tree.path), "relocated");
    git(tree.repoPath, "worktree", "move", tree.path, moved);
    await expect(resume(moved)).rejects.toThrow(/saved draft/);
    git(tree.repoPath, "worktree", "move", moved, tree.path);
    git(tree.path, "commit", "--allow-empty", "-m", "new revision");
    await expect(resume(tree.path)).rejects.toThrow(/saved draft/);
    expect(git(tree.path, "status", "--porcelain")).toBe("");
  });

  it("rechecks README contents, cancellation and HEAD after policy resolves", async () => {
    const tree = await checkout();
    const draft = await prepareReadmeGallery(tree, "Demo", [image()]);
    const readme = join(tree.path, "README.md");
    expect(await draft.change("apply", async () => {
      writeFileSync(readme, "newer draft");
      return true;
    })).toBe("stale");
    expect(readFileSync(readme, "utf8")).toBe("newer draft");
    writeFileSync(readme, original);
    const stop = new AbortController();
    expect(await draft.change("apply", async () => {
      stop.abort();
      return true;
    }, stop.signal)).toBe("stopped");
    const waiting = new AbortController();
    const pending = draft.change("apply", () => new Promise<boolean>(() => {
      waiting.abort();
    }), waiting.signal);
    expect(await pending).toBe("stopped");
    expect(await draft.reconcile()).toBe("original");
    const exclude = join(tree.repoPath, ".git", "info", "exclude");
    const prior = readFileSync(exclude);
    expect(await draft.change("apply", async () => {
      writeFileSync(exclude, image().path + "\n");
      return true;
    })).toBe("stale");
    writeFileSync(exclude, prior);
    expect(readFileSync(readme, "utf8")).toBe(original);
    git(tree.path, "commit", "--allow-empty", "-m", "new head");
    expect(await draft.change("apply", async () => true)).toBe("stale");
    expect(existsSync(join(tree.path, image().path))).toBe(false);
  });

  it("refuses redirected, ignored, overlapping and existing assets before a write can be offered", async () => {
    const tree = await checkout();
    const shot = image();
    const prepare = (path: string) => prepareReadmeGallery(tree, "Demo", [{ ...shot, path }]);
    for (const path of ["../escape.png", ".git/asset.png", "C:/folder/x.png", "aux.png", "docs/images/private.png"]) {
      await expect(prepare(path)).rejects.toThrow();
    }
    await expect(prepareReadmeGallery(tree, "Demo", [shot, { ...shot, path: "different.png" }])).rejects.toThrow();
    writeFileSync(join(tree.path, shot.path), icon);
    await expect(prepare(shot.path)).rejects.toThrow();
    symlinkSync(tree.repoPath, join(tree.path, "outside"), process.platform === "win32" ? "junction" : "dir");
    await expect(prepare("outside/shot.png")).rejects.toThrow();
    expect(existsSync(join(tree.repoPath, "shot.png"))).toBe(false);
  });
});
