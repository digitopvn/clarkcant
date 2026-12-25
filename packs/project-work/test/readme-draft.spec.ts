import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect } from "vitest";

import { nowInstant, type Digest } from "@clarkcant/contracts";
import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { checkReadmeDiff, planReadmeDraft, prepareReadmeDraft, resumeReadmeDraft, type DraftReadme, type DraftSource, type PlacedPicture } from "../src/index.ts";
import { ensureManagedWorktree } from "../src/managed-worktree.ts";
import { testPng } from "./fixtures/png.ts";

const { it, settled } = trackedTests(90_000);
const roots: string[] = [];
afterEach(async () => {
  await settled();
  for (const root of roots.splice(0)) await removeTestDirectory(root);
});

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
const source = (filename: string, width: number, height: number): DraftSource => {
  const bytes = testPng(width, height, filename.length);
  return { filename, bytes, digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}` as Digest };
};

async function checkout(files: Record<string, string | Buffer>) {
  const root = mkdtempSync(join(tmpdir(), "readme-draft-"));
  roots.push(root);
  const repoPath = join(root, "project");
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repoPath, name)), { recursive: true });
    writeFileSync(join(repoPath, name), content);
  }
  git(repoPath, "init", "--initial-branch=main");
  git(repoPath, "config", "core.autocrlf", "false");
  git(repoPath, "config", "user.email", "test@example.invalid");
  git(repoPath, "config", "user.name", "Test");
  git(repoPath, "add", ".");
  git(repoPath, "commit", "-m", "initial");
  const created = await ensureManagedWorktree({ repoPath, worktreesDir: join(root, "work"), taskId: "task_draft" });
  if (!created.ok) throw new Error(created.message);
  return created.worktree;
}

const home = source("website-homepage.png", 1280, 720);
const phone = source("Bản đồ.png", 390, 844);
const settings = source("settings.png", 390, 800);
const EN = "\uFEFF# Atlas\r\n\r\nA map for teams.\r\n\r\n## Install\r\n\r\n\tmake\r\n";
const VI = "# Atlas\n\nBản đồ cho cả đội của bạn.\n\n## Hình ảnh\n\n![Cũ](docs/old.png)\n\n## Cài đặt\n\nChạy `make`.";

it("writes both READMEs, each in its own language, line endings and place, shows only its own lines, and undoes them exactly", async () => {
  const kept = source("start.png", 800, 600);
  const files = { "README.md": EN, "README.vi.md": VI, "docs/old.png": testPng(20, 10, 3), "docs/images/start.png": Buffer.from(kept.bytes) };
  const tree = await checkout(files);
  const readmes: DraftReadme[] = [{ file: "README.md", before: EN }, { file: "README.vi.md", before: VI }];
  const pictures: PlacedPicture[] = [
    { digest: home.digest, path: ".github/assets/homepage.png" }, { digest: phone.digest, path: ".github/assets/map.png" },
    { digest: settings.digest, path: ".github/assets/settings.png" }, { digest: kept.digest, path: "docs/images/start.png", kept: true },
  ];
  const plan = planReadmeDraft(readmes, [home, phone, settings, kept], pictures);
  expect(plan.documents.map(({ after }) => after)).toEqual([
    "\uFEFF# Atlas\r\n\r\nA map for teams.\r\n\r\n## Screenshots\r\n\r\n![Homepage](.github/assets/homepage.png)\r\n\r\n" +
      "<img src=\".github/assets/map.png\" alt=\"Map\" width=\"296\">\r\n<img src=\".github/assets/settings.png\" alt=\"Settings\" width=\"312\">\r\n\r\n" +
      "![Start](docs/images/start.png)\r\n\r\n## Install\r\n\r\n\tmake\r\n",
    "# Atlas\n\nBản đồ cho cả đội của bạn.\n\n## Hình ảnh\n\n![Cũ](docs/old.png)\n\n![Trang chủ](.github/assets/homepage.png)\n\n" +
      "<img src=\".github/assets/map.png\" alt=\"Bản đồ\" width=\"296\">\n<img src=\".github/assets/settings.png\" alt=\"Cài đặt\" width=\"312\">\n\n" +
      "![Start](docs/images/start.png)\n\n## Cài đặt\n\nChạy `make`.",
  ]);
  const draft = await prepareReadmeDraft(tree, plan);
  expect(draft.paths).toEqual(["README.md", "README.vi.md", ".github/assets/homepage.png", ".github/assets/map.png", ".github/assets/settings.png"]);
  expect(await draft.change("apply", async () => true)).toBe("applied");
  for (const { file, after } of plan.documents) expect(readFileSync(join(tree.path, file), "utf8")).toBe(after);
  for (const { path, bytes } of plan.images) expect(readFileSync(join(tree.path, path)).equals(Buffer.from(bytes))).toBe(true);

  const id = { taskId: tree.taskId, runId: "run_draft", taskRevision: 2 };
  const run = { ...id, executionNodeId: "local", leaseEpoch: 1, startedAt: draft.observation.observedAt, evidence: [draft.observation] };
  const input = { ...id, repoPath: tree.repoPath, worktreesDir: join(dirname(tree.repoPath), "work") };
  const named = { readmes: ["README.md", "README.vi.md"], kept: ["docs/images/start.png"] };
  const review = await checkReadmeDiff(run, input, nowInstant, named);
  if (review.status !== "current") throw new Error(review.status);
  expect(review.files.map(({ path, additions, deletions }) => [path, additions, deletions])).toEqual([
    ["README.md", 9, 0], ["README.vi.md", 7, 0], [".github/assets/homepage.png", 0, 0], [".github/assets/map.png", 0, 0], [".github/assets/settings.png", 0, 0],
  ]);
  // A review that knows less than the draft did shows nothing rather than a part.
  for (const less of [undefined, { ...named, readmes: ["README.md"] }, { ...named, kept: [] }]) {
    expect((await checkReadmeDiff(run, input, nowInstant, less)).status).toBe("unavailable");
  }

  const again = await resumeReadmeDraft(tree, planReadmeDraft(readmes, [home, phone, settings, kept], pictures), [EN, VI], draft.recoveryDigest);
  expect(await again.reconcile()).toBe("applied");
  expect(await again.change("undo", async () => true)).toBe("undone");
  expect(readFileSync(join(tree.path, "README.md"), "utf8")).toBe(EN);
  expect(readFileSync(join(tree.path, "README.vi.md"), "utf8")).toBe(VI);
  expect(existsSync(join(tree.path, ".github"))).toBe(false);
  expect(readFileSync(join(tree.path, "docs/images/start.png")).equals(Buffer.from(kept.bytes))).toBe(true);
  expect(git(tree.path, "status", "--porcelain")).toBe("");
});

it("makes the folder it needs, and links from the folder of a package", async () => {
  const before = "# Web\n\nThe web client.\n";
  const tree = await checkout({ "README.md": "# Atlas\n", "packages/web/README.md": before });
  const plan = planReadmeDraft([{ file: "packages/web/README.md", before }], [home], [{ digest: home.digest, path: "packages/web/docs/images/homepage.png" }]);
  expect(plan.documents[0]!.after).toBe(before + "\n## Screenshots\n\n![Homepage](docs/images/homepage.png)\n");
  const draft = await prepareReadmeDraft(tree, plan);
  expect(await draft.change("apply", async () => true)).toBe("applied");
  expect(existsSync(join(tree.path, "packages/web/docs/images/homepage.png"))).toBe(true);
  expect(readFileSync(join(tree.path, "README.md"), "utf8")).toBe("# Atlas\n");
  expect(await draft.change("undo", async () => true)).toBe("undone");
  expect(git(tree.path, "status", "--porcelain")).toBe("");
});

it("does not resume a draft whose READMEs, order or files are not the saved ones", async () => {
  const tree = await checkout({ "README.md": EN, "README.vi.md": VI, "docs/old.png": testPng(20, 10, 3) });
  const pictures = [{ digest: home.digest, path: "docs/images/homepage.png" }];
  const readmes: DraftReadme[] = [{ file: "README.md", before: EN }, { file: "README.vi.md", before: VI }];
  const { recoveryDigest } = await prepareReadmeDraft(tree, planReadmeDraft(readmes, [home], pictures));
  const resume = (list: DraftReadme[], originals: string[], placed = pictures) => resumeReadmeDraft(tree, planReadmeDraft(list, [home], placed), originals, recoveryDigest);
  await expect(resume(readmes, [EN, VI])).resolves.toBeDefined();
  await expect(resume(readmes, [EN])).rejects.toThrow();
  await expect(resume(readmes, [VI, EN])).rejects.toThrow();
  await expect(resume([readmes[1]!, readmes[0]!], [VI, EN])).rejects.toThrow();
  await expect(resume(readmes, [EN, VI], [{ digest: home.digest, path: "docs/images/home.png" }])).rejects.toThrow();
});

it("keeps the first rules for a request without places", () => {
  const plan = planReadmeDraft([{ file: "README.md", before: "# A\n\n## Use\n" }], [home]);
  const id = home.digest.slice(7, 19);
  expect(plan.heading).toBe("Screenshots");
  expect(plan.documents[0]!.after).toBe(`# A\n\n## Screenshots\n\n![website homepage](website-homepage-${id}.png)\n\n## Use\n`);
  expect(plan.documents[0]!.shots[0]!.line).toBe(`![website homepage](website-homepage-${id}.png)`);
  expect(() => planReadmeDraft([{ file: "README.vi.md", before: "# A\n" }], [home])).toThrow();
});

it("puts a newer picture of a page Clark took where the earlier one was, under either naming, and leaves a person's lines", async () => {
  const pricing = source("website-pricing.png", 390, 2000);
  const own = "![The shop on a quiet day](docs/images/homepage.png)";
  const before = `# Atlas\n\nA map for teams.\n\n## Screenshots\n\n![website homepage](assets/website-homepage-0123456789ab.png)\n\n${own}\n\n` +
    `<img src="docs/images/pricing.png" alt="Pricing" width="240">\n<img src="docs/images/map.png" alt="Map" width="296">\n\n## Install\n`;
  const pictures: PlacedPicture[] = [{ digest: home.digest, path: "docs/images/homepage-2.png" }, { digest: pricing.digest, path: "docs/images/pricing-2.png" }];
  const [document] = planReadmeDraft([{ file: "README.md", before }], [home, pricing], pictures).documents;
  expect(document!.after).toBe(before
    .replace("![website homepage](assets/website-homepage-0123456789ab.png)", "![Homepage](docs/images/homepage-2.png)")
    .replace('docs/images/pricing.png" alt="Pricing" width="240"', 'docs/images/pricing-2.png" alt="Pricing" width="390"'));
  // The next newer one finds the line written just now, and a picture from the person's own file is only added.
  const next = planReadmeDraft([{ file: "README.md", before: document!.after }], [home, settings], [
    { digest: home.digest, path: "docs/images/homepage-3.png" }, { digest: settings.digest, path: "docs/images/settings.png" },
  ]).documents[0]!.after;
  expect(next).toContain("![Homepage](docs/images/homepage-3.png)");
  expect(next).not.toContain("homepage-2.png");
  expect(next).toContain(own);
  expect(next).toContain('<img src="docs/images/settings.png" alt="Settings" width="312">');
});

it("replaces in a Vietnamese README too, without adding a section", () => {
  const before = "# Atlas\n\nBản đồ cho cả đội của bạn.\n\n![Trang chủ](docs/images/homepage.png)\n\n## Cài đặt\n\nChạy `make`.\n";
  const plan = planReadmeDraft([{ file: "README.md", before }], [home], [{ digest: home.digest, path: "docs/images/homepage-2.png" }]);
  expect(plan.documents[0]!.after).toBe(before.replace("homepage.png", "homepage-2.png"));
});

it("replaces every earlier picture of one block when one of them changes its form", () => {
  const pricing = source("website-pricing.png", 390, 2000);
  const before = '# Atlas\n\nA map for teams.\n\n## Screenshots\n\n<img src="docs/images/homepage.png" alt="Homepage" width="240">\n' +
    '<img src="docs/images/pricing.png" alt="Pricing" width="240">\n\n## Install\n';
  const plan = planReadmeDraft([{ file: "README.md", before }], [home, pricing], [
    { digest: home.digest, path: "docs/images/homepage-2.png" }, { digest: pricing.digest, path: "docs/images/pricing-2.png" },
  ]);
  expect(plan.documents[0]!.after).toBe(before
    .replace('<img src="docs/images/homepage.png" alt="Homepage" width="240">\n', "![Homepage](docs/images/homepage-2.png)\n\n")
    .replace('docs/images/pricing.png" alt="Pricing" width="240"', 'docs/images/pricing-2.png" alt="Pricing" width="390"'));
});
