#!/usr/bin/env node
/**
 * `clark` entry point, committed as an executable file.
 *
 * `pnpm install` marks the file a package names as its command executable. One that is not committed that way is then a
 * local change, and git refuses the next update that touches it.
 */
import { runCli } from "./cli.ts";

process.exitCode = await runCli(process.argv.slice(2));
