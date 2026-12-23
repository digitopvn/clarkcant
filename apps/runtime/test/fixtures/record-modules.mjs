/**
 * Loaded into a node with `--import`: writes the name of everything the process resolves, one per line, to the file
 * named by `CC_TEST_MODULE_LOG`. A module that is asked for and missing is written too, because a server that tries to
 * load a sound library and shrugs has still tried.
 */
import { appendFileSync } from "node:fs";
import { registerHooks } from "node:module";

const log = process.env["CC_TEST_MODULE_LOG"];
const record = (line) => {
  if (log !== undefined) appendFileSync(log, `${line}\n`);
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    record(specifier);
    return nextResolve(specifier, context);
  },
});

// Native code does not have to come through a resolver.
const dlopen = process.dlopen;
process.dlopen = function recorded(module, filename, ...rest) {
  record(`native:${String(filename)}`);
  return dlopen.call(this, module, filename, ...rest);
};
