#!/usr/bin/env node
// A local operator probe for the public part of the screenshot journey. No login, dashboard or model.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, dirname } from "node:path";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";

import { indexDirectoryPath } from "../apps/runtime/src/project-finder.ts";
import { captureProjectHomepage } from "../apps/runtime/src/project-website.ts";
import { nowInstant } from "../packages/contracts/src/index.ts";
import { migrate, openDatabase } from "../packages/storage/src/index.ts";

const [folder, repository, ...flags] = process.argv.slice(2);
if (!folder || !repository || flags.some((flag) => !["--observe-homepage", "--capture"].includes(flag))) {
  throw new Error("Use node tools/probe-project-website.mjs <checkout> <owner/repo> --observe-homepage --capture");
}

const path = realpathSync.native(folder);
const db = openDatabase({ path: ":memory:" });
try {
  migrate(db);
  const projects = {
    db, nodeId: "node_website_probe", newId: (prefix) => prefix + "_" + randomUUID(), now: nowInstant,
    roots: () => [path], home: () => dirname(path), ignore: () => [],
  };
  const index = indexDirectoryPath(projects, path);
  if (!index.ok) throw new Error("Cannot index the selected checkout.");
  const started = performance.now();
  const result = await captureProjectHomepage({
    projects,
    async lookupPublicWebsite(remote, signal) {
      if (remote !== repository) return;
      const { stdout } = await promisify(execFile)("gh", [
        "repo", "view", "github.com/" + remote, "--json", "nameWithOwner,isPrivate,homepageUrl",
      ], { cwd: dirname(process.execPath), windowsHide: true, timeout: 10_000, signal, maxBuffer: 8192 });
      const metadata = JSON.parse(stdout);
      if (metadata.isPrivate === false && metadata.nameWithOwner === repository) return metadata.homepageUrl;
    },
    allowed(site, permission) {
      return site.projectId === index.projectId && site.repository === repository &&
        flags.includes(permission === "observe" ? "--observe-homepage" : "--capture");
    },
  }, basename(path), globalThis.AbortSignal.timeout(40_000));
  const elapsedMs = Math.round(performance.now() - started);
  if (result.ok) {
    const { frame, inspected, site } = result;
    console.log(JSON.stringify({
      elapsedMs, head: site.head, width: frame.width, height: frame.height,
      sourceBytes: frame.bytes.length, sourceDigest: frame.digest, optimizedBytes: inspected.bytes.length,
      optimizedType: inspected.contentType, optimizedDigest: inspected.digest,
    }));
  } else {
    console.error(JSON.stringify({ elapsedMs, reason: result.reason }));
    process.exitCode = 1;
  }
} finally {
  db.close();
}
