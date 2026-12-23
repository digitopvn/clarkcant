import { dirname } from "node:path";

import type { GitMetadata } from "./git-metadata.ts";
import type { HostPaths } from "./host-paths.ts";
import { changesBehind } from "./mount-plan.ts";
import { type ExecutionScope, fixedIn, realPath } from "./scope.ts";

/**
 * The same scope as a macOS sandbox profile, for `sandbox-exec`.
 *
 * macOS cannot give a process a different view of the disk, so here an outside path is refused rather than absent. A
 * folder on the way to an allowed one answers what it is and not what it holds, which resolving a path needs.
 *
 * Everything not named is denied, including asking another application to act (`open`, AppleScript, starting a launchd
 * job): that application would not be confined.
 */

/** Services an ordinary command-line tool looks up: users, certificates, name resolution, the keychain, logging. */
const SERVICES = [
  "com.apple.system.opendirectoryd.libinfo",
  "com.apple.system.opendirectoryd.membership",
  "com.apple.system.logger",
  "com.apple.system.notification_center",
  "com.apple.logd",
  "com.apple.diagnosticd",
  "com.apple.SecurityServer",
  "com.apple.securityd.xpc",
  "com.apple.trustd",
  "com.apple.trustd.agent",
  "com.apple.ocspd",
  "com.apple.cfprefsd.agent",
  "com.apple.cfprefsd.daemon",
  "com.apple.SystemConfiguration.configd",
  "com.apple.SystemConfiguration.DNSConfiguration",
  "com.apple.dnssd.service",
  "com.apple.networkd",
  "com.apple.FSEvents",
  "com.apple.bsd.dirhelper",
];

/** A string in a profile. A line break cannot be written in one, so a path holding one is refused by the caller. */
function text(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function ancestors(path: string): string[] {
  const found: string[] = [];
  for (let at = dirname(path); ; at = dirname(at)) {
    found.push(at);
    if (dirname(at) === at) return found;
  }
}

/** Every real path the profile allows, with the name it was asked for when that is a link. */
function spellings(paths: readonly string[]): string[] {
  return [...new Set(paths.flatMap((path) => [path, realPath(path) ?? path]))].sort();
}

/**
 * For a process that is not doing the person's bidding word by word, only sockets it can have made itself.
 *
 * A program that listens on a socket in the file system, such as Docker or a terminal multiplexer, starts what it is told
 * to, outside. On Linux those sockets are not there to begin with. The one named here is how a host is found by its name.
 */
function socketRules(own: readonly string[]): string[] {
  return [
    '(deny network-outbound (remote unix-socket (path-regex #"^/")))',
    `(allow network-outbound (literal "/private/var/run/mDNSResponder") ${own.map((path) => `(remote unix-socket (subpath ${text(path)}))`).join(" ")})`,
  ];
}

export function seatbeltProfile(input: {
  scope: ExecutionScope;
  host: HostPaths;
  git: readonly GitMetadata[];
}): string {
  const { scope, host, git } = input;
  const writable = spellings([...host.caches, ...git.flatMap((entry) => entry.writable), ...scope.writable, scope.tempDir]);
  const readable = spellings([...host.readable, ...git.flatMap((entry) => entry.pointers), ...scope.readable]);
  const hidden = spellings([...scope.hidden, ...host.hidden, ...git.flatMap((entry) => entry.hidden)]);
  const fixed = fixedIn(scope);
  for (const path of [...writable, ...readable, ...hidden, ...fixed]) {
    // A profile is text; a path that cannot be written in it must not silently change what it says.
    if (/[\r\n\0]/u.test(path)) throw new Error("a path with a line break cannot be put in a sandbox profile");
  }
  // The system judges a write by the real path, so a rule about a link says nothing about writing to what it leads to.
  if (fixed.some((path) => changesBehind(path, writable, fixed))) throw new Error("a link into a writable folder cannot be kept as it is");
  const within = (paths: readonly string[]): string => paths.map((path) => `(subpath ${text(path)})`).join(" ");
  // Three links into /private that the system's own paths go through: finding a host by name, time zones, Xcode's tools.
  const links = ["/etc", "/tmp", "/var"];
  const onTheWay = [...new Set([...links, ...[...writable, ...readable].flatMap(ancestors)])].sort();
  // The last rule that matches wins, so what is hidden comes after what is allowed, and what was chosen on purpose
  // inside something hidden comes after that.
  const reopened = (paths: readonly string[]): string[] =>
    spellings(paths).filter((path) => hidden.some((folder) => path === folder || path.startsWith(`${folder}/`)));
  const rule = (words: string, paths: readonly string[]): string[] => (paths.length === 0 ? [] : [`${words} ${within(paths)})`]);
  return [
    "(version 1)",
    "(deny default)",
    "(allow process-exec process-fork)",
    "(allow signal (target same-sandbox))",
    "(allow process-info* (target same-sandbox))",
    "(allow sysctl-read)",
    "(allow network* system-socket)",
    ...(scope.git === "read-only" ? socketRules([...scope.writable, scope.tempDir]) : []),
    "(allow pseudo-tty)",
    "(allow ipc-posix-sem)",
    `(allow mach-lookup ${SERVICES.map((name) => `(global-name ${text(name)})`).join(" ")})`,
    // The loader reads the root folder before a program starts, and ends the program when it may not. This shows the names
    // of the top folders, which are the same on every Mac, and nothing below them.
    '(allow file-read* (literal "/"))',
    `(allow file-read-metadata ${onTheWay.map((path) => `(literal ${text(path)})`).join(" ")})`,
    `(allow file-read* ${within(readable)})`,
    `(allow file-read* file-write* ${within(writable)})`,
    '(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (regex #"^/dev/ttys[0-9]+$") (literal "/dev/ptmx") (regex #"^/dev/fd/"))',
    '(allow file-ioctl (literal "/dev/tty") (regex #"^/dev/ttys[0-9]+$") (literal "/dev/ptmx"))',
    ...rule("(deny file-read* file-write*", hidden),
    ...rule("(allow file-read*", reopened([...scope.readable, ...git.flatMap((entry) => entry.pointers)])),
    ...rule("(allow file-read* file-write*", reopened([...scope.writable, ...git.flatMap((entry) => entry.writable), scope.tempDir])),
    // Last, because it holds inside a writable folder. The folder may not be moved either: it would take them along.
    // This keeps a name from being made only as it is spelled here, and the file system takes other spellings for it.
    ...rule("(deny file-write*", fixed),
    ...(fixed.length === 0 ? [] : [`(deny file-write-unlink ${[...new Set(fixed.map(dirname))].map((path) => `(literal ${text(path)})`).join(" ")})`]),
    "",
  ].join("\n");
}
