import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * What the official container carries for the work it runs, and how commands are isolated in it.
 *
 * Nothing here builds an image. What it holds together is what an operator reads and what they run: the image's last
 * stage carries the tool, the overlay lifts exactly the defaults that refuse it, and both guides name the same ones.
 */
const read = (path: string): string => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");

const LIFTED = ["seccomp", "apparmor", "systempaths"];

describe("keeping commands inside their project in the official container", () => {
  it("installs bubblewrap in the stage that runs, before the node gives up being root", () => {
    const runtime = read("Dockerfile").split(/^FROM /mu).at(-1) ?? "";
    expect(runtime).toMatch(/^RUN apt-get .*install .*\bbubblewrap\b/mu);
    expect(runtime.search(/^RUN apt-get .*\bbubblewrap\b/mu)).toBeLessThan(runtime.indexOf("\nUSER node"));
  });

  it("installs git, and the certificates it needs for an https remote, in the stage that runs", () => {
    const runtime = read("Dockerfile").split(/^FROM /mu).at(-1) ?? "";
    const installs = [...runtime.matchAll(/^RUN apt-get .*?\binstall\b(.*?)(?:&&|$)/gmu)].flatMap((match) => (match[1] ?? "").trim().split(/\s+/u));
    expect(installs).toEqual(expect.arrayContaining(["git", "ca-certificates"]));
    expect(runtime).not.toMatch(/apt-get (?:purge|remove|autoremove)[^\n]*\bgit\b/u);
    for (const guide of ["docs/installation.md", "docs/installation.vi.md"]) {
      expect(read(guide), guide).toMatch(guide.endsWith(".vi.md") ? /^\| git \|.*có sẵn trong image/mu : /^\| git \|.*in the image/mu);
    }
  });

  it("lifts the three defaults that refuse it, adds no privilege, and only when the operator asks for it", () => {
    const settings = read("docker/compose.isolation.yml").replace(/^\s*#.*$/gmu, "");
    expect([...settings.matchAll(/^\s+- (\w+)[:=]unconfined$/gmu)].map((match) => match[1])).toEqual(LIFTED);
    expect(settings).not.toMatch(/privileged|cap_add|user:/u);
    for (const file of ["docker-compose.yml", "docker/compose.public.yml"]) expect(read(file)).not.toContain("security_opt");
  });

  it("names the overlay and the same options in both guides", () => {
    for (const guide of ["docs/installation.md", "docs/installation.vi.md"]) {
      const text = read(guide);
      expect(text).toContain("-f docker/compose.isolation.yml up -d");
      for (const option of LIFTED) expect(text).toContain(`--security-opt ${option}=unconfined`);
    }
  });
});
