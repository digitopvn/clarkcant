/**
 * Loaded with `--import` into a node a journey starts for itself: the one name in `CC_TEST_PUBLIC_NAME` is found at an
 * address that is kept for documentation, as a public site is found at a public one. Nothing is ever sent there: the
 * journey's own browser folder leads that name to the web server the journey runs. Every other name is looked up as ever.
 */
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";

const name = process.env.CC_TEST_PUBLIC_NAME;
const { lookup } = dns;
dns.lookup = (host, options) => {
  if (name === undefined || host !== name) return lookup(host, options);
  const found = { address: "203.0.113.10", family: 4 };
  return Promise.resolve(options?.all ? [found] : found);
};
syncBuiltinESMExports();
