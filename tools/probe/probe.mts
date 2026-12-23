import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, release } from "node:os";
import { join } from "node:path";
import { launcherHolds, launchersOn, launchWith } from "../../packages/execution-supervisor/src/confinement/confine.ts";
import { createExecutionScope } from "../../packages/execution-supervisor/src/confinement/scope.ts";

console.log("darwin", release(), process.version, process.execPath, process.arch);
console.log(spawnSync("sw_vers", { encoding: "utf8" }).stdout);
const launchers = launchersOn(process.platform);
console.log("launchers", launchers.map((entry) => entry.mechanism));
for (const launcher of launchers) console.log("holds", JSON.stringify(launcherHolds(launcher)));
const launcher = launchers[0]!;
const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "probe-")));
const inside = join(dir, "inside");
const outside = join(dir, "outside");
const temp = join(dir, "temp");
for (const path of [inside, outside, temp]) mkdirSync(path);
writeFileSync(join(outside, "file"), "CANARY\n");
const variables = { PATH: `${process.env.PATH ?? ""}`, HOME: homedir() };
const answer = launchWith(launcher, { scope: createExecutionScope({ writable: [inside], tempDir: temp }), file: "/usr/bin/true", args: [], cwd: inside, env: variables });
if (!answer.ok) throw new Error(JSON.stringify(answer));
const profile = answer.launch.args[1]!;
console.log(profile);
const attempt = (name: string, text: string, file: string, args: string[]) => {
  const ran = spawnSync("/usr/bin/sandbox-exec", ["-p", text, file, ...args], { cwd: inside, env: answer.launch.env, encoding: "utf8", timeout: 20_000 });
  console.log(`--- ${name}: status=${String(ran.status)} signal=${String(ran.signal)} out=${JSON.stringify(ran.stdout?.slice(0, 300))} err=${JSON.stringify(ran.stderr?.slice(0, 500))}`);
};
const allow = "(version 1)\n(allow default)\n";
const extra = (...rules: string[]) => `${profile}\n${rules.join("\n")}\n`;
attempt("allow default true", allow, "/usr/bin/true", []);
const variants: [string, string][] = [
  ["as written", profile],
  ["root listed", extra('(allow file-read* (literal "/"))')],
  ["root, map", extra('(allow file-read* (literal "/"))', "(allow file-map-executable)")],
  ["root, map, test-existence", extra('(allow file-read* (literal "/"))', "(allow file-map-executable)", "(allow file-test-existence)")],
  ["all reads", extra("(allow file-read*)", "(allow file-map-executable)")],
];
for (const [name, text] of variants) {
  attempt(`${name} · true`, text, "/usr/bin/true", []);
  attempt(`${name} · sh`, text, "/bin/sh", ["-c", "echo hi; pwd; ls ..; cat ../outside/file"]);
  attempt(`${name} · node`, text, process.execPath, ["-e", "process.stdout.write('held ' + process.cwd())"]);
}
