import type { ProjectRecord } from "@clarkcant/storage";

import { projectNamesIn } from "../project-name.ts";
import { replacedBy, whatStands } from "./corrections.ts";

/** `not-that-one`: the last thing said of it took it back, ruled it out, or left open which of two was meant. */
export type ProjectSaid = "named" | "not-that-one" | "not-said";

/**
 * How a person's words speak of a project. One they took back (“Atlas, à không, Borealis”) or ruled out (“không phải
 * Atlas mà là Borealis”) is not named, however often it was said before that. `every` is every project of this node, since the name that replaces one counts
 * wherever its folder is; `agents` are names that are nobody's project (“Claude sửa Atlas, à không, Codex”).
 */
export function projectReader(said: string, every: readonly ProjectRecord[], agents: ReadonlySet<string>): (project: ProjectRecord) => ProjectSaid {
  // One space, one line break: a pasted page of empty lines would otherwise be looked through once for each of them.
  const text = said.normalize().toLowerCase().replace(/[^\S\n]+/gu, " ").replace(/(?: ?\n)+ ?/gu, "\n");
  const all = projectNamesIn(text, every.flatMap(({ name, aliases }) => [name, ...aliases]));
  const replaced = new Set(all.filter((one, index) => {
    const by = replacedBy(text, one.to, all[index + 1]?.from);
    return by !== undefined && !agents.has(by);
  }));
  const { named } = whatStands(text, all);
  return (project) => {
    const names = [project.name, ...project.aliases].map((name) => name.normalize().toLowerCase());
    const last = all.filter(({ name }) => names.includes(name)).at(-1);
    if (last === undefined) return "not-said";
    return names.some((name) => named.has(name)) && !replaced.has(last) ? "named" : "not-that-one";
  };
}
