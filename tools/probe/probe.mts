import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { launcherHolds, launchersOn, launchWith } from "../../packages/execution-supervisor/src/confinement/confine.ts";
import { createExecutionScope } from "../../packages/execution-supervisor/src/confinement/scope.ts";

const launchers = launchersOn(process.platform);
for (const launcher of launchers) console.log("holds", JSON.stringify(launcherHolds(launcher)));
const launcher = launchers[0]!;
const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "probe-")));
const [inside, outside, temp] = ["inside", "outside", "temp"].map((name) => join(dir, name)) as [string, string, string];
for (const path of [inside, outside, temp]) mkdirSync(path);
writeFileSync(join(outside, "file"), "CANARY\n");
const attempt = async (name: string, command: string): Promise<void> => {
  const answer = launchWith(launcher, {
    scope: createExecutionScope({ writable: [inside], tempDir: temp }), file: "/bin/sh", args: ["-c", command], cwd: inside,
    env: { PATH: process.env.PATH ?? "", HOME: homedir(), LANG: "en_US.UTF-8" },
  });
  if (!answer.ok) return console.log(name, JSON.stringify(answer));
  const child = spawn(answer.launch.file, answer.launch.args, { cwd: answer.launch.cwd, env: answer.launch.env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  child.stdout.on("data", (chunk) => (out += String(chunk)));
  child.stderr.on("data", (chunk) => (err += String(chunk)));
  const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
  const [code, signal] = await new Promise<[number | null, string | null]>((resolve) => child.on("close", (one, two) => resolve([one, two])));
  clearTimeout(timer);
  console.log(`--- ${name}: status=${String(code)} signal=${String(signal)} out=${JSON.stringify(out.slice(0, 400))} err=${JSON.stringify(err.slice(0, 700))}`);
};
const server = createServer((_request, response) => response.end("loopback answered"));
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as { port: number }).port;
await attempt("loopback curl", `/usr/bin/curl -sS -m 10 http://127.0.0.1:${port}/`);
await attempt("loopback node", `node -e "fetch('http://127.0.0.1:${port}/').then(r=>r.text()).then(console.log)"`);
await attempt("outbound curl", "/usr/bin/curl -sS -m 20 -o /dev/null -w '%{http_code}' https://registry.npmjs.org/-/ping");
await attempt("outbound node", `node -e "fetch('https://registry.npmjs.org/-/ping').then(r=>console.log(r.status))"`);
await attempt("listening", `node -e "require('http').createServer().listen(0,()=>{console.log('listens');process.exit()})"`);
await attempt("npm", "npm --version && npm view is-odd version");
await attempt("pnpm", "pnpm --version");
await attempt("git first in PATH", "which git; git init -q . && git -c user.name=T -c user.email=t@example.invalid commit -q --allow-empty -m one && git log --oneline | wc -l");
await attempt("git clone", "git clone -q --depth 1 https://github.com/octocat/Hello-World.git hello && ls hello");
await attempt("Apple git", "/usr/bin/git --version && /usr/bin/git status --short | head -3");
await attempt("xcode-select", "xcode-select -p; xcrun --find clang");
await attempt("clang", "printf 'int main(void){return 0;}' > a.c && /usr/bin/clang a.c -o a.out && ./a.out && echo compiled");
await attempt("python", "/usr/bin/python3 -c 'print(1+1)'; which python3; python3 -m venv v && v/bin/python -c 'print(3)'");
await attempt("process substitution", "bash -c 'cat <(echo sub)'; zsh -c 'print zsh; print -l =(echo x)'; mktemp; echo x > /dev/null; date; whoami; id -un; hostname");
await attempt("tools", "ls -la . ; ps -o pid= -p $$; uname -a; sw_vers; top -l 1 -n 0 | head -2; open https://example.com; osascript -e 'return 1'");
await attempt("mktemp in TMPDIR", 'f=$(mktemp "$TMPDIR/x.XXXXXX") && echo made; rm -f "$f"; mktemp -t pre');
await attempt("ssh", "ssh -o BatchMode=yes -o ConnectTimeout=10 -T git@github.com 2>&1 | tail -1");
await attempt("time zone", "TZ=Asia/Ho_Chi_Minh date +%z; readlink /etc/localtime; cat /etc/hosts | wc -l");
await attempt("left running", "(sleep 5; touch late) >/dev/null 2>&1 & echo ended");
await attempt("here-documents", "cat <<X\nfrom sh\nX\nzsh -c 'cat <<X\nfrom zsh\nX\ncat =(echo sub)'; bash -c 'cat <<X\nfrom bash\nX'");
await attempt("outside", `cat ${outside}/file; ls ${dir}; ls ~ | head -3; ls /Users; ls / | head -3; echo x > ~/probe-left; stat ${outside}/file`);
console.log("left in home", existsSync(join(homedir(), "probe-left")));
server.close();
void spawnSync;
