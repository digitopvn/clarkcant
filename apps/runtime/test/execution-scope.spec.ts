import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { privateStartFolder, type ExecutionScopes, type ExecutionScopesInput, type ProcessScope } from "../src/execution-scope.ts";
import { ownedResources } from "../src/preflight.ts";
import { isolatingScopes, unisolatingScopes } from "./scope-fixtures.ts";

/**
 * Which folders a command gets, decided from the folder it starts in and never from what it says.
 *
 * Nothing here starts a process: these are the host's answers, the same on every platform.
 */

let dir: string;
let home: string;
let work: string;
let data: string;

const folder = (...parts: string[]): string => {
  const path = join(...parts);
  mkdirSync(path, { recursive: true });
  return path;
};
const checkout = (...parts: string[]): string => {
  const path = folder(...parts);
  mkdirSync(join(path, ".git"), { recursive: true });
  return path;
};

function scopes(input: Partial<ExecutionScopesInput> = {}, make = isolatingScopes): ExecutionScopes {
  return make({ resources: () => ownedResources([work, data]), enrolled: () => [work], dataDir: data, home, ...input });
}

/** The scope a command gets, or the host's sentence when it gets none. */
function asked(from: ExecutionScopes, input: Parameters<ExecutionScopes["forCommand"]>[0]): { scope?: ProcessScope; kind?: string; why?: string } {
  const answer = from.forCommand(input);
  return answer.ok ? { scope: answer.reach.scope(), kind: answer.reach.kind } : { why: answer.message };
}

function writable(from: ExecutionScopes, cwd: string): readonly string[] | string | undefined {
  const { scope, why } = asked(from, { cwd });
  return scope === undefined || scope === "unconfined" ? (why ?? scope) : scope.writable;
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "clarkcant-scope-")));
  home = folder(dir, "home");
  work = folder(home, "Work");
  data = folder(dir, "node-data");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("the project a folder belongs to", () => {
  it("is the checkout around it, however deep the command starts", () => {
    const atlas = checkout(work, "atlas");
    checkout(work, "cedar");
    expect(writable(scopes(), atlas)).toEqual([atlas]);
    expect(writable(scopes(), folder(atlas, "packages", "core", "src"))).toEqual([atlas]);
  });

  it("is a project the node has indexed, when there is no checkout", () => {
    const notes = folder(work, "notes");
    const from = scopes({ projects: () => [notes, folder(work, "drafts")] });
    expect(writable(from, folder(notes, "2026"))).toEqual([notes]);
  });

  it("keeps the other projects it knows, and the node's own data, out of sight", () => {
    const atlas = checkout(work, "atlas");
    const cedar = checkout(work, "cedar");
    const { scope } = asked(scopes({ projects: () => [atlas, cedar] }), { cwd: atlas });
    expect(scope).toMatchObject({ writable: [atlas], readable: [] });
    expect(scope === undefined || scope === "unconfined" ? [] : scope.hidden).toEqual(expect.arrayContaining([cedar, data]));
  });

  it("is the folder the person enrolled when a command starts right there, which is as far as they allowed", () => {
    const atlas = checkout(work, "atlas");
    expect(writable(scopes(), work)).toEqual([work]);
    // Starting in one project of it is still only that project.
    expect(writable(scopes(), atlas)).toEqual([atlas]);
  });

  it("gives one place to work in the node's data, and never the data around it", () => {
    const app = folder(data, "workspace", "demo-app");
    const tree = checkout(data, "worktrees", "task_1", "atlas");
    expect(writable(scopes(), folder(app, "src"))).toEqual([app]);
    expect(writable(scopes(), tree)).toEqual([tree]);
    for (const path of [data, folder(data, "blobs"), folder(data, "worktrees"), folder(data, "worktrees", "task_1")]) {
      expect(writable(scopes(), path), path).toMatch(/own data/u);
    }
  });
});

describe("a folder that is not one project", () => {
  it("is refused with what to do next, and with nobody's guess at which project was meant", () => {
    const atlas = checkout(work, "atlas");
    const everywhere = { resources: () => ownedResources([dir, parse(dir).root]), enrolled: () => [] };
    const cases: [string, string, RegExp][] = [
      ["the folder projects are kept in", work, /holds projects/u],
      ["the home folder", home, /home folder/u],
      ["a folder above it", dir, /home folder|temp/u],
      ["the whole drive", parse(dir).root, /home folder/u],
      ["another program's settings", folder(home, ".config", "tool"), /settings/u],
      ["a folder that has gone", join(work, "gone"), /not there any more/u],
    ];
    for (const [what, path, why] of cases) {
      const answer = asked(scopes(everywhere), { cwd: path });
      expect(answer.scope, what).toBeUndefined();
      expect(answer.why, what).toMatch(why);
      expect(answer.why, what).toMatch(/Nothing was run/u);
      expect(answer.why, what).toMatch(/ask the user which project/u);
      // It names no project it happens to know of.
      expect(answer.why, what).not.toContain("atlas");
    }
    expect(writable(scopes(everywhere), atlas)).toEqual([atlas]);
  });

  it("is refused when it is outside the folders this node may work in", () => {
    const elsewhere = checkout(home, "Elsewhere");
    expect(asked(scopes(), { cwd: elsewhere }).why).toMatch(/outside the folders/u);
  });

  it("is refused when a link inside one project leads to another", () => {
    const atlas = checkout(work, "atlas");
    const cedar = checkout(work, "cedar");
    symlinkSync(cedar, join(atlas, "vendor"), "junction");
    expect(asked(scopes(), { cwd: join(atlas, "vendor") }).why).toMatch(/link that leaves its project/u);
    // A link of the person's own, outside any project, is only another name for a folder.
    symlinkSync(cedar, join(work, "current"), "junction");
    expect(writable(scopes(), join(work, "current"))).toEqual([cedar]);
  });

  it("starts a command that named no folder in an empty private one, unless the node was started in a project", () => {
    const atlas = checkout(work, "atlas");
    expect(scopes().startFolder(atlas)).toBe(atlas);
    expect(scopes({ enrolled: () => [] }).startFolder(work)).toBe(privateStartFolder());
    expect(existsSync(privateStartFolder())).toBe(true);
    const from = scopes({ resources: () => ownedResources([work, privateStartFolder()]) });
    expect(writable(from, privateStartFolder())).toEqual([privateStartFolder()]);
  });
});

describe("a new folder", () => {
  it("is made when the command starts and not when it is asked about, and is all the command gets", () => {
    checkout(work, "atlas");
    const fresh = join(work, "fresh");
    const answer = scopes().forCommand({ cwd: fresh, newFolder: true });
    if (!answer.ok) throw new Error(answer.message);
    expect(answer.reach).toMatchObject({ kind: "project", terms: { newFolder: true } });
    expect(existsSync(fresh)).toBe(false);
    expect(answer.reach.scope()).toMatchObject({ writable: [fresh] });
    expect(existsSync(fresh)).toBe(true);
  });

  it("is judged as an ordinary folder when it is already there", () => {
    checkout(work, "atlas");
    expect(asked(scopes({ enrolled: () => [] }), { cwd: work, newFolder: true }).why).toMatch(/holds projects/u);
  });
});

describe("reaching further than the project", () => {
  it("is a different kind of request, for exactly what was named, and leaves the next one as narrow as before", () => {
    const atlas = checkout(work, "atlas");
    const cedar = checkout(work, "cedar");
    const from = scopes();
    const wide = asked(from, { cwd: atlas, widening: { alsoRead: [cedar] } });
    expect(wide).toMatchObject({ kind: "wider", scope: { writable: [atlas], readable: [cedar] } });
    expect(asked(from, { cwd: atlas, widening: { wholeMachine: true } })).toEqual({ kind: "wider", scope: "unconfined" });
    expect(asked(from, { cwd: atlas })).toMatchObject({ kind: "project", scope: { writable: [atlas], readable: [] } });
  });

  it("cannot be asked for the node's own data, a whole drive, a folder that is not there or one outside its folders", () => {
    const atlas = checkout(work, "atlas");
    const from = scopes({ resources: () => ownedResources([work, data]) });
    for (const path of [folder(data, "blobs"), parse(dir).root, join(work, "gone"), "relative", checkout(home, "Elsewhere")]) {
      expect(asked(from, { cwd: atlas, widening: { alsoRead: [path] } }).why, path).toMatch(/^Nothing was run/u);
    }
  });

  it("is worked out again when an approved command runs, from what the card said and nothing else", () => {
    const atlas = checkout(work, "atlas");
    const cedar = checkout(work, "cedar");
    const plain = scopes().forApproved({ cwd: atlas });
    expect(plain.ok && plain.reach.scope()).toMatchObject({ writable: [atlas], readable: [] });
    const wide = scopes().forApproved({ cwd: atlas, terms: { alsoRead: [cedar] } });
    expect(wide.ok && wide.reach.scope()).toMatchObject({ readable: [cedar] });
    // The folder it was approved for has become something else since.
    rmSync(atlas, { recursive: true });
    expect(scopes().forApproved({ cwd: atlas })).toMatchObject({ ok: false });
  });
});

describe("a machine that cannot isolate", () => {
  it("says so in the request instead of answering as if the command were contained", () => {
    const atlas = checkout(work, "atlas");
    const answer = scopes({}, unisolatingScopes).forCommand({ cwd: atlas });
    if (!answer.ok) throw new Error(answer.message);
    expect(answer.reach).toMatchObject({ kind: "unisolated", terms: { unisolated: true } });
    expect(answer.reach.scope()).toBe("unconfined");
    // Folders that are not one project are refused here as well.
    expect(asked(scopes({ enrolled: () => [] }, unisolatingScopes), { cwd: work }).why).toMatch(/holds projects/u);
  });

  it("does not run without isolation what was approved to run with it, and holds to less what was approved without", () => {
    const atlas = checkout(work, "atlas");
    expect(scopes({}, unisolatingScopes).forApproved({ cwd: atlas })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/no longer keep it there. Nothing was run/u),
    });
    const later = scopes().forApproved({ cwd: atlas, terms: { unisolated: true } });
    expect(later.ok && later.reach.scope()).toMatchObject({ writable: [atlas] });
  });
});

describe("a delegated task", () => {
  it("gets the folders the host gave it, and nothing by asking from another one", () => {
    const tree = checkout(data, "worktrees", "task_1", "atlas");
    const shared = folder(work, "shared");
    const given = scopes().forTask({ cwd: folder(tree, "src"), writable: [tree], readable: [shared] });
    expect(given.ok && given.reach.scope()).toMatchObject({ writable: [tree], readable: [shared] });
    expect(scopes().forTask({ cwd: shared, writable: [tree], readable: [shared] })).toMatchObject({ ok: false });
    expect(scopes().forTask({ cwd: tree, writable: [tree, join(work, "gone")] })).toMatchObject({ ok: false });
    // A task given the home folder by mistake does not turn every project into its own.
    expect(scopes().forTask({ cwd: home, writable: [home] })).toMatchObject({ ok: false });
    expect(scopes().forTask({ cwd: tree, writable: [tree], readable: [home] })).toMatchObject({ ok: true });
    const mistaken = scopes().forTask({ cwd: tree, writable: [tree], readable: [home] });
    expect(mistaken.ok && mistaken.reach.scope()).toMatchObject({ readable: [] });
  });
});
