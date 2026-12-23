/**
 * Loaded with `--import` into a node a journey starts for itself: the process's clock runs ahead by however many
 * milliseconds the file named in `CC_TEST_CLOCK_FILE` says, so a journey can pass ten minutes without waiting them.
 */
import { readFileSync } from "node:fs";
import { setInterval } from "node:timers";

const RealDate = globalThis.Date;
const file = process.env.CC_TEST_CLOCK_FILE;
let ahead = 0;

function look() {
  try {
    ahead = Number(readFileSync(file, "utf8")) || 0;
  } catch {
    ahead = 0;
  }
}

if (file !== undefined) {
  setInterval(look, 50).unref();
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(RealDate.now() + ahead);
      else super(...args);
    }

    static now() {
      return RealDate.now() + ahead;
    }
  };
}
