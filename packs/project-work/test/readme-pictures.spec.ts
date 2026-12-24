import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { Digest } from "@clarkcant/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { managedGitBytes } from "../src/managed-git.ts";
import { pictureFolders, PicturesIgnored, placePictures } from "../src/readme-pictures.ts";
import { SHAPES } from "./fixtures/readmes.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const best = (readme: string, tracked: string[], file = "README.md") => pictureFolders(readme, file, tracked)[0];

describe("the folder for pictures", () => {
  it.each(SHAPES.map(({ name, readme, folder }) => [name, readme, folder] as const))("in %s", (_, readme, folder) => {
    expect(best(readme, ["README.md", "package.json", "src/index.ts"])).toBe(folder);
  });

  it("follows the README first, then the repository, then docs/images", () => {
    expect(best("# A\n", [])).toBe("docs/images/");
    expect(best("# A\n", [".github/assets/social.png"])).toBe(".github/assets/");
    expect(best("# A\n", [".github/workflows/ci.yml"])).toBe("docs/images/");
    expect(best("# A\n", [".github/assets/social.png", "screenshots/old.png"])).toBe("screenshots/");
    expect(best("# A\n", ["assets/main.css"])).toBe("assets/");
    expect(best("# A\n", ["assets/main.css", "docs/img/flow.png"])).toBe("docs/img/");
    expect(best("# A\n", ["Docs/Images/flow.PNG"])).toBe("Docs/Images/");
    expect(best("# A\n\n![Map](art/map.png)\n", ["screenshots/old.png", "art/map.png"])).toBe("art/");
    // One picture beside the README is no reason to fill the first page of the repository. A gallery of them is.
    expect(best("# A\n\n![Map](map.png)\n", ["map.png"])).toBe("docs/images/");
    expect(best("# A\n\n## Screenshots\n\n![Map](map.png)\n", ["map.png"])).toBe("");
    // Neither a remote picture, a brand, code nor a name other systems cannot hold decides.
    for (const link of ["https://example.org/docs/x/map.png", "brand/logo.svg", "src/assets/map.png", "ảnh chụp/map.png", "../map.png"]) {
      expect(best(`# A\n\n![Map](${link})\n`, []), link).toBe("docs/images/");
    }
  });

  it("stays in the folder of a package", () => {
    expect(best("# Web\n", ["docs/images/a.png", "packages/web/README.md", ".github/assets/a.png"], "packages/web/README.md")).toBe("packages/web/docs/images/");
    expect(best("# Web\n", ["docs/images/a.png", "packages/web/assets/a.png"], "packages/web/README.md")).toBe("packages/web/assets/");
    expect(best("# Web\n\n![A](../../docs/shots/a.png)\n", ["docs/shots/a.png"], "packages/web/README.md")).toBe("docs/shots/");
  });
});

describe("the files for pictures", () => {
  const bytes = (seed: string) => Buffer.from(`not decoded here ${seed}`);
  const digest = (seed: string) => `sha256:${createHash("sha256").update(bytes(seed)).digest("hex")}` as Digest;
  const picture = (filename: string, seed = filename) => ({ filename, sha256: digest(seed), sizeBytes: bytes(seed).length });
  async function repository(files: Record<string, string | Buffer>, untracked: Record<string, string> = {}) {
    const root = mkdtempSync(join(tmpdir(), "clark-pictures-"));
    roots.push(root);
    const signal = AbortSignal.timeout(20_000);
    const write = (all: Record<string, string | Buffer>) => {
      for (const [name, content] of Object.entries(all)) {
        mkdirSync(dirname(join(root, name)), { recursive: true });
        writeFileSync(join(root, name), content);
      }
    };
    write(files);
    await managedGitBytes(root, ["init", "-q"], signal);
    await managedGitBytes(root, ["add", "-A"], signal);
    await managedGitBytes(root, ["-c", "user.name=T", "-c", "user.email=t@example.org", "commit", "-qm", "first"], signal);
    write(untracked);
    const head = (await managedGitBytes(root, ["rev-parse", "HEAD"], signal)).toString().trim();
    return (pictures: ReturnType<typeof picture>[], names = ["README.md"], shown = new Map<Digest, string>()) =>
      placePictures(root, head, names.map((file) => ({ file, text: String(files[file]) })), pictures, shown, signal);
  }

  it("are named after what they show and never take a name that is in use", async () => {
    const place = await repository({
      "README.md": "# A\n\nSee docs/images/map-2.png soon.\n", "docs/images/Map.png": bytes("old map"),
    }, { "docs/images/settings.png": "not in Git yet" });
    const pictures = [picture("Map.png"), picture("settings.png"), picture("website-homepage.png"), picture("IMG_1.png"), picture("IMG_2.png")];
    expect(await place(pictures)).toEqual([
      "docs/images/map-3.png", "docs/images/settings-2.png", "docs/images/homepage.png", "docs/images/screenshot.png", "docs/images/screenshot-2.png",
    ].map((path, index) => ({ digest: pictures[index]!.sha256, path })));
  });

  it("are not written a second time when the repository has the very same picture there", async () => {
    const place = await repository({ "README.md": "# A\n", "docs/images/start.png": bytes("home"), "docs/images/other.png": bytes("hom2") });
    expect(await place([picture("home.png", "home"), picture("map.png")])).toEqual([
      { digest: digest("home"), path: "docs/images/start.png", kept: true }, { digest: digest("map.png"), path: "docs/images/map.png" },
    ]);
    // Shown by the other README of the same draft, wherever it is.
    expect(await place([picture("map.png")], ["README.md"], new Map([[digest("map.png"), "art/map.png"]])))
      .toEqual([{ digest: digest("map.png"), path: "art/map.png", kept: true }]);
  });

  it("go where Git includes them, and nowhere when it includes them nowhere", async () => {
    const some = await repository({ "README.md": "# A\n", "screenshots/.keep": "", ".gitignore": "/screenshots/*.png\n" });
    expect((await some([picture("map.png")]))[0]!.path).toBe("docs/images/map.png");
    const none = await repository({ "README.md": "# A\n", ".gitignore": "*.png\n" });
    await expect(none([picture("map.png")])).rejects.toBeInstanceOf(PicturesIgnored);
  });

  it("go to the project's own folder for a translation kept with the documents, and to the part's for a part's documents", () => {
    expect(best("# A\n", [], "docs/vi/README.md")).toBe("docs/images/");
    expect(best("# A\n", [], "docs/README.md")).toBe("docs/images/");
    expect(best("# A\n", ["screenshots/a.png"], "docs/vi/README.md")).toBe("screenshots/");
    expect(best("# A\n", [".github/assets/logo.png"], ".github/README.md")).toBe(".github/assets/");
    expect(best("# A\n", [], "packages/web/docs/README.md")).toBe("packages/web/docs/images/");
    expect(best("# A\n", ["screenshots/a.png"], "packages/web/README.md")).toBe("packages/web/docs/images/");
  });
});
