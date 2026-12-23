import { keep, openMemoryNode, scriptedReader } from "./memory-node.ts";

/**
 * A node that dies while the result of a check is being written.
 *
 * The first write to the named table inside that transaction kills this process outright, so nothing gets to roll back
 * or tidy up, and whoever opens the same folder next finds what a power cut would have left.
 */
const [dir, table] = process.argv.slice(2);
if (dir === undefined || !/^memory_[a-z_]+$/u.test(table ?? "")) throw new Error("usage: memory-switch-killed.ts <folder> <table>");

const node = openMemoryNode(dir);
const learning = node.learning(scriptedReader((...input) => {
  node.db.function("die", () => { process.kill(process.pid, "SIGKILL"); return 0; });
  for (const write of ["INSERT", "UPDATE", "DELETE"]) {
    node.db.exec(`CREATE TEMP TRIGGER die_on_${write} AFTER ${write} ON main.${table!}
      ${table === "memory_passes" ? "WHEN new.state = 'applied'" : ""} BEGIN SELECT die(); END`.replace(write === "DELETE" ? "new.state = 'applied'" : "\0", "0"));
  }
  return keep()(...input);
}));
learning.check();
await learning.settled();
process.stderr.write("the check finished without writing to that table\n");
