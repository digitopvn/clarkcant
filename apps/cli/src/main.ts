#!/usr/bin/env node
/**
 * `clarkcant` entry point: hands the process's environment and streams to the command, and exits with its status.
 */
import { existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { runCli } from "./cli.ts";
import { hasMarkedAncestor } from "./marked-ancestor.ts";

const status = await runCli(process.argv.slice(2), {
  env: process.env,
  checkout: join(import.meta.dirname, "..", "..", ".."),
  inDocker: existsSync("/.dockerenv"),
  markedAncestor: () => hasMarkedAncestor(),
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  stdinLines: () => createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY }),
  ownAddresses: () => Object.values(networkInterfaces()).flatMap((addresses) => (addresses ?? []).map(({ address }) => address)),
});
process.exitCode = status;
