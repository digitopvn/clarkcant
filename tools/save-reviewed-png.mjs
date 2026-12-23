// A short-lived writer owns its working directory. Relative filesystem operations stay in that
// directory on POSIX if it is renamed. Windows holds the process working directory open.
import { createHash, randomUUID } from "node:crypto";
import { closeSync, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readSync, statSync, unlinkSync, writeFileSync } from "node:fs";

const same = (a, b) => a.dev === b.dev && a.ino === b.ino;
const metadata = (path) => lstatSync(path, { bigint: true, throwIfNoEntry: false });

function checkDirectory(grant) {
  if (!same(grant, statSync(".", { bigint: true })) || !same(grant, metadata(grant.path))) {
    throw new Error("The output directory changed.");
  }
}

async function publish({ grant, digest, bytes }) {
  checkDirectory(grant);
  const name = "reviewed-" + randomUUID() + ".png";
  const temp = "." + name + ".partial";
  const file = openSync(temp, "wx+", 0o600);
  let owned;
  const ours = (path) => {
    const info = metadata(path);
    return owned && info && same(owned, info);
  };
  const verify = (path) => {
    checkDirectory(grant);
    const data = Buffer.alloc(bytes.length);
    if (!ours(path) || fstatSync(file).size !== bytes.length ||
      readSync(file, data, 0, data.length, 0) !== data.length ||
      "sha256:" + createHash("sha256").update(data).digest("hex") !== digest) {
      throw new Error("The saved image changed.");
    }
  };

  try {
    owned = fstatSync(file, { bigint: true });
    writeFileSync(file, bytes);
    fsyncSync(file);
    if (!process.connected) return;
    const commit = await new Promise((resolve) => {
      process.once("disconnect", () => resolve(false));
      process.once("message", (answer) => resolve(answer === "commit"));
      process.send("staged");
    });
    if (!commit || !process.connected) return;
    verify(temp);
    linkSync(temp, name);
    verify(name);
    return name;
  } finally {
    try {
      if (ours(temp)) unlinkSync(temp);
    } finally {
      closeSync(file);
    }
  }
}

if (process.connected) {
  process.once("message", async (job) => {
    try {
      const name = await publish(job);
      if (name && process.connected) process.send(name);
    } catch {
      process.exitCode = 1;
    } finally {
      if (process.connected) process.disconnect();
    }
  });
}
